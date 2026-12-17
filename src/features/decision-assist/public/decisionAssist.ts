/** Public contextual decision-assist surface for workbench features. */
export { requestDecisionAssist, parseDecisionAssistResponse } from "../model/decisionAssistClient";
export {
  hasAvailableDecisionAssistSource,
  invalidateDecisionAssistAvailability,
} from "../model/decisionAssistAvailability";
export { useDecisionAssistAvailable } from "../hooks/useDecisionAssistAvailable";
export {
  DECISION_ASSIST_KINDS,
  DECISION_ASSIST_MAX_CHOICES,
  DECISION_ASSIST_MAX_STATE_BYTES,
  DECISION_ASSIST_METHOD,
  DECISION_ASSIST_MIN_CHOICES,
  isValidDecisionChoiceId,
  maskPathsAndEmails,
  prepareDecisionAssistState,
  redactSensitiveState,
  sanitizeDecisionAssistChoices,
  sanitizeDecisionAssistChoicesWithMeta,
  utf8ByteLength,
  type DecisionAssistDraft,
  type DecisionAssistKind,
  type DecisionAssistRequest,
  type DecisionAssistResponse,
  type DecisionAssistStatus,
} from "../model/decisionAssistTypes";
export {
  buildCompletionAssistDraft,
  buildContextAssistDraft,
  buildErrorAssistDraft,
  buildGitAssistDraft,
  buildLoopAssistDraft,
  buildMcpAssistDraft,
  buildModelAssistDraft,
  buildNotificationAssistDraft,
  buildSessionAssistDraft,
  buildVisualAssistDraft,
  detectRepeatedAgentActions,
  type AssistBlock,
  type AssistContextUsage,
  type AssistGitFile,
  type AssistMcpCandidate,
  type AssistNotificationHistoryItem,
  type AssistSessionUsage,
  type AssistTaskCriterion,
  type AssistTaskInput,
  type NotificationAssistTarget,
  type RepeatedActionSummary,
} from "../model/decisionBuilders";
export {
  useDecisionAssist,
  type DecisionAssistPhase,
  type UseDecisionAssistOptions,
} from "../hooks/useDecisionAssist";
export {
  DecisionAssistModal,
  DecisionAssistTrigger,
  type DecisionAssistTriggerProps,
} from "../ui/DecisionAssistTrigger";
