import { useQueryVisible } from "../../../shared/hooks/useQueryVisible";
import { useLockSnapshot } from "../../group-lock/public/useGroupLock";
import {
  filterUnlockedAutomations,
  summarizeAutomations,
  type AutomationOverviewCounts,
} from "../model/automationOverview";
import { useHostAutomations } from "./useHostAutomations";

/**
 * Reads live Automations overview counts from the shared Host automations query cache
 * after enforcing group-lock privacy filtering.
 */
export function useAutomationOverviewCounts(enabled = true): {
  counts: AutomationOverviewCounts;
  loaded: boolean;
} {
  const queryVisible = useQueryVisible();
  const lock = useLockSnapshot();
  const host = useHostAutomations(enabled && queryVisible);
  const unlocked = filterUnlockedAutomations(host.automations, lock);
  return {
    counts: summarizeAutomations(unlocked),
    loaded: host.loaded,
  };
}

/**
 * Live count of unlocked automations currently needing attention (failed or awaiting input).
 * Reuses the shared `["automations", "hosts"]` query without duplicating Host reads.
 */
export function useAutomationAttentionCount(enabled = true): number {
  return useAutomationOverviewCounts(enabled).counts.needsAttention;
}
