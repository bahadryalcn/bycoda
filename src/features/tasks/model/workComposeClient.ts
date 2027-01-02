import { withWorkFiles } from "../public/workFiles";
import { t } from "../../../shared/i18n";
import {
  WORK_COMPOSE_CAPABILITY,
  workDestination,
  workRecordId,
  type WorkComposeResult,
} from "../../../shared/model/host-contracts/work-draft";
import {
  backgroundMachineFor,
  hostProjectCwd,
  hostProjectFor,
  invalidateHostAutomationReads,
  machineCapabilities,
} from "../../automations/public/hostMachines";
import type { RemoteMachine } from "../../connections/public/protocol";
import type { AutomationOpenTarget } from "./taskLinks";
import type { HostTask } from "./hostTasks";
import {
  boardTaskFromHost,
  saveTask,
  taskHostRequest,
  taskMachineFor,
  type BoardTask,
  type TaskDraft,
} from "./taskClient";
import { taskClientErrors } from "./taskClientErrors";
import { HOST_TASK_WORKSPACES } from "./taskWorkspace";
import {
  newComposerDraft,
  workDraftFromComposer,
  type WorkComposerDraft,
} from "./workComposerDraft";

type Creation = NonNullable<TaskDraft["creation"]>;
export type ComposedWork = WorkComposeResult & {
  /** An earlier, uncertain save of this draft had landed; nothing new was written. */
  recovered?: true;
  automationTarget?: AutomationOpenTarget;
};

function withAutomationTarget(
  result: ComposedWork,
  machine: RemoteMachine,
  projectId: string,
): ComposedWork {
  if (result.kind !== "automation") return result;
  return {
    ...result,
    automationTarget: {
      id: result.id,
      machineId: machine.id,
      environmentId: machine.environmentId,
      projectId,
    },
  };
}

/** The draft now goes to another machine, Host or project than its earlier, uncertain attempt. */
export class WorkTargetChangedError extends Error {}

/** Finds what the last uncertain attempt of this receipt made. Throws when it cannot tell, so
 * an unknown outcome never authorizes a second write. */
async function findCreated(
  machine: RemoteMachine,
  projectId: string,
  creation: Creation,
): Promise<ComposedWork | undefined> {
  const kind = creation.via ?? "task";
  // A `tasks.save` keys the task by the receipt; `work.compose` derives the record id from it.
  const id = creation.via ? await workRecordId(creation.id) : creation.id;
  const [method, params] =
    kind === "task"
      ? ["tasks.list", { projectId }]
      : kind === "goal"
        ? ["epics.list", {}]
        : ["automations.list", {}];
  const listed = await taskHostRequest<{ id: string }[]>(machine.id, method, params);
  if (!Array.isArray(listed)) throw new Error(taskClientErrors.creationUnchecked());
  return listed.some((record) => record.id === id)
    ? withAutomationTarget({ kind, id, recovered: true }, machine, projectId)
    : undefined;
}

/** Before a task create goes through `tasks.save`, settles an uncertain `work.compose` attempt of
 * the same receipt: returns what it made, or clears it once it is known absent. */
export async function settleComposeAttempt(
  machines: readonly RemoteMachine[],
  draft: TaskDraft,
): Promise<ComposedWork | undefined> {
  const creation = draft.creation;
  if (!creation?.via || !creation.attempted) return undefined;
  const machine = taskMachineFor(machines, draft.cwd, draft.machineId);
  const project = await hostProjectFor(machine, draft.cwd);
  const found = await findCreated(machine, project.id, creation);
  if (found) return found;
  draft.creation = { id: creation.id, ...(creation.target ? { target: creation.target } : {}) };
  return undefined;
}

/**
 * Creates the composer's work through the Host's one creation call. The draft's receipt is the
 * request id: an unchanged retry is answered by the Host's first result; a changed draft after an
 * uncertain attempt is reconciled first and never sent while that attempt may have landed.
 * `beforeSend` gets the target just before a send. If it throws, nothing is sent.
 */
export async function composeWork(
  machines: readonly RemoteMachine[],
  draft: WorkComposerDraft,
  beforeSend?: (target: string, environmentId: string) => void,
): Promise<ComposedWork> {
  // Only a plan that is not a repeat runs in more than one project (K11); every one is on the
  // lead's machine. A repeating task may run without a project (K10).
  const destination = workDestination(draft.shape, draft.when);
  const projectless = destination === "automation" && draft.shape === "task" && !draft.cwd;
  const machine = projectless
    ? draft.machineId
      ? machines.find((entry) => entry.id === draft.machineId)
      : backgroundMachineFor(machines, "")
    : taskMachineFor(machines, draft.cwd, draft.machineId);
  if (!machine) throw new Error(taskClientErrors.machine());
  const capabilities = await machineCapabilities(machine);
  if (!capabilities.includes(WORK_COMPOSE_CAPABILITY))
    throw new Error(t("Update this project's Host to create work from here."));
  const project = projectless ? undefined : await hostProjectFor(machine, draft.cwd);
  const projectId = project?.id ?? "";
  const others =
    destination === "goal"
      ? await Promise.all(
          (draft.planCwds ?? []).map((cwd) => {
            if (taskMachineFor(machines, cwd, machine.id).id !== machine.id)
              throw new Error(taskClientErrors.projectOnMachine());
            return hostProjectFor(machine, cwd);
          }),
        )
      : [];
  const projectIds = project ? [...new Set([project.id, ...others.map((entry) => entry.id)])] : [];
  const creation = (draft.creation ??= { id: crypto.randomUUID() });
  const target = JSON.stringify([machine.id, machine.environmentId, projectId]);
  if (creation.target && creation.target !== target)
    throw new WorkTargetChangedError(taskClientErrors.resolvePrevious());
  const wire = workDraftFromComposer(draft, projectIds, creation.id);
  const sent = JSON.stringify(wire);
  if (creation.attempted && creation.sent !== sent) {
    const recovered = await findCreated(machine, projectId, creation);
    if (recovered) return recovered;
  }
  return withWorkFiles(
    machine,
    draft.attachments,
    async () => {
      beforeSend?.(target, machine.environmentId);
      creation.target = target;
      creation.attempted = true;
      creation.sent = sent;
      creation.via = destination;
      try {
        const result = await taskHostRequest<WorkComposeResult>(
          machine.id,
          "work.compose",
          { draft: wire },
          false,
          true,
        );
        return withAutomationTarget(result, machine, projectId);
      } finally {
        if (creation.via === "automation") invalidateHostAutomationReads(machine.id);
      }
    },
    [],
    capabilities,
  );
}

/**
 * Saves a board task. A create goes through `work.compose` when its Host offers it, so every
 * surface creates work the one way and keeps resources and the template; an edit, and a create
 * on an older Host, use `tasks.save`. The receipt and its uncertain-save reconciliation are
 * `composeWork`'s.
 */
export async function saveBoardTask(
  machines: readonly RemoteMachine[],
  draft: TaskDraft & Partial<Pick<WorkComposerDraft, "sprintIntent">>,
  status: "todo" | "queued",
): Promise<BoardTask> {
  if (draft.id) return saveTask(machines, draft, status);
  const machine = taskMachineFor(machines, draft.cwd, draft.machineId);
  const capabilities = await machineCapabilities(machine);
  if (!capabilities.includes(WORK_COMPOSE_CAPABILITY)) return saveTask(machines, draft, status);
  // The composer draft shares this receipt object, so an attempt is remembered on `draft`.
  draft.creation ??= { id: crypto.randomUUID() };
  const composed = await composeWork(machines, {
    ...newComposerDraft(draft, { when: status === "todo" ? "later" : "now" }),
    // The board's model pick is the task's model, as `tasks.save` keeps it; a crew picks its
    // own members' models and rejects a fixed choice.
    modelChoice:
      draft.modelChoice ?? (draft.executor?.kind === "crew" ? undefined : { kind: "fixed" }),
  });
  if (composed.kind !== "task") throw new Error(taskClientErrors.resolvePrevious());
  const project = await hostProjectFor(machine, draft.cwd);
  const listed = await taskHostRequest<HostTask[]>(machine.id, "tasks.list", {
    projectId: project.id,
  });
  const saved = Array.isArray(listed) ? listed.find((task) => task.id === composed.id) : undefined;
  if (!saved) throw new Error(taskClientErrors.creationUnchecked());
  return {
    ...boardTaskFromHost(machine, hostProjectCwd(machine, project), saved),
    workspaceControlsSupported: capabilities.includes(HOST_TASK_WORKSPACES),
  };
}
