import { z } from "zod";
import { ModelRoutingItemChoiceSchema, ModelRoutingTargetSchema } from "./model-routing";
import { SafeCounterSchema } from "./schemas";
import { WorkExecutorSchema, WorkHelpersSchema } from "./work-executor";
import {
  SessionProviderSchema,
  SessionRuntimeModeSchema,
  WorkAttachmentsSchema,
} from "./session-commands";

/**
 * Added after phones shipped whose strict parser rejects unknown epic and sprint keys.
 * A Host that advertises this accepts `workflowDetails` and `automationNoEligibleModelReason` in
 * `connection.hello`; a phone that does not announce `workflowDetails` gets results without
 * `WORKFLOW_DETAIL_KEYS`.
 */
export const WORKFLOW_DETAILS_CAPABILITY = "workflows.details.v1";
export const WORKFLOW_DETAIL_KEYS = ["missingTask", "runLimitExplicit", "partial"] as const;

/** A sprint new work should join; the sprint Host applies it on its next ingest (B01, B02). */
export const SprintIntentSchema = z.strictObject({
  environmentId: z.string().min(1).max(200),
  sprintId: z.string().min(1).max(200),
  storyPoints: z.number().nonnegative().max(1_000).optional(),
});

/** Where a task or epic came from; `assistant` is an Assistant job. */
export const WorkOriginSchema = z.strictObject({
  kind: z.enum([
    "board",
    "session",
    "crew",
    "room",
    "voice",
    "automation",
    "steward",
    "goal",
    "mobile",
    "assistant",
  ]),
  sessionId: z.string().optional(),
  messageId: z.string().optional(),
  automationRunId: z.string().optional(),
});

// Structural wire inventory only. HostEpics retains semantic validation,
// Unicode/length policy, defaults, project ownership, budgets and lifecycle.
export const EpicBudgetSchema = z.strictObject({
  maxAgentMinutes: z.number().optional(),
  maxAttempts: z.number().optional(),
  maxTokens: z.number().optional(),
  warningPercent: z.number().optional(),
});
export const EpicBudgetUsageSchema = z.strictObject({
  agentMinutes: z.number(),
  attempts: SafeCounterSchema,
  completedRuns: SafeCounterSchema,
  runningRuns: SafeCounterSchema,
  reportedTokens: z.number(),
  tokens: z.number().nullable(),
  tokensComplete: z.boolean(),
  unknownTokenRuns: SafeCounterSchema,
  reportedCostUsd: z.number().nullable(),
  estimatedCostUsd: z.null(),
  measuredAt: SafeCounterSchema,
});
export const EpicWorkspaceSchema = z.strictObject({
  checkoutCwd: z.string().optional(),
  baseBranch: z.string().optional(),
  branchName: z.string().optional(),
});
export const EpicVerifyDefaultsSchema = z.strictObject({
  verifyCommand: z.record(z.string(), z.string()).optional(),
  review: z.boolean().optional(),
});
export const HostEpicInputSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  prompt: z.string(),
  attachments: WorkAttachmentsSchema.optional(),
  projectIds: z.array(z.string()),
  leadProjectId: z.string(),
  executor: WorkExecutorSchema.optional(),
  helpers: WorkHelpersSchema.optional(),
  modelChoice: ModelRoutingItemChoiceSchema.optional(),
  harness: SessionProviderSchema,
  providerAccountId: z.string().optional(),
  model: z.string(),
  modelSettings: z.record(z.string(), z.string()).optional(),
  plannerExecution: z
    .strictObject({
      harness: SessionProviderSchema,
      providerAccountId: z.string().optional(),
      model: z.string(),
      modelSettings: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  runtimeMode: SessionRuntimeModeSchema,
  maxRunMinutes: z.number().optional(),
  isolate: z.boolean().optional(),
  workspaces: z.record(z.string(), EpicWorkspaceSchema).optional(),
  maxRunningTasks: z.number().optional(),
  manualStart: z.boolean().optional(),
  verifyDefaults: EpicVerifyDefaultsSchema.optional(),
  approvePlan: z.boolean().optional(),
  planApprovalPolicy: z.enum(["always", "large", "never"]).optional(),
  autoMerge: z.boolean().optional(),
  continueUntilDone: z.boolean().optional(),
  finalReview: z.boolean().optional(),
  budget: EpicBudgetSchema.optional(),
  /** The automation occurrence that planned this epic, as tasks record it. */
  automationId: z.string().optional(),
  automationRunId: z.string().optional(),
  /** Copied to every planned task; the sprint Host applies it on ingest. */
  sprintIntent: SprintIntentSchema.optional(),
  origin: WorkOriginSchema.optional(),
});
export const EpicSettingsSchema = z.strictObject({
  autoMerge: z.boolean(),
  continueUntilDone: z.boolean(),
  maxRunningTasks: z.number(),
  maxRunMinutes: z.number(),
  budget: EpicBudgetSchema.optional(),
});
export const EpicPlanSchema = z.strictObject({
  simple: z.boolean().optional(),
  tasks: z.array(
    z.strictObject({
      key: z.string(),
      project: z.string(),
      title: z.string(),
      prompt: z.string(),
      dependsOn: z.array(z.string()),
      projectId: z.string().optional(),
    }),
  ),
});
export const EpicAcceptanceReportSchema = z.strictObject({
  checkedAt: SafeCounterSchema,
  sessionId: z.string(),
  workspaceFingerprint: z.string().optional(),
  criteria: z.array(
    z.strictObject({
      criterionIndex: SafeCounterSchema,
      criterion: z.string(),
      verdict: z.enum(["verified", "failed", "unresolved"]),
      evidence: z.array(z.string()),
      note: z.string().optional(),
    }),
  ),
});
export const EpicFinalAcceptanceSchema = z.strictObject({
  status: z.enum(["pending", "running", "passed", "failed"]),
  taskFingerprint: z.string(),
  invalidatedTaskFingerprint: z.string().optional(),
  requestId: z.string().optional(),
  workspaceFingerprint: z.string().optional(),
  freshnessUnknown: z.boolean().optional(),
  accountedRunId: z.string().optional(),
  sessionId: z.string().optional(),
  runId: z.string().optional(),
  executionWorkspace: z
    .strictObject({ cwd: z.string(), workspaceId: z.string().optional() })
    .optional(),
  startedAt: SafeCounterSchema.optional(),
  completedAt: SafeCounterSchema.optional(),
  note: z.string().optional(),
  error: z.string().optional(),
  recoveryPending: z.boolean().optional(),
  /** A planned task was deleted, so a recheck can never pass. */
  missingTask: z.boolean().optional(),
  formatRepairAttempts: SafeCounterSchema.optional(),
  formatRepairPending: z.boolean().optional(),
  acceptance: EpicAcceptanceReportSchema.optional(),
});
export const HostEpicSchema = HostEpicInputSchema.extend({
  modelRoutingWait: z
    .strictObject({ reason: z.string(), retryAt: SafeCounterSchema.optional() })
    .optional(),
  plannerTarget: ModelRoutingTargetSchema.optional(),
  finalReviewTarget: ModelRoutingTargetSchema.optional(),
  awaitingOwnerRestart: z.boolean().optional(),
  modelSettings: z.record(z.string(), z.string()),
  maxRunMinutes: z.number(),
  /** The owner set `maxRunMinutes`, so 0 means no limit instead of the Host default. */
  runLimitExplicit: z.boolean().optional(),
  verifyDefaults: EpicVerifyDefaultsSchema.extend({ review: z.boolean() }),
  approvePlan: z.boolean(),
  deliveryApprovalRequired: z.boolean().optional(),
  status: z.enum(["planning", "awaiting-approval", "running", "done", "blocked", "cancelled"]),
  plan: EpicPlanSchema.optional(),
  planError: z.string().optional(),
  error: z.string().optional(),
  unstoppedTaskIds: z.array(z.string()).optional(),
  finalAcceptance: EpicFinalAcceptanceSchema.optional(),
  finalAcceptanceHistory: z.array(EpicFinalAcceptanceSchema).optional(),
  budgetUsage: EpicBudgetUsageSchema.optional(),
  budgetStop: z.string().optional(),
  feedback: z.string().optional(),
  plannerSessionId: z.string().optional(),
  plannerRunId: z.string().optional(),
  plannerStartedAt: SafeCounterSchema.optional(),
  plannerRequestId: z.string().optional(),
  plannerRepairAttempts: SafeCounterSchema.optional(),
  plannerRecoveryPending: z.boolean().optional(),
  taskIds: z.array(z.string()),
  createdAt: SafeCounterSchema,
  updatedAt: SafeCounterSchema,
});
export const EpicsEmptyParamsSchema = z.strictObject({});
export const EpicsCreateParamsSchema = z.strictObject({ epic: HostEpicInputSchema });
export const EpicsIdParamsSchema = z.strictObject({ epicId: z.string() });
export const EpicsRecheckParamsSchema = EpicsIdParamsSchema.extend({
  expectedUpdatedAt: SafeCounterSchema,
});
export const EpicsUpdateParamsSchema = EpicsRecheckParamsSchema.extend({
  settings: EpicSettingsSchema,
});
/** `expectedUpdatedAt` is the epic version the owner decided on; a changed epic is refused. */
export const EpicsApproveParamsSchema = EpicsIdParamsSchema.extend({
  expectedUpdatedAt: SafeCounterSchema.optional(),
});
export const EpicsReplanParamsSchema = EpicsApproveParamsSchema.extend({
  feedback: z.string().optional(),
});
export const EpicsDeleteParamsSchema = EpicsIdParamsSchema.extend({
  withTasks: z.boolean().optional(),
});
export const EpicsListResultSchema = z.array(HostEpicSchema);
export const EpicsDeleteResultSchema = z.strictObject({ deleted: z.literal(true) });
export type HostEpic = z.infer<typeof HostEpicSchema>;
