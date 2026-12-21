import { projectKey, projectName } from "../../../shared/lib/paths";
import { isProjectLockedIn, type LockSnapshot } from "../../group-lock/public/lockState";
import { resolveTabGroupLabel } from "../../workspace/public/tabGroups";
import type { Automation } from "./automations";

export type AutomationStatusFilter = "all" | "active" | "paused" | "attention";

export type AutomationOverviewCounts = {
  all: number;
  active: number;
  paused: number;
  /** Automations whose last run failed or whose active run awaits owner input. */
  needsAttention: number;
  /** Automations whose last recorded run was skipped (distinct from failure/input). */
  skipped: number;
};

export type AutomationOverviewInput = {
  lock: LockSnapshot;
  query: string;
  projectFilter: string;
  statusFilter: string;
  groupLabels: Record<string, string>;
};

export type AutomationOverviewResult = {
  /** Unlocked automations visible under the current group-lock privacy boundary. */
  unlocked: Automation[];
  /** Unlocked automations after project and search scoping, before status filtering. */
  scoped: Automation[];
  /** KPI totals computed from `scoped` so counts remain stable as status tabs toggle. */
  counts: AutomationOverviewCounts;
  /** Final list rendered after applying `statusFilter` to `scoped`. */
  visible: Automation[];
  /** Normalized status filter value. */
  statusFilter: AutomationStatusFilter;
};

export function normalizeAutomationStatusFilter(value: string): AutomationStatusFilter {
  if (value === "active" || value === "paused" || value === "attention") return value;
  return "all";
}

/**
 * True when an automation failed its last run or has an active background run waiting on owner input.
 * Skipped runs are intentionally excluded and are never reclassified by parsing raw error strings.
 */
export function automationNeedsAttention(
  automation: Pick<Automation, "lastRunStatus" | "host">,
): boolean {
  return automation.lastRunStatus === "failed" || Boolean(automation.host?.needsInput);
}

/**
 * True when an automation's last recorded run was skipped and it is not waiting on owner input.
 */
export function automationLastRunSkipped(
  automation: Pick<Automation, "lastRunStatus" | "host">,
): boolean {
  return !automation.host?.needsInput && automation.lastRunStatus === "skipped";
}

/** Filters out automations targeting projects inside locked groups. */
export function filterUnlockedAutomations(
  automations: readonly Automation[],
  lock: LockSnapshot,
): Automation[] {
  return automations.filter((automation) => !isProjectLockedIn(lock, automation.cwd));
}

/** Applies project and free-text search scope without applying the status filter. */
export function scopeAutomations(
  automations: readonly Automation[],
  {
    query,
    projectFilter,
    groupLabels,
  }: Pick<AutomationOverviewInput, "query" | "projectFilter" | "groupLabels">,
): Automation[] {
  const needle = query.trim().toLocaleLowerCase();
  return automations.filter((automation) => {
    if (projectFilter !== "all" && projectKey(automation.cwd) !== projectFilter) return false;
    if (!needle) return true;
    const project = resolveTabGroupLabel(
      projectKey(automation.cwd),
      groupLabels,
      projectName(automation.cwd),
    );
    return `${automation.name}\n${automation.prompt}\n${project}\n${automation.cwd}`
      .toLocaleLowerCase()
      .includes(needle);
  });
}

/** Computes KPI totals over an already privacy- and scope-filtered list of automations. */
export function summarizeAutomations(automations: readonly Automation[]): AutomationOverviewCounts {
  let active = 0;
  let paused = 0;
  let needsAttention = 0;
  let skipped = 0;
  for (const automation of automations) {
    if (automation.enabled) active += 1;
    else paused += 1;
    if (automationNeedsAttention(automation)) needsAttention += 1;
    if (automationLastRunSkipped(automation)) skipped += 1;
  }
  return {
    all: automations.length,
    active,
    paused,
    needsAttention,
    skipped,
  };
}

/** Applies the active status filter to already-scoped automations. */
export function filterAutomationsByStatus(
  automations: readonly Automation[],
  statusFilter: AutomationStatusFilter,
): Automation[] {
  if (statusFilter === "all") return [...automations];
  if (statusFilter === "active") return automations.filter((automation) => automation.enabled);
  if (statusFilter === "paused") return automations.filter((automation) => !automation.enabled);
  return automations.filter((automation) => automationNeedsAttention(automation));
}

/**
 * Single source of truth for Automations Control Room overview counts and visible rows:
 * 1. Enforce group-lock privacy (`!isProjectLockedIn`).
 * 2. Apply project and search scope.
 * 3. Compute KPI counts before status filtering.
 * 4. Apply status filter for the rendered collection.
 */
export function buildAutomationOverview(
  automations: readonly Automation[],
  input: AutomationOverviewInput,
): AutomationOverviewResult {
  const statusFilter = normalizeAutomationStatusFilter(input.statusFilter);
  const unlocked = filterUnlockedAutomations(automations, input.lock);
  const scoped = scopeAutomations(unlocked, input);
  const counts = summarizeAutomations(scoped);
  const visible = filterAutomationsByStatus(scoped, statusFilter);
  return {
    unlocked,
    scoped,
    counts,
    visible,
    statusFilter,
  };
}
