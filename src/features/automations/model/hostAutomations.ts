import { parseWorkFiles } from "../../tasks/public/workFileRefs";
import type { RemoteAttachment } from "../../connections/public/protocol";
import { isRemoteProvider, type RemoteProvider } from "../../connections/model/protocol";
import { RUNTIME_MODES, type RuntimeMode } from "../../sessions/model/session";
import {
  isScheduleKind,
  type AutomationScheduleKind,
  type HostAutomationSchedule,
} from "./automationSchedule";
import type { AutomationRunStatus } from "./automations";
import {
  crewIncompatibility,
  parseWorkExecutor,
  parseWorkHelpers,
  type WorkExecutor,
  type WorkHelpers,
} from "../../../shared/model/host-contracts/work-executor";
import {
  AUTOMATION_EVENTS,
  AUTOMATION_TIME_PATTERN,
  RecipeSchema,
  type AutomationRunReason,
  type Recipe,
  type RecipeInstance,
} from "../../../shared/model/host-contracts/automations";
import {
  ModelRoutingItemChoiceSchema,
  type ModelRoutingItemChoice,
  type ModelRoutingTarget,
} from "../../../shared/model/host-contracts/model-routing";

/** Automations a machine's host runs on its own schedule, whether or not a
 * desktop is open. The host advertises this capability when it has them. */
export const HOST_AUTOMATIONS = "automations";
export const HOST_AUTOMATION_ROOM = "automations.room.v1";
export const HOST_AUTOMATION_MIGRATION = "automations.host-migration";
export const HOST_AUTOMATION_PROJECT_TASKS = "automations.project-tasks";
export const HOST_AUTOMATION_PROJECT_SCAN = "automations.project-scan";
export const HOST_AUTOMATION_RECIPES = "automations.recipes";
export const HOST_AUTOMATION_DECISION_GUARD = "automations.decision-guard";

export type HostAutomationInput = HostAutomationSchedule & {
  template?: { kind: "project-scan"; sourceStewardId: string };
  /** Ordered steps each occurrence runs instead of one prompt; the Host numbers its versions. */
  recipe?: Recipe;
  id: string;
  name: string;
  prompt: string;
  attachments?: RemoteAttachment[];
  /** The host's ID for the project folder. */
  projectId: string;
  harness: RemoteProvider;
  providerAccountId?: string;
  modelChoice?: ModelRoutingItemChoice;
  /** Who runs each occurrence. Absent is one agent. */
  executor?: WorkExecutor;
  /** Subagents and advisor for each occurrence. Absent follows Settings > Models. */
  helpers?: WorkHelpers;
  model: string;
  modelSettings: Record<string, string>;
  runtimeMode: RuntimeMode;
  /** Zero run time inherits the routing default; zero daily runs means no limit. */
  maxRunMinutes: number;
  maxRunsPerDay: number;
  missedRunGraceMinutes?: number;
  enabled: boolean;
  /** Omitted inherits the execution Host project policy. */
  isolate?: boolean;
  /** Each occurrence plans an epic first; absent makes one task. */
  action?: "task" | "plan";
  /** Absent follows the one work default (reviewed), whatever made the work. */
  review?: boolean;
  /** Omitted preserves the legacy scheduled trigger. */
  trigger?:
    | { kind: "continuous"; minimumGapMinutes: number }
    | { kind: "event"; event: HostAutomationEvent };
};

export type HostAutomationEvent = (typeof AUTOMATION_EVENTS)[number];

export type HostAutomation = HostAutomationInput & {
  nativeMigrationState?: {
    receipt: string;
    fingerprint: string;
    phase: "prepared" | "committed";
    sourceAutomationId: string;
  };
  nextRunAt: number;
  lastRunAt?: number;
  lastRunStatus?: AutomationRunStatus;
  lastRunError?: string;
  lastSessionId?: string;
  /** A run is going and its session is waiting on an approval or a question. */
  needsInput?: boolean;
  createdAt: number;
  updatedAt: number;
};

export type HostAutomationRun = {
  execution?: ModelRoutingTarget;
  maxRunMinutes?: number;
  /** Already-owned reservation compensation; no provider/workspace launch. */
  cleanupPending?: boolean;
  id: string;
  automationId: string;
  trigger: "scheduled" | "manual" | "event";
  scheduledFor: number;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  status: AutomationRunStatus;
  /** Canonical Task created for this project automation occurrence. */
  nativeRunId?: string;
  nativeSessionId?: string;
  taskId?: string;
  /** The epic a plan automation's occurrence created. */
  epicId?: string;
  /** A recipe occurrence: the version it started on, its step results and why it stopped. */
  recipe?: RecipeInstance;
  cancellationRequested?: boolean;
  sessionId?: string;
  /** The session turn this run started. */
  runId?: string;
  error?: string;
  /** Why it was skipped or failed, when the Host knows; `error` is only its English wording. */
  reason?: AutomationRunReason;
  /** While running: the session is waiting on an approval or a question. */
  needsInput?: boolean;
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function whole(value: unknown, min: number, max: number, label: string) {
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max)
    throw new Error(`Invalid automation ${label}`);
  return Number(value);
}

/** Validates what a desktop sent. Throws with the reason on bad input. */
export function parseHostAutomation(input: unknown): HostAutomationInput {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid automation");
  const v = input as Record<string, unknown>;
  if (typeof v.id !== "string" || !ID.test(v.id)) throw new Error("Invalid automation ID");
  if (typeof v.name !== "string" || !v.name.trim() || v.name.length > 200)
    throw new Error("Automation name is required and must be under 200 characters.");
  let recipe: Recipe | undefined;
  if (v.recipe !== undefined) {
    recipe = RecipeSchema.parse(v.recipe);
    if (new Set(recipe.steps.map((step) => step.id)).size !== recipe.steps.length)
      throw new Error("Recipe steps need distinct IDs.");
    if (!v.projectId || v.trigger !== undefined || v.template !== undefined)
      throw new Error("A recipe runs in one project, on a schedule or by hand.");
  }
  // A recipe's steps hold the work; its prompt only names it for lists that show one.
  const prompt = recipe && (typeof v.prompt !== "string" || !v.prompt.trim()) ? v.name : v.prompt;
  if (
    typeof prompt !== "string" ||
    !prompt.trim() ||
    prompt.length > 256_000 ||
    prompt.includes("\0")
  )
    throw new Error("Automation prompt is required.");
  if (
    v.projectId !== undefined &&
    v.projectId !== "" &&
    (typeof v.projectId !== "string" || !ID.test(v.projectId))
  )
    throw new Error("Choose a project for this automation.");
  if (!isRemoteProvider(v.harness)) throw new Error("Invalid automation agent");
  if (
    v.providerAccountId !== undefined &&
    (typeof v.providerAccountId !== "string" ||
      !v.providerAccountId.trim() ||
      v.providerAccountId.length > 200)
  )
    throw new Error("Invalid automation provider account");
  if (typeof v.model !== "string" || !v.model.trim() || v.model.length > 200)
    throw new Error("Invalid automation model");
  if (!RUNTIME_MODES.includes(v.runtimeMode as never))
    throw new Error("Invalid automation run mode.");
  if (
    typeof v.scheduleKind !== "string" ||
    (v.scheduleKind !== "once" && !isScheduleKind(v.scheduleKind))
  )
    throw new Error("Invalid automation schedule.");
  // The Host checks that a one-time run is ahead when it turns the automation on.
  if (v.scheduleKind === "once" && !Number.isSafeInteger(v.runAt))
    throw new Error("A one-time automation needs a run time.");
  if (v.scheduleKind !== "once" && v.runAt !== undefined)
    throw new Error("Only a one-time automation has a run time.");
  if (v.scheduleKind === "once" && v.trigger !== undefined)
    throw new Error("A one-time automation runs at its time, not on a trigger.");
  if (typeof v.time !== "string" || !AUTOMATION_TIME_PATTERN.test(v.time))
    throw new Error("Invalid automation time.");
  const settings = v.modelSettings ?? {};
  if (
    typeof settings !== "object" ||
    Array.isArray(settings) ||
    Object.values(settings as object).some((value) => typeof value !== "string")
  )
    throw new Error("Invalid model settings");
  if (
    (v.isolate !== undefined && typeof v.isolate !== "boolean") ||
    (v.review !== undefined && typeof v.review !== "boolean") ||
    (v.action !== undefined && v.action !== "task" && v.action !== "plan")
  )
    throw new Error("Invalid automation options");
  const plan = v.action === "plan";
  // K11: an automation holds one project, so a repeating plan runs in exactly one.
  if (plan && (!v.projectId || recipe || v.template !== undefined))
    throw new Error("A planning automation needs one project and plans its own steps.");
  const executor = parseWorkExecutor(v.executor);
  const helpers = parseWorkHelpers(v.helpers);
  // A General automation runs in a Room session, not a project task, so these would be dropped.
  if (!v.projectId && (executor || helpers || v.isolate !== undefined))
    throw new Error("Who runs it, helpers and worktree need a project.");
  if (executor?.kind === "crew") {
    const conflict = crewIncompatibility({
      isolate: v.isolate as boolean | undefined,
      modelChoice: v.modelChoice as { kind: string } | undefined,
    });
    if (conflict) throw new Error(`${conflict.field}: ${conflict.reason}`);
  }
  // Each step runs with the automation's settings, so a crew step is checked against them too.
  for (const step of recipe?.steps ?? []) {
    if (step.kind !== "task" || (step.executor ?? executor)?.kind !== "crew") continue;
    const conflict = crewIncompatibility({
      isolate: v.isolate as boolean | undefined,
      modelChoice: (step.modelChoice ?? v.modelChoice) as { kind: string } | undefined,
    });
    if (conflict) throw new Error(`${step.title}: ${conflict.field}: ${conflict.reason}`);
  }
  let trigger: HostAutomationInput["trigger"];
  if (v.trigger !== undefined) {
    if (!v.trigger || typeof v.trigger !== "object" || Array.isArray(v.trigger))
      throw new Error("Invalid automation trigger");
    const value = v.trigger as Record<string, unknown>;
    if (
      value.kind === "continuous" &&
      Object.keys(value).every((key) => ["kind", "minimumGapMinutes"].includes(key))
    )
      trigger = {
        kind: "continuous",
        minimumGapMinutes: whole(value.minimumGapMinutes, 1, 10_080, "minimum gap"),
      };
    else if (
      value.kind === "event" &&
      Object.keys(value).every((key) => ["kind", "event"].includes(key)) &&
      AUTOMATION_EVENTS.some((event) => event === value.event)
    )
      trigger = { kind: "event", event: value.event as HostAutomationEvent };
    else throw new Error("Invalid automation trigger");
    // Events come from one project's work; a General automation would catch every project's.
    if (trigger.kind === "event" && !v.projectId)
      throw new Error("An event trigger needs a project.");
  }
  if (
    v.template !== undefined &&
    (!v.template ||
      typeof v.template !== "object" ||
      Array.isArray(v.template) ||
      (v.template as Record<string, unknown>).kind !== "project-scan" ||
      typeof (v.template as Record<string, unknown>).sourceStewardId !== "string" ||
      !ID.test((v.template as Record<string, unknown>).sourceStewardId as string))
  )
    throw new Error("Invalid automation template");
  return {
    ...(recipe ? { recipe } : {}),
    ...(v.template ? { template: v.template as HostAutomationInput["template"] } : {}),
    ...(trigger ? { trigger } : {}),
    ...(typeof v.isolate === "boolean" ? { isolate: v.isolate } : {}),
    ...(plan ? { action: "plan" as const } : {}),
    ...(typeof v.review === "boolean" ? { review: v.review } : {}),
    id: v.id,
    name: v.name.trim(),
    prompt,
    ...parseWorkFiles(v.attachments),
    projectId: typeof v.projectId === "string" ? v.projectId : "",
    harness: v.harness,
    ...(v.providerAccountId === undefined
      ? {}
      : { providerAccountId: v.providerAccountId as string }),
    ...(v.modelChoice === undefined
      ? {}
      : { modelChoice: ModelRoutingItemChoiceSchema.parse(v.modelChoice) }),
    ...(executor ? { executor } : {}),
    ...(helpers ? { helpers } : {}),
    model: v.model,
    modelSettings: settings as Record<string, string>,
    runtimeMode: v.runtimeMode as RuntimeMode,
    ...(v.scheduleKind === "once"
      ? { scheduleKind: "once" as const, runAt: v.runAt as number }
      : { scheduleKind: v.scheduleKind as AutomationScheduleKind }),
    minute: whole(v.minute, 0, 59, "time"),
    time: v.time,
    dayOfWeek: whole(v.dayOfWeek, 0, 6, "time"),
    maxRunMinutes: whole(v.maxRunMinutes ?? 0, 0, 10_080, "run limit"),
    // K13: a repeating plan with no daily limit runs once a day; zero still means no limit.
    maxRunsPerDay: whole(v.maxRunsPerDay ?? (plan ? 1 : 0), 0, 1_000, "run limit"),
    ...(v.missedRunGraceMinutes === undefined
      ? {}
      : { missedRunGraceMinutes: whole(v.missedRunGraceMinutes, 0, 43_200, "missed run grace") }),
    enabled: v.enabled !== false,
  };
}
