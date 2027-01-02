import { errorText } from "../../../shared/lib/errors";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryVisible } from "../../../shared/hooks/useQueryVisible";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { remoteRequest } from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { subscribeMachineSwitch } from "../../connections/public/machineAvailability";
import { subscribeRemoteRecovered } from "../../connections/public/remoteHealth";
import type { RemoteMachine } from "../../connections";
import { machineCapabilities } from "../../automations/public/hostMachines";
import {
  createRefreshScheduler,
  type RefreshScheduler,
} from "../../automations/public/refreshScheduler";
import type { BoardTask } from "./taskClient";
import {
  HOST_SPRINTS,
  HOST_TASK_HISTORY,
  SPRINT_STORY_POINTS,
  sprintProjectKey,
  sprintTaskKey,
  type HostSprint,
  type SprintBoard,
  type SprintFields,
  type SprintPlanItem,
  type SprintEpicContext,
  type SprintUpdateInput,
  type SprintProjectRef,
  type SprintReport,
  type SprintSourceEvent,
  type SprintTaskRef,
  type SprintTaskSnapshot,
} from "./hostSprints";

export const STORY_POINTS = SPRINT_STORY_POINTS;
const COORDINATOR_KEY = "bycoda.tasks.planning-environment.v1";
const EMPTY_BOARD: SprintBoard = { sprints: [], planning: [], sources: [] };
const EMPTY_SYNC_ERRORS: string[] = [];
const NO_CONTEXTS: SprintEpicContext[] = [];
const EMPTY_SYNC_FAILURES: Record<string, string> = {};
export const SPRINT_POLL_MS = 15_000;
export const SPRINT_MAX_BACKOFF_MS = 300_000;
/** Planning resynchronizes a source older than this, ahead of the Host's 60 s limit. */
const PLAN_FRESH_MS = 45_000;

/** Everything the planning Host last told us, tagged with the coordinator it
 * came from. State from another coordinator is ignored when read, so changing
 * the coordinator needs no clearing step. */
type BoardState = {
  key: string;
  data: SprintBoard;
  answered: boolean;
  supported: boolean;
  error: string | null;
  syncErrors: string[];
  syncFailures: Record<string, string>;
};

const boardKeyOf = (coordinatorId: string | undefined, environment: string) =>
  `${coordinatorId ?? ""}\0${environment}`;

const emptyBoardState = (key: string): BoardState => ({
  key,
  data: EMPTY_BOARD,
  answered: false,
  supported: false,
  error: null,
  syncErrors: EMPTY_SYNC_ERRORS,
  syncFailures: EMPTY_SYNC_FAILURES,
});

/** Keeps the current state when the patch changes nothing, so a poll that
 * returns unchanged data does not re-render the Tasks view. */
const patchedBoardState = (
  current: BoardState,
  key: string,
  patch: Partial<Omit<BoardState, "key">>,
): BoardState => {
  const base = current.key === key ? current : emptyBoardState(key);
  const unchanged =
    base === current &&
    (Object.keys(patch) as (keyof typeof patch)[]).every(
      (field) =>
        base[field] === patch[field] ||
        JSON.stringify(base[field]) === JSON.stringify(patch[field]),
    );
  return unchanged ? current : { ...base, ...patch };
};
type SourceSnapshot = {
  tasks: SprintTaskSnapshot[];
  cursor: number;
  historyAvailableFrom?: number;
};
type SourceEvents = {
  gap?: boolean;
  events: SprintSourceEvent[];
  cursor: number;
  hasMore: boolean;
  historyAvailableFrom?: number;
};

export function planningTaskRef(
  task: Pick<BoardTask, "machineId" | "projectId" | "id">,
  machines: readonly RemoteMachine[],
): SprintTaskRef | undefined {
  const machine = machines.find((entry) => entry.id === task.machineId);
  return machine
    ? { environmentId: machine.environmentId, projectId: task.projectId, taskId: task.id }
    : undefined;
}

/** A chosen authority is never replaced because its machine is unavailable. Without a choice it
 * is this computer, then the first other server. */
export function planningCoordinator(
  machines: readonly RemoteMachine[],
  environmentId: string,
): RemoteMachine | undefined {
  return environmentId
    ? machines.find((entry) => entry.environmentId === environmentId)
    : (machines.find(isLocalSyncMachine) ?? machines[0]);
}

export function useSprintBoard(
  machines: readonly RemoteMachine[],
  tasks: readonly BoardTask[],
  allowedProjects?: readonly SprintProjectRef[],
  onRead?: (machine: RemoteMachine, board: SprintBoard) => void | Promise<void>,
) {
  const visible = useQueryVisible();
  const visibleRef = useRef(visible);
  // Kept for this window only: every start begins with this computer, not with the last server.
  const [environmentId, setCoordinatorEnvironmentId] = useRetainedState(COORDINATOR_KEY, "");
  const [loadingState, setLoadingState] = useState({ key: "", value: false });
  const generation = useRef(0);
  const latestSync = useRef<{
    epoch: number;
    failures: Record<string, string>;
    coordinatorError?: string;
  }>({ epoch: -1, failures: {} });
  // Polls share a single catch-up; coordinator-only readbacks use their own lane
  // so an offline source cannot hold up an acknowledged planning operation.
  const syncRead = useRef<{ epoch: number; poll: boolean; promise: Promise<void> } | null>(null);
  // A failing source machine waits out its own backoff during polls only, so the
  // others keep their cadence; a user-requested read always tries every source.
  const sourceBackoff = useRef(
    new Map<string, { failures: number; until: number; message: string }>(),
  );
  const pollSkipped = useRef(false);
  const scheduler = useRef<RefreshScheduler | null>(null);
  const listRead = useRef<{
    epoch: number;
    promise: Promise<void>;
    followup?: Promise<void>;
  } | null>(null);
  const publication = useRef(0);
  const coordinatorReads = useRef(new Set<symbol>());
  const requests = useRef(new Map<string, string>());
  const knownTasks = useRef(new Set<string>());
  const refs = useRef({ machines, tasks, allowedProjects, onRead });
  const coordinator = planningCoordinator(machines, environmentId);
  const coordinatorId = coordinator?.id;
  const effectiveEnvironment = environmentId || coordinator?.environmentId || "";
  const boardKey = boardKeyOf(coordinatorId, effectiveEnvironment);
  const [boardState, setBoardState] = useState<BoardState>(() => emptyBoardState(boardKey));
  const { data, answered, supported, error, syncErrors, syncFailures } =
    boardState.key === boardKey ? boardState : emptyBoardState(boardKey);
  const dataRef = useRef(data);
  // Handlers and queued reads see the committed values. Declared before the other
  // effects, so they run first in each commit.
  useEffect(() => {
    visibleRef.current = visible;
    refs.current = { machines, tasks, allowedProjects, onRead };
    dataRef.current = data;
  });
  const projectScope = JSON.stringify(
    allowedProjects?.map(sprintProjectKey).sort() ??
      [
        ...new Set(
          tasks.flatMap((task) => {
            const ref = planningTaskRef(task, machines);
            return ref ? [sprintProjectKey(ref)] : [];
          }),
        ),
      ].sort(),
  );
  const routeScope = JSON.stringify(
    machines.map((machine) => [machine.id, machine.environmentId, machine.endpoint]),
  );
  const loadingKey = JSON.stringify([boardKey, projectScope, routeScope]);
  const loading = loadingState.key === loadingKey && loadingState.value;
  const requestId = (signature: string, environment = effectiveEnvironment) => {
    const key = `${environment}:${signature}`;
    let id = requests.current.get(key);
    if (!id) {
      id = crypto.randomUUID();
      requests.current.set(key, id);
    }
    return id;
  };
  const performRead = useCallback(
    async (sync = true, poll = false) => {
      if (!coordinatorId || !visibleRef.current) return;
      const epoch = generation.current;
      if (poll) pollSkipped.current = false;
      const current = () => epoch === generation.current;
      const key = boardKeyOf(coordinatorId, effectiveEnvironment);
      const patchBoard = (patch: Partial<Omit<BoardState, "key">>) =>
        setBoardState((state) => patchedBoardState(state, key, patch));
      const beginCoordinatorRead = () => {
        const token = Symbol();
        coordinatorReads.current.add(token);
        setLoadingState({ key: loadingKey, value: true });
        return () => {
          coordinatorReads.current.delete(token);
          if (current())
            setLoadingState({ key: loadingKey, value: coordinatorReads.current.size > 0 });
        };
      };
      const readBoard = async () => {
        const machine = refs.current.machines.find((entry) => entry.id === coordinatorId)!;
        const finish = beginCoordinatorRead();
        const revision = ++publication.current;
        try {
          const board = await remoteRequest<SprintBoard>(coordinatorId, "sprints.list");
          if (current() && revision === publication.current) {
            dataRef.current = board;
            patchBoard({ data: board, answered: true, error: null });
            await refs.current.onRead?.(machine, board);
          }
          return board;
        } finally {
          finish();
        }
      };
      const finishInitialRead = beginCoordinatorRead();
      try {
        const capabilities = await machineCapabilities(
          refs.current.machines.find((m) => m.id === coordinatorId)!,
        );
        if (!current()) return;
        const available = capabilities.includes(HOST_SPRINTS);
        patchBoard({ supported: available });
        if (!available) throw new Error("Update the planning Host to use sprints.");
        const board = await readBoard();
        finishInitialRead();
        if (!current()) return;
        const failures: string[] = [];
        const sourceFailures: Record<string, string> = {};
        if (sync) {
          const { machines: inventory, tasks: taskRows, allowedProjects: projects } = refs.current;
          const allowed = new Set(
            projects?.map(sprintProjectKey) ??
              taskRows.flatMap((task) => {
                const ref = planningTaskRef(task, inventory);
                return ref ? [sprintProjectKey(ref)] : [];
              }),
          );
          const sourceMachines = [
            ...new Map(inventory.map((machine) => [machine.environmentId, machine])).values(),
          ].filter((machine) =>
            [...allowed].some((key) => (JSON.parse(key) as string[])[0] === machine.environmentId),
          );
          for (const sourceEnvironment of new Set(
            [...allowed].map((key) => (JSON.parse(key) as string[])[0]),
          )) {
            if (!sourceMachines.some((source) => source.environmentId === sourceEnvironment)) {
              sourceFailures[sourceEnvironment] = `Machine unavailable: ${sourceEnvironment}`;
              failures.push(sourceFailures[sourceEnvironment]);
            }
          }
          for (const source of sourceMachines) {
            if (!current()) return;
            const waiting = sourceBackoff.current.get(source.environmentId);
            if (poll && waiting && waiting.until > Date.now()) {
              // Keep reporting its last failure; the next poll after the wait retries it.
              pollSkipped.current = true;
              failures.push(waiting.message);
              sourceFailures[source.environmentId] = waiting.message;
              continue;
            }
            try {
              const caps = await machineCapabilities(source);
              if (!current()) return;
              if (!caps.includes(HOST_TASK_HISTORY))
                throw new Error("Update this Host for sprint history.");
              const projectIds = [...allowed]
                .flatMap((key) => {
                  const [env, id] = JSON.parse(key) as string[];
                  return env === source.environmentId ? [id] : [];
                })
                .sort();
              const scope = JSON.stringify(projectIds);
              const previous = board.sources.find(
                (entry) => entry.environmentId === source.environmentId,
              );
              let cursor = previous?.cursor ?? 0;
              const previousScope = JSON.stringify([...(previous?.visibleProjectIds ?? [])].sort());
              if (!previous || previousScope !== scope) {
                const snapshot = await remoteRequest<SourceSnapshot>(
                  source.id,
                  "tasks.snapshotWithCursor",
                  { projectIds },
                );
                if (!current()) return;
                snapshot.tasks = snapshot.tasks.filter((task) =>
                  allowed.has(
                    sprintProjectKey({
                      environmentId: source.environmentId,
                      projectId: task.projectId,
                    }),
                  ),
                );
                await remoteRequest(coordinatorId, "sprints.ingest", {
                  input: {
                    environmentId: source.environmentId,
                    visibleProjectIds: projectIds,
                    snapshot,
                    cursor: snapshot.cursor,
                    caughtUp: true,
                  },
                });
                if (!current()) return;
                snapshot.tasks.forEach((task) =>
                  knownTasks.current.add(
                    sprintTaskKey({
                      environmentId: source.environmentId,
                      projectId: task.projectId,
                      taskId: task.id,
                    }),
                  ),
                );
                cursor = snapshot.cursor;
              }
              // Bound each refresh; remaining pages resume from the committed cursor.
              let caughtUp = false;
              for (let page = 0; page < 10; page++) {
                const result = await remoteRequest<SourceEvents>(source.id, "tasks.events", {
                  after: cursor,
                  limit: 500,
                  projectIds,
                });
                if (!current()) return;
                if (result.gap) {
                  const snapshot = await remoteRequest<SourceSnapshot>(
                    source.id,
                    "tasks.snapshotWithCursor",
                    { projectIds },
                  );
                  if (!current()) return;
                  snapshot.tasks = snapshot.tasks.filter((task) =>
                    allowed.has(
                      sprintProjectKey({
                        environmentId: source.environmentId,
                        projectId: task.projectId,
                      }),
                    ),
                  );
                  await remoteRequest(coordinatorId, "sprints.ingest", {
                    input: {
                      environmentId: source.environmentId,
                      visibleProjectIds: projectIds,
                      fromCursor: cursor,
                      historyGap: true,
                      snapshot,
                      cursor: snapshot.cursor,
                      caughtUp: true,
                    },
                  });
                  if (!current()) return;
                  for (const key of knownTasks.current) {
                    const [environmentId, projectId] = JSON.parse(key) as [string, string, string];
                    if (environmentId === source.environmentId && projectIds.includes(projectId))
                      knownTasks.current.delete(key);
                  }
                  snapshot.tasks.forEach((task) =>
                    knownTasks.current.add(
                      sprintTaskKey({
                        environmentId: source.environmentId,
                        projectId: task.projectId,
                        taskId: task.id,
                      }),
                    ),
                  );
                  cursor = snapshot.cursor;
                  caughtUp = true;
                  break;
                }
                if (
                  !Number.isSafeInteger(result.cursor) ||
                  result.cursor < cursor ||
                  !Array.isArray(result.events) ||
                  typeof result.hasMore !== "boolean"
                )
                  throw new Error("Invalid task history page.");
                let sequence = cursor;
                for (const event of result.events) {
                  if (event.sequence !== sequence + 1 || event.sequence > result.cursor)
                    throw new Error(
                      "Task history has a gap. Refresh the source machine before continuing.",
                    );
                  sequence = event.sequence;
                }
                if (sequence !== result.cursor || (result.hasMore && sequence === cursor))
                  throw new Error(
                    "Task history has a gap. Refresh the source machine before continuing.",
                  );
                const events = result.events.filter((event) =>
                  allowed.has(
                    sprintProjectKey({
                      environmentId: source.environmentId,
                      projectId: event.projectId,
                    }),
                  ),
                );
                await remoteRequest(coordinatorId, "sprints.ingest", {
                  input: {
                    environmentId: source.environmentId,
                    visibleProjectIds: projectIds,
                    fromCursor: cursor,
                    events,
                    cursor: result.cursor,
                    caughtUp: !result.hasMore,
                  },
                });
                if (!current()) return;
                events.forEach((event) => {
                  const key = sprintTaskKey({
                    environmentId: source.environmentId,
                    projectId: event.projectId,
                    taskId: event.taskId,
                  });
                  if (event.deleted) knownTasks.current.delete(key);
                  else knownTasks.current.add(key);
                });
                if (!result.hasMore) {
                  caughtUp = true;
                  break;
                }
                cursor = result.cursor;
              }
              if (!caughtUp)
                throw new Error(
                  "More task history remains. Refresh again before changing this sprint.",
                );
              sourceBackoff.current.delete(source.environmentId);
            } catch (reason) {
              const message = `${source.name}: ${errorText(reason)}`;
              failures.push(message);
              sourceFailures[source.environmentId] = message;
              if (current()) {
                const count = (waiting?.failures ?? 0) + 1;
                sourceBackoff.current.set(source.environmentId, {
                  failures: count,
                  until:
                    Date.now() +
                    Math.min(SPRINT_POLL_MS * 2 ** Math.min(count, 16), SPRINT_MAX_BACKOFF_MS),
                  message,
                });
              }
            }
          }
          if (!current()) return;
          await readBoard();
        }
        if (current()) {
          if (sync) {
            latestSync.current = { epoch, failures: sourceFailures };
            patchBoard({ syncErrors: failures, syncFailures: sourceFailures });
          }
        }
      } catch (reason) {
        if (current()) {
          const message = errorText(reason);
          patchBoard({ error: message });
          if (sync) latestSync.current = { epoch, coordinatorError: message, failures: {} };
        }
      } finally {
        finishInitialRead();
      }
    },
    [coordinatorId, effectiveEnvironment, loadingKey],
  );
  const read = useCallback(
    function read(sync = true, poll = false): Promise<void> {
      const epoch = generation.current;
      if (sync) {
        const active = syncRead.current;
        if (active?.epoch === epoch) {
          // A requested read must not inherit a poll's skipped (backed-off) sources.
          if (!poll && active.poll)
            return active.promise.then(() => {
              if (pollSkipped.current && epoch === generation.current) return read(true);
            });
          return active.promise;
        }
        const entry = { epoch, poll, promise: Promise.resolve() };
        entry.promise = performRead(true, poll).finally(() => {
          if (syncRead.current === entry) syncRead.current = null;
        });
        syncRead.current = entry;
        return entry.promise;
      }
      const active = listRead.current;
      if (active?.epoch === epoch) {
        // A mutation may have completed after the active read began. Coalesce
        // its callers into one follow-up, never reuse that earlier snapshot.
        active.followup ??= active.promise.then(() => {
          if (epoch === generation.current) return read(false);
        });
        return active.followup;
      }
      const entry = { epoch, promise: Promise.resolve() };
      entry.promise = performRead(false).finally(() => {
        if (listRead.current === entry) listRead.current = null;
      });
      listRead.current = entry;
      return entry.promise;
    },
    [performRead],
  );
  useEffect(() => {
    generation.current++;
    publication.current++;
    latestSync.current = { epoch: -1, failures: {} };
    coordinatorReads.current.clear();
    knownTasks.current.clear();
    sourceBackoff.current.clear();
    return () => {
      generation.current++;
    };
  }, [coordinatorId, effectiveEnvironment, projectScope, routeScope]);
  // Polls run only while the window is visible and focused (nothing at all while
  // hidden, which is cheaper than a slow cadence) and start at once on return.
  // The scheduler never overlaps polls and backs off while the coordinator fails.
  useEffect(() => {
    if (!visible) return;
    const poller = createRefreshScheduler({
      run: async (isCurrent) => {
        await read(true, true);
        if (
          isCurrent() &&
          latestSync.current.epoch === generation.current &&
          latestSync.current.coordinatorError
        )
          throw new Error(latestSync.current.coordinatorError);
      },
      intervalMs: SPRINT_POLL_MS,
      hiddenIntervalMs: SPRINT_POLL_MS,
      isHidden: () => false,
      maxBackoffMs: SPRINT_MAX_BACKOFF_MS,
    });
    scheduler.current = poller;
    poller.start();
    return () => {
      poller.stop();
      if (scheduler.current === poller) scheduler.current = null;
    };
  }, [read, visible, projectScope, routeScope]);
  /** A read the user or a save asked for: bypasses backoff, and a confirmed
   * catch-up restores the normal polling cadence. */
  const refresh = useCallback(
    async (sync = true) => {
      await read(sync);
      if (
        sync &&
        latestSync.current.epoch === generation.current &&
        !latestSync.current.coordinatorError
      )
        scheduler.current?.resetBackoff();
    },
    [read],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Wake the coordinator and backed-off sources as soon as a remote machine recovers or is switched back on.
  useEffect(() => {
    const recover = (recoveredEnvironmentId?: string) => {
      if (recoveredEnvironmentId) sourceBackoff.current.delete(recoveredEnvironmentId);
      else sourceBackoff.current.clear();
      scheduler.current?.resetBackoff();
      if (visibleRef.current) void refresh(true);
    };
    const stopRecovered = subscribeRemoteRecovered((recoveredEnvironmentId) => {
      recover(recoveredEnvironmentId);
    });
    const stopSwitch = subscribeMachineSwitch(() => {
      recover();
    });
    return () => {
      stopRecovered();
      stopSwitch();
    };
  }, [refresh]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Pin this computer once it answers, so a short local outage cannot move planning to another server.
  useEffect(() => {
    if (!environmentId && coordinator && isLocalSyncMachine(coordinator))
      setCoordinatorEnvironmentId(coordinator.environmentId);
  }, [environmentId, coordinator, setCoordinatorEnvironmentId]);
  const planning = useMemo(
    () => new Map(data.planning.map((item) => [sprintTaskKey(item), item])),
    [data.planning],
  );
  // A sprint the task was created for but could not join, by task; kept until it lands.
  const intentFailures = useMemo(
    () => new Map((data.intentFailures ?? []).map((item) => [sprintTaskKey(item), item])),
    [data.intentFailures],
  );
  const requireCoordinator = () => {
    if (!coordinatorId || !supported)
      throw new Error("Reconnect or update the selected planning Host.");
    return coordinatorId;
  };
  // One identity per machine list: the board's filtered task lists are memoized on it.
  const taskRef = useCallback((task: BoardTask) => planningTaskRef(task, machines), [machines]);
  const plan = async (task: BoardTask, sprintId: string | null, storyPoints?: number | null) => {
    const id = requireCoordinator();
    const epoch = generation.current;
    if (task.stale) throw new Error("Reconnect this task's machine before changing its plan.");
    const ref = taskRef(task);
    if (!ref) throw new Error("This task's machine is not connected.");
    // A newly created task may not have reached the coordinator's source journal yet,
    // and the Host refuses planning once the machine's last sync is older than 60 s.
    const source = dataRef.current.sources.find(
      (entry) => entry.environmentId === ref.environmentId,
    );
    if (
      !knownTasks.current.has(sprintTaskKey(ref)) ||
      !source ||
      source.caughtUp === false ||
      Date.now() - source.syncedAt > PLAN_FRESH_MS
    )
      await read();
    if (epoch !== generation.current)
      throw new Error("The planning Host changed. Refresh before saving.");
    const previous = dataRef.current.planning.find(
      (item) => sprintTaskKey(item) === sprintTaskKey(ref),
    );
    const input = {
      ...ref,
      sprintId,
      ...(storyPoints === undefined ? {} : { storyPoints }),
      expectedRevision: previous?.revision ?? 0,
    };
    const signature = JSON.stringify(["plan", input]);
    try {
      const saved = await remoteRequest<SprintPlanItem>(id, "sprints.plan", {
        input: { ...input, requestId: requestId(signature) },
      });
      if (epoch === generation.current) {
        publication.current++;
        const savedKey = sprintTaskKey(saved);
        const next = {
          ...dataRef.current,
          planning: [
            ...dataRef.current.planning.filter((item) => sprintTaskKey(item) !== savedKey),
            saved,
          ],
          ...(dataRef.current.intentFailures
            ? {
                intentFailures: dataRef.current.intentFailures.filter(
                  (item) => sprintTaskKey(item) !== savedKey,
                ),
              }
            : {}),
        };
        dataRef.current = next;
        setBoardState((state) => patchedBoardState(state, boardKey, { data: next }));
        knownTasks.current.add(sprintTaskKey(ref));
      }
      requests.current.delete(`${effectiveEnvironment}:${signature}`);
      return saved;
    } catch (reason) {
      if (epoch === generation.current) void read(false);
      throw reason;
    }
  };
  const create = async (fields: SprintFields, targetEnvironmentId?: string) => {
    const targetMachine = targetEnvironmentId
      ? planningCoordinator(refs.current.machines, targetEnvironmentId)
      : coordinator;
    if (!targetMachine) throw new Error("Reconnect or update the selected planning Host.");
    const targetEnv = targetMachine.environmentId;
    if (targetMachine.id !== coordinatorId || !supported) {
      let caps: string[];
      try {
        caps = await machineCapabilities(targetMachine);
      } catch {
        throw new Error("Reconnect or update the selected planning Host.");
      }
      if (!caps.includes(HOST_SPRINTS))
        throw new Error("Reconnect or update the selected planning Host.");
    }
    const epoch = generation.current;
    const signature = JSON.stringify(["create", fields]);
    const operationId = requestId(signature, targetEnv);
    try {
      const saved = await remoteRequest<HostSprint>(targetMachine.id, "sprints.create", {
        input: { ...fields, id: operationId, requestId: operationId },
      });
      if (targetEnv !== effectiveEnvironment) setCoordinatorEnvironmentId(targetEnv);
      else if (epoch === generation.current) await read(false);
      requests.current.delete(`${targetEnv}:${signature}`);
      return saved;
    } catch (reason) {
      if (targetEnv === effectiveEnvironment && epoch === generation.current) await read(false);
      throw reason;
    }
  };
  const update = async (
    sprint: HostSprint,
    fields: Omit<SprintUpdateInput, "requestId" | "expectedRevision">,
  ) => {
    const epoch = generation.current;
    const signature = JSON.stringify(["update", sprint.id, sprint.revision, fields]);
    try {
      const saved = await remoteRequest<HostSprint>(requireCoordinator(), "sprints.update", {
        id: sprint.id,
        input: { ...fields, expectedRevision: sprint.revision, requestId: requestId(signature) },
      });
      if (epoch === generation.current) await read(false);
      requests.current.delete(`${effectiveEnvironment}:${signature}`);
      return saved;
    } catch (reason) {
      if (epoch === generation.current) await read(false);
      throw reason;
    }
  };
  const command = async (
    sprint: HostSprint,
    action: "start" | "complete" | "archive",
    options?: { rollover?: { taskKeys: string[]; targetSprintId: string | null } },
  ) => {
    const epoch = generation.current;
    const id = requireCoordinator();
    if (action === "start" || action === "complete") {
      const allowed = new Set(
        refs.current.allowedProjects?.map(sprintProjectKey) ??
          sprint.projects.map(sprintProjectKey),
      );
      if (
        sprint.partial ||
        !sprint.projects.every((project) => allowed.has(sprintProjectKey(project)))
      )
        throw new Error("Unlock all sprint projects before changing its lifecycle.");
      await read();
      if (epoch !== generation.current)
        throw new Error("The planning Host changed. Refresh before saving.");
      if (
        latestSync.current.epoch !== epoch ||
        latestSync.current.coordinatorError ||
        sprint.projects.some((project) => latestSync.current.failures[project.environmentId])
      )
        throw new Error(
          "Synchronize all sprint machines before starting or completing the sprint.",
        );
    }
    const signature = JSON.stringify([action, sprint.id, sprint.revision, options]);
    try {
      const saved = await remoteRequest<HostSprint>(id, `sprints.${action}`, {
        id: sprint.id,
        input: { ...options, expectedRevision: sprint.revision, requestId: requestId(signature) },
      });
      if (epoch === generation.current) await read(false);
      requests.current.delete(`${effectiveEnvironment}:${signature}`);
      return saved;
    } catch (reason) {
      if (epoch === generation.current) await read(false);
      throw reason;
    }
  };
  const report = (id: string) =>
    remoteRequest<SprintReport>(requireCoordinator(), "sprints.report", { id });
  const lifecycleIssue = (sprint: HostSprint): string | null => {
    if (!supported || !coordinator || error)
      return error ?? "Reconnect or update the selected planning Host.";
    for (const project of sprint.projects) {
      if (syncFailures[project.environmentId]) return syncFailures[project.environmentId];
      const source = data.sources.find((entry) => entry.environmentId === project.environmentId);
      if (
        !machines.some((machine) => machine.environmentId === project.environmentId) ||
        !source ||
        source.caughtUp === false ||
        Date.now() - source.syncedAt > 60_000 ||
        (source.visibleProjectIds && !source.visibleProjectIds.includes(project.projectId))
      )
        return "Synchronize all sprint machines before starting or completing the sprint.";
    }
    return null;
  };
  const setEpicContext = async (environmentId: string, epicId: string, sprintId: string | null) => {
    const epoch = generation.current;
    const contexts =
      (dataRef.current as SprintBoard & { contexts?: SprintEpicContext[] }).contexts ?? [];
    const previous = contexts.find(
      (item) => item.environmentId === environmentId && item.epicId === epicId,
    );
    const input = { environmentId, epicId, sprintId, expectedRevision: previous?.revision ?? 0 };
    const signature = JSON.stringify(["epicContext", input]);
    try {
      const saved = await remoteRequest<SprintEpicContext>(
        requireCoordinator(),
        "sprints.epicContext",
        { input: { ...input, requestId: requestId(signature) } },
      );
      if (epoch === generation.current) await read(false);
      requests.current.delete(`${effectiveEnvironment}:${signature}`);
      return saved;
    } catch (reason) {
      if (epoch === generation.current) await read(false);
      throw reason;
    }
  };
  return {
    sprints: data.sprints,
    planning,
    sources: data.sources,
    /** Epic planning contexts; an older planning Host sends none. */
    contexts: data.contexts ?? NO_CONTEXTS,
    /** Sprint intents that could not land, by `sprintTaskKey`; an older planning Host sends none. */
    intentFailures,
    loading,
    initialLoading: loading && !answered,
    error,
    syncErrors,
    syncFailures,
    supported,
    coordinator,
    machines,
    tasks,
    allowedProjects,
    coordinatorEnvironmentId: effectiveEnvironment,
    setCoordinatorEnvironmentId,
    refresh,
    plan,
    create,
    update,
    command,
    report,
    taskRef,
    setEpicContext,
    lifecycleIssue,
  };
}

export type SprintBoardController = ReturnType<typeof useSprintBoard>;
