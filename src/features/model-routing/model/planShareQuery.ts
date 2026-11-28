import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import {
  HOST_USAGE_PLAN_SHARE_METHOD,
  PlanShareResultSchema,
  type PlanShareParams,
  type PlanShareResult,
  type PlanShareWindow,
} from "../../../shared/model/host-contracts/usage-plan-share";
import { remoteRequest } from "../../connections/public/connections";
import {
  getAllRateLimits,
  subscribeRateLimits,
  type ProviderRateLimits,
} from "../../providers/public/rateLimitsCache";

/**
 * Changes whenever an account gets a newer good reading, so the estimate refreshes with the
 * quota. The Host attributes its own recorded history; only this fingerprint is local.
 */
export function planShareFingerprint(
  snapshots: Record<string, ProviderRateLimits>,
  accounts?: readonly string[],
): string {
  return JSON.stringify(
    Object.entries(snapshots)
      // A refreshing or failed read keeps its last windows and their time, so it changes nothing.
      .filter(
        ([account, limits]) =>
          limits.updatedAt > 0 &&
          !!(limits.session || limits.weekly || limits.monthly) &&
          (!accounts || accounts.includes(account)),
      )
      .map(([account, limits]) => [account, limits.updatedAt])
      .sort(),
  );
}

/**
 * Whether two plan share query keys differ only in their trailing quota fingerprint, so the
 * earlier estimate may stay on screen while the refreshed one loads.
 */
export function samePlanShareScope(a: readonly unknown[], b: readonly unknown[]): boolean {
  return JSON.stringify(a.slice(0, -1)) === JSON.stringify(b.slice(0, -1));
}

/**
 * Estimated plan share per job for one quota window. Estimates only; `supported` is false (and
 * nothing is fetched) when the Host keeps no quota history (`usage.quotaHistory.v1`).
 */
export function usePlanShare(options: {
  machineId: string | undefined;
  supported: boolean;
  window: PlanShareWindow;
  accounts?: string[];
  sessionIds?: string[];
  taskIds?: string[];
  limit?: number;
}) {
  const { machineId, supported, window, accounts, sessionIds, taskIds, limit = 5 } = options;
  const snapshots = useSyncExternalStore(subscribeRateLimits, getAllRateLimits, getAllRateLimits);
  const enabled = supported && !!machineId;
  const queryKey = [
    HOST_USAGE_PLAN_SHARE_METHOD,
    machineId,
    window,
    accounts,
    sessionIds,
    taskIds,
    limit,
    planShareFingerprint(snapshots, accounts),
  ];
  const query = useQuery({
    queryKey,
    enabled,
    // A newer quota reading changes the key; keep the last estimate instead of a fresh spinner.
    placeholderData: (previous, previousQuery) =>
      previousQuery && samePlanShareScope(previousQuery.queryKey, queryKey) ? previous : undefined,
    queryFn: async (): Promise<PlanShareResult> => {
      const params: Omit<PlanShareParams, "limit"> & { limit: number } = {
        window,
        limit,
        ...(accounts ? { accounts } : {}),
        ...(sessionIds ? { sessionIds } : {}),
        ...(taskIds ? { taskIds } : {}),
      };
      return PlanShareResultSchema.parse(
        await remoteRequest(machineId!, HOST_USAGE_PLAN_SHARE_METHOD, params),
      );
    },
    staleTime: 60_000,
    retry: false,
  });
  return {
    supported: enabled,
    result: query.data,
    loading: enabled && query.isPending,
    error: query.error instanceof Error ? query.error.message : undefined,
    refetch: query.refetch,
  };
}
