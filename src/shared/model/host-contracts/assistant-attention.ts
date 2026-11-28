import { z } from "zod";

export const AssistantNotificationKindSchema = z.enum([
  "briefing",
  "job.done",
  "job.waiting",
  "job.failed",
  "job.stalled",
  "budget.exhausted",
  "owner.question",
  "task.done",
  "task.needsInput",
  "reminder",
]);
export type AssistantNotificationKind = z.infer<typeof AssistantNotificationKindSchema>;
export const AssistantJobHoldReasonSchema = z.enum([
  "report",
  "hours",
  "budget",
  "paused",
  "noExecution",
  "disabled",
  "limits",
  "noModel",
  "dependency",
  "permission",
]);
/** Why a queued job is not starting. */
export type AssistantJobHoldReason = z.infer<typeof AssistantJobHoldReasonSchema>;
