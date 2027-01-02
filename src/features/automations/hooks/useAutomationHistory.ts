import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useForegroundQueryPolling } from "../../../shared/hooks/useQueryVisible";
import type { Automation, AutomationRun } from "../model/automations";
import { listHostAutomationRuns } from "../model/hostAutomationClient";

const NO_RUNS: AutomationRun[] = [];
const ACTIVE_RUN_POLL_MS = 10_000;

/**
 * Run history of the selected automation, derived straight from its query. The
 * key carries the selection and the owning machine, so switching selection
 * never shows another automation's runs. Active runs poll while visible, and
 * list-level lastRun updates trigger a fresh read.
 */
export function useAutomationHistory({
  selectedId,
  target,
  enabled,
}: {
  selectedId: string | null;
  target: Automation | undefined;
  enabled: boolean;
}) {
  const queryClient = useQueryClient();
  const machineId = target?.host?.machineId ?? "local";
  const queryKey = useMemo(
    () => ["automations", "runs", selectedId, machineId] as const,
    [selectedId, machineId],
  );
  const query = useQuery({
    queryKey,
    queryFn: () => listHostAutomationRuns(target!),
    enabled: enabled && !!selectedId && !!target,
    staleTime: 10_000,
    retry: false,
  });
  const runs = query.data ?? NO_RUNS;
  const activeRun =
    enabled &&
    !!selectedId &&
    !!target &&
    (target.lastRunStatus === "running" ||
      target.lastRunStatus === "pending" ||
      runs.some((run) => run.status === "running" || run.status === "pending"));
  useForegroundQueryPolling(query.refetch, ACTIVE_RUN_POLL_MS, activeRun);

  const runMarker = target
    ? `${selectedId}:${target.lastRunAt ?? ""}:${target.lastRunStatus ?? ""}`
    : null;
  const seenMarker = useRef(runMarker);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Refresh run history when the Host list poll observes a new run or status change for the selected automation.
  useEffect(() => {
    const previous = seenMarker.current;
    seenMarker.current = runMarker;
    if (!enabled || !selectedId || !target || !previous || previous === runMarker) return;
    if (previous.startsWith(`${selectedId}:`)) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [enabled, queryClient, queryKey, runMarker, selectedId, target]);

  const refresh = useCallback(
    () => void queryClient.invalidateQueries({ queryKey }),
    [queryClient, queryKey],
  );
  return {
    id: selectedId,
    runs,
    loading: !!target && query.isPending,
    error: query.error?.message ?? null,
    refresh,
  };
}
