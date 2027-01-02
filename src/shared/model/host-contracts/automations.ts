import { z } from "zod";
import { SafeCounterSchema } from "./schemas";
import { WorkExecutorSchema, WorkHelpersSchema } from "./work-executor";
import { ModelRoutingItemChoiceSchema, ModelRoutingTargetSchema } from "./model-routing";
import {
  ModelSettingsSchema,
  SessionProviderSchema,
  SessionRuntimeModeSchema,
  WorkAttachmentsSchema,
} from "./session-commands";

/** Largest distance a one-time (`once`) automation may be scheduled ahead. */
export const AUTOMATION_ONCE_MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

/** Event runs are never unlimited: something outside may repeat without end. */
export const EVENT_RUNS_PER_DAY = 20;
/** The events every Host with `automations.triggers.v1` reports. */
export const LEGACY_AUTOMATION_EVENTS = [
  "task.finished",
  "task.blocked",
  "session.waiting",
  "automation.failed",
] as const;
/**
 * Added after phones shipped whose strict parser rejects a list holding an event it does not know.
 * A phone says in `connection.hello` that it reads them (`postEvents`); the others get lists without
 * the automations that run on these.
 */
export const POST_AUTOMATION_EVENTS = ["social.post_published", "social.post_failed"] as const;
export const AUTOMATION_POST_EVENTS_CAPABILITY = "automations.post-events.v1";
/**
 * Added after phones shipped whose strict parser rejects unknown `HostAutomationRun.reason` values.
 * A phone says in `connection.hello` that it reads it (`automationNoEligibleModelReason`); the
 * others receive the run without `reason: "no_eligible_model"` and with a readable `error`.
 */
export const AUTOMATION_NO_ELIGIBLE_MODEL_REASON = "no_eligible_model" as const;
export const AUTOMATION_NO_ELIGIBLE_MODEL_CAPABILITY = "automations.no-eligible-model-reason.v1";
/** Every event an automation can run on; the added ones need `automations.events.v1`. */
export const AUTOMATION_EVENTS = [
  ...LEGACY_AUTOMATION_EVENTS,
  "task.created",
  "task.review",
  "social.message_received",
  "social.comment_received",
  ...POST_AUTOMATION_EVENTS,
  "github.pull_request_opened",
  "github.draft_opened",
  "github.issue_opened",
] as const;

// Schedule arithmetic, text limits and local timezone semantics stay with the
// existing automation parser/scheduler. These are the paired Host's six RPCs.
export const AutomationScheduleSchema = z.strictObject({
  scheduleKind: z.enum(["hourly", "daily", "weekdays", "weekly"]),
  minute: SafeCounterSchema.max(59),
  time: z.string(),
  dayOfWeek: SafeCounterSchema.max(6),
});
export const AutomationRunStatusSchema = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
]);
/** Why an occurrence was skipped or failed. Clients word it from this code, never from `error`. */
export const AutomationRunReasonSchema = z.enum([
  "previous_run_active",
  "previous_run_waiting",
  "open_proposal_limit",
  "scan_session_missing",
  "no_eligible_model",
]);
export type AutomationRunReason = z.infer<typeof AutomationRunReasonSchema>;
const stepId = z.string().min(1).max(64);
/** One step of a recipe: work created through `createWork`, or a pause for the owner's decision. */
export const RecipeStepSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    id: stepId,
    kind: z.literal("task"),
    title: z.string().min(1).max(200),
    request: z.string().min(1).max(32_000),
    attachments: WorkAttachmentsSchema.optional(),
    /** Absent steps follow the recipe's own choice. */
    executor: WorkExecutorSchema.optional(),
    helpers: WorkHelpersSchema.optional(),
    modelChoice: ModelRoutingItemChoiceSchema.optional(),
  }),
  z.strictObject({
    id: stepId,
    kind: z.literal("decision"),
    title: z.string().min(1).max(200),
    question: z.string().min(1).max(2_000),
  }),
]);
const recipeSteps = z.array(RecipeStepSchema).min(1).max(20);
/** The recipe an automation runs. The Host sets `version`: it rises whenever steps or defaults change. */
export const RecipeSchema = z.strictObject({
  version: SafeCounterSchema.min(1),
  steps: recipeSteps,
});
/** Where one step of an instance stands; saved once and never replayed. */
export const RecipeStepResultSchema = z.strictObject({
  stepId: stepId,
  status: z.enum(["running", "awaiting", "succeeded", "failed", "declined", "cancelled"]),
  taskId: z.string().optional(),
  summary: z.string().max(400).optional(),
  at: SafeCounterSchema,
});
export const RECIPE_STOP_CODES = [
  "decision_declined",
  "step_stopped",
  "step_uncertain",
  "owner_stopped",
  "step_not_created",
] as const;
export const RecipeStopSchema = z.strictObject({
  code: z.enum(RECIPE_STOP_CODES),
  stepIndex: SafeCounterSchema,
  message: z.string().max(1_000).optional(),
  nextAction: z.enum(["open_task", "run_again"]),
});
/** The settings an instance uses, copied when it starts so edits do not change a running instance. */
export const RecipeInstanceConfigSchema = z.strictObject({
  attachments: WorkAttachmentsSchema.optional(),
  projectId: z.string(),
  harness: SessionProviderSchema,
  providerAccountId: z.string().optional(),
  model: z.string(),
  modelSettings: ModelSettingsSchema,
  runtimeMode: SessionRuntimeModeSchema,
  modelChoice: ModelRoutingItemChoiceSchema.optional(),
  executor: WorkExecutorSchema.optional(),
  helpers: WorkHelpersSchema.optional(),
  isolate: z.boolean().optional(),
  maxRunMinutes: SafeCounterSchema.max(10_080),
});
export const RecipeInstanceSchema = z.strictObject({
  version: SafeCounterSchema.min(1),
  steps: recipeSteps,
  config: RecipeInstanceConfigSchema,
  results: z.array(RecipeStepResultSchema).max(20),
  stop: RecipeStopSchema.optional(),
});
const editable = {
  recipe: RecipeSchema.optional(),
  template: z
    .strictObject({ kind: z.literal("project-scan"), sourceStewardId: z.string() })
    .optional(),
  trigger: z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("continuous"),
        minimumGapMinutes: SafeCounterSchema.min(1).max(10_080),
      }),
      z.strictObject({
        kind: z.literal("event"),
        event: z.enum(AUTOMATION_EVENTS),
      }),
    ])
    .optional(),
  ...AutomationScheduleSchema.shape,
  // Only an automation runs once; stewards and previews keep the recurring kinds.
  scheduleKind: z.enum(["hourly", "daily", "weekdays", "weekly", "once"]),
  runAt: SafeCounterSchema.optional(),
  id: z.string(),
  name: z.string(),
  prompt: z.string(),
  attachments: WorkAttachmentsSchema.optional(),
  projectId: z.string(),
  harness: SessionProviderSchema,
  providerAccountId: z.string().min(1).max(200).optional(),
  modelChoice: ModelRoutingItemChoiceSchema.optional(),
  executor: WorkExecutorSchema.optional(),
  helpers: WorkHelpersSchema.optional(),
  model: z.string(),
  modelSettings: ModelSettingsSchema.optional(),
  runtimeMode: SessionRuntimeModeSchema,
  maxRunMinutes: SafeCounterSchema.max(10_080).optional(),
  maxRunsPerDay: SafeCounterSchema.max(1_000).optional(),
  missedRunGraceMinutes: SafeCounterSchema.max(43_200).optional(),
  enabled: z.boolean().optional(),
  isolate: z.boolean().optional(),
  /** What each occurrence makes: a task (absent) or an epic that plans first. */
  action: z.enum(["task", "plan"]).optional(),
  /** Absent follows the one work default (reviewed), whatever made the work (K6, B34). */
  review: z.boolean().optional(),
};
/** UI read-back compares editable values without scheduler metadata. */
export const AutomationEditableConfigurationSchema = z.object(editable);
/** A schedule's local time of day, `HH:MM`; the automation parser applies the same rule. */
export const AUTOMATION_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const nonblank = (value: string) => !!value.trim() && !value.includes("\0");
/**
 * A quick job's repeating task: the automation's own fields and limits, `once` included, with the
 * values a quick job always stores required. The Host composes it into an ordinary repeat.
 */
export const AutomationQuickActionSchema = z
  .strictObject(editable)
  .pick({
    projectId: true,
    name: true,
    prompt: true,
    harness: true,
    providerAccountId: true,
    modelChoice: true,
    model: true,
    modelSettings: true,
    runtimeMode: true,
    scheduleKind: true,
    runAt: true,
    minute: true,
    time: true,
    dayOfWeek: true,
    maxRunMinutes: true,
    maxRunsPerDay: true,
    isolate: true,
    enabled: true,
  })
  .required({
    modelSettings: true,
    maxRunMinutes: true,
    maxRunsPerDay: true,
    isolate: true,
    enabled: true,
  })
  .extend({ kind: z.literal("automation") })
  .refine(
    (action) => nonblank(action.projectId) && nonblank(action.name) && nonblank(action.prompt),
  )
  .refine((action) => AUTOMATION_TIME_PATTERN.test(action.time))
  .refine((action) => (action.scheduleKind === "once") === (action.runAt !== undefined));
export const NativeAutomationMigrationSchema = z.strictObject({
  automationId: z.string(),
  receipt: z.string().min(1).max(200),
  targetHostId: z.string(),
  snapshot: z.string().min(1).max(32_000_000),
  phase: z.enum(["prepared", "committed"]),
  hostAutomationId: z.string().optional(),
});
const metadata = {
  nativeMigrationState: z
    .strictObject({
      receipt: z.string(),
      fingerprint: z.string(),
      phase: z.enum(["prepared", "committed"]),
      sourceAutomationId: z.string(),
    })
    .optional(),
  nextRunAt: SafeCounterSchema.optional(),
  lastRunAt: SafeCounterSchema.optional(),
  lastRunStatus: AutomationRunStatusSchema.optional(),
  lastRunError: z.string().optional(),
  lastSessionId: z.string().optional(),
  needsInput: z.boolean().optional(),
  createdAt: SafeCounterSchema.optional(),
  updatedAt: SafeCounterSchema.optional(),
};
// Existing callers may resubmit a complete row; the owner ignores runtime fields
// and compares only parsed editable fields for expectedConfiguration CAS.
export const AutomationConfigurationSchema = z.strictObject({ ...editable, ...metadata });
export const AutomationSavePayloadSchema = AutomationConfigurationSchema.extend({
  // Save-only hints. Names on the wire remain usable even without a title provider.
  autoTitles: z
    .strictObject({
      name: z.boolean().optional(),
      steps: z.array(stepId).max(20).optional(),
    })
    .optional(),
  expectedAbsent: z.boolean().optional(),
  nativeMigration: NativeAutomationMigrationSchema.optional(),
  expectedConfiguration: AutomationConfigurationSchema.optional(),
});
export const HostAutomationSchema = AutomationConfigurationSchema.extend({
  modelSettings: ModelSettingsSchema,
  maxRunMinutes: SafeCounterSchema.max(10_080),
  maxRunsPerDay: SafeCounterSchema.max(1_000),
  enabled: z.boolean(),
  nextRunAt: SafeCounterSchema,
  createdAt: SafeCounterSchema,
  updatedAt: SafeCounterSchema,
});
export const HostAutomationRunSchema = z.strictObject({
  execution: ModelRoutingTargetSchema.optional(),
  maxRunMinutes: SafeCounterSchema.max(10_080).optional(),
  cleanupPending: z.boolean().optional(),
  id: z.string(),
  automationId: z.string(),
  trigger: z.enum(["scheduled", "manual", "event"]),
  scheduledFor: SafeCounterSchema,
  createdAt: SafeCounterSchema,
  startedAt: SafeCounterSchema.optional(),
  completedAt: SafeCounterSchema.optional(),
  status: AutomationRunStatusSchema,
  nativeRunId: z.string().optional(),
  nativeSessionId: z.string().optional(),
  taskId: z.string().optional(),
  /** The epic a plan automation's occurrence created. */
  epicId: z.string().optional(),
  cancellationRequested: z.boolean().optional(),
  sessionId: z.string().optional(),
  runId: z.string().optional(),
  error: z.string().optional(),
  reason: AutomationRunReasonSchema.optional(),
  needsInput: z.boolean().optional(),
  workspaceId: z.string().optional(),
  activityId: z.string().optional(),
  recipe: RecipeInstanceSchema.optional(),
});
export const AutomationsEmptyParamsSchema = z.strictObject({});
export const AutomationsPreviewParamsSchema = z.strictObject({
  schedule: AutomationScheduleSchema,
});
export const AutomationsSaveParamsSchema = z.strictObject({
  automation: AutomationSavePayloadSchema,
  sourceSessionId: z.string().min(1).optional(),
});
export const AutomationsStopRunParamsSchema = z.strictObject({
  automationId: z.string().min(1),
  runId: z.string().min(1),
});
export const AutomationsIdParamsSchema = z.strictObject({ automationId: z.string() });
export const AutomationsDecideParamsSchema = z.strictObject({
  automationId: z.string(),
  runId: z.string(),
  approve: z.boolean(),
  /** The decision step being answered; only for a Host with `automations.decision-guard`. */
  stepId: z.string().min(1).optional(),
});
export const AutomationsPreviewResultSchema = z.strictObject({
  timeZone: z.string(),
  nextRunAt: SafeCounterSchema,
});
/** Text-only preparation. These fields grant no execution or creation authority. */
export const AutomationProposalDraftSchema = z.strictObject({
  name: z.string().min(1).max(200),
  instruction: z.string().min(1).max(32_000),
  schedule: AutomationScheduleSchema.extend({
    time: z.string().min(5).max(5),
  }),
  timeZone: z.string().min(1).max(100),
  outputTarget: z.enum(["room", "projectTask"]),
});
export const AutomationsProposeParamsSchema = z.strictObject({
  operationId: z.string().min(1).max(200),
  request: z.string().min(1).max(32_000),
  projectId: z.string().min(1).max(200),
  currentExecution: z.strictObject({
    harness: SessionProviderSchema,
    model: z.string().min(1).max(200),
    modelSettings: ModelSettingsSchema,
  }),
});
export const AutomationsProposeResultSchema = AutomationProposalDraftSchema.extend({
  operationId: z.string(),
  projectId: z.string(),
  preview: AutomationsPreviewResultSchema,
  confirmationRequired: z.literal(true),
});
export type AutomationProposalDraft = z.infer<typeof AutomationProposalDraftSchema>;
export type AutomationProposal = z.infer<typeof AutomationsProposeResultSchema>;
export type AutomationProposalInput = z.infer<typeof AutomationsProposeParamsSchema>;
export const AutomationsDeleteResultSchema = z.strictObject({ deleted: z.literal(true) });
export type Recipe = z.infer<typeof RecipeSchema>;
export type RecipeStep = z.infer<typeof RecipeStepSchema>;
export type RecipeStepResult = z.infer<typeof RecipeStepResultSchema>;
export type RecipeInstance = z.infer<typeof RecipeInstanceSchema>;
export type RecipeInstanceConfig = z.infer<typeof RecipeInstanceConfigSchema>;
export type RecipeStop = z.infer<typeof RecipeStopSchema>;
export type HostAutomation = z.infer<typeof HostAutomationSchema>;
export type HostAutomationRun = z.infer<typeof HostAutomationRunSchema>;
export type AutomationPreview = z.infer<typeof AutomationsPreviewResultSchema>;
