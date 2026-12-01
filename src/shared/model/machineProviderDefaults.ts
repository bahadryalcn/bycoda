import { CROSS_ADVISOR_KEY, CROSS_SUBAGENTS_KEY } from "./host-contracts/delegation";
import type {
  MachineProjectProviderSettings,
  MachineProviderDefaults,
  MachineProviderSessionDefaults,
} from "./host-contracts/provider-defaults";
import type { HarnessId } from "./harnessIdentity";
import { productProviderDefaults } from "./productProviderDefaults";

/**
 * The key a machine's absolute folder has in its defaults: `pathKey` from `shared/lib/paths`
 * for an absolute path, without that module's desktop platform import so the phone can use it
 * (a test keeps the two equal).
 */
export function machinePathKey(path: string): string {
  const windows =
    /^[A-Za-z]:[\\/]/.test(path) || /^[A-Za-z]:$/.test(path) || /^(\\\\|\/\/)/.test(path);
  const slashed = windows ? path.replace(/\\/g, "/") : path;
  const trimmed = slashed.replace(/\/+$/, "") || "/";
  return windows ? trimmed.toLowerCase() : trimmed;
}

/**
 * What a new conversation on a machine starts with, from that machine's provider defaults
 * (see `host-contracts/provider-defaults.ts`). Desktop and phone resolve a draft that targets
 * another machine with this, so both pick what the machine itself would.
 *
 * Order, as in another coding tool's draft seeding: the folder's project (or group) default provider and
 * model, then this device's last choice, then the first provider the machine offers. A model
 * always comes from the machine's own catalog.
 */

export type MachineModel = {
  id: string;
  nativeId?: string;
  aliasTarget?: string;
  name?: string;
  harness: HarnessId;
};

export type MachineSessionChoice = {
  harness: HarnessId;
  model?: string;
  /** Account the project starts this provider on; unset follows the machine's default account. */
  accountId?: string;
  defaults: MachineProviderSessionDefaults;
};

const GROUP_PREFIX = "group:";

/** Select settings that control reasoning effort, across providers. */
export const EFFORT_SETTING_IDS: ReadonlySet<string> = new Set([
  "effort",
  "reasoning",
  "reasoningEffort",
  // Pi and OMP expose their reasoning level as a `thinking` select.
  "thinking",
  // OpenCode exposes reasoning levels as `variant`; treat it as effort so the
  // standalone effort control and dedup behave like Codex/Cursor/Grok.
  "variant",
]);

/**
 * The setting values a machine's defaults give a model: its effort on the model's effort
 * select, and its extras. A value the model does not offer is left out; extras the model does
 * not list (bycoda's delegation keys) pass through.
 */
export function machineChoiceSettings(
  settings: readonly { id: string; options: readonly { value: string }[] }[] | undefined,
  defaults: MachineProviderSessionDefaults,
): Record<string, string> {
  const wanted: Record<string, string> = { ...defaults.extras };
  const effort = settings?.find((setting) => EFFORT_SETTING_IDS.has(setting.id));
  if (effort && defaults.effort) wanted[effort.id] = defaults.effort;
  return Object.fromEntries(
    Object.entries(wanted).filter(([id, value]) => {
      const setting = settings?.find((entry) => entry.id === id);
      return !setting || setting.options.some((option) => option.value === value);
    }),
  );
}

/** Claude's own advisor/subagent settings drop a cross-provider choice set below them. */
export function mergeProviderExtras(
  harness: HarnessId,
  base: Record<string, string> | undefined,
  override: Record<string, string> | undefined,
): Record<string, string> {
  const next = { ...base };
  if (harness === "claude" && override?.subagentModel != null && override.crossSubagents == null)
    delete next[CROSS_SUBAGENTS_KEY];
  if (harness === "claude" && override?.advisor != null && override.crossAdvisor == null)
    delete next[CROSS_ADVISOR_KEY];
  return { ...next, ...override };
}

function layer(
  base: MachineProjectProviderSettings,
  top: MachineProjectProviderSettings,
): MachineProjectProviderSettings {
  const defaults = { ...base.defaults };
  for (const [harness, entry] of Object.entries(top.defaults ?? {})) {
    const below = defaults[harness] ?? {};
    const extras = { ...below.extras, ...entry.extras };
    defaults[harness] = { ...below, ...entry, ...(Object.keys(extras).length ? { extras } : {}) };
  }
  // The default provider, its model and account move together.
  const pick = top.defaultHarness ? top : base;
  return {
    defaultHarness: pick.defaultHarness,
    defaultModel: pick.defaultModel,
    defaultAccount: pick.defaultAccount,
    accounts: { ...base.accounts, ...top.accounts },
    models: { ...base.models, ...top.models },
    defaults,
    hidden: [...new Set([...(base.hidden ?? []), ...(top.hidden ?? [])])],
  };
}

/** A folder's settings on the machine: its groups, farthest first, then its own values. */
export function machineProjectSettings(
  document: MachineProviderDefaults,
  hostPath: string | undefined,
): MachineProjectProviderSettings {
  if (!hostPath || hostPath === "~") return {};
  const key = machinePathKey(hostPath);
  const own = document.projects[key] ?? {};
  const groups = (document.groupChains[key] ?? [])
    .map((id) => document.projects[`${GROUP_PREFIX}${id}`])
    .filter((entry): entry is MachineProjectProviderSettings => !!entry);
  return groups.length ? [...groups.reverse(), own].reduce(layer, {}) : own;
}

/** The account a project starts this provider on; undefined follows the machine's default. */
export function machineProjectAccount(
  project: MachineProjectProviderSettings,
  harness: HarnessId,
): string | undefined {
  return (
    project.accounts?.[harness] ??
    (project.defaultHarness === harness ? project.defaultAccount : undefined)
  );
}

/** The extras a new conversation on this provider starts with, from product to project. */
export function machineProviderExtras(input: {
  document: MachineProviderDefaults;
  hostPath: string | undefined;
  harness: HarnessId;
  /** The machine's model catalog for this provider. */
  models: readonly MachineModel[];
  accountId?: string;
}): Record<string, string> {
  const { document, harness, models, accountId } = input;
  const account = accountId ? document.accounts[harness]?.[accountId] : undefined;
  const project = machineProjectSettings(document, input.hostPath).defaults?.[harness];
  return [document.global[harness]?.extras, account?.extras, project?.extras].reduce<
    Record<string, string>
  >(
    (base, override) => mergeProviderExtras(harness, base, override),
    productProviderDefaults(harness, models, accountId).extras ?? {},
  );
}

function findModel(models: readonly MachineModel[], id: string) {
  return models.find((model) => model.id === id || model.nativeId === id);
}

export function resolveMachineSessionChoice(input: {
  document: MachineProviderDefaults;
  /** The machine's own folder (not a `remote://` path); `~` or undefined without a project. */
  hostPath: string | undefined;
  /** Providers the machine can start, in its preference order. */
  available: readonly HarnessId[];
  /** The machine's model catalog for a provider. */
  models: (harness: HarnessId) => readonly MachineModel[];
  /** This device's last provider and model. */
  sticky?: { harness: HarnessId; model?: string } | null;
  /** Matches a saved id to a catalog entry; defaults to the exact id or native id. */
  find?: (models: readonly MachineModel[], id: string) => MachineModel | undefined;
}): MachineSessionChoice | undefined {
  const { document } = input;
  const project = machineProjectSettings(document, input.hostPath);
  const hidden = new Set(project.hidden ?? []);
  const usable = (harness: string | undefined): harness is HarnessId =>
    !!harness && !hidden.has(harness) && input.available.includes(harness as HarnessId);
  const preferred = [project.defaultHarness, input.sticky?.harness].find(usable);
  const harness = preferred ?? input.available.find((entry) => !hidden.has(entry));
  if (!harness) return undefined;
  const catalog = input.models(harness);
  const accountId = machineProjectAccount(project, harness);
  const account = accountId ? document.accounts[harness]?.[accountId] : undefined;
  const model = [
    project.models?.[harness],
    project.defaultHarness === harness ? project.defaultModel : undefined,
    account?.model,
    document.defaultModels[harness],
    input.sticky?.harness === harness ? input.sticky.model : undefined,
  ]
    .map((id) => (id ? (input.find ?? findModel)(catalog, id) : undefined))
    .find(Boolean);
  const product = productProviderDefaults(harness, catalog, accountId);
  return {
    harness,
    model: model?.id ?? product.model,
    ...(accountId ? { accountId } : {}),
    defaults: machineProviderSessionDefaults({
      document,
      hostPath: input.hostPath,
      harness,
      models: catalog,
      accountId,
    }),
  };
}

/** The settings layers for a provider and account that have already been chosen. */
export function machineProviderSessionDefaults(
  input: Parameters<typeof machineProviderExtras>[0],
): MachineProviderSessionDefaults {
  const { document, harness, accountId, hostPath } = input;
  const global = document.global[harness];
  const account = accountId ? document.accounts[harness]?.[accountId] : undefined;
  const projectDefaults = machineProjectSettings(document, hostPath).defaults?.[harness];
  const extras = machineProviderExtras(input);
  return {
    ...(global?.effort ? { effort: global.effort } : {}),
    ...(global?.runtimeMode ? { runtimeMode: global.runtimeMode } : {}),
    ...(account?.effort ? { effort: account.effort } : {}),
    ...(account?.runtimeMode ? { runtimeMode: account.runtimeMode } : {}),
    ...(projectDefaults?.effort ? { effort: projectDefaults.effort } : {}),
    ...(projectDefaults?.runtimeMode ? { runtimeMode: projectDefaults.runtimeMode } : {}),
    ...(Object.keys(extras).length ? { extras } : {}),
  };
}
