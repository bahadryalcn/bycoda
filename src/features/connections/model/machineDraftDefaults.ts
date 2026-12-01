import { carryCrossDelegation } from "../../../shared/model/host-contracts/delegation";
import {
  MachineProviderDefaultsSchema,
  ProjectProviderSettingsSchema,
  ProviderDefaultsGetResultSchema,
  type MachineProviderDefaults,
} from "../../../shared/model/host-contracts/provider-defaults";
import {
  machinePathKey,
  machineProjectAccount,
  machineProjectSettings,
  machineProviderExtras,
  machineProviderSessionDefaults,
  resolveMachineSessionChoice,
} from "../../../shared/model/machineProviderDefaults";
import type { AgentModel } from "../../sessions/public/models";
import type { HarnessId, RuntimeMode } from "../../sessions";
import { applySessionDefaults } from "../../sessions/public/providerSessionDefaults";
import { loadOwnProjectProviderSettings } from "../../sessions/public/projectProviders";
import { HELPER_SETTINGS } from "./draftTarget";
import type { RemoteProvider } from "./protocol";
import { remoteRequest } from "./connections";
import { carryModelSettings, findRemoteModel } from "./remoteModels";
import type { Configuration } from "./remoteSessionTypes";

/**
 * The provider defaults a new conversation on another machine starts with come from that
 * machine's Host (`providerDefaults.get`), so a draft aimed at the Mac picks what the Mac would,
 * not this desktop's settings. Without the capability, the chat keeps its tab's model. A read
 * that fails sends nothing.
 */

// A few drafts in a row share one read; a change on the machine shows within this window.
const FRESH_MS = 30_000;
const cache = new Map<string, { at: number; read: Promise<MachineProviderDefaults> }>();

/** Reads a machine's defaults; rejects when it cannot answer, so nobody takes that for none. */
export function readMachineProviderDefaults(
  machineId: string,
  environmentId: string,
): Promise<MachineProviderDefaults> {
  const cached = cache.get(environmentId);
  if (cached && performance.now() - cached.at < FRESH_MS) return cached.read;
  const read = remoteRequest(
    machineId,
    "providerDefaults.get",
    {},
    false,
    false,
    environmentId,
  ).then((result) => ProviderDefaultsGetResultSchema.parse(result).state.document);
  const entry = { at: performance.now(), read };
  cache.set(environmentId, entry);
  read.catch((error: unknown) => {
    if (cache.get(environmentId) === entry) cache.delete(environmentId);
    console.warn("Reading the machine's provider defaults failed", error);
  });
  return read;
}

/** Drops a machine's cached defaults after this device changed them. */
export function forgetMachineProviderDefaults(environmentId: string): void {
  cache.delete(environmentId);
}

export type MachineDraftConfiguration = {
  harness: RemoteProvider;
  model: string;
  settings: Record<string, string>;
  mode?: RuntimeMode;
  providerAccountId?: string;
};

/** The settings picked while the new provider's defaults were still unknown. */
export type ProviderSwitchDefaults = { settings?: string[]; mode?: true };

export function withPendingProviderDefaults(
  current: Configuration,
  next: Configuration,
  pending: ProviderSwitchDefaults | undefined,
  repicked?: string,
): ProviderSwitchDefaults | undefined {
  if (next.harness !== current.harness) return {};
  if (!pending) return undefined;
  const settings = new Set(pending.settings);
  if (current.model === next.model) {
    for (const key of [...Object.keys(current.settings), ...Object.keys(next.settings)]) {
      if (current.settings[key] !== next.settings[key]) settings.add(key);
    }
    if (repicked && repicked !== "runtimeMode") settings.add(repicked);
  }
  return {
    ...(settings.size ? { settings: [...settings] } : {}),
    ...(pending.mode || current.mode !== next.mode || repicked === "runtimeMode"
      ? { mode: true }
      : {}),
  };
}

/** A switched run starts from the target model's settings. Helper choices have their own rules. */
export function withMachineRunDefaults(
  current: Configuration,
  pending: ProviderSwitchDefaults,
  input: {
    document: MachineProviderDefaults;
    hostPath: string | undefined;
    projectKey?: string;
    models: readonly AgentModel[];
    model: AgentModel;
    accountId: string;
  },
): Configuration {
  const { effort, runtimeMode, extras } = machineProviderSessionDefaults({
    ...input,
    document: withEarlierProject(input),
    harness: current.harness,
  });
  const settings = applySessionDefaults(
    input.model,
    carryModelSettings(input.model.settings ?? [], {}),
    {
      effort,
      extras: Object.fromEntries(
        Object.entries(extras ?? {}).filter(([id]) => !HELPER_SETTINGS.includes(id)),
      ),
    },
  );
  for (const key of [...HELPER_SETTINGS, ...(pending.settings ?? [])]) {
    const value = current.settings[key];
    if (value === undefined) delete settings[key];
    else settings[key] = value;
  }
  return {
    ...current,
    settings,
    mode: pending.mode ? current.mode : (runtimeMode ?? current.mode),
  };
}

/**
 * The draft a machine's defaults give a folder on it. A project setting this desktop saved for
 * the folder before the machine kept its own (a `remote://` entry) still applies until the
 * machine has one.
 */
export function machineDraftConfiguration(input: {
  document: MachineProviderDefaults;
  /** The folder on the machine; `~` or undefined without a project. */
  hostPath: string | undefined;
  /** This desktop's key for the folder (`remote://…`), for the earlier project setting. */
  projectKey?: string;
  providers: readonly RemoteProvider[];
  models: (harness: RemoteProvider) => readonly AgentModel[];
  accounts?: ListedAccounts;
  sticky: { harness: HarnessId; model: string } | null;
}): MachineDraftConfiguration | undefined {
  const choice = resolveMachineSessionChoice({
    document: withEarlierProject(input),
    hostPath: input.hostPath,
    available: input.providers,
    models: (harness) => input.models(harness as RemoteProvider),
    sticky: input.sticky,
    find: (models, id) => findRemoteModel(models as AgentModel[], id),
  });
  if (!choice) return undefined;
  const harness = choice.harness as RemoteProvider;
  const catalog = input.models(harness);
  const model = (choice.model ? findRemoteModel(catalog, choice.model) : undefined) ?? catalog[0];
  if (!model) return undefined;
  const accountId = listedAccount(choice.accountId, harness, input.accounts);
  return {
    harness,
    model: model.id,
    settings: applySessionDefaults(
      model,
      carryModelSettings(model.settings ?? [], {}),
      choice.defaults,
    ),
    ...(choice.defaults.runtimeMode ? { mode: choice.defaults.runtimeMode } : {}),
    ...(accountId ? { providerAccountId: accountId } : {}),
  };
}

/**
 * The account a new conversation in this folder starts `harness` on: the same rule as
 * `machineDraftConfiguration`, for a provider that is already settled, even one the project hides.
 */
export function machineDraftAccount(input: {
  document: MachineProviderDefaults;
  hostPath: string | undefined;
  projectKey?: string;
  harness: RemoteProvider;
  accounts?: ListedAccounts;
}): string | undefined {
  const project = machineProjectSettings(withEarlierProject(input), input.hostPath);
  return listedAccount(
    machineProjectAccount(project, input.harness),
    input.harness,
    input.accounts,
  );
}

/**
 * `settings` with the advisor and helpers that a new conversation in this folder starts `harness`
 * with. Without a `model` to check them against, Claude's own helper settings stay as they are.
 */
export function withMachineHelpers(
  settings: Record<string, string>,
  input: {
    document: MachineProviderDefaults;
    hostPath: string | undefined;
    projectKey?: string;
    harness: RemoteProvider;
    models: readonly AgentModel[];
    model?: AgentModel;
    /** Unset when the project sets none, as for a new conversation. */
    accountId?: string;
  },
): Record<string, string> {
  const extras = Object.fromEntries(
    Object.entries(machineProviderExtras({ ...input, document: withEarlierProject(input) })).filter(
      ([id]) => HELPER_SETTINGS.includes(id),
    ),
  );
  return input.model
    ? applySessionDefaults(input.model, settings, { extras })
    : carryCrossDelegation(extras, { ...settings });
}

type ListedAccounts = Partial<Record<RemoteProvider, readonly { id: string }[]>>;

/** An account the machine does not list is left out, so its Host uses the default one. */
function listedAccount(
  accountId: string | undefined,
  harness: RemoteProvider,
  accounts: ListedAccounts | undefined,
): string | undefined {
  const listed = accounts?.[harness];
  return accountId && (!listed || listed.some((account) => account.id === accountId))
    ? accountId
    : undefined;
}

function withEarlierProject(input: {
  document: MachineProviderDefaults;
  hostPath: string | undefined;
  projectKey?: string;
}): MachineProviderDefaults {
  const { document } = input;
  const folder =
    input.hostPath && input.hostPath !== "~" ? machinePathKey(input.hostPath) : undefined;
  if (!folder || !input.projectKey || document.projects[folder]) return document;
  const earlier = ProjectProviderSettingsSchema.safeParse(
    loadOwnProjectProviderSettings(input.projectKey),
  );
  return earlier.success && Object.keys(earlier.data).length
    ? MachineProviderDefaultsSchema.parse({
        ...document,
        projects: { ...document.projects, [folder]: earlier.data },
      })
    : document;
}
