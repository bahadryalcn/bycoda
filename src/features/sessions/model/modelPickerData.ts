import {
  isEffortSettingId,
  type AgentModel,
  type ModelSetting,
  type ModelPickerTab,
} from "./models";
import { HARNESS_TITLE, type HarnessId } from "./session";
import { offeredDelegationSetting } from "./claudeAdvisor";
import { isSpeedSetting } from "./runSettingChoices";
import {
  crossDelegationSettings,
  imageModelsSetting,
  crossDelegationSummary,
  isDelegationSetting,
  type DelegationInput,
} from "./crossDelegation";
type ModelGroup = {
  id: string;
  name?: string;
  models: Array<{ item: AgentModel; index: number }>;
};

/** Stable top-to-bottom order: delegation, Context, Fast, Reasoning, then Model.
 * Model and Reasoning stay closest to the upward-opening composer trigger.
 */
const SETTING_ORDER = [
  "subagentPolicy",
  "subagentModel",
  "advisor",
  "crossSubagentMaxEffort",
  "crossSubagents",
  "crossAdvisor",
  "imageModels",
  "autoCompactWindow",
  "autoCompact",
  "context",
  "fast",
  "serviceTier",
  "agent",
  "thinking",
  "variant",
  "reasoningEffort",
  "reasoning",
  "effort",
];

/** Why a row is locked: the English message the caller translates; absent when none is known. */
export type SettingLock = { reason?: string };

/**
 * The lock on a row, or undefined while it is editable. Frozen extras lock every row with the
 * caller's reason; otherwise a row locks when its parent setting is off.
 */
export function settingLock(
  setting: ModelSetting,
  current: AgentModel,
  values: Record<string, string>,
  extrasDisabled: boolean,
  extrasReason?: string,
): SettingLock | undefined {
  const effectiveValue = (id: string) => {
    const dependent = current.settings?.find((item) => item.id === id);
    return dependent ? settingValue(dependent, values) : undefined;
  };
  if (extrasDisabled) return { reason: extrasReason };
  if (setting.id === "autoCompactWindow" && effectiveValue("autoCompact") === "off")
    return { reason: "Turn on auto-compact to change its window." };
  return undefined;
}

/** Menu/Extras grouping: delegation first, then Context and model options. */
export type SettingGroupId = "model" | "context" | "delegation";
const CONTEXT_SETTINGS = new Set(["context", "autoCompact", "autoCompactWindow"]);
const DELEGATION_SETTINGS = new Set([
  "advisor",
  "subagentModel",
  "subagentPolicy",
  "crossSubagentMaxEffort",
  "crossSubagents",
  "crossAdvisor",
  "imageModels",
]);

/** English titles of the secondary groups; callers translate them. */
export const SETTING_GROUP_TITLE: Record<SettingGroupId, string> = {
  model: "Model",
  context: "Context",
  delegation: "Agents and images",
};

export function settingGroupId(setting: ModelSetting): SettingGroupId {
  if (CONTEXT_SETTINGS.has(setting.id)) return "context";
  if (DELEGATION_SETTINGS.has(setting.id)) return "delegation";
  return "model";
}

/** Settings split into the ordered groups, empty groups dropped. */
export function groupSettings(
  settings: readonly ModelSetting[],
): Array<{ id: SettingGroupId; settings: ModelSetting[] }> {
  return (["delegation", "context", "model"] as const)
    .map((id) => ({ id, settings: settings.filter((setting) => settingGroupId(setting) === id) }))
    .filter((group) => group.settings.length > 0);
}

/** The select or toggle that carries the Fast state, when the model offers a real on/off pair. */
export function fastSetting(model: AgentModel): ModelSetting | undefined {
  return model.settings?.find(
    (setting) =>
      setting.id === "fast" ||
      setting.id === "serviceTier" ||
      /^fast( mode)?$/i.test(setting.label),
  );
}

/** Values that switch Fast on and off; absent when the setting is not a plain Fast pair. */
export function fastToggleValues(
  setting: ModelSetting | undefined,
): { on: string; off: string } | undefined {
  if (!setting || setting.options.length !== 2) return undefined;
  const on = setting.options.find(
    (option) => /^(true|fast|priority)$/i.test(option.value) || /^(on|fast)$/i.test(option.label),
  )?.value;
  const off = setting.options.find(
    (option) =>
      /^(false|default|standard|normal)$/i.test(option.value) ||
      /^(off|standard|normal)$/i.test(option.label),
  )?.value;
  return on != null && off != null ? { on, off } : undefined;
}

/** Toolbar pill order: reasoning level first, then the remaining controls. */
const PILL_ORDER = [
  "effort",
  "reasoning",
  "reasoningEffort",
  "variant",
  "fast",
  "thinking",
  "serviceTier",
  "context",
  "advisor",
];

const REASONING_IDS = new Set(["effort", "reasoning", "reasoningEffort"]);

export function isEffortSetting(setting: ModelSetting): boolean {
  return isEffortSettingId(setting.id);
}

export function effortTileTone(
  harness: HarnessId,
  setting: ModelSetting,
  value: string,
): "ultra" | "max" | undefined {
  if (harness !== "codex" || !isEffortSetting(setting)) return undefined;
  const normalized = value.toLowerCase();
  return normalized === "ultra" ? "ultra" : normalized === "max" ? "max" : undefined;
}

export function effortSetting(model: AgentModel): ModelSetting | undefined {
  return model.settings?.find((setting) => setting.kind === "select" && isEffortSetting(setting));
}

export function pickerSettings(model: AgentModel): ModelSetting[] {
  return [...menuVisibleSettings(model)].sort((a, b) => {
    const ai = SETTING_ORDER.indexOf(a.id);
    const bi = SETTING_ORDER.indexOf(b.id);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });
}

/** Settings without the OpenCode agent row, which never shows in the menu. */
export function menuVisibleSettings(model: AgentModel): ModelSetting[] {
  return (model.settings ?? []).filter(
    (setting) => !(model.harness === "opencode" && setting.id === "agent"),
  );
}

/** Standalone toolbar pills, reasoning level first. */
export function pillSettings(model: AgentModel): ModelSetting[] {
  return [...menuVisibleSettings(model)]
    .filter((setting) => !["advisor", "subagentModel"].includes(setting.id))
    .sort((a, b) => {
      const ai = PILL_ORDER.indexOf(a.id);
      const bi = PILL_ORDER.indexOf(b.id);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });
}

/** One display name per setting meaning, whatever label the provider catalog uses. */
export function settingLabel(setting: ModelSetting): string {
  if (REASONING_IDS.has(setting.id)) return "Reasoning";
  return isSpeedSetting(setting) ? "Speed" : setting.label;
}

export function settingValue(setting: ModelSetting, values: Record<string, string>): string {
  return values[setting.id] ?? setting.value;
}

/**
 * Claude Code's own subagent and advisor rows that the any-provider rows replace. The Subagents
 * choice decides the subagent model policy on every turn (`providerTurnInput`), so a separate
 * policy row would only show a value that never applies.
 */
const REPLACED_BY_DELEGATION = ["advisor", "subagentModel", "subagentPolicy"];

/** Every menu and Extras row: catalog settings, then the any-provider delegation rows. */
export function menuSettings(input: DelegationInput): ModelSetting[] {
  const offered = input.source.modelsFor(input.current.harness);
  return groupSettings([
    ...pickerSettings(input.current)
      .filter((setting) => !REPLACED_BY_DELEGATION.includes(setting.id))
      .map((setting) =>
        offeredDelegationSetting(
          setting,
          offered,
          settingValue(setting, input.values),
          input.current,
        ),
      ),
    ...crossDelegationSettings(input),
    imageModelsSetting(input),
  ]).flatMap((group) => group.settings);
}

export function settingValueLabel(setting: ModelSetting, values: Record<string, string>): string {
  if (isDelegationSetting(setting)) return crossDelegationSummary(setting, values);
  const value = settingValue(setting, values);
  return setting.options.find((option) => option.value === value)?.label ?? value;
}

export function recentMenuModels(
  current: AgentModel,
  source: { find(id: string): AgentModel | undefined },
  choices: readonly { model: string; harness: HarnessId }[],
): AgentModel[] {
  const models = choices.flatMap((choice) => {
    const item = source.find(choice.model);
    return item?.harness === choice.harness ? [item] : [];
  });
  if (!models.some((item) => item.id === current.id)) models.push(current);
  return models.slice(0, 6);
}

/**
 * Headed groups of the model list. A search lists every provider, so each match sits under its
 * provider; the first tab separates favorites from recently used models; OpenCode lists its
 * upstream providers. Other tabs need no heading.
 */
export function modelGroups(
  tab: ModelPickerTab,
  models: AgentModel[],
  {
    searching = false,
    favorites = [],
  }: { searching?: boolean; favorites?: readonly string[] } = {},
): ModelGroup[] {
  const groupOf = (item: AgentModel): Omit<ModelGroup, "models"> => {
    if (item.harness === "opencode" && (searching || tab === "opencode")) {
      const upstream = item.provider ?? { id: "opencode", name: "OpenCode" };
      const title = HARNESS_TITLE.opencode;
      return {
        id: `opencode:${upstream.id}`,
        name: searching && upstream.name !== title ? `${title} · ${upstream.name}` : upstream.name,
      };
    }
    if (searching) return { id: item.harness, name: HARNESS_TITLE[item.harness] };
    if (tab === "favorites")
      return favorites.includes(item.id)
        ? { id: "favorites", name: "Favorites" }
        : { id: "recent", name: "Recently used" };
    return { id: "models" };
  };
  const groups = new Map<string, ModelGroup>();
  models.forEach((item, index) => {
    const { id, name } = groupOf(item);
    let group = groups.get(id);
    if (!group) {
      group = { id, name, models: [] };
      groups.set(id, group);
    }
    group.models.push({ item, index });
  });
  return [...groups.values()];
}
