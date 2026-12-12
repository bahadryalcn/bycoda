import { t } from "../../../shared/i18n/core";
import {
  CROSS_ADVISOR_KEY,
  withAdvisorOnSwitch,
} from "../../../shared/model/host-contracts/delegation";
import {
  HOST_PROVIDER_DEFAULTS,
  type MachineProviderDefaults,
} from "../../../shared/model/host-contracts/provider-defaults";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import { clearDefaultAccountId } from "../../../shared/model/helperSettings";
import { draftTarget, saveDraftTarget, type DraftTarget } from "./draftTarget";
import { openAdvisorOnSwitch, settleHelperAccounts, type HelperAccount } from "./helperAccounts";
import {
  forgetMachineProviderDefaults,
  machineDraftAccount,
  readMachineProviderDefaults,
  withMachineHelpers,
  withMachineRunDefaults,
} from "./machineDraftDefaults";
import { isRemoteProvider, type HostModelCatalog, type RemoteProvider } from "./protocol";
import { carryModelSettings, findRemoteModel, sameModelSettings } from "./remoteModels";
import type { Configuration } from "./remoteSessionTypes";

/** `none`: the machine keeps no defaults. A read that failed is never taken for that. */
export type DraftDefaults =
  | { kind: "reading" | "none" }
  | { kind: "failed"; reason?: unknown }
  | { kind: "ready"; document: MachineProviderDefaults };

/** Where an unsent conversation is now, and what its machine offers. */
export type DraftPlace = {
  /** The folder on the machine; undefined without a project. */
  hostPath?: string;
  projectKey?: string;
  catalog?: HostModelCatalog;
  providers: readonly RemoteProvider[];
  /** This computer's own project account, for a Host that keeps no defaults. */
  shellAccount?: { harness: string; account: string | null };
};

/** What the conversation shows, and whether its first message can start with exactly that. */
export type ResolvedDraft = { configuration: Configuration } & (
  | { kind: "ready" }
  /** The account, or helpers nobody chose, are not known yet, or reading them failed. */
  | { kind: "reading" | "failed" }
  /** The machine does not offer what somebody chose, or the owner has to choose an account. */
  | { kind: "refused"; reason: string }
);

export function resolveDraft(
  target: DraftTarget,
  defaults: DraftDefaults,
  place: DraftPlace,
): ResolvedDraft {
  const offered = !place.providers.length || place.providers.includes(target.harness);
  const wanted = offered || target.chosen ? target.harness : place.providers[0];
  const models = place.catalog?.models[wanted] ?? [];
  const found = findRemoteModel(models, target.model);
  const modelChosen = target.chosen === "owner" || target.chosen === "model";
  // Nobody chose the model, so the machine's first one can stand in for it.
  const model = found ?? (modelChosen ? undefined : models[0]);
  const harness = model ? wanted : target.harness;
  const { account, known } = draftAccount(target, harness, defaults, place);
  const own = model
    ? carryModelSettings(model.settings ?? [], target.settings)
    : { ...target.settings };
  const left = { harness: target.harness, settings: target.settings };
  // Only a chosen account may be saved in the advisor; any other depends on the place.
  const opened =
    own[CROSS_ADVISOR_KEY] !== undefined && !fixedAccount(target, target.harness, defaults)
      ? openAdvisorOnSwitch(own, left, harness)
      : undefined;
  const { settings: carried, state: helperAccounts } =
    target.helperAccountsOpen || opened
      ? settleHelperAccounts(opened ?? own, harness, (provider) =>
          helperAccount(provider, defaults, place),
        )
      : {
          settings: withAdvisorOnSwitch(
            own,
            {
              harness: target.harness,
              providerAccountId: draftAccount(target, target.harness, defaults, place).account,
            },
            harness,
          ),
          state: "settled" as const,
        };
  // The product defaults name a model from the catalog, so it is needed too.
  const document = defaults.kind === "ready" && place.catalog ? defaults.document : undefined;
  const settings =
    target.helpersOpen && document
      ? withChosen(
          withMachineHelpers(carried, {
            document,
            hostPath: place.hostPath,
            projectKey: place.projectKey,
            harness,
            models,
            model,
            accountId: account === null ? DEFAULT_PROVIDER_ACCOUNT_ID : account,
          }),
          carried,
          target.helpersChosen,
        )
      : carried;
  const helpersKnown = !target.helpersOpen || defaults.kind === "none" || !!document;
  const carriedConfiguration: Configuration = {
    harness,
    model: model?.id ?? target.model,
    settings: sameModelSettings(settings, target.settings) ? target.settings : settings,
    mode: target.mode,
    ...(account === undefined ? {} : { providerAccountId: account }),
  };
  const configuration =
    target.switchDefaults && document && model && known
      ? withMachineRunDefaults(carriedConfiguration, target.switchDefaults, {
          document,
          hostPath: place.hostPath,
          projectKey: place.projectKey,
          models,
          model,
          accountId: account ?? DEFAULT_PROVIDER_ACCOUNT_ID,
        })
      : carriedConfiguration;
  const settingsKnown = !target.switchDefaults || defaults.kind === "none" || !!(document && model);
  if (!offered && target.chosen)
    return {
      configuration,
      kind: "refused",
      reason: t(
        "The computer that runs this conversation does not offer the chosen provider. Choose another one.",
      ),
    };
  if (modelChosen && models.length && !found)
    return {
      configuration,
      kind: "refused",
      reason: t(
        "The computer that runs this conversation does not offer the chosen model. Choose another one.",
      ),
    };
  if (helperAccounts === "unclear")
    return {
      configuration,
      kind: "refused",
      reason: t(
        "It is not clear which account the advisor or a subagent should use on the computer that runs this conversation. Choose it again with an account, or turn it off.",
      ),
    };
  if (known && helpersKnown && settingsKnown && helperAccounts === "settled")
    return { configuration, kind: "ready" };
  return { configuration, kind: defaults.kind === "failed" ? "failed" : "reading" };
}

/** Puts the chosen helper settings back, also one that was left without a value. */
function withChosen(
  filled: Record<string, string>,
  own: Record<string, string>,
  chosen: readonly string[] = [],
): Record<string, string> {
  const settings = { ...filled };
  for (const id of chosen) {
    const value = own[id];
    if (value === undefined) delete settings[id];
    else settings[id] = value;
  }
  return settings;
}

/**
 * Whether the chat's account on `harness` stays when the draft moves: somebody chose it, or the
 * machine keeps no defaults that could give another one.
 */
export function fixedAccount(
  target: DraftTarget | undefined,
  harness: string,
  defaults: DraftDefaults,
): boolean {
  return defaults.kind === "none" || (target?.account !== undefined && target.harness === harness);
}

/**
 * The account of a helper whose account nobody chose: the one a new chat on its provider gets in
 * this project, else the machine's one clear default. It must be listed and usable there.
 */
function helperAccount(
  provider: string,
  defaults: DraftDefaults,
  place: DraftPlace,
): HelperAccount {
  if (!isRemoteProvider(provider)) return "unclear";
  if (!place.catalog || defaults.kind === "reading" || defaults.kind === "failed") return "reading";
  const accounts =
    provider === "claude" ||
    provider === "codex" ||
    provider === "grok" ||
    provider === "antigravity"
      ? (place.catalog.accounts?.[provider] ?? [])
      : [];
  const project =
    defaults.kind === "ready"
      ? machineDraftAccount({
          document: defaults.document,
          hostPath: place.hostPath,
          projectKey: place.projectKey,
          harness: provider,
          accounts: place.catalog.accounts,
        })
      : undefined;
  const id = project ?? clearDefaultAccountId(accounts);
  const account = accounts.find((entry) => entry.id === id);
  return account && account.status !== "signed-out" && account.status !== "disabled"
    ? { id: account.id }
    : "unclear";
}

/** A chosen account wins; otherwise it is the one a new chat in this project would get. */
function draftAccount(
  target: DraftTarget,
  harness: RemoteProvider,
  defaults: DraftDefaults,
  { hostPath, projectKey, catalog, shellAccount }: DraftPlace,
): { account?: string | null; known: boolean } {
  if (!supportsProviderAccounts(harness)) return { known: true };
  if (target.account !== undefined && harness === target.harness)
    return { account: target.account, known: true };
  if (defaults.kind === "none")
    return {
      ...(shellAccount?.harness === harness ? { account: shellAccount.account } : {}),
      known: true,
    };
  if (defaults.kind !== "ready") return { known: false };
  const id = machineDraftAccount({
    document: defaults.document,
    hostPath,
    projectKey,
    harness,
    accounts: catalog?.accounts,
  });
  return { account: id === DEFAULT_PROVIDER_ACCOUNT_ID ? null : id, known: true };
}

type DraftState = { target?: DraftTarget; defaults: DraftDefaults };
export type DraftStore = ReturnType<typeof createDraftStore>;

/** One pane's unsent target and its machine's defaults. A send reads them without a render. */
export function createDraftStore(chatId: string) {
  let state: DraftState = { target: draftTarget(chatId), defaults: { kind: "reading" } };
  let attempt = 0;
  let machine: { id: string; environmentId: string } | undefined;
  const listeners = new Set<() => void>();
  const set = (next: Partial<DraftState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };
  const keep = (target: DraftTarget) => {
    saveDraftTarget(chatId, target);
    set({ target });
  };
  const read = () => {
    if (!machine) return;
    const current = ++attempt;
    if (state.defaults.kind !== "reading") set({ defaults: { kind: "reading" } });
    readMachineProviderDefaults(machine.id, machine.environmentId).then(
      (document) => {
        if (current === attempt) set({ defaults: { kind: "ready", document } });
      },
      (reason: unknown) => {
        if (current === attempt) set({ defaults: { kind: "failed", reason } });
      },
    );
  };
  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    keep,
    /** Takes the machine's defaults, unless this or another window already has a target. */
    seed: (target: DraftTarget) => {
      if (state.target) return;
      const saved = draftTarget(chatId);
      if (saved) set({ target: saved });
      else keep(target);
    },
    /** Reads the defaults once the machine can be reached and says that it keeps them. */
    connect: (
      id: string,
      environmentId: string,
      capabilities: readonly string[] | undefined,
      online: boolean,
    ) => {
      if (!capabilities) return;
      if (!capabilities.includes(HOST_PROVIDER_DEFAULTS)) {
        attempt += 1;
        machine = undefined;
        if (state.defaults.kind !== "none") set({ defaults: { kind: "none" } });
        return;
      }
      // Until it answers again, a Host that now keeps defaults has none to show.
      if (state.defaults.kind === "none") set({ defaults: { kind: "reading" } });
      if (!online) return;
      const first = !machine;
      machine = { id, environmentId };
      if (first || state.defaults.kind === "failed") read();
    },
    retry: read,
    /** Ends a read that takes too long, so the next send starts a new one. */
    giveUp: () => {
      if (state.defaults.kind !== "reading") return;
      attempt += 1;
      if (machine) forgetMachineProviderDefaults(machine.environmentId);
      set({ defaults: { kind: "failed" } });
    },
  };
}
