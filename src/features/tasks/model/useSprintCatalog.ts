import { useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { t } from "../../../shared/i18n";
import {
  useForegroundQueryFamilyPolling,
  useQueryVisible,
} from "../../../shared/hooks/useQueryVisible";
import { machineCapabilities } from "../../automations/public/hostMachines";
import { remoteRequest } from "../../connections/public/connections";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import type { RemoteMachine } from "../../connections";
import { HOST_SPRINTS, type HostSprint, type SprintBoard } from "./hostSprints";

export type SprintCatalogSource = {
  machine: RemoteMachine;
  sprints: HostSprint[];
  /** The read did not succeed, so these sprints may be stale or missing. */
  failed: boolean;
  /** What to show for the failure; null for a success or a passing transport blip the shared connection notice already covers. */
  error: string | null;
  /** True while this source's sprint list read is currently in flight. */
  isFetching?: boolean;
  /** Refetches this source immediately without cancelling an already-running read. */
  refetch?: () => Promise<unknown>;
};

export const SPRINT_CATALOG_QUERY_KEY = ["sprint-catalog"] as const;

/** Catalog reads retain original planning authority and never ingest into another Host. */
export async function readSprintCatalogSource(
  machine: RemoteMachine,
): Promise<SprintCatalogSource> {
  try {
    if (!(await machineCapabilities(machine)).includes(HOST_SPRINTS))
      return {
        machine,
        sprints: [],
        failed: true,
        error: t("Update this server to view its sprints."),
      };
    const board = await remoteRequest<SprintBoard>(machine.id, "sprints.list");
    return { machine, sprints: board.sprints, failed: false, error: null };
  } catch (reason) {
    // A transient transport error stays a failure (the sprints stay unavailable and the
    // query keeps its stale answer) but shows no text of its own.
    return { machine, sprints: [], failed: true, error: presentRemoteError(reason) ?? null };
  }
}

export function sprintCatalogKey(
  machine: Pick<RemoteMachine, "environmentId">,
  sprint: Pick<HostSprint, "id">,
): string {
  return JSON.stringify([machine.environmentId, sprint.id]);
}

const routeCacheKey = (machine: Pick<RemoteMachine, "id" | "environmentId" | "endpoint">) =>
  JSON.stringify([machine.id, machine.environmentId, machine.endpoint]);

function sameRetainedErrors(
  a: ReadonlyMap<string, string | null>,
  b: ReadonlyMap<string, string | null>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (!b.has(key) || b.get(key) !== value) return false;
  return true;
}

/** Query-owned server snapshots survive view changes; route identities never share cached records. */
export function useSprintCatalog(machines: readonly RemoteMachine[], boardOwner?: string) {
  const visible = useQueryVisible();
  useForegroundQueryFamilyPolling(SPRINT_CATALOG_QUERY_KEY, 15_000);
  // The planning board already polls its owner and publishes the same snapshot to this cache.
  const routes = [
    ...new Map(machines.map((machine) => [machine.environmentId, machine])).values(),
  ].filter((machine) => machine.environmentId !== boardOwner);
  const answers = useQueries({
    queries: routes.map((machine) => ({
      queryKey: [...SPRINT_CATALOG_QUERY_KEY, machine.id, machine.environmentId, machine.endpoint],
      queryFn: async () => {
        const source = await readSprintCatalogSource(machine);
        if (source.failed) throw new Error(source.error ?? "");
        return source;
      },
      enabled: visible,
      retry: false,
      staleTime: 15_000,
      refetchOnWindowFocus: false,
    })),
  });
  // TanStack Query resets a first-read failure back to `pending` during refetch; retain its
  // last error per route until the retry settles so the notice and pending button stay visible.
  const [retainedErrors, setRetainedErrors] = useState<ReadonlyMap<string, string | null>>(
    () => new Map(),
  );
  const nextRetained = new Map<string, string | null>();
  answers.forEach((answer, index) => {
    const key = routeCacheKey(routes[index]!);
    if (answer.error) nextRetained.set(key, answer.error.message || null);
    else if (answer.isPending && retainedErrors.has(key))
      nextRetained.set(key, retainedErrors.get(key) ?? null);
  });
  if (!sameRetainedErrors(retainedErrors, nextRetained)) setRetainedErrors(nextRetained);
  return {
    sources: answers.flatMap((answer, index) => {
      const machine = routes[index]!;
      const key = routeCacheKey(machine);
      const hasRetained = answer.isPending && nextRetained.has(key);
      if (answer.isPending && !hasRetained) return [];
      const retainedError = hasRetained ? (nextRetained.get(key) ?? null) : null;
      return [
        {
          machine,
          sprints: answer.data?.sprints ?? [],
          failed: !!answer.error || hasRetained,
          error: answer.error ? answer.error.message || null : retainedError,
          isFetching: answer.isFetching,
          refetch: () => answer.refetch({ cancelRefetch: false }),
        },
      ];
    }),
    loading:
      visible &&
      answers.some(
        (answer, index) => answer.isPending && !nextRetained.has(routeCacheKey(routes[index]!)),
      ),
  };
}
