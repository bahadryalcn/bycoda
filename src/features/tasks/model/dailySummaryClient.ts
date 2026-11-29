import { failedMachineNames, staleMachineNames } from "../../automations/model/machineResults";
import { isProjectLocked } from "../../group-lock/model/groupLock";
import { listBoardEpicResults, epicMachines } from "./epicClient";
import { buildDailySummary, type DailySummary, type SummaryUsage } from "./dailySummary";
import { listMachineLimits, settingsMachines } from "./settingsClient";
import { listBoardTaskResults, probeTaskMachines } from "./taskClient";

const KEY = "bycoda.tasks.dailySummary.v1";
export const DAILY_SUMMARY_STORED_EVENT = "bycoda:daily-summary-stored";
/** Raised when a notification click asks the open Tasks view to show it. */
export const DAILY_SUMMARY_OPEN_EVENT = "bycoda:daily-summary-open";

let openRequested = false;

/** Asks the Tasks view to open its summary panel, now or once it mounts. */
export function requestSummaryPanel() {
  openRequested = true;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(DAILY_SUMMARY_OPEN_EVENT));
}

/** True once per request. */
export function takeSummaryPanelRequest(): boolean {
  const requested = openRequested;
  openRequested = false;
  return requested;
}

/** One pass over every machine: tasks, epics and today's agent time. A
 * machine that cannot be reached is listed in the summary, never fatal. */
export async function gatherDailySummary(since: number, now = Date.now()): Promise<DailySummary> {
  const [reach, epicHosts, limitHosts] = await Promise.all([
    probeTaskMachines(),
    epicMachines(),
    settingsMachines(),
  ]);
  const down = reach.unreachableMachines;
  const [taskResults, epicResults, limits] = await Promise.all([
    listBoardTaskResults(reach.capable, down),
    listBoardEpicResults(epicHosts, down),
    listMachineLimits(
      limitHosts.filter((machine) => !down.some((entry) => entry.id === machine.id)),
    ),
  ]);
  const results = [...taskResults, ...epicResults];
  // A stale list is the last answer of a machine that has gone quiet.
  const unreachable = [
    ...new Set([
      ...reach.unreachable,
      ...failedMachineNames(results),
      ...staleMachineNames(results),
    ]),
  ];
  const usageByMachine: SummaryUsage[] = limits.map((entry) => ({
    machineName: entry.machineName,
    usedMinutes: entry.usedMinutes,
    dailyAgentMinutes: entry.dailyAgentMinutes,
  }));
  return buildDailySummary({
    since,
    now,
    tasks: taskResults
      .flatMap((result) => result.data)
      .filter((task) => !isProjectLocked(task.cwd)),
    epics: epicResults
      .flatMap((result) => result.data)
      .filter((epic) => !epic.projects.some((project) => isProjectLocked(project.cwd))),
    usageByMachine,
    unreachable,
    outdated: reach.outdated,
  });
}

export function loadStoredDailySummary(): DailySummary | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!parsed || typeof parsed !== "object") return null;
    const summary = parsed as Partial<DailySummary>;
    return typeof summary.until === "number" &&
      Array.isArray(summary.finished) &&
      Array.isArray(summary.blocked) &&
      Array.isArray(summary.waiting) &&
      Array.isArray(summary.suggestions) &&
      Array.isArray(summary.epics) &&
      Array.isArray(summary.epicsFinished) &&
      Array.isArray(summary.usage) &&
      Array.isArray(summary.unreachable) &&
      Array.isArray(summary.outdated)
      ? (summary as DailySummary)
      : null;
  } catch {
    return null;
  }
}

/** False when the cache write failed, so opening the summary may show older data. */
export function saveStoredDailySummary(summary: DailySummary): boolean {
  let stored = true;
  try {
    localStorage.setItem(KEY, JSON.stringify(summary));
  } catch {
    stored = false;
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(DAILY_SUMMARY_STORED_EVENT));
  return stored;
}
