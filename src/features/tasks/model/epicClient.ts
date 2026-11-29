import { remoteRequest } from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { type HostProject, type RemoteMachine } from "../../connections/public/protocol";

import {
  backgroundMachines,
  hostProjectCwd,
  machineCapabilities,
  machineProjects,
} from "../../automations/public/hostMachines";
import {
  collectMachineResults,
  type LastGoodLists,
  type MachineResult,
} from "../../automations/model/machineResults";
import { sharedMachineListReads } from "../../automations/model/machineListReads";
import { projectName } from "../../../shared/lib/paths";
import {
  HOST_EPIC_DECISION_GUARD,
  HOST_EPIC_FINAL_REVIEW,
  HOST_EPICS,
  type HostEpic,
} from "./hostEpics";

/** An epic's project as this desktop addresses it. */
export type BoardEpicProject = { id: string; cwd: string; name: string };

/** A host epic as this desktop shows it: on its machine, with its projects. */
export type BoardEpic = HostEpic & {
  /** The Host refuses an approval or replan made on an older version of the epic. */
  decisionGuardSupported?: boolean;
  finalReviewSupported?: boolean;
  machineId: string;
  machineName: string;
  /** The epic's projects the host still has, in the epic's order. */
  projects: BoardEpicProject[];
  /** The machine did not answer; this is what it last reported. */
  stale?: boolean;
  pendingRefresh?: boolean;
  settingsSupported?: boolean;
};

/** Machines whose host carries out epics, this computer's included. */
export function epicMachines(fresh = false): Promise<RemoteMachine[]> {
  return backgroundMachines(HOST_EPICS, fresh);
}

export function boardEpicsFromHost(
  machine: RemoteMachine,
  projects: readonly HostProject[],
  epics: readonly HostEpic[],
): BoardEpic[] {
  return epics.map((epic) => ({
    ...epic,
    machineId: machine.id,
    machineName: isLocalSyncMachine(machine) ? "this computer" : machine.name,
    projects: epic.projectIds.flatMap((id) => {
      const project = projects.find((entry) => entry.id === id);
      return project
        ? [
            {
              id,
              cwd: hostProjectCwd(machine, project),
              name: project.name || projectName(project.cwd),
            },
          ]
        : [];
    }),
  }));
}

const lastBoardEpics: LastGoodLists<BoardEpic> = new Map();
const boardEpicReads = sharedMachineListReads<BoardEpic>();

/** Keeps a machine's last-known epics in step with a mutation its host
 * acknowledged, so a later failed read cannot show the earlier state again. */
export function rememberBoardEpic(epic: BoardEpic, removed = false): void {
  const known = lastBoardEpics.get(epic.machineId);
  if (!known) return;
  const others = known.filter((entry) => entry.id !== epic.id);
  lastBoardEpics.set(epic.machineId, removed ? others : [...others, epic]);
}

/** Each machine's epics. A machine that does not answer keeps its last
 * successful list, flagged stale; `down` machines are not asked. */
export function listBoardEpicResults(
  machines: readonly RemoteMachine[],
  down: readonly RemoteMachine[] = [],
): Promise<MachineResult<BoardEpic>[]> {
  return collectMachineResults(
    lastBoardEpics,
    machines,
    // The board, the daily summary and the background notifier share one request per machine.
    (machine) => boardEpicReads.read(machine, readBoardEpics),
    (epic) => ({ ...epic, stale: true }),
    down,
  );
}

async function readBoardEpics(machine: RemoteMachine): Promise<BoardEpic[]> {
  const [epics, projects, capabilities] = await Promise.all([
    remoteRequest<HostEpic[]>(machine.id, "epics.list"),
    machineProjects(machine),
    machineCapabilities(machine),
  ]);
  return boardEpicsFromHost(machine, projects, epics).map((epic) => ({
    ...epic,
    settingsSupported: capabilities.includes("epics.settings"),
    finalReviewSupported: capabilities.includes(HOST_EPIC_FINAL_REVIEW),
    decisionGuardSupported: capabilities.includes(HOST_EPIC_DECISION_GUARD),
  }));
}

/** Sends an epic write and drops the shared reads of its machine, even when the outcome
 * is unknown, so no later reader joins a list read that began before the write. */
async function writeEpic<T>(machineId: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } finally {
    boardEpicReads.invalidate(machineId);
  }
}

/** Every machine's epics, last-known ones included. */
export async function listBoardEpics(machines: readonly RemoteMachine[]): Promise<BoardEpic[]> {
  return (await listBoardEpicResults(machines)).flatMap((result) => result.data);
}

function epicRequest<T = unknown>(
  epic: BoardEpic,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  return writeEpic(epic.machineId, () =>
    remoteRequest<T>(epic.machineId, method, { epicId: epic.id, ...params }, false, true),
  );
}

/** Replace host-owned fields so a successful response can clear old errors,
 * plans or planner metadata while keeping this desktop's project bindings. */
async function updatedEpic(
  epic: BoardEpic,
  method: string,
  params: Record<string, unknown> = {},
): Promise<BoardEpic> {
  const updated = await epicRequest<HostEpic>(epic, method, params);
  return {
    ...updated,
    machineId: epic.machineId,
    machineName: epic.machineName,
    projects: epic.projects,
    settingsSupported: epic.settingsSupported,
    finalReviewSupported: epic.finalReviewSupported,
    decisionGuardSupported: epic.decisionGuardSupported,
    stale: undefined,
  };
}

/** The version the owner decided on, for a Host that checks it; an older Host rejects the field. */
function reviewedVersion(epic: BoardEpic): { expectedUpdatedAt?: number } {
  return epic.decisionGuardSupported ? { expectedUpdatedAt: epic.updatedAt } : {};
}

export function approveEpic(epic: BoardEpic): Promise<BoardEpic> {
  return updatedEpic(epic, "epics.approve", reviewedVersion(epic));
}

export function recheckEpicFinalReview(epic: BoardEpic): Promise<BoardEpic> {
  return updatedEpic(epic, "epics.final-review.recheck", { expectedUpdatedAt: epic.updatedAt });
}

export function updateEpic(
  epic: BoardEpic,
  settings: import("./hostEpics").EpicSettings,
): Promise<BoardEpic> {
  return updatedEpic(epic, "epics.update", { settings, expectedUpdatedAt: epic.updatedAt });
}

export function replanEpic(epic: BoardEpic, feedback: string): Promise<BoardEpic> {
  return updatedEpic(epic, "epics.replan", {
    ...(feedback.trim() ? { feedback: feedback.trim() } : {}),
    ...reviewedVersion(epic),
  });
}

export function cancelEpic(epic: BoardEpic): Promise<BoardEpic> {
  return updatedEpic(epic, "epics.cancel");
}

/** `withTasks` also deletes the epic's tasks, discarding unmerged branches. */
export function deleteEpic(epic: BoardEpic, withTasks = false): Promise<unknown> {
  return epicRequest(epic, "epics.delete", withTasks ? { withTasks: true } : {});
}

/** The key an epic and its tasks share on the board. */
export function epicKey(machineId: string, epicId: string): string {
  return `${machineId}:${epicId}`;
}
