import { isEffortSettingId, type ModelSetting } from "./models";
import { settingGroupId } from "./modelPickerData";
import {
  advisorFollowsChat,
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENTS_KEY,
  decodeAdvisor,
  decodeSubagents,
} from "../../../shared/model/host-contracts/delegation";
import type { HarnessId } from "./session";
import { IMAGE_MODELS_KEY } from "../../../shared/model/host-contracts/image-models";
import {
  accountUsageSummary as providerAccountUsageSummary,
  type ProviderRateLimits,
} from "../../providers/public/accountUsage";

/**
 * How the account control looks for a given number of accounts: nothing to pick with one,
 * a collapsible list up to five and a searchable one beyond that.
 */
export type AccountSwitcherKind = "none" | "label" | "menu" | "search";

export const ACCOUNT_MENU_SEARCH_FROM = 6;

export function accountSwitcherKind(count: number): AccountSwitcherKind {
  if (count <= 0) return "none";
  if (count === 1) return "label";
  return count < ACCOUNT_MENU_SEARCH_FROM ? "menu" : "search";
}

/**
 * The inline control a setting gets in the panel, so no setting needs a flyout that could
 * cover the panel: short choices become a segmented switch, up to nine a button grid.
 */
export type SettingControlKind =
  | "toggle"
  | "effort"
  | "slider"
  | "choices"
  | "segmented"
  | "grid"
  | "list";

const SEGMENTED_MAX = 3;
const GRID_MAX = 9;
/** Characters a segmented switch fits across the settings column. */
const SEGMENTED_TEXT = 22;
/** Longest label that still fits a three-column grid cell. */
const GRID_THREE_TEXT = 7;

/** `labels` are the displayed (translated) option labels, which decide what fits. */
export function settingControlKind(
  setting: ModelSetting,
  labels: readonly string[] = setting.options.map((option) => option.label),
): SettingControlKind {
  if (
    setting.id === "autoCompactWindow" &&
    setting.options.some((option) => Number(option.value) > 0)
  )
    return "slider";
  if (setting.id === "crossSubagentMaxEffort") return "effort";
  if (setting.kind === "toggle") return "toggle";
  if (settingGroupId(setting) === "delegation") return "choices";
  if (isEffortSettingId(setting.id)) return "effort";
  const text = labels.reduce((sum, label) => sum + label.length, 0);
  if (setting.options.length <= SEGMENTED_MAX && text <= SEGMENTED_TEXT) return "segmented";
  return setting.options.length <= GRID_MAX ? "grid" : "list";
}

/** Known reasoning levels, lowest first; `ultra…` levels rank above Max. */
const EFFORT_RANK: Record<string, number> = {
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  "extra-high": 5,
  max: 6,
};

function effortRank(value: string): number | undefined {
  return /^ultra/i.test(value) ? 7 : EFFORT_RANK[value.toLowerCase()];
}

/**
 * Reasoning options lowest first, as the rising bars read. Some catalogs (Grok) list the
 * levels highest first; those are reversed. Unknown levels keep their catalog order.
 */
export function ascendingEffortOptions<T extends { value: string }>(options: readonly T[]): T[] {
  const ranks = options.map((option) => effortRank(option.value)).filter((rank) => rank != null);
  return ranks.length >= 2 && ranks[0] > ranks[ranks.length - 1]
    ? [...options].reverse()
    : [...options];
}

/**
 * Grid columns, sized to their content, so the options fill whole rows: up to three options share
 * one row, four share it when their text fits and pair up otherwise. Longer grids use three
 * columns and tolerate one long label (the default) beside short ones such as 200K.
 */
export function settingGridColumns(labels: readonly string[]): 2 | 3 | 4 {
  const count = labels.length;
  if (count <= 2) return 2;
  if (count === 3) return 3;
  if (count === 4)
    return labels.reduce((sum, label) => sum + label.length, 0) <= SEGMENTED_TEXT ? 4 : 2;
  return labels.filter((label) => label.length > GRID_THREE_TEXT).length <= 1 ? 3 : 2;
}

/** Advisor leads; image models, subagents and their effort ceiling follow. */
const AGENTS_TAIL: readonly string[] = [
  IMAGE_MODELS_KEY,
  "subagentPolicy",
  CROSS_SUBAGENTS_KEY,
  "crossSubagentMaxEffort",
];

/**
 * The panel's Settings tab holds model and context rows; Agents holds delegation rows. The menu
 * order ends with Reasoning beside the upward-opening trigger; the panel reads top-down, so
 * Reasoning leads and context settings follow. On Agents the single choices (Advisor) lead,
 * the subagent policy sits right above the subagents it governs, and their effort ceiling
 * follows the list. All Agents rows share the column's scroll area.
 */
export function splitPanelSettings(settings: readonly ModelSetting[]): {
  model: ModelSetting[];
  agents: ModelSetting[];
} {
  const delegation = settings.filter((setting) => settingGroupId(setting) === "delegation");
  return {
    model: settings.filter((setting) => settingGroupId(setting) !== "delegation").reverse(),
    agents: [
      ...delegation.filter((setting) => !AGENTS_TAIL.includes(setting.id)),
      ...AGENTS_TAIL.flatMap((id) => delegation.filter((setting) => setting.id === id)),
    ],
  };
}

export type AccountUsageSummary = ReturnType<typeof providerAccountUsageSummary> & {
  /** A live window has no headroom, before rounding for display. */
  exhausted: boolean;
};

/** Keep observed usage for display, and keep exhausted choices blocked across in-flight refreshes until reset. */
export function accountUsageSummary(
  limits: ProviderRateLimits | undefined,
  now: number,
): AccountUsageSummary {
  const summary = providerAccountUsageSummary(limits, now);
  if ((limits?.status !== "ok" && limits?.status !== "fetching") || summary.usedPercent !== 100) {
    return { ...summary, exhausted: false };
  }

  let latestReset: number | undefined;
  for (const window of [limits.session, limits.weekly, limits.monthly]) {
    if (!window || !(window.usedPercent >= 100)) continue;
    if (window.resetsAt == null) return { ...summary, resetsAt: null, exhausted: true };
    if (window.resetsAt > now) latestReset = Math.max(latestReset ?? now, window.resetsAt);
  }
  return latestReset === undefined
    ? { ...summary, exhausted: false }
    : { ...summary, resetsAt: latestReset, exhausted: true };
}

export type SelectionLimitIssues = {
  mainReason?: string;
  advisorReason?: string;
  limitedSubagentCount: number;
  /** Main model or advisor is on an exhausted account and must change before sending. */
  blocking: boolean;
};

/** Summarize which parts of the current model + Agents selection are on exhausted accounts. */
export function selectionLimitIssues({
  harness,
  accountId,
  values,
  limitReason,
}: {
  harness: HarnessId;
  accountId?: string;
  values: Record<string, string>;
  limitReason: (harness: HarnessId, accountId?: string) => string | undefined;
}): SelectionLimitIssues {
  const mainReason = limitReason(harness, accountId);
  const advisor = decodeAdvisor(values[CROSS_ADVISOR_KEY]);
  let advisorReason: string | undefined;
  if (advisor) {
    const advisorAccount = advisorFollowsChat(harness, advisor)
      ? accountId
      : advisor.providerAccountId;
    advisorReason = limitReason(advisor.harness, advisorAccount);
  } else if (
    harness === "claude" &&
    values[CROSS_ADVISOR_KEY] === undefined &&
    values.advisor &&
    values.advisor !== "off" &&
    values.advisor !== "default"
  ) {
    advisorReason = limitReason("claude", accountId);
  }
  const limitedSubagentCount = decodeSubagents(values[CROSS_SUBAGENTS_KEY]).filter((ref) =>
    Boolean(limitReason(ref.harness, ref.providerAccountId)),
  ).length;
  return {
    mainReason,
    advisorReason,
    limitedSubagentCount,
    blocking: Boolean(mainReason || advisorReason),
  };
}
