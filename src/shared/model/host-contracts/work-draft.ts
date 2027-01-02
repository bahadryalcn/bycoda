import { z } from "zod";
import { AutomationEditableConfigurationSchema, AutomationScheduleSchema } from "./automations";
import { EpicBudgetSchema, EpicWorkspaceSchema } from "./epics";
import { ModelRoutingItemChoiceSchema } from "./model-routing";
import { SafeCounterSchema } from "./schemas";
import {
  ModelSettingsSchema,
  SessionProviderSchema,
  SessionRuntimeModeSchema,
  WorkAttachmentsSchema,
} from "./session-commands";
import { TaskConfigurationSchema, TaskSprintIntentSchema } from "./tasks";
import {
  crewIncompatibility,
  WorkExecutorSchema,
  WorkHelpersSchema,
  type WorkExecutor,
  type WorkIncompatibilityField,
} from "./work-executor";

// `work.compose` parses this once on the Host and routes it to the existing owners (createWork,
// epics, automations); semantic checks that need state (project ownership, sprint status, crew
// definition, runAt distance) stay with those owners.

const id = z.string().min(1).max(200);
/** A plan spans at most this many projects; a task exactly one. */
export const WORK_DRAFT_MAX_PROJECTS = 8;

const editable = AutomationEditableConfigurationSchema.shape;
/** The automation trigger union (continuous or event), shared rather than copied. */
const RepeatTriggerSchema = editable.trigger.unwrap();
/** The automation schedule, with `once` and its absolute `runAt` (epoch ms). */
const RepeatScheduleSchema = AutomationScheduleSchema.extend({
  scheduleKind: editable.scheduleKind,
  // HH:mm, checked with the cross-field rules so the wire inventory stays structural.
  time: z.string().max(5),
  runAt: SafeCounterSchema.min(1).optional(),
});
const RepeatLimitsSchema = z.strictObject({
  maxRunsPerDay: editable.maxRunsPerDay.unwrap().min(1).optional(),
  missedRunGraceMinutes: editable.missedRunGraceMinutes.unwrap().optional(),
});

/** Exactly one of `schedule` (time) or `trigger` (event or continuous) starts a repeat. */
export const WorkDraftWhenSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("now") }),
  /** Task: saved as To do. Plan: saved with manualStart. */
  z.strictObject({ kind: z.literal("later") }),
  z.strictObject({
    kind: z.literal("repeat"),
    schedule: RepeatScheduleSchema.optional(),
    trigger: RepeatTriggerSchema.optional(),
    limits: RepeatLimitsSchema.optional(),
  }),
]);

/** Which model runs the work and with which access; the same fields tasks and epics store. */
export const WorkDraftExecutionSchema = z.strictObject({
  modelChoice: ModelRoutingItemChoiceSchema.optional(),
  harness: SessionProviderSchema,
  providerAccountId: z.string().min(1).max(200).optional(),
  model: z.string().max(200),
  modelSettings: ModelSettingsSchema.optional(),
  runtimeMode: SessionRuntimeModeSchema,
});

/** Absent fields follow the project's workspace policy. `targets` is keyed by project id. */
export const WorkDraftWorkspaceSchema = z.strictObject({
  isolate: z.boolean().optional(),
  targets: z.record(id, EpicWorkspaceSchema).optional(),
});

/** Absent `enabled` follows the project setting, whatever the source (K6, B34). */
export const WorkDraftReviewSchema = z.strictObject({
  enabled: z.boolean().optional(),
  verifyCommand: z.string().min(1).max(2_000).optional(),
  reviewer: TaskConfigurationSchema.shape.reviewerConfig,
});

export const WorkDraftPlanSchema = z.strictObject({
  approvePlan: z.boolean().optional(),
  maxRunningTasks: SafeCounterSchema.min(1).max(20).optional(),
  finalReview: z.boolean().optional(),
});

/** The task template a draft was filled from; the same id and version a task stores. The task
 * parser checks the id's characters, so the wire inventory stays structural. */
export const WorkDraftWorkflowSchema = z.strictObject({
  id: z.string().min(1).max(100),
  version: SafeCounterSchema.min(1),
});

/** Applied by the sprint Host on its next ingest; kept and shown until it lands (B01, B02). */
export const WorkDraftSprintIntentSchema = TaskSprintIntentSchema;

/** Where the request came from; the same values a task's `origin` records. */
const WorkDraftOriginSchema = TaskConfigurationSchema.shape.origin.unwrap();

const draftObject = z.strictObject({
  /** The one idempotency key: the same id returns the first result, never a second record. */
  requestId: id,
  /** The owner's text, unchanged. A To do task with a title may leave it empty. */
  request: z.string().max(256_000),
  attachments: WorkAttachmentsSchema.optional(),
  /** Absent: the Host derives one from `request`, for tasks and plans alike (B15). */
  title: z.string().min(1).max(200).optional(),
  /** The first entry is the lead project of a plan. */
  projectIds: z.array(id).max(WORK_DRAFT_MAX_PROJECTS),
  shape: z.enum(["task", "plan"]),
  when: WorkDraftWhenSchema,
  /** Absent is one agent, as for tasks and automations. */
  executor: WorkExecutorSchema.optional(),
  helpers: WorkHelpersSchema.optional(),
  execution: WorkDraftExecutionSchema,
  workspace: WorkDraftWorkspaceSchema.optional(),
  review: WorkDraftReviewSchema.optional(),
  autoMerge: z.boolean().optional(),
  continueUntilDone: z.boolean().optional(),
  /** Absent: the Host default. There is no 0 meaning "default" or "no limit" (B14). */
  maxRunMinutes: SafeCounterSchema.min(1).max(10_080).optional(),
  budget: EpicBudgetSchema.optional(),
  plan: WorkDraftPlanSchema.optional(),
  /** A task's resources, checked before it starts. A task only. */
  preflightRequirements: TaskConfigurationSchema.shape.preflightRequirements,
  /** The template the task was filled from. A task only. */
  workflow: WorkDraftWorkflowSchema.optional(),
  sprintIntent: WorkDraftSprintIntentSchema.optional(),
  origin: WorkDraftOriginSchema,
});

const CREW_FIELD_PATH: Record<WorkIncompatibilityField, (string | number)[]> = {
  isolate: ["workspace", "isolate"],
  workspace: ["workspace", "targets"],
  review: ["review", "enabled"],
  autoMerge: ["autoMerge"],
  continueUntilDone: ["continueUntilDone"],
  model: ["execution", "modelChoice"],
};

/** One piece of work as every create surface describes it. */
export const WorkDraftSchema = draftObject.superRefine((draft, ctx) => {
  const issue = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  const projects = draft.projectIds.length;
  const repeat = draft.when.kind === "repeat" ? draft.when : undefined;
  const laterTask = draft.shape === "task" && draft.when.kind === "later";

  if (!draft.request.trim() && !(laterTask && Boolean(draft.title?.trim())))
    issue(["request"], "Describe the work to continue.");
  if (new Set(draft.projectIds).size !== projects)
    issue(["projectIds"], "Each project can appear only once.");
  if (draft.shape === "task" && !repeat && projects !== 1)
    issue(["projectIds"], "A task needs exactly one project.");
  if (draft.shape === "task" && repeat && projects > 1)
    issue(["projectIds"], "A repeating task runs in at most one project.");
  if (draft.shape === "plan" && projects < 1)
    issue(["projectIds"], "A plan needs at least one project.");
  // K11: an automation holds one project, so a repeating plan runs in exactly one.
  if (draft.shape === "plan" && repeat && projects !== 1)
    issue(["projectIds"], "A repeating plan runs in exactly one project.");
  if (draft.shape === "task" && draft.plan)
    issue(["plan"], "Plan options apply only when the work is planned first.");
  if ((draft.shape === "plan" || repeat) && (draft.preflightRequirements?.length || draft.workflow))
    issue(["preflightRequirements"], "Resources and templates apply only to a single task.");

  if (repeat) {
    if (!repeat.schedule === !repeat.trigger)
      issue(["when"], "A repeat needs either a schedule or a trigger.");
    const schedule = repeat.schedule;
    if (schedule && !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time))
      issue(["when", "schedule", "time"], "Choose a time as HH:mm.");
    if (schedule && (schedule.scheduleKind === "once") !== (schedule.runAt !== undefined))
      issue(["when", "schedule", "runAt"], "A one-time repeat needs runAt, and only it.");
    if (repeat.trigger?.kind === "event" && projects === 0)
      issue(["projectIds"], "An event trigger needs a project (K7).");
    if (draft.sprintIntent)
      issue(["sprintIntent"], "A repeat cannot target one sprint; add its work to a sprint.");
  }

  const targets = Object.keys(draft.workspace?.targets ?? {});
  if (targets.some((projectId) => !draft.projectIds.includes(projectId)))
    issue(["workspace", "targets"], "A working branch must belong to one of the projects.");

  if (draft.executor?.kind === "crew") {
    const blocked = crewIncompatibility({
      isolate: draft.workspace?.isolate,
      workspace: targets.length > 0 ? draft.workspace?.targets : undefined,
      review: draft.review?.enabled,
      autoMerge: draft.autoMerge,
      continueUntilDone: draft.continueUntilDone,
      modelChoice: draft.execution.modelChoice,
    });
    if (blocked) issue(CREW_FIELD_PATH[blocked.field], blocked.reason);
  }
});

/** A parsed draft; `executor` is always set (one agent when the wire left it out). */
export type WorkDraft = Omit<z.infer<typeof WorkDraftSchema>, "executor"> & {
  executor: WorkExecutor;
};
export type WorkDraftWhen = z.infer<typeof WorkDraftWhenSchema>;

/** The `work.compose` RPC: one draft in, the one record it became out. The wire inventory is
 * structural; the Host applies `parseWorkDraft` for the cross-field rules. */
export const WorkComposeParamsSchema = z.strictObject({ draft: draftObject });
export const WorkComposeResultSchema = z.strictObject({
  kind: z.enum(["task", "goal", "automation"]),
  id,
  /** The sprint intent is kept on the work and lands on the sprint Host's next ingest. */
  sprint: z.literal("pending").optional(),
});
export type WorkComposeResult = z.infer<typeof WorkComposeResultSchema>;

/** The receipt belongs to the schedule, even when each run creates a plan. */
export function workDestination(
  shape: WorkDraft["shape"],
  when: WorkDraft["when"]["kind"],
): WorkComposeResult["kind"] {
  if (when === "repeat") return "automation";
  return shape === "plan" ? "goal" : "task";
}
export const WORK_COMPOSE_CAPABILITY = "work.compose.v1";
export const WORK_ATTACHMENTS_CAPABILITY = "work.attachments.v1";
export {
  SESSION_WORK_CAPABILITY,
  SessionWorkParamsSchema,
  SessionWorkResultSchema,
  type SessionWorkItem,
} from "./session-work";
/**
 * Why a `work.compose` request id that was used before makes nothing. A client matches this text,
 * as these refusals have no code of their own.
 */
export const WORK_REQUEST_USED = {
  gone: "Task ID was reused or its task no longer exists.",
  different: "This request ID was already used for different work.",
} as const;

/** The record id the Host gives a request, whatever its kind; a client reconciles an uncertain
 * save by looking it up. Same digest as the Host's synchronous `workRecordId` in
 * `host/work/compose.ts`, which its own sync callers need; compose.test.ts pins the two equal. */
export async function workRecordId(requestId: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(requestId)),
  );
  const hex = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0"));
  return `work-${hex.join("").slice(0, 32)}`;
}

/** Validates a draft from the wire. Throws with the first reason; never trusts the client. */
export function parseWorkDraft(value: unknown): WorkDraft {
  const parsed = WorkDraftSchema.safeParse(value);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Invalid work draft");
  // Absent is one agent, as for tasks and automations.
  return { ...parsed.data, executor: parsed.data.executor ?? { kind: "agent" } };
}
