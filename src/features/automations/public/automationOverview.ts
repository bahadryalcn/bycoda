/** Public Automations overview contract for navigation badges and cross-surface counts. */
export {
  useAutomationAttentionCount,
  useAutomationOverviewCounts,
} from "../hooks/useAutomationOverview";
export {
  automationLastRunSkipped,
  automationNeedsAttention,
  summarizeAutomations,
  type AutomationOverviewCounts,
  type AutomationStatusFilter,
} from "../model/automationOverview";
