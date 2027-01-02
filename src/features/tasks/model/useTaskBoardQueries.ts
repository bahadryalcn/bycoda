import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import {
  useForegroundQueryFamilyPolling,
  useQueryVisible,
} from "../../../shared/hooks/useQueryVisible";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import type { RemoteMachine } from "../../connections";
import { isLocalSyncMachine, thisComputerFirst } from "../../connections/public/localSync";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { hostProjectCwd } from "../../automations/model/hostAutomationClient";
import { projectDisplayName } from "../../projects/model/projectNames";
import { taskProjectIdentity } from "./taskBoardScope";
import {
  machineCapabilities,
  machineProjects,
  invalidateMachineSnapshot,
} from "../../automations/model/machineSnapshot";
import {
  type MachineResult,
  failedMachineNames,
  machineDisplayName,
  staleMachineNames,
} from "../../automations/model/machineResults";
import {
  listBoardTaskResults,
  missingMachinesNotice,
  rememberBoardTasks,
  subscribeBoardTaskChanges,
  type BoardTask,
} from "./taskClient";
import { listBoardEpicResults, rememberBoardEpic, type BoardEpic } from "./epicClient";
import { listBoardStewardResults, rememberBoardSteward, type BoardSteward } from "./stewardClient";
import { listMachineLimits, type MachineLimits } from "./settingsClient";
import { HOST_TASKS, HOST_TASKS_TODO } from "./hostTasks";
import { HOST_EPICS } from "./hostEpics";
import { WORK_COMPOSE_CAPABILITY } from "../../../shared/model/host-contracts/work-draft";
import { HOST_STEWARDS } from "./hostStewards";
import { HOST_SETTINGS } from "./hostSettings";
import { describeRemoteError } from "../../connections/public/remoteFailure";
import { subscribeMachineSwitch } from "../../connections/public/machineAvailability";
import { subscribeRemoteRecovered } from "../../connections/public/remoteHealth";
import {
  classifyFailureLifetime,
  useGracedFailure,
} from "../../connections/public/transientFailure";
import { t } from "../../../shared/i18n";
import type { WorkMachineIssueInput } from "../public/WorkConnectionNotice";

const EMPTY_MACHINES: RemoteMachine[] = [];
const TASK_BOARD_QUERY_KEY = ["task-board"] as const;
const TASK_BOARD_POLL_MS = 15_000;
const identity = (machine: RemoteMachine) =>
  [machine.id, machine.environmentId, machine.endpoint, isLocalSyncMachine(machine)] as const;
type Description = { capabilities: string[]; error?: unknown };
// Combine tracks data rather than polling timestamps/fetchStatus. Unchanged host
// answers keep the combined result reference through Query's structural sharing.
function combine<T>(
  results: { data: T | undefined; isPending: boolean; isFetching: boolean; error: Error | null }[],
) {
  return results.map(({ data, isPending, isFetching, error }) => ({
    data,
    isPending,
    isFetching,
    error,
  }));
}
function useMachineReads<T>(
  machines: RemoteMachine[],
  descriptions: { data: Description | undefined }[],
  capability: string,
  kind: string,
  visible: boolean,
  read: (machine: RemoteMachine, reachable: boolean) => Promise<T>,
) {
  return useQueries({
    queries: machines.map((machine, index) => {
      const description = descriptions[index]?.data;
      const retained = kind === "projects" || kind === "limits";
      return {
        queryKey: [
          "task-board",
          ...identity(machine),
          kind,
          ...(retained ? [] : [description?.error ? "unreachable" : "reachable"]),
        ],
        queryFn: () => read(machine, !description?.error),
        enabled:
          visible &&
          !!description &&
          (retained
            ? !description.error && description.capabilities.includes(capability)
            : !!description.error || description.capabilities.includes(capability)),
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        retry: false,
      };
    }),
    combine: combine<T>,
  });
}

/** Independent machine/list keys let a fast host publish before a slow peer.
 * Reads retain taskClient's etags, last-good data and machine identity guards. */
export function useTaskBoardQueries(
  projectScope = "all",
  { planningCatalog = false, stewardCatalog = false } = {},
) {
  const client = useQueryClient();
  const visible = useQueryVisible();
  useForegroundQueryFamilyPolling(TASK_BOARD_QUERY_KEY, TASK_BOARD_POLL_MS);
  const forceCapabilities = useRef(new Set<string>());
  const forceTasks = useRef(new Set<string>());
  const inventory = useQuery({
    queryKey: ["task-board", "inventory"],
    queryFn: async () => {
      const result = await invoke<RemoteMachine[]>("remote_machines");
      if (!Array.isArray(result)) throw new Error("The machine inventory could not be read.");
      return thisComputerFirst(result);
    },
    enabled: visible,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const machines = useMemo(() => {
    const all = inventory.data ?? EMPTY_MACHINES;
    if (projectScope === "all") return all;
    if (projectScope.startsWith("path:")) {
      const remote = parseRemotePath(projectScope.slice(5));
      return all.filter((machine) =>
        remote ? machine.environmentId === remote.environmentId : isLocalSyncMachine(machine),
      );
    }
    try {
      const [environmentId] = JSON.parse(projectScope);
      return all.filter((machine) => machine.environmentId === environmentId);
    } catch {
      return EMPTY_MACHINES;
    }
  }, [inventory.data, projectScope]);
  // Planning authority and project permissions are independent of visible task scope.
  // Only cheap descriptions/project catalogs use this inventory; collections stay scoped.
  const catalogMachines = planningCatalog ? (inventory.data ?? EMPTY_MACHINES) : machines;
  const catalogDescriptions = useQueries({
    queries: catalogMachines.map((machine) => ({
      queryKey: ["task-board", ...identity(machine), "capabilities"],
      queryFn: async (): Promise<Description> => {
        try {
          return {
            capabilities: await machineCapabilities(
              machine,
              forceCapabilities.current.delete(machine.id),
            ),
          };
        } catch (reason) {
          return {
            capabilities:
              client.getQueryData<Description>(["task-board", ...identity(machine), "capabilities"])
                ?.capabilities ?? [],
            error: reason,
          };
        }
      },
      enabled: visible,
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: false,
    })),
    combine: combine<Description>,
  });
  const descriptions = useMemo(
    () =>
      machines.map(
        (machine) =>
          catalogDescriptions[catalogMachines.findIndex((entry) => entry.id === machine.id)],
      ),
    [machines, catalogMachines, catalogDescriptions],
  );
  const tasks = useMachineReads(
    machines,
    descriptions,
    HOST_TASKS,
    "tasks",
    visible,
    (machine, reachable) => {
      const force = forceTasks.current.delete(machine.id);
      return listBoardTaskResults(reachable ? [machine] : [], reachable ? [] : [machine], force);
    },
  );
  const epics = useMachineReads(
    machines,
    descriptions,
    HOST_EPICS,
    "epics",
    visible,
    (machine, reachable) =>
      listBoardEpicResults(reachable ? [machine] : [], reachable ? [] : [machine]),
  );
  const stewardMachines = stewardCatalog ? catalogMachines : machines;
  const stewardDescriptions = stewardCatalog ? catalogDescriptions : descriptions;
  const stewards = useMachineReads(
    stewardMachines,
    stewardDescriptions,
    HOST_STEWARDS,
    "stewards",
    visible,
    (machine, reachable) =>
      listBoardStewardResults(reachable ? [machine] : [], reachable ? [] : [machine]),
  );
  const limits = useMachineReads(
    machines,
    descriptions,
    HOST_SETTINGS,
    "limits",
    visible,
    (machine, reachable) =>
      reachable ? listMachineLimits([machine]) : Promise.reject(new Error("Machine unavailable")),
  );
  const projects = useMachineReads(
    catalogMachines,
    catalogDescriptions,
    HOST_TASKS,
    "projects",
    visible,
    async (machine, reachable) => {
      if (!reachable) throw new Error("Machine unavailable");
      const rows = await machineProjects(machine);
      if (!Array.isArray(rows)) throw new Error("The machine sent projects this app cannot read.");
      return rows.map((project) => ({
        key: taskProjectIdentity(machine.environmentId, project.id),
        environmentId: machine.environmentId,
        projectId: project.id,
        machineId: machine.id,
        machineName: machine.name,
        cwd: hostProjectCwd(machine, project),
        name: project.name || projectDisplayName(project.cwd),
      }));
    },
  );
  const subscriptionKey = JSON.stringify(machines.map(identity));
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Invalidate the task board immediately when saved machines change, a machine switch toggles, or a remote machine recovers.
  useEffect(() => {
    const changed = () => void client.invalidateQueries({ queryKey: ["task-board"] });
    const invalidateEnv = (environmentId?: string) => {
      const targets = environmentId
        ? catalogMachines.filter((machine) => machine.environmentId === environmentId)
        : catalogMachines;
      for (const machine of targets) {
        invalidateMachineSnapshot(machine.id);
        forceCapabilities.current.add(machine.id);
        forceTasks.current.add(machine.id);
      }
      if (!environmentId || targets.length === 0) {
        void client.invalidateQueries({ queryKey: ["task-board"] });
        return;
      }
      const ids = new Set(targets.map((machine) => machine.id));
      void client.invalidateQueries({
        predicate: (query) =>
          query.queryKey[0] === "task-board" &&
          typeof query.queryKey[1] === "string" &&
          ids.has(query.queryKey[1]),
      });
    };
    const stopRecovered = subscribeRemoteRecovered((environmentId) => invalidateEnv(environmentId));
    const stopSwitch = subscribeMachineSwitch(() => invalidateEnv());
    window.addEventListener("bycoda:remote-machines", changed);
    return () => {
      stopRecovered();
      stopSwitch();
      window.removeEventListener("bycoda:remote-machines", changed);
    };
  }, [client, catalogMachines]);
  const refresh = useCallback(
    async (force = false, machineId?: string) => {
      const selected = machines.filter((machine) => !machineId || machine.id === machineId);
      const selectedCatalog = catalogMachines.filter(
        (machine) => !machineId || machine.id === machineId,
      );
      if (force) {
        selectedCatalog.forEach((machine) => {
          invalidateMachineSnapshot(machine.id);
          forceCapabilities.current.add(machine.id);
        });
        selected.forEach((machine) => forceTasks.current.add(machine.id));
      }
      await client.invalidateQueries(
        {
          predicate: (query) =>
            query.queryKey[0] === "task-board" &&
            (query.queryKey[1] === "inventory" ||
              selected.some((machine) => query.queryKey[1] === machine.id) ||
              ((query.queryKey[5] === "capabilities" ||
                query.queryKey[5] === "projects" ||
                (stewardCatalog && query.queryKey[5] === "stewards")) &&
                selectedCatalog.some((machine) => query.queryKey[1] === machine.id))),
        },
        { cancelRefetch: false },
      );
    },
    [client, machines, catalogMachines, stewardCatalog],
  );
  const taskResults = useMemo(() => tasks.flatMap((result) => result.data ?? []), [tasks]);
  const epicResults = useMemo(() => epics.flatMap((result) => result.data ?? []), [epics]);
  const stewardResults = useMemo(() => stewards.flatMap((result) => result.data ?? []), [stewards]);
  const results = useMemo(
    () => [...taskResults, ...epicResults, ...stewardResults],
    [taskResults, epicResults, stewardResults],
  );
  const resultFailure = useCallback(
    (result: MachineResult<unknown>) =>
      result.status === "error"
        ? (descriptions[machines.findIndex((machine) => machine.id === result.machineId)]?.data
            ?.error ??
          result.failure ??
          result.error ??
          "Request failed")
        : undefined,
    [descriptions, machines],
  );
  const firstTransient = [
    inventory.error,
    ...catalogDescriptions.map((result) => result.data?.error),
    ...results.map(resultFailure),
    ...limits.map((result) => result.error),
    ...projects.map((result) => result.error),
  ].find((error) => error != null && classifyFailureLifetime(error) === "transient");
  const grace = useGracedFailure({
    error: visible ? firstTransient : undefined,
    retry: refresh,
    scope: projectScope,
  });
  // Capable machine lists change only with the inventory or capabilities, so a
  // confirmed mutation patching one collection does not re-key machine consumers.
  const capableMachines = useMemo(() => {
    const capable = (capability: string) =>
      machines.filter((_, index) => descriptions[index]?.data?.capabilities.includes(capability));
    return {
      machines: capable(HOST_TASKS),
      planningMachines: catalogMachines.filter((_, index) =>
        catalogDescriptions[index]?.data?.capabilities.includes(HOST_TASKS),
      ),
      todoCapable: capable(HOST_TASKS_TODO),
      epicCapable: capable(HOST_EPICS),
      composeCapable: machines.filter((_, index) => {
        const capabilities = descriptions[index]?.data?.capabilities;
        return capabilities?.includes(HOST_TASKS) && capabilities.includes(WORK_COMPOSE_CAPABILITY);
      }),
      stewardCapable: stewardMachines.filter((_, index) =>
        stewardDescriptions[index]?.data?.capabilities.includes(HOST_STEWARDS),
      ),
      limitCapable: capable(HOST_SETTINGS),
    };
  }, [
    machines,
    descriptions,
    catalogMachines,
    catalogDescriptions,
    stewardMachines,
    stewardDescriptions,
  ]);
  const board = useMemo(() => {
    const quiet = (error: unknown) =>
      error != null && grace.pending && classifyFailureLifetime(error) === "transient";
    const message = (error: unknown) =>
      error != null && !quiet(error) ? describeRemoteError(error).message : undefined;
    const rows = <T extends { stale?: boolean }>(records: MachineResult<T>[]) =>
      records.flatMap((record) =>
        record.stale && quiet(resultFailure(record))
          ? record.data.map((item) => ({ ...item, pendingRefresh: true }))
          : record.data,
      );
    const limitData = limits.flatMap((result, index) => {
      const failure = result.error ?? descriptions[index]?.data?.error;
      return (result.data ?? []).map((entry) => ({
        ...entry,
        stale: failure != null,
        pendingRefresh: quiet(failure),
      }));
    });
    const pending =
      grace.pending ||
      inventory.isPending ||
      inventory.isFetching ||
      descriptions.some((result) => result.isPending || result.isFetching) ||
      stewards.some(({ isPending, isFetching }, index) => {
        const description = stewardDescriptions[index]?.data;
        return (
          !description?.error &&
          description?.capabilities.includes(HOST_STEWARDS) &&
          (isPending || isFetching)
        );
      }) ||
      machines.some((_, index) => {
        const caps = descriptions[index]?.data?.capabilities ?? [];
        return [
          [HOST_TASKS, tasks],
          [HOST_EPICS, epics],
          [HOST_SETTINGS, limits],
          [
            HOST_TASKS,
            machines.map(
              (machine) => projects[catalogMachines.findIndex((entry) => entry.id === machine.id)],
            ),
          ],
        ].some(
          ([cap, reads]) =>
            !descriptions[index]?.data?.error &&
            caps.includes(cap as string) &&
            (reads as { isPending: boolean; isFetching: boolean }[])[index] &&
            ((reads as { isPending: boolean; isFetching: boolean }[])[index].isPending ||
              (reads as { isPending: boolean; isFetching: boolean }[])[index].isFetching),
        );
      });
    const unreachable = machines
      .filter((_, index) => message(descriptions[index]?.data?.error))
      .map(machineDisplayName);
    const outdated = machines
      .filter(
        (_, index) =>
          descriptions[index]?.data &&
          !descriptions[index].data!.error &&
          !descriptions[index].data!.capabilities.includes(HOST_TASKS),
      )
      .map(machineDisplayName);
    const failedResults = results.filter((result) => !!message(resultFailure(result)));
    const problems = failedResults.map(
      (result) => `${result.machineName}: ${message(resultFailure(result))}`,
    );
    descriptions.forEach((result, index) => {
      const detail = message(result.data?.error);
      if (detail) problems.push(`${machines[index].name}: ${detail}`);
    });
    const limitErrors = limits.flatMap((result, index) => {
      // Whole-machine outages are already reported via `machineIssues` / Connection issue.
      // Only report an independent daily-limit error when the machine itself is reachable.
      if (descriptions[index]?.data?.error != null) return [];
      const error = message(result.error);
      return error
        ? [{ machineId: machines[index].id, machineName: machines[index].name, error }]
        : [];
    });
    problems.push(...limitErrors.map((entry) => `${entry.machineName}: ${entry.error}`));
    projects.forEach((result, index) => {
      const detail = message(result.error);
      if (detail) problems.push(`${catalogMachines[index].name}: ${detail}`);
    });
    const labelFor = (machine: RemoteMachine) =>
      isLocalSyncMachine(machine) ? t("This computer") : machine.name;
    const machineIssues: WorkMachineIssueInput[] = [];
    const answeredMachineIds: string[] = [];
    machines.forEach((machine, index) => {
      const desc = descriptions[index]?.data;
      const machineTask = taskResults.find((entry) => entry.machineId === machine.id);
      const machineFailed = failedResults.find((entry) => entry.machineId === machine.id);
      const hasCachedData = results.some(
        (entry) => entry.machineId === machine.id && entry.stale && entry.data.length > 0,
      );
      if (machineTask?.status === "ok") answeredMachineIds.push(machine.id);
      if (desc?.error && message(desc.error)) {
        machineIssues.push({
          machineId: machine.id,
          environmentId: machine.environmentId,
          machineName: labelFor(machine),
          failure: desc.error,
          hasCachedData,
        });
      } else if (desc && !desc.error && !desc.capabilities.includes(HOST_TASKS)) {
        machineIssues.push({
          machineId: machine.id,
          environmentId: machine.environmentId,
          machineName: labelFor(machine),
          outdated: true,
          hasCachedData: false,
        });
      } else if (machineFailed) {
        machineIssues.push({
          machineId: machine.id,
          environmentId: machine.environmentId,
          machineName: labelFor(machine),
          failure: resultFailure(machineFailed),
          hasCachedData,
        });
      }
    });
    const taskError =
      message(inventory.error) ||
      taskResults.map((result) => message(resultFailure(result))).find(Boolean) ||
      (unreachable.length || outdated.length
        ? missingMachinesNotice({ unreachable, outdated })
        : undefined);
    for (const name of outdated)
      problems.push(`${name}: update ${PRODUCT_IDENTITY.displayName} Host to refresh its board`);
    const error =
      message(inventory.error) ??
      (problems.length
        ? `Some machine data could not be refreshed: ${[...new Set(problems)].join("; ")}`
        : undefined);
    return {
      ...capableMachines,
      tasks: rows(taskResults),
      epics: rows(epicResults),
      stewards: rows(stewardResults),
      limits: limitData,
      limitErrors,
      projects: projects.flatMap((result) => result.data ?? []),
      taskError,
      pending,
      error,
      machineIssues,
      answeredMachineIds,
      hasTaskAnswer: taskResults.some((result) => result.status === "ok" || result.data.length > 0),
      notice: missingMachinesNotice(
        {
          outdated,
          unreachable: [...new Set([...unreachable, ...failedMachineNames(failedResults)])],
        },
        staleMachineNames(failedResults),
      ),
    };
  }, [
    machines,
    catalogMachines,
    descriptions,
    capableMachines,
    tasks,
    epics,
    stewards,
    stewardDescriptions,
    limits,
    projects,
    inventory.isPending,
    inventory.isFetching,
    inventory.error,
    taskResults,
    epicResults,
    stewardResults,
    results,
    resultFailure,
    grace.pending,
  ]);
  // Change subscriptions start after the first read and then follow only the
  // machine set. Re-subscribing on every poll restarted each change channel,
  // whose first message invalidated tasks again and kept the board refreshing.
  const [initialReadReady, setInitialReadReady] = useState(false);
  if (!initialReadReady && !board.pending) setInitialReadReady(true);
  useEffect(() => {
    if (!initialReadReady) return;
    const releases = machines.map((machine) =>
      subscribeBoardTaskChanges([machine], () => {
        void client.invalidateQueries({ queryKey: ["task-board", ...identity(machine), "tasks"] });
      }),
    );
    return () => releases.forEach((release) => release());
  }, [client, subscriptionKey, initialReadReady]);
  /** Patches one machine's cached list. Reads that started before the
   * confirmed mutation are cancelled first, so an older host answer cannot put
   * the previous state back; the query cache stays the only collection owner. */
  const patchMachine = useCallback(
    <T>(machineId: string, kind: string, patch: (current: T) => T) => {
      const machine = catalogMachines.find((entry) => entry.id === machineId);
      if (!machine) return;
      const scope = ["task-board", ...identity(machine), kind];
      const filter = {
        predicate: (query: { queryKey: readonly unknown[] }) =>
          scope.every((part, index) => query.queryKey[index] === part),
      };
      void client.cancelQueries(filter);
      client.setQueriesData<T>(filter, (current) =>
        current === undefined ? current : patch(current),
      );
    },
    [client, catalogMachines],
  );
  const putItems = useCallback(
    <T extends { id: string }>(machineId: string, kind: string, saved: readonly T[]) =>
      patchMachine<MachineResult<T>[]>(machineId, kind, (results) =>
        results.map((result) => ({
          ...result,
          data: [
            ...result.data.filter((item) => !saved.some((entry) => entry.id === item.id)),
            ...saved,
          ],
        })),
      ),
    [patchMachine],
  );
  const putTasks = useCallback(
    (saved: readonly BoardTask[]) => {
      rememberBoardTasks(saved);
      const machineIds = new Set(saved.map((task) => task.machineId));
      for (const machineId of machineIds)
        putItems(
          machineId,
          "tasks",
          saved.filter((task) => task.machineId === machineId),
        );
    },
    [putItems],
  );
  const putTask = useCallback((saved: BoardTask) => putTasks([saved]), [putTasks]);
  const removeTask = useCallback(
    (removed: BoardTask) => {
      rememberBoardTasks([], removed);
      patchMachine<MachineResult<BoardTask>[]>(removed.machineId, "tasks", (results) =>
        results.map((result) => ({
          ...result,
          data: result.data.filter(
            (task) => task.id !== removed.id || task.projectId !== removed.projectId,
          ),
        })),
      );
    },
    [patchMachine],
  );
  const putEpic = useCallback(
    (saved: BoardEpic) => {
      rememberBoardEpic(saved);
      putItems(saved.machineId, "epics", [saved]);
    },
    [putItems],
  );
  const removeEpic = useCallback(
    (removed: BoardEpic) => {
      rememberBoardEpic(removed, true);
      patchMachine<MachineResult<BoardEpic>[]>(removed.machineId, "epics", (results) =>
        results.map((result) => ({
          ...result,
          data: result.data.filter((epic) => epic.id !== removed.id),
        })),
      );
    },
    [patchMachine],
  );
  const putSteward = useCallback(
    (saved: BoardSteward) => {
      rememberBoardSteward(saved);
      putItems(saved.machineId, "stewards", [saved]);
    },
    [putItems],
  );
  const removeSteward = useCallback(
    (removed: BoardSteward) => {
      rememberBoardSteward(removed, true);
      patchMachine<MachineResult<BoardSteward>[]>(removed.machineId, "stewards", (results) =>
        results.map((result) => ({
          ...result,
          data: result.data.filter((steward) => steward.id !== removed.id),
        })),
      );
    },
    [patchMachine],
  );
  /** Replaces a machine's limits with the state its host just acknowledged. */
  const putLimits = useCallback(
    (saved: MachineLimits) =>
      patchMachine<MachineLimits[]>(saved.machineId, "limits", (entries) =>
        entries.map((entry) => (entry.machineId === saved.machineId ? saved : entry)),
      ),
    [patchMachine],
  );
  return {
    board,
    refresh,
    putTask,
    putTasks,
    removeTask,
    putEpic,
    removeEpic,
    putSteward,
    removeSteward,
    putLimits,
  };
}
