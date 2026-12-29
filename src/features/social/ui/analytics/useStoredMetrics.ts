import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BestTimesResult, MetricsHistoryResult } from "../../model/publishingKit";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";
import { ANALYTICS_RANGE_DAYS, rangeBounds, type AnalyticsRange } from "./analyticsModel";
import { rangeDays } from "./storedMetricsModel";

/** Samples before the range give the first day of the range something to differ from. */
const BASELINE_LOOKBACK_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A Host from before stored metrics rejects the method by name. */
export function isUnsupportedHost(error: unknown): boolean {
  return String(error).includes("Unsupported social operation");
}

export function useStoredMetrics(input: {
  client: SocialClient;
  projectId?: string;
  accountId: string;
  /** Account queried for Best times; falls back to `accountId` when omitted. */
  bestTimesAccountId?: string;
  range: AnalyticsRange;
  now: number;
  active: boolean;
}) {
  const { client, projectId, accountId, bestTimesAccountId, range, now, active } = input;
  const queryClient = useQueryClient();
  const enabled = active && typeof client.request === "function";
  const { currentStart, currentEnd } = rangeBounds(range, now);
  const from = currentStart - BASELINE_LOOKBACK_DAYS * DAY_MS;
  const scope = socialQueryScope(client);
  const effectiveBestTimesAccountId = bestTimesAccountId ?? accountId;

  const history = useQuery({
    queryKey: [...scope, "kit", "metrics.history", projectId ?? "", accountId, from, currentEnd],
    queryFn: () =>
      client.request<MetricsHistoryResult>("metrics.history", {
        ...(projectId ? { projectId } : {}),
        ...(accountId ? { accountId } : {}),
        from,
        to: currentEnd,
      }),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
  const bestTimes = useQuery({
    queryKey: [...scope, "kit", "metrics.bestTimes", effectiveBestTimesAccountId],
    queryFn: () =>
      client.request<BestTimesResult>("metrics.bestTimes", {
        accountId: effectiveBestTimesAccountId,
      }),
    enabled: enabled && Boolean(effectiveBestTimesAccountId),
    staleTime: 60_000,
    retry: false,
  });

  const refresh = () => {
    for (const method of ["metrics.history", "metrics.bestTimes"]) {
      // Failures show through each query's own error state.
      void queryClient
        .invalidateQueries({ queryKey: [...scope, "kit", method] })
        .catch(() => undefined);
    }
  };

  return {
    history,
    bestTimes,
    days: rangeDays(currentStart, ANALYTICS_RANGE_DAYS[range]),
    unsupported: isUnsupportedHost(history.error) || isUnsupportedHost(bestTimes.error),
    refresh,
  };
}
