import { t } from "../../../shared/i18n/core";
import { withAdvisorOnSwitch } from "../../../shared/model/host-contracts/delegation";
import {
  HOST_PROVIDER_DEFAULTS,
  type MachineProviderDefaults,
} from "../../../shared/model/host-contracts/provider-defaults";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import { draftTarget, saveDraftTarget, type DraftTarget } from "./draftTarget";
import {
  forgetMachineProviderDefaults,
  machineDraftAccount,
  readMachineProviderDefaults,
  withMachineHelpers,
} from "./machineDraftDefaults";
import type { HostModelCatalog, RemoteProvider } from "./protocol";
import { carryModelSettings, findRemoteModel, sameModelSettings } from "./remoteModels";
import type { Configuration } from "./remoteSessionTypes";

/** `none`: the machine keeps no defaults. A read that failed is never taken for that. */
export type DraftDefaults =
  | { kind: "reading" | "none" | "failed" }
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
  /** The machine does not offer what somebody chose. */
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
  const carried = model
    ? withAdvisorOnSwitch(
        carryModelSettings(model.settings ?? [], target.settings),
        {
          harness: target.harness,
          providerAccountId: draftAccount(target, target.harness, defaults, place).account,
        },
        harness,
      )
    : target.settings;
  // The product defaults name a model from the catalog, so it is needed too.
  const document = defaults.kind === "ready" && place.catalog ? defaults.document : undefined;
  const settings =
    target.helpersOpen && document
      ? withMachineHelpers(carried, {
          document,
          hostPath: place.hostPath,
          projectKey: place.projectKey,
          harness,
          models,
          model,
          accountId: account === null ? DEFAULT_PROVIDER_ACCOUNT_ID : account,
        })
      : carried;
  const helpersKnown = !target.helpersOpen || defaults.kind === "none" || !!document;
  const configuration: Configuration = {
    harness,
    model: model?.id ?? target.model,
    settings: sameModelSettings(settings, target.settings) ? target.settings : settings,
    mode: target.mode,
    ...(account === undefined ? {} : { providerAccountId: account }),
  };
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
  if (known && helpersKnown) return { configuration, kind: "ready" };
  return { configuration, kind: defaults.kind === "failed" ? "failed" : "reading" };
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
      () => {
        if (current === attempt) set({ defaults: { kind: "failed" } });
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
