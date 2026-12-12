import type { Attachment } from "../../sessions/public/attachments";
import { workFileRefs } from "../public/workFileRefs";
import { withWorkFiles } from "../public/workFiles";
import type { ModelRoutingItemChoice } from "../../../shared/model/host-contracts/model-routing";
import type { WorkExecutor, WorkHelpers } from "../../../shared/model/host-contracts/work-executor";
import { defaultModelSettings, resolveModel } from "../../sessions/public/models";
import { remoteRequest as sendHostRequest } from "../../connections/public/connections";
import { subscribeRemoteMachineChannel } from "../../connections/public/remoteMachineChannel";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import {
  isRemoteProvider,
  type HostProject,
  type RemoteMachine,
} from "../../connections/public/protocol";
import {
  backgroundMachineFor,
  backgroundMachines,
  hostProjectCwd,
  hostProjectFor,
  probeMachines,
  type MachineReach,
} from "../../automations/model/hostAutomationClient";
import {
  collectMachineResults,
  machineDisplayName,
  type LastGoodLists,
  type MachineResult,
} from "../../automations/model/machineResults";
import { machineProjects, machineCapabilities } from "../../automations/model/machineSnapshot";
import type { HarnessId, RuntimeMode } from "../../sessions/model/session";
import {
  defaultProviderAccountId,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { HOST_TASK_WORKSPACES, type TaskWorkspace } from "./taskWorkspace";
import { HOST_CREW_TASKS } from "../../crews/model/crew";
import { TASK_RUN_BUDGET_CAPABILITY, type TaskRunBudget } from "./taskBudget";
import { TASK_PREFLIGHT_CAPABILITY, type TaskPreflightRequirement } from "./taskPreflight";
import { projectKey } from "../../../shared/lib/paths";
import { t } from "../../../shared/i18n";
import { taskClientErrors } from "./taskClientErrors";
import { resolveTaskTitle } from "./taskTitle";
import {
  HOST_TASKS,
  HOST_TASK_ACCOUNTS,
  HOST_TASK_REVIEWER_PROFILE,
  HOST_TASKS_TODO,
  HOST_TASK_CONTINUATION,
  taskColumn,
  type HostTask,
  type HostTaskInput,
  type HostTaskWireInput,
  type TaskColumn,
  type TaskStatus,
  type WorkOrigin,
} from "./hostTasks";

/** A host task as this desktop shows it: on its machine, in its project. */
export type BoardTask = HostTask & {
  evaluationSupported?: boolean;
  /** The Host rejects a reorder when a listed task changed since this board read it. */
  reorderGuardSupported?: boolean;
  machineId: string;
  machineName: string;
  /** How this desktop addresses the task's project. */
  cwd: string;
  /** The machine did not answer; this is what it last reported. */
  stale?: boolean;
  pendingRefresh?: boolean;
  reviewRecheckSupported?: boolean;
  finishWithFindingsSupported?: boolean;
  blockedTakeoverSupported?: boolean;
  workspaceControlsSupported?: boolean;
};

/** What the task form edits. A draft with an ID edits that task. */
export type TaskDraft = {
  attachments?: Attachment[];
  budget?: TaskRunBudget;
  preflightRequirements?: TaskPreflightRequirement[];
  workflowId?: string;
  workflowVersion?: number;
  reviewerConfig?: HostTaskInput["reviewerConfig"];
  /** Who runs the task. Absent is one agent. */
  executor?: WorkExecutor;
  /** Subagents and advisor. Absent follows Settings > Models. */
  helpers?: WorkHelpers;
  /** The owner's words behind `prompt`, kept while the prompt still starts with them. */
  request?: string;
  /** The entry point that created this task. A create only. */
  origin?: WorkOrigin;
  workspaceLocked?: boolean;
  workspace?: TaskWorkspace;
  id?: string;
  /** The Host's copy of the task as this edit opened. Edits only: the Host
   * refuses the save when the task changed elsewhere meanwhile. A create never
   * has one. Retained by form spreads. */
  expectedConfiguration?: HostTask;
  /** Stable create receipt, separate from edit mode; retained by form spreads. `via` and `sent`
   * name the last `work.compose` attempt; absent `via` with `attempted` is a `tasks.save`. */
  creation?: {
    id: string;
    target?: string;
    attempted?: boolean;
    via?: "task" | "goal" | "automation";
    sent?: string;
  };
  /** Explicit host selected by the owner; edits retain their original host. */
  machineId?: string;
  /** The status of the task being edited. */
  status?: TaskStatus;
  title: string;
  prompt: string;
  cwd: string;
  harness: HarnessId;
  providerAccountId?: string;
  modelChoice?: ModelRoutingItemChoice;
  model: string;
  modelSettings: Record<string, string>;
  runtimeMode: RuntimeMode;
  maxRunMinutes?: number;
  /** Run on a new branch of its own when the project is a git repository. */
  isolate?: boolean;
  /** Empty for no check. */
  verifyCommand: string;
  review: boolean;
  /** Merge the branch once every check passes, without waiting for approval. */
  autoMerge: boolean;
  continueUntilDone: boolean;
};

/** Machines whose host keeps a task board, this computer's included. */
export function taskMachines(fresh = false): Promise<RemoteMachine[]> {
  return backgroundMachines(HOST_TASKS, fresh);
}

/** Like `taskMachines`, plus the machines whose tasks cannot be shown. */
export function probeTaskMachines(fresh = false): Promise<MachineReach> {
  return probeMachines(HOST_TASKS, fresh);
}

/** Why some machines' tasks are missing from the board, or null. */
export function missingMachinesNotice(
  reach: Pick<MachineReach, "outdated" | "unreachable">,
  /** Unreachable machines whose last-known tasks are still shown. */
  stale: readonly string[] = [],
): string | null {
  const parts: string[] = [];
  const unreachable = (names: string[], shown: boolean) => {
    if (!names.length) return;
    const p0 = names.join(", ");
    if (names.length === 1)
      parts.push(
        shown
          ? t("{p0} isn’t reachable right now, so its tasks may be out of date.", { p0 })
          : t("{p0} isn’t reachable right now, so its tasks aren’t shown.", { p0 }),
      );
    else
      parts.push(
        shown
          ? t("{p0} aren’t reachable right now, so their tasks may be out of date.", { p0 })
          : t("{p0} aren’t reachable right now, so their tasks aren’t shown.", { p0 }),
      );
  };
  unreachable(
    reach.unreachable.filter((name) => !stale.includes(name)),
    false,
  );
  unreachable(
    reach.unreachable.filter((name) => stale.includes(name)),
    true,
  );
  if (reach.outdated.length) {
    const p0 = reach.outdated.join(", ");
    parts.push(
      reach.outdated.length === 1
        ? t("Update bycoda Host on {p0} to see its tasks.", { p0 })
        : t("Update bycoda Host on {p0} to see their tasks.", { p0 }),
    );
  }
  return parts.length ? parts.join(" ") : null;
}

/** Machines whose host also keeps manual to-do items. */
export function todoMachines(fresh = false): Promise<RemoteMachine[]> {
  return backgroundMachines(HOST_TASKS_TODO, fresh);
}

/** Why a to-do item cannot be added for the project at `cwd`: its machine
 * has a task board but an older host. Undefined when it can be added, or when
 * there is no machine at all, which has its own message. */
export function todoUnsupportedMessage(
  machines: readonly RemoteMachine[],
  todoCapable: readonly RemoteMachine[],
  cwd: string,
): string | undefined {
  const machine = backgroundMachineFor(machines, cwd);
  if (!machine || todoCapable.some((entry) => entry.id === machine.id)) return undefined;
  return taskClientErrors.todoHost(isLocalSyncMachine(machine) ? t("this computer") : machine.name);
}

export function newTaskDraft(
  cwd: string,
  harness: HarnessId,
  model: string,
  routingSupported = false,
): TaskDraft {
  return {
    creation: { id: crypto.randomUUID() },
    title: "",
    prompt: "",
    cwd,
    harness,
    model,
    ...(!parseRemotePath(cwd) &&
    supportsProviderAccounts(harness) &&
    defaultProviderAccountId(harness) !== "default"
      ? { providerAccountId: defaultProviderAccountId(harness) }
      : {}),
    ...(routingSupported ? { modelChoice: { kind: "default" as const } } : {}),
    modelSettings: defaultModelSettings(resolveModel(harness, model)),
    runtimeMode: "auto",
    // 0 is the Host default, as for an epic draft.
    maxRunMinutes: 0,

    verifyCommand: "",
    review: false,
    autoMerge: false,
    continueUntilDone: true,
  };
}

/** The Host's own task, without the board's per-machine and capability fields,
 * which the Host's strict contract refuses. */
export function hostTaskSnapshot(task: BoardTask): HostTask {
  const {
    machineId: _machineId,
    machineName: _machineName,
    cwd: _cwd,
    stale: _stale,
    evaluationSupported: _evaluationSupported,
    reorderGuardSupported: _reorderGuardSupported,
    reviewRecheckSupported: _reviewRecheckSupported,
    finishWithFindingsSupported: _finishWithFindingsSupported,
    blockedTakeoverSupported: _blockedTakeoverSupported,
    workspaceControlsSupported: _workspaceControlsSupported,
    ...host
  } = task;
  return structuredClone(host);
}

export function draftFromTask(task: BoardTask): TaskDraft {
  return {
    expectedConfiguration: hostTaskSnapshot(task),
    ...(task.budget ? { budget: task.budget } : {}),
    ...(task.preflightRequirements ? { preflightRequirements: task.preflightRequirements } : {}),
    ...(task.workflowId
      ? { workflowId: task.workflowId, workflowVersion: task.workflowVersion }
      : {}),
    ...(task.reviewerConfig ? { reviewerConfig: task.reviewerConfig } : {}),
    ...(task.executor ? { executor: task.executor } : {}),
    ...(task.helpers ? { helpers: task.helpers } : {}),
    id: task.id,
    machineId: task.machineId,
    status: task.status,
    title: task.title,
    prompt: task.prompt,
    ...workFileRefs(task.attachments),
    cwd: task.cwd,
    harness: task.harness,
    providerAccountId: task.providerAccountId,
    ...(task.modelChoice ? { modelChoice: task.modelChoice } : {}),
    model: task.model,
    modelSettings: task.modelSettings,
    runtimeMode: task.runtimeMode,
    maxRunMinutes: task.inheritMaxRunMinutes ? 0 : task.maxRunMinutes,
    isolate: task.isolate,
    workspace: task.workspace,
    workspaceLocked: Boolean(task.branch || task.sessionId),
    verifyCommand: task.verifyCommand ?? "",
    review: task.review !== false,
    autoMerge: task.autoMerge === true,
    continueUntilDone: task.continueUntilDone === true,
  };
}

export function boardTaskFromHost(machine: RemoteMachine, cwd: string, task: HostTask): BoardTask {
  return {
    ...task,
    machineId: machine.id,
    machineName: machineDisplayName(machine),
    cwd,
  };
}

/** One machine's tasks on the board. A task whose project the host no longer
 * has is left out. */
export function boardTasksFromHost(
  machine: RemoteMachine,
  projects: readonly HostProject[],
  tasks: readonly HostTask[],
): BoardTask[] {
  return tasks.flatMap((task) => {
    const project = projects.find((entry) => entry.id === task.projectId);
    return project ? [boardTaskFromHost(machine, hostProjectCwd(machine, project), task)] : [];
  });
}

function clearsReviewerProfile(options: {
  id?: string;
  reviewerConfig?: HostTaskInput["reviewerConfig"];
}): boolean {
  return Boolean(
    options.id &&
    Object.prototype.hasOwnProperty.call(options, "reviewerConfig") &&
    options.reviewerConfig === undefined,
  );
}

/** What the host receives for a draft. Throws when the draft's agent cannot run
 * on a host. */
export function hostTaskFromDraft(
  draft: TaskDraft,
  id: string,
  projectId: string,
): HostTaskWireInput {
  if (!isRemoteProvider(draft.harness)) throw new Error(taskClientErrors.agent());
  return {
    id,
    ...("budget" in draft ? { budget: draft.budget ?? {} } : {}),
    ...(draft.preflightRequirements ? { preflightRequirements: draft.preflightRequirements } : {}),
    ...(draft.workflowId
      ? { workflowId: draft.workflowId, workflowVersion: draft.workflowVersion }
      : {}),
    ...(draft.reviewerConfig
      ? { reviewerConfig: draft.reviewerConfig }
      : clearsReviewerProfile(draft)
        ? { reviewerConfig: null }
        : {}),
    ...(draft.executor && draft.executor.kind !== "agent" ? { executor: draft.executor } : {}),
    ...(draft.helpers && draft.helpers.mode !== "settings" ? { helpers: draft.helpers } : {}),
    ...(draft.request !== undefined && draft.prompt.startsWith(draft.request)
      ? { request: draft.request }
      : {}),
    ...(draft.origin ? { origin: draft.origin } : {}),
    title: draft.id ? draft.title.trim() : resolveTaskTitle(draft.title, draft.prompt),
    prompt: draft.prompt,
    ...workFileRefs(draft.attachments),
    projectId,
    harness: draft.harness,
    ...(draft.providerAccountId === undefined
      ? {}
      : { providerAccountId: draft.providerAccountId }),
    ...(draft.modelChoice ? { modelChoice: draft.modelChoice } : {}),
    model: draft.model,
    modelSettings: draft.modelSettings,
    runtimeMode: draft.runtimeMode,
    // 0 means the Host default: an omitted limit makes the Host inherit its own.
    ...(draft.maxRunMinutes ? { maxRunMinutes: draft.maxRunMinutes } : {}),
    // Sent as the owner set them; the Host names any option a crew cannot honor.
    isolate: draft.isolate,
    ...(draft.workspace ? { workspace: draft.workspace } : {}),
    ...(draft.verifyCommand.trim() ? { verifyCommand: draft.verifyCommand.trim() } : {}),
    review: draft.review,
    ...(draft.continueUntilDone ? { continueUntilDone: true } : {}),
    ...(draft.autoMerge && draft.isolate ? { autoMerge: true } : {}),
  };
}

/** The board's tasks in one column, oldest first; finished columns show the
 * most recently finished first. */
export function tasksInColumn(tasks: readonly BoardTask[], status: TaskColumn): BoardTask[] {
  const column = tasks.filter((task) => taskColumn(task.status) === status);
  return status === "todo" || status === "queued" || status === "running"
    ? column.sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt))
    : column.sort((a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt));
}

export { formatTaskSpan, taskTimeLabel } from "./taskTime";

const lastBoardTasks: LastGoodLists<BoardTask> = new Map();

/** Keeps a machine's last-known tasks in step with mutations its host
 * acknowledged, so a later failed read cannot show the earlier board again. */
export function rememberBoardTasks(saved: readonly BoardTask[], removed?: BoardTask): void {
  for (const machineId of new Set(saved.map((task) => task.machineId))) {
    const known = lastBoardTasks.get(machineId);
    if (!known) continue;
    const mine = saved.filter((task) => task.machineId === machineId);
    lastBoardTasks.set(machineId, [
      ...known.filter((entry) => !mine.some((task) => task.id === entry.id)),
      ...mine,
    ]);
  }
  if (!removed) return;
  const known = lastBoardTasks.get(removed.machineId);
  if (known)
    lastBoardTasks.set(
      removed.machineId,
      known.filter((entry) => entry.id !== removed.id || entry.projectId !== removed.projectId),
    );
}
const pendingBoardTaskReads = new Map<string, Promise<BoardTask[]>>();
const taskReadRevisions = new Map<string, number>();
const watchedTasks = new Map<
  string,
  {
    count: number;
    dirty: boolean;
    etag: string;
    stop: () => void;
    listeners: Set<() => void>;
  }
>();

function invalidateBoardTaskRead(machineId: string) {
  taskReadRevisions.set(machineId, (taskReadRevisions.get(machineId) ?? 0) + 1);
  const watch = watchedTasks.get(machineId);
  if (watch) watch.dirty = true;
}

function remoteRequest<T>(...args: Parameters<typeof sendHostRequest>): Promise<T> {
  return sendHostRequest<T>(...args).then((value) => {
    if (args[1] !== "tasks.list") {
      invalidateBoardTaskRead(args[0]);
    }
    return value;
  });
}

/** A Host request that drops this machine's shared board read after a write. */
export const taskHostRequest = remoteRequest;

/** Task metadata rides the existing machine lane. Board refreshes still update
 * epics/limits, but do not fetch an unchanged task list on capable hosts. */
export function subscribeBoardTaskChanges(
  machines: readonly RemoteMachine[],
  listener: () => void,
): () => void {
  let disposed = false;
  const releases: (() => void)[] = [];
  for (const machine of machines) {
    void machineCapabilities(machine)
      .then((capabilities) => {
        if (disposed || !capabilities.includes("machine.changes")) return;
        let entry = watchedTasks.get(machine.id);
        if (!entry) {
          entry = {
            count: 0,
            dirty: true,
            etag: "",
            stop: () => {},
            listeners: new Set(),
          };
          const current = entry;
          entry.stop = subscribeRemoteMachineChannel(
            machine.id,
            () => ({ tasksKnown: current.etag }),
            (changes) => {
              if (!changes.reset && (!changes.tasks || changes.tasks.etag === current.etag)) return;
              if (changes.tasks) current.etag = changes.tasks.etag;
              invalidateBoardTaskRead(machine.id);
              current.dirty = true;
              for (const notify of current.listeners) {
                try {
                  notify();
                } catch {
                  /* other boards still receive invalidation */
                }
              }
            },
            () => {
              invalidateBoardTaskRead(machine.id);
              current.dirty = true;
              for (const notify of current.listeners) {
                try {
                  notify();
                } catch {
                  /* one failed board refresh cannot interrupt other boards */
                }
              }
            },
          );
          watchedTasks.set(machine.id, entry);
        }
        entry.count++;
        const notify = () => listener();
        entry.listeners.add(notify);
        const current = entry;
        releases.push(() => {
          current.listeners.delete(notify);
          if (--current.count === 0) {
            current.stop();
            watchedTasks.delete(machine.id);
          }
        });
      })
      .catch(() => {});
  }
  return () => {
    disposed = true;
    for (const release of releases) release();
  };
}

/** Each machine's tasks. A machine that does not answer keeps its last
 * successful list, flagged stale; `down` machines are not asked. */
export async function listBoardTaskResults(
  machines: readonly RemoteMachine[],
  down: readonly RemoteMachine[] = [],
  force = false,
): Promise<Array<MachineResult<BoardTask> & { cached?: boolean }>> {
  const cachedMachines = new Set<string>();
  const results = await collectMachineResults(
    lastBoardTasks,
    machines,
    async (machine) => {
      const key = JSON.stringify([
        machine.id,
        machine.environmentId,
        machine.endpoint,
        isLocalSyncMachine(machine),
      ]);
      const pending = pendingBoardTaskReads.get(key);
      if (pending) return pending;
      const watch = watchedTasks.get(machine.id);
      const cached = lastBoardTasks.get(machine.id);
      if (!force && watch && !watch.dirty && cached) {
        cachedMachines.add(machine.id);
        return cached;
      }
      let read!: Promise<BoardTask[]>;
      read = (async () => {
        // Assign the shared promise before a synchronous loader failure can clean it up.
        await Promise.resolve();
        try {
          // All readers share the same request. A confirmed mutation or change
          // during the read requires one follow-up before it can populate the cache.
          for (let attempt = 0; attempt < 2; attempt++) {
            const revision = taskReadRevisions.get(machine.id) ?? 0;
            const currentWatch = watchedTasks.get(machine.id);
            if (currentWatch) currentWatch.dirty = false;
            const [tasks, projects, capabilities] = await Promise.all([
              remoteRequest<HostTask[]>(machine.id, "tasks.list"),
              machineProjects(machine),
              machineCapabilities(machine).catch(() => [] as string[]),
            ]);
            if (revision !== (taskReadRevisions.get(machine.id) ?? 0)) continue;
            return boardTasksFromHost(machine, projects, tasks).map((task) => ({
              ...task,
              reviewRecheckSupported: capabilities.includes("tasks.review-recheck"),
              finishWithFindingsSupported: capabilities.includes("tasks.finish-with-findings"),
              blockedTakeoverSupported: capabilities.includes("tasks.blocked-takeover"),
              workspaceControlsSupported: capabilities.includes(HOST_TASK_WORKSPACES),
              evaluationSupported: capabilities.includes("tasks.evaluation"),
              reorderGuardSupported: capabilities.includes("tasks.reorder-guard"),
            }));
          }
          throw new Error(taskClientErrors.boardChanged());
        } catch (error) {
          const currentWatch = watchedTasks.get(machine.id);
          if (currentWatch) currentWatch.dirty = true;
          throw error;
        } finally {
          if (pendingBoardTaskReads.get(key) === read) pendingBoardTaskReads.delete(key);
        }
      })();
      pendingBoardTaskReads.set(key, read);
      return read;
    },
    (task) => ({ ...task, stale: true }),
    down,
  );
  return results.map((result): MachineResult<BoardTask> & { cached?: boolean } =>
    cachedMachines.has(result.machineId) ? { ...result, cached: true } : result,
  );
}

/** Every machine's tasks, last-known ones included. */
export async function listBoardTasks(machines: readonly RemoteMachine[]): Promise<BoardTask[]> {
  return (await listBoardTaskResults(machines)).flatMap((result) => result.data);
}

/** Saves the draft on the machine that owns its project. A new task is added
 * to the queue unless `status` says to do; editing keeps a task's status. */
export async function saveTask(
  machines: readonly RemoteMachine[],
  draft: TaskDraft,
  status: "todo" | "queued" = "queued",
): Promise<BoardTask> {
  const machine = taskMachineFor(machines, draft.cwd, draft.machineId);
  await requireTaskAccount(machine, draft.providerAccountId);
  if (
    draft.executor &&
    draft.executor.kind !== "agent" &&
    !(await machineCapabilities(machine)).includes(HOST_CREW_TASKS)
  )
    throw new Error(taskClientErrors.crewHost());
  await requireTaskContinuation(machine, draft.continueUntilDone);
  await requireTaskHarnessCapabilities(machine, draft);
  await requireTaskWorkspaces(machine, Boolean(draft.workspace));
  if (status === "todo" && !draft.id) {
    // An older host would queue the item and start it.
    const advertised = await machineCapabilities(machine);
    const unsupported = todoUnsupportedMessage(
      [machine],
      advertised.includes(HOST_TASKS_TODO) ? [machine] : [],
      draft.cwd,
    );
    if (unsupported) throw new Error(unsupported);
  }
  const project = await hostProjectFor(machine, draft.cwd);
  // Resolve optional presentation metadata before the write: once saved, the
  // receipt must survive a later descriptor outage.
  const workspaceControlsSupported = (await machineCapabilities(machine)).includes(
    HOST_TASK_WORKSPACES,
  );
  const creation = draft.id ? undefined : (draft.creation ??= { id: crypto.randomUUID() });
  if (creation) {
    const target = JSON.stringify([machine.id, machine.environmentId, project.id]);
    if (creation.target && creation.target !== target)
      throw new Error(taskClientErrors.resolvePrevious());
    if (creation.attempted) {
      // A failed reply is not evidence that the Host did not persist the task.
      // Failed reconciliation must not authorize another write.
      const existing = await remoteRequest<HostTask[]>(machine.id, "tasks.list", {
        projectId: project.id,
      });
      if (!Array.isArray(existing)) throw new Error(taskClientErrors.creationUnchecked());
      const recovered = existing.find(
        (task) => task.id === creation.id && task.projectId === project.id,
      );
      if (recovered)
        return {
          ...boardTaskFromHost(machine, hostProjectCwd(machine, project), recovered),
          workspaceControlsSupported,
        };
    }
  }
  const saved = await withWorkFiles(
    machine,
    draft.attachments,
    () => {
      if (creation) {
        creation.target = JSON.stringify([machine.id, machine.environmentId, project.id]);
        creation.attempted = true;
      }
      return remoteRequest<HostTask>(
        machine.id,
        "tasks.save",
        {
          task: {
            ...hostTaskFromDraft(draft, draft.id ?? creation!.id, project.id),
            // An older host starts every new task queued, and ignores this.
            ...(draft.id ? {} : { status }),
            // Only an edit compares against what it opened; a create is keyed by its receipt.
            ...(draft.id && draft.expectedConfiguration
              ? { expectedConfiguration: draft.expectedConfiguration }
              : {}),
          },
        },
        false,
        true,
      );
    },
    draft.expectedConfiguration?.attachments,
  );
  return {
    ...boardTaskFromHost(machine, hostProjectCwd(machine, project), saved),
    workspaceControlsSupported,
  };
}

/** Resolve the explicit host and verify that the project belongs to it before
 * registering a project or sending any write. Never fall back to another host. */
export function taskMachineFor(
  machines: readonly RemoteMachine[],
  cwd: string,
  machineId?: string,
): RemoteMachine {
  const inferred = backgroundMachineFor(machines, cwd);
  const machine = machineId ? machines.find((entry) => entry.id === machineId) : inferred;
  if (!machine) throw new Error(taskClientErrors.machine());
  if (!inferred || inferred.id !== machine.id) throw new Error(taskClientErrors.projectOnMachine());
  return machine;
}

export async function requireTaskAccount(
  machine: RemoteMachine,
  accountId?: string,
): Promise<void> {
  if (
    accountId &&
    accountId !== "default" &&
    !(await machineCapabilities(machine)).includes(HOST_TASK_ACCOUNTS)
  )
    throw new Error(taskClientErrors.accountHost());
}

export async function requireTaskContinuation(
  machine: RemoteMachine,
  enabled: boolean,
): Promise<void> {
  if (enabled && !(await machineCapabilities(machine)).includes(HOST_TASK_CONTINUATION))
    throw new Error(
      taskClientErrors.continuationHost(
        isLocalSyncMachine(machine) ? t("this computer") : machine.name,
      ),
    );
}

export async function requireTaskHarnessCapabilities(
  machine: RemoteMachine,
  options: {
    id?: string;
    budget?: TaskRunBudget;
    preflightRequirements?: TaskPreflightRequirement[];
    reviewerConfig?: HostTaskInput["reviewerConfig"];
  },
): Promise<void> {
  const clearReviewer = clearsReviewerProfile(options);
  if (!options.budget && !options.preflightRequirements?.length && !clearReviewer) return;
  const capabilities = await machineCapabilities(machine);
  if (clearReviewer && !capabilities.includes(HOST_TASK_REVIEWER_PROFILE))
    throw new Error(taskClientErrors.machine());
  if (options.budget && !capabilities.includes(TASK_RUN_BUDGET_CAPABILITY))
    throw new Error(taskClientErrors.budgetHost());
  if (options.preflightRequirements?.length && !capabilities.includes(TASK_PREFLIGHT_CAPABILITY))
    throw new Error(taskClientErrors.preflightHost());
}

export async function preflightTaskDraft(machines: readonly RemoteMachine[], draft: TaskDraft) {
  const machine = taskMachineFor(machines, draft.cwd, draft.machineId);
  const capabilities = await machineCapabilities(machine);
  if (!capabilities.includes(TASK_PREFLIGHT_CAPABILITY))
    throw new Error(taskClientErrors.preflightHost());
  const path = parseRemotePath(draft.cwd)?.hostPath ?? draft.cwd;
  const project = (await machineProjects(machine)).find(
    (entry) => projectKey(entry.cwd) === projectKey(path),
  );
  if (!project) throw new Error(taskClientErrors.registeredProject());
  return sendHostRequest<import("./taskPreflight").TaskPreflightReport>(
    machine.id,
    "tasks.preflight",
    {
      task: hostTaskFromDraft(
        { ...draft, attachments: undefined, title: draft.title.trim() || "Preparation" },
        draft.id ?? "preflight",
        project.id,
      ),
    },
  );
}

export async function recordTaskEvaluation(
  task: BoardTask,
  evaluation: { accepted: boolean; reviewMinutes: number; corrections: number },
): Promise<BoardTask> {
  return updatedBoardTask(
    task,
    await sendHostRequest<HostTask>(
      task.machineId,
      "tasks.evaluation.save",
      {
        taskId: task.id,
        expectedUpdatedAt: task.updatedAt,
        evaluation,
      },
      false,
      true,
    ),
  );
}

function updatedBoardTask(task: BoardTask, updated: HostTask): BoardTask {
  return {
    ...updated,
    machineId: task.machineId,
    machineName: task.machineName,
    cwd: task.cwd,
    reviewRecheckSupported: task.reviewRecheckSupported,
    finishWithFindingsSupported: task.finishWithFindingsSupported,
    blockedTakeoverSupported: task.blockedTakeoverSupported,
    workspaceControlsSupported: task.workspaceControlsSupported,
    evaluationSupported: task.evaluationSupported,
    reorderGuardSupported: task.reorderGuardSupported,
  };
}

export async function moveTask(task: BoardTask, to: TaskStatus): Promise<BoardTask> {
  const moved = await remoteRequest<HostTask>(
    task.machineId,
    "tasks.move",
    { taskId: task.id, to },
    false,
    true,
  );
  return updatedBoardTask(task, moved);
}

export async function startTask(task: BoardTask): Promise<BoardTask> {
  const updated = await remoteRequest<HostTask>(
    task.machineId,
    "tasks.start",
    { taskId: task.id },
    false,
    true,
  );
  return updatedBoardTask(task, updated);
}

export async function retargetTask(
  task: BoardTask,
  workspace?: TaskWorkspace,
  autoMerge?: boolean,
): Promise<BoardTask> {
  const updated = await remoteRequest<HostTask>(
    task.machineId,
    "tasks.retarget",
    {
      taskId: task.id,
      workspace,
      autoMerge,
    },
    false,
    true,
  );
  return updatedBoardTask(task, updated);
}

export async function reorderTasks(tasks: readonly BoardTask[]): Promise<BoardTask[]> {
  if (!tasks.length) return [];
  if (tasks.some((task) => task.machineId !== tasks[0].machineId))
    throw new Error(taskClientErrors.reorderSameMachine());
  const updated = await remoteRequest<HostTask[]>(
    tasks[0].machineId,
    "tasks.reorder",
    {
      taskIds: tasks.map((task) => task.id),
      // The Host places these ids inside its full queue; the revisions reject the
      // move when another client changed any of them since this board read them.
      // shortcut: an older Host has no guard and applies the list as sent; it is unguarded until it updates.
      ...(tasks.every((task) => task.reorderGuardSupported)
        ? {
            expectedUpdatedAt: Object.fromEntries(tasks.map((task) => [task.id, task.updatedAt])),
          }
        : {}),
    },
    false,
    true,
  );
  // The Host also returns hidden tasks whose position it renumbered; the board only holds its own.
  return updated.flatMap((task) => {
    const known = tasks.find((item) => item.id === task.id);
    return known ? [updatedBoardTask(known, task)] : [];
  });
}

export async function requireTaskWorkspaces(
  machine: RemoteMachine,
  enabled: boolean,
): Promise<void> {
  if (enabled && !(await machineCapabilities(machine)).includes(HOST_TASK_WORKSPACES))
    throw new Error(taskClientErrors.workspaceHost());
}

export async function recheckTaskReview(task: BoardTask): Promise<BoardTask> {
  const updated = await remoteRequest<HostTask>(
    task.machineId,
    "tasks.review.recheck",
    { taskId: task.id },
    false,
    true,
  );
  return updatedBoardTask(task, updated);
}

export async function finishTaskWithFindings(task: BoardTask): Promise<BoardTask> {
  const updated = await remoteRequest<HostTask>(
    task.machineId,
    "tasks.finishWithFindings",
    { taskId: task.id, expectedUpdatedAt: task.updatedAt },
    false,
    true,
  );
  return updatedBoardTask(task, updated);
}

export async function readTaskNotes(task: BoardTask, noteIds: string[]): Promise<BoardTask> {
  const updated = await remoteRequest<HostTask>(
    task.machineId,
    "tasks.notes.read",
    { taskId: task.id, noteIds },
    false,
    true,
  );
  return updatedBoardTask(task, updated);
}

export async function resolveTaskNote(
  task: BoardTask,
  noteId: string,
  resolved: boolean,
): Promise<BoardTask> {
  const updated = await remoteRequest<HostTask>(
    task.machineId,
    "tasks.notes.resolve",
    { taskId: task.id, noteId, resolved },
    false,
    true,
  );
  return updatedBoardTask(task, updated);
}

/** `discard` also removes the branch and worktree of a task that was never
 * merged; the host refuses to delete such a task without it. */
export async function deleteTask(task: BoardTask, discard = false): Promise<void> {
  await remoteRequest(
    task.machineId,
    "tasks.delete",
    { taskId: task.id, expectedUpdatedAt: task.updatedAt, ...(discard ? { discard: true } : {}) },
    false,
    true,
  );
}
