import { HOST_MODEL_ROUTING } from "../../../shared/model/host-contracts/model-routing";
import { redactDiagnosticText } from "@bycoda/account-contracts";
import { invoke } from "@tauri-apps/api/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useForegroundQueryPolling, useQueryVisible } from "../../../shared/hooks/useQueryVisible";
import { useEffect, useMemo, useRef, useState } from "react";
import { errorText } from "../../../shared/lib/errors";
import {
  backgroundMachineFor,
  machineDisplayName,
  hostProjectFor,
  machineCapabilities,
  probeMachines,
} from "../../automations/public/hostMachines";
import { knownRemoteMachine, remoteRequest } from "../../connections/model/connections";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import {
  machineHidesView,
  readMachineIssue,
  useMachineAvailability,
} from "../../connections/public/machineAvailability";
import { useGracedFailure } from "../../connections/public/transientFailure";
import { useRemoteModelCatalog } from "../../connections/model/useRemoteModelCatalog";
import { crewHasRunningWork } from "./crewPresentation";
import type {
  HostModelCatalog,
  HostProject,
  RemoteMachine,
} from "../../connections/model/protocol";
import type { HostTask } from "../../tasks/model/hostTasks";
import {
  HOST_CREWS,
  HOST_CREW_TASKS,
  HOST_CREW_DELETE,
  HOST_CREW_RUN_DELETE,
  HOST_CREW_AGENT_GROUPS,
  HOST_CREW_AGENT_GROUP_UPDATE,
  HOST_CREW_ACCESS,
  HOST_CREW_IDENTITY,
  HOST_CREW_TOOLS,
  type CrewDefinition,
  type CrewRun,
  type SavedCrewAgent,
} from "./crew";

/**
 * A run as `crews.list` or `crews.get` returns it. Both omit `launch` and
 * `pendingDelivery` and blank member instructions. `crews.list` clips long
 * message previews at grapheme boundaries (`CREW_LIST_MESSAGE_LIMIT`) with
 * `previewTruncated: true`; `crews.get` returns the full stored message text.
 * `definition` is the team snapshot taken when the work started.
 */
export type CrewRunView = CrewRun & {
  tasks: HostTask[];
  coordinatorStatus?: "idle" | "running" | "interrupted";
};
export type ProjectCrews = {
  taskExecutionSupported?: boolean;
  /** Older hosts keep every saved crew; delete needs this host capability. */
  deleteSupported?: boolean;
  agentDeleteRevisionSupported?: boolean;
  runDeleteSupported?: boolean;
  /** Older hosts drop member groups and library sources, so their controls stay hidden. */
  groupsSupported?: boolean;
  /** Group rename/delete is one atomic Host call; older hosts could only split a group, so the controls stay hidden. */
  groupUpdateSupported?: boolean;
  accessSupported?: boolean;
  /** Older hosts drop member handles and avatar choices, so their controls stay hidden. */
  identitySupported?: boolean;
  /** Older hosts drop member tool profiles, so the Tools section stays hidden. */
  toolsSupported?: boolean;
  /** Whether this Host supports shared model routing choices. */
  modelPoolsSupported?: boolean;
  machine: RemoteMachine;
  project: HostProject;
  definitions: CrewDefinition[];
  agents: SavedCrewAgent[];
  runs: CrewRunView[];
  historyNextCursor?: string;
  catalog: HostModelCatalog;
  catalogError?: string;
};
/** What the fast `crews.list` query holds; the catalog is merged in from its own read. */
type CrewsSnapshot = Omit<ProjectCrews, "catalog" | "catalogError">;
const EMPTY_CATALOG: HostModelCatalog = { models: {}, errors: {} };
/** Keep partial activity and the machines that could not report, including capability probe failures. */
export async function requestCrewHosts<T>(
  capability: string,
  method: string,
  params: Record<string, unknown>,
) {
  const reach = await probeMachines(capability);
  const machines = reach.capable;
  const issue = (machine: RemoteMachine, failure: unknown) => ({
    machineId: machine.id,
    machineName: machineDisplayName(machine),
    environmentId: machine.environmentId,
    failure,
  });
  const failures = reach.unreachableMachines.map((machine) =>
    issue(
      machine,
      reach.unreachableFailures?.[machine.id] ?? reach.unreachableErrors?.[machine.id],
    ),
  );
  const settled = await Promise.allSettled(
    machines.map(async (machine) => ({
      machineId: machine.id,
      result: await remoteRequest<T>(machine.id, method, params),
    })),
  );
  const results = settled.flatMap((entry, index) => {
    if (entry.status === "fulfilled") return [entry.value];
    failures.push(issue(machines[index]!, entry.reason));
    return [];
  });
  return { results, failures };
}
export function useProjectCrews(cwd: string, enabled = true) {
  const [older, setOlder] = useState<CrewRunView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null | undefined>();
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<unknown>();
  const historyGeneration = useRef(0);
  const firstCursor = useRef<string | undefined>(undefined);
  useEffect(() => {
    historyGeneration.current++;
    firstCursor.current = undefined;
    setOlder((previous) => (previous.length ? [] : previous));
    setNextCursor(undefined);
    setHistoryLoading(false);
    setHistoryError(undefined);
  }, [cwd]);
  const client = useQueryClient();
  const key = [HOST_CREWS, cwd];
  const availability = useMachineAvailability(cwd);
  const canRead = enabled && !!cwd && cwd !== "~" && availability.available;
  const visible = useQueryVisible();
  const query = useQuery({
    queryKey: key,
    enabled: canRead && visible,
    queryFn: async (): Promise<CrewsSnapshot> => {
      // Read the owning machine directly so a capability request's failure keeps its
      // reason and is not mistaken for a Host that lacks Crew support.
      const machines = await invoke<RemoteMachine[]>("remote_machines");
      const machine = backgroundMachineFor(machines, cwd);
      if (!machine) throw new Error("Update and connect this project's host to use Crews.");
      const capabilities = await machineCapabilities(machine);
      if (!capabilities.includes(HOST_CREWS))
        throw new Error("Update and connect this project's host to use Crews.");
      const project = await hostProjectFor(machine, cwd);
      // The model catalog is not read here: it changes far more slowly than run state and
      // has its own scoped read (`useRemoteModelCatalog`) below.
      const state = await remoteRequest<
        Pick<ProjectCrews, "definitions" | "runs" | "agents" | "historyNextCursor">
      >(machine.id, "crews.list", { projectId: project.id, historyLimit: 40 });
      return {
        machine,
        project,
        ...state,
        taskExecutionSupported: capabilities.includes(HOST_CREW_TASKS),
        deleteSupported: capabilities.includes(HOST_CREW_DELETE),
        agentDeleteRevisionSupported: capabilities.includes("crews.agent.delete-revision.v1"),
        runDeleteSupported: capabilities.includes(HOST_CREW_RUN_DELETE),
        groupsSupported: capabilities.includes(HOST_CREW_AGENT_GROUPS),
        groupUpdateSupported: capabilities.includes(HOST_CREW_AGENT_GROUP_UPDATE),
        accessSupported: capabilities.includes(HOST_CREW_ACCESS),
        identitySupported: capabilities.includes(HOST_CREW_IDENTITY),
        toolsSupported: capabilities.includes(HOST_CREW_TOOLS),
        modelPoolsSupported: capabilities.includes(HOST_MODEL_ROUTING),
      };
    },
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const active = query.data?.runs.some((run) => run.status === "active" || crewHasRunningWork(run));
  useForegroundQueryPolling(query.refetch, active ? 5_000 : 15_000, canRead, active);
  const listFailure = useGracedFailure({
    error: canRead ? query.error : undefined,
    retry: () => query.refetch({ cancelRefetch: false }),
    loading: query.isFetching,
    scope: cwd,
  });
  const machine = query.data?.machine;
  const project = query.data?.project;
  const catalogRead = useRemoteModelCatalog({
    scope: {
      machineId: machine?.id ?? "",
      environmentId: machine?.environmentId ?? "",
      projectId: project?.id ?? "",
    },
    enabled: canRead && !!machine && !!project,
    hostEnvironmentId: machine?.environmentId,
    // Pinned to the machine's environment, like every other read of this Host.
    request: <T>(method: string, params: unknown = {}) =>
      remoteRequest<T>(machine!.id, method, params, false, false, machine!.environmentId),
  });
  // A remembered catalog that could not be refreshed is not trusted for model choices.
  const catalog =
    catalogRead.catalog && !(catalogRead.error && catalogRead.stale)
      ? catalogRead.catalog
      : EMPTY_CATALOG;
  const { visibleError: catalogError } = useGracedFailure({
    error: catalogRead.error,
    loading: catalogRead.loading,
    scope: cwd,
  });
  useEffect(() => {
    if (firstCursor.current === query.data?.historyNextCursor) return;
    firstCursor.current = query.data?.historyNextCursor;
    historyGeneration.current++;
    setNextCursor(undefined);
    setHistoryLoading(false);
    setHistoryError(undefined);
  }, [query.data?.historyNextCursor]);
  const call = async <T = unknown>(action: string, input: Record<string, unknown>): Promise<T> => {
    const data = query.data;
    if (!data) throw new Error("Crew host is not connected");
    try {
      const result = await remoteRequest<T>(
        data.machine.id,
        action,
        { ...input, projectId: data.project.id },
        false,
        true,
      );
      // Older work loaded by paging is not on the refetched first page, so drop a deleted run here.
      if (action === "crews.deleteRun")
        setOlder((previous) => previous.filter((run) => run.id !== input.runId));
      return result;
    } finally {
      // Stop can pause the crew before a provider cancellation fails.
      // Refresh that authoritative partial result without retrying the mutation.
      // The managed-session feed backs off idle projects, so refresh it too: this app's own runs lock at once.
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: [HOST_CREWS, "managed", cwd] }),
      ]);
    }
  };
  const loadMoreHistory = async () => {
    const data = query.data;
    const cursor = nextCursor === undefined ? data?.historyNextCursor : nextCursor;
    if (!data || !cursor || historyLoading) return;
    const generation = historyGeneration.current;
    setHistoryLoading(true);
    setHistoryError(undefined);
    try {
      const page = await remoteRequest<Pick<ProjectCrews, "runs" | "historyNextCursor">>(
        data.machine.id,
        "crews.list",
        { projectId: data.project.id, historyLimit: 40, historyCursor: cursor },
      );
      if (generation !== historyGeneration.current) return;
      setOlder((previous) => {
        const rows = new Map(previous.map((run) => [run.id, run]));
        for (const run of page.runs) if (run.status === "finished") rows.set(run.id, run);
        return [...rows.values()];
      });
      setNextCursor(page.historyNextCursor ?? null);
    } catch (reason) {
      if (generation === historyGeneration.current) setHistoryError(reason);
    } finally {
      if (generation === historyGeneration.current) setHistoryLoading(false);
    }
  };
  const historyFailure = useGracedFailure({
    error: canRead ? historyError : undefined,
    retry: loadMoreHistory,
    loading: historyLoading,
    scope: cwd,
  });
  // Keep this memo: one object per fetched result. Effects keyed on `data` must not
  // run on every render; on a remote project that re-rendered the sidebar forever
  // (React #185, the Mac crash). crewClient.test.ts guards it.
  const environmentId = parseRemotePath(cwd)?.environmentId;
  const issue =
    environmentId && enabled
      ? readMachineIssue(environmentId, listFailure.visibleError ? query.error : undefined)
      : undefined;
  const hidden =
    machineHidesView(availability, !!query.data) ||
    (issue && !issue.retrying && issue.reason !== "offline");
  const fresh = hidden ? undefined : query.data;
  const data = useMemo(
    () =>
      fresh && {
        ...fresh,
        catalog,
        catalogError,
        runs: [
          ...fresh.runs,
          ...older.filter((run) => !fresh.runs.some((current) => current.id === run.id)),
        ],
      },
    [fresh, older, catalog, catalogError],
  );
  return {
    ...query,
    data,
    connectionIssue:
      environmentId && issue
        ? {
            environmentId,
            machineName: knownRemoteMachine(environmentId)?.name ?? machine?.name ?? environmentId,
            machineId: machine?.id,
            failure: query.error,
            issue,
          }
        : undefined,
    visibleError: listFailure.visibleError
      ? redactDiagnosticText(listFailure.visibleError)
      : undefined,
    errorDetails:
      listFailure.visibleError && query.error
        ? redactDiagnosticText(errorText(query.error))
        : undefined,
    pendingFailure: listFailure.pending,
    /** Explicit retry of the model catalog only; `refetch` reads the crew list only. */
    refreshCatalog: catalogRead.refresh,
    call,
    loadMoreHistory,
    historyLoading: historyLoading || historyFailure.pending,
    historyError: historyFailure.visibleError,
    hasMoreHistory: !!(nextCursor === undefined ? query.data?.historyNextCursor : nextCursor),
  };
}
