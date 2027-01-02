import { useEffect, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { t } from "../../../shared/i18n";
import {
  useForegroundQueryFamilyPolling,
  useQueryVisible,
} from "../../../shared/hooks/useQueryVisible";
import { machineCapabilities } from "../../automations/public/hostMachines";
import { remoteRequest } from "../../connections/public/connections";
import { subscribeMachineSwitch } from "../../connections/public/machineAvailability";
import { subscribeRemoteRecovered } from "../../connections/public/remoteHealth";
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
  /** Original error from the failed read, when available, for machine issue classification. */
  failure?: unknown;
  /** True when the Host answered but lacks the sprints capability. */
  outdated?: boolean;
  /** True while this source's sprint list read is currently in flight. */
  isFetching?: boolean;
  /** Refetches this source immediately without cancelling an already-running read. */
  refetch?: () => Promise<unknown>;
};

class SprintCatalogReadError extends Error {
  constructor(
    message: string,
    readonly failure?: unknown,
    readonly outdated?: boolean,
  ) {
    super(message);
  }
}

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
        outdated: true,
        error: t("Update this server to view its sprints."),
      };
    const board = await remoteRequest<SprintBoard>(machine.id, "sprints.list");
    return { machine, sprints: board.sprints, failed: false, error: null };
  } catch (reason) {
    // A transient transport error stays a failure (the sprints stay unavailable and the
    // query keeps its stale answer) but shows no text of its own.
    return {
      machine,
      sprints: [],
      failed: true,
      failure: reason,
      error: presentRemoteError(reason) ?? null,
    };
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

type RetainedCatalogError = {
  message: string | null;
  failure?: unknown;
  outdated?: boolean;
};

function sameRetainedErrors(
  a: ReadonlyMap<string, RetainedCatalogError>,
  b: ReadonlyMap<string, RetainedCatalogError>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    const other = b.get(key);
    if (
      !other ||
      other.message !== value.message ||
      other.failure !== value.failure ||
      other.outdated !== value.outdated
    )
      return false;
  }
  return true;
}

/** Query-owned server snapshots survive view changes; route identities never share cached records. */
export function useSprintCatalog(machines: readonly RemoteMachine[], boardOwner?: string) {
  const queryClient = useQueryClient();
  const visible = useQueryVisible();
  useForegroundQueryFamilyPolling(SPRINT_CATALOG_QUERY_KEY, 15_000);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Refetch sprint catalog sources immediately when a remote machine recovers or is toggled back on.
  useEffect(() => {
    const invalidate = (recoveredEnvironmentId?: string) => {
      void queryClient.invalidateQueries({
        queryKey: SPRINT_CATALOG_QUERY_KEY,
        predicate: recoveredEnvironmentId
          ? (query) => query.queryKey[2] === recoveredEnvironmentId
          : undefined,
      });
    };
    const stopRecovered = subscribeRemoteRecovered((recoveredEnvironmentId) => {
      invalidate(recoveredEnvironmentId);
    });
    const stopSwitch = subscribeMachineSwitch(() => {
      invalidate();
    });
    return () => {
      stopRecovered();
      stopSwitch();
    };
  }, [queryClient]);
  // The planning board already polls its owner and publishes the same snapshot to this cache.
  const routes = [
    ...new Map(machines.map((machine) => [machine.environmentId, machine])).values(),
  ].filter((machine) => machine.environmentId !== boardOwner);
  const answers = useQueries({
    queries: routes.map((machine) => ({
      queryKey: [...SPRINT_CATALOG_QUERY_KEY, machine.id, machine.environmentId, machine.endpoint],
      queryFn: async () => {
        const source = await readSprintCatalogSource(machine);
        if (source.failed)
          throw new SprintCatalogReadError(source.error ?? "", source.failure, source.outdated);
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
  const [retainedErrors, setRetainedErrors] = useState<ReadonlyMap<string, RetainedCatalogError>>(
    () => new Map(),
  );
  const nextRetained = new Map<string, RetainedCatalogError>();
  answers.forEach((answer, index) => {
    const key = routeCacheKey(routes[index]!);
    if (answer.error) {
      const readError = answer.error instanceof SprintCatalogReadError ? answer.error : undefined;
      nextRetained.set(key, {
        message: answer.error.message || null,
        failure: readError?.failure ?? answer.error,
        outdated: readError?.outdated,
      });
    } else if (answer.isPending && retainedErrors.has(key))
      nextRetained.set(key, retainedErrors.get(key)!);
  });
  if (!sameRetainedErrors(retainedErrors, nextRetained)) setRetainedErrors(nextRetained);
  return {
    sources: answers.flatMap((answer, index) => {
      const machine = routes[index]!;
      const key = routeCacheKey(machine);
      const hasRetained = answer.isPending && nextRetained.has(key);
      if (answer.isPending && !hasRetained) return [];
      const retained = hasRetained ? nextRetained.get(key) : undefined;
      const readError = answer.error instanceof SprintCatalogReadError ? answer.error : undefined;
      return [
        {
          machine,
          sprints: answer.data?.sprints ?? [],
          failed: !!answer.error || hasRetained,
          error: answer.error ? answer.error.message || null : (retained?.message ?? null),
          failure: answer.error ? (readError?.failure ?? answer.error) : retained?.failure,
          outdated: answer.error ? readError?.outdated : retained?.outdated,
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
