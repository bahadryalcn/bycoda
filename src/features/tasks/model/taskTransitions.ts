import { t } from "../../../shared/i18n";
import type { Automation } from "../../automations/model/automations";
import { taskNeedsInput } from "../../../shared/model/host-contracts/task-stop";
import { taskStopText } from "../../../shared/model/taskStopSummary";
import type { EpicStatus } from "./hostEpics";
import type { TaskStatus } from "./hostTasks";
import type { BoardEpic } from "./epicClient";
import type { BoardTask } from "./taskClient";

/** What the background notifier remembers of one task between polls. */
export type TaskSnapshotEntry = {
  title: string;
  machineName: string;
  status: TaskStatus;
  needsInput: boolean;
  error?: string;
  /** The host merged the task on its own. */
  autoMerged?: boolean;
};

/** What it remembers of one background automation between polls. */
export type AutomationSnapshotEntry = {
  name: string;
  lastRunStatus?: string;
  lastRunError?: string;
  /** Run time of the last finished run, so a second failure in a row counts. */
  lastRunAt?: number;
  needsInput: boolean;
};

/** What it remembers of one epic between polls. */
export type EpicSnapshotEntry = {
  title: string;
  status: EpicStatus;
  /** Why the epic is blocked. */
  error?: string;
};

/** Background work as one poll saw it, keyed by machine and ID. */
export type BackgroundSnapshot = {
  tasks: Map<string, TaskSnapshotEntry>;
  automations: Map<string, AutomationSnapshotEntry>;
  epics: Map<string, EpicSnapshotEntry>;
};

export type BackgroundTransition = {
  /** The view a click on the notification opens. */
  target: "tasks" | "automations";
  /** Which notification setting gates it. */
  kind: "finished" | "failed" | "input";
  /** The notification's text, e.g. "Ready for review: Fix login on laptop". */
  message: string;
};

export function emptyBackgroundSnapshot(): BackgroundSnapshot {
  return { tasks: new Map(), automations: new Map(), epics: new Map() };
}

export function backgroundKey(machineId: string, id: string): string {
  return `${machineId}\n${id}`;
}

/** One poll's board tasks, host automations and epics, as the notifier keeps
 * them. An automation that is not run by a host is left out. */
export function backgroundSnapshot(
  tasks: readonly BoardTask[],
  automations: readonly Automation[],
  epics: readonly BoardEpic[] = [],
): BackgroundSnapshot {
  const snapshot = emptyBackgroundSnapshot();
  for (const task of tasks)
    snapshot.tasks.set(backgroundKey(task.machineId, task.id), {
      title: task.title,
      machineName: task.machineName,
      status: task.status,
      needsInput: taskNeedsInput(task),
      ...(taskStopText(task) ? { error: taskStopText(task) } : {}),
      ...(task.autoMerged ? { autoMerged: true } : {}),
    });
  for (const automation of automations) {
    if (!automation.host) continue;
    snapshot.automations.set(backgroundKey(automation.host.machineId, automation.id), {
      name: automation.name,
      lastRunStatus: automation.lastRunStatus,
      lastRunError: automation.lastRunError,
      lastRunAt: automation.lastRunAt,
      needsInput: Boolean(automation.host.needsInput),
    });
  }
  for (const epic of epics) {
    const error = epic.planError ?? epic.error;
    snapshot.epics.set(backgroundKey(epic.machineId, epic.id), {
      title: epic.title,
      status: epic.status,
      ...(error ? { error } : {}),
    });
  }
  return snapshot;
}

/** `next`, keeping what `previous` had of anything missing from it: a machine
 * that did not answer this time keeps its last known state, so a change made
 * while it was out of reach is still noticed once it answers again. */
export function carryForward(
  previous: BackgroundSnapshot,
  next: BackgroundSnapshot,
): BackgroundSnapshot {
  const tasks = new Map(previous.tasks);
  for (const [key, entry] of next.tasks) tasks.set(key, entry);
  const automations = new Map(previous.automations);
  for (const [key, entry] of next.automations) automations.set(key, entry);
  const epics = new Map(previous.epics);
  for (const [key, entry] of next.epics) epics.set(key, entry);
  return { tasks, automations, epics };
}

/** The changes since `previous` that the owner should hear about. Something
 * not seen before only counts once it changes: a task that shows up already
 * in review was most likely there before this app started watching. */
export function backgroundTransitions(
  previous: BackgroundSnapshot,
  next: BackgroundSnapshot,
): BackgroundTransition[] {
  const transitions: BackgroundTransition[] = [];
  for (const [key, task] of next.tasks) {
    const before = previous.tasks.get(key);
    // Nothing runs for a to-do item, so moving one there is never news.
    if (!before || task.status === "todo") continue;
    if (task.status === "review" && before.status !== "review")
      transitions.push({
        target: "tasks",
        kind: "finished",
        message: t("Ready for review: {p0} on {p1}", { p0: task.title, p1: task.machineName }),
      });
    else if (task.status === "done" && task.autoMerged && before.status !== "done")
      transitions.push({
        target: "tasks",
        kind: "finished",
        message: t("Merged automatically: {p0} on {p1}", {
          p0: task.title,
          p1: task.machineName,
        }),
      });
    else if (task.status === "blocked" && before.status !== "blocked")
      transitions.push({
        target: "tasks",
        kind: "failed",
        message: task.error
          ? t("Blocked: {p0} — {p1}", { p0: task.title, p1: task.error })
          : t("Blocked: {p0}", { p0: task.title }),
      });
    if (task.needsInput && !before.needsInput)
      transitions.push({
        target: "tasks",
        kind: "input",
        message: t("Waiting for you: {p0}", { p0: task.title }),
      });
  }
  for (const [key, automation] of next.automations) {
    const before = previous.automations.get(key);
    if (!before) continue;
    if (
      automation.lastRunStatus === "failed" &&
      (before.lastRunStatus !== "failed" || automation.lastRunAt !== before.lastRunAt)
    )
      transitions.push({
        target: "automations",
        kind: "failed",
        message: automation.lastRunError
          ? t("Automation failed: {p0} — {p1}", {
              p0: automation.name,
              p1: automation.lastRunError,
            })
          : t("Automation failed: {p0}", { p0: automation.name }),
      });
    if (automation.needsInput && !before.needsInput)
      transitions.push({
        target: "automations",
        kind: "input",
        message: t("Waiting for you: {p0}", { p0: automation.name }),
      });
  }
  for (const [key, epic] of next.epics) {
    const before = previous.epics.get(key);
    if (!before || before.status === epic.status) continue;
    if (epic.status === "awaiting-approval")
      transitions.push({
        target: "tasks",
        kind: "input",
        message: t("Plan ready: {p0}", { p0: epic.title }),
      });
    else if (epic.status === "blocked")
      transitions.push({
        target: "tasks",
        kind: "failed",
        message: epic.error
          ? t("Epic blocked: {p0} — {p1}", { p0: epic.title, p1: epic.error })
          : t("Epic blocked: {p0}", { p0: epic.title }),
      });
    else if (epic.status === "done")
      transitions.push({
        target: "tasks",
        kind: "finished",
        message: t("Epic done: {p0}", { p0: epic.title }),
      });
  }
  return transitions;
}
