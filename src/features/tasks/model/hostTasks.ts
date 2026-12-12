import { parseWorkFiles } from "../public/workFileRefs";
import type { RemoteAttachment } from "../../connections/public/protocol";
import {
  ModelRoutingItemChoiceSchema,
  type ModelRoutingItemChoice,
  type ModelRoutingTarget,
} from "../../../shared/model/host-contracts/model-routing";
import { NO_VERDICT } from "./taskRules";
import { truncateCodeUnits } from "../../../shared/lib/text/truncate";
import type { TaskStop, TaskWait } from "../../../shared/model/host-contracts/task-stop";
import {
  TaskSprintIntentSchema,
  type TaskSprintIntent,
} from "../../../shared/model/host-contracts/tasks";
import {
  crewIncompatibility,
  parseWorkExecutor,
  parseWorkHelpers,
  type WorkExecutor,
  type WorkHelpers,
  type WorkResolved,
} from "../../../shared/model/host-contracts/work-executor";
export { workCrewId } from "../../../shared/model/host-contracts/work-executor";

import type { TaskAcceptanceReport } from "./taskAcceptance";
import { parseTaskRunBudget, type TaskRunBudget, type TaskRunBudgetUsage } from "./taskBudget";
import {
  parseTaskPreflightRequirements,
  type TaskPreflightRequirement,
  type TaskPreflightReport,
} from "./taskPreflight";
export type { TaskAcceptanceCriterion, TaskAcceptanceReport } from "./taskAcceptance";
import { parseProviderAccountId } from "../../providers/model/providerAccountId";
import { parseTaskWorkspace, type TaskWorkspace } from "./taskWorkspace";
import { parseCrewScopes } from "../../crews/model/crew";
import type { BranchDeliveryPlan } from "../../workspaces/model/contracts";
export {
  TASK_MOVES,
  canMoveTask,
  canEditTask,
  MAX_TASK_REVIEW_FAILURES,
  TASK_INPUT_REQUIRED,
  taskReviewFailureCount,
  taskRequiresInstructions,
  canTakeOverBlockedTask,
  hasUnmergedBranch,
  NO_VERDICT,
} from "./taskRules";
import { isRemoteProvider } from "../../connections/public/protocol";
import type { RemoteProvider } from "../../connections";
import { RUNTIME_MODES, type RuntimeMode } from "../../sessions/model/session";

/** A backlog of tasks a machine's host works through on its own, whether or
 * not a desktop is open. The host advertises this capability when it has it. */
export const HOST_TASKS = "tasks";
/** Explicit local account profiles for unattended task and epic runs. */
export const HOST_TASK_ACCOUNTS = "tasks.provider-accounts";
/** Explicitly clear an independently configured task reviewer on edit. */
export const HOST_TASK_REVIEWER_PROFILE = "tasks.reviewer-profile";

/** The host keeps manual to-do items: tasks the owner adds by hand that no
 * agent starts until they are moved to the queue. The host advertises this
 * capability when it has it; an older host knows only queued tasks. */
export const HOST_TASKS_TODO = "tasks.todo";
/** Progress-aware continuous execution, including planner format recovery. */
export const HOST_TASK_CONTINUATION = "tasks.continue-until-done";

export const TASK_STATUSES = [
  "todo",
  "queued",
  "running",
  "verifying",
  "review",
  "done",
  "blocked",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** The board's columns. A task being verified is shown under Running. */
export const TASK_COLUMNS = [
  "todo",
  "queued",
  "running",
  "review",
  "done",
  "blocked",
] as const satisfies readonly TaskStatus[];
export type TaskColumn = (typeof TASK_COLUMNS)[number];

export function taskColumn(status: TaskStatus): TaskColumn {
  return status === "verifying" ? "running" : status;
}

/** What the host checked after the agent finished, before review. */
export type TaskVerification = {
  command?: { exitCode: number | null; output: string; timedOut: boolean };
  review?: { verdict: "pass" | "fail"; note: string; sessionId: string };
  acceptance?: TaskAcceptanceReport;
};

export type TaskOwnerNotice = {
  id: string;
  /** remaining_finding: correction limit reached with this finding open.
   * external_check: needs a device/access/credential the task could not get.
   * auto_continued: a stop condition was converted into continued work.
   * info: anything else the owner should know after completion. */
  kind: "remaining_finding" | "external_check" | "auto_continued" | "info";
  /** One short sentence for the owner, plain language. */
  message: string;
  at: number;
};

export type TaskReviewNote = {
  id: string;
  finding: string;
  suggestion?: string;
  /** Supporting prose preserved from legacy reviews without structured findings. */
  details?: string;
  kind: "finding" | "suggestion";
  /** Explicit reviewer classification; absent means a repairable deliverable. */
  category?: "code" | "external";
  /** The reviewer that last reported it, when its session is available. */
  sessionId?: string;
  sessionIds?: string[];
  createdAt: number;
  updatedAt: number;
  occurrences: number;
  readAt?: number;
  resolvedAt?: number;
};

export const TASK_SOURCES = ["manual", "goal", "steward", "automation"] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];

/** Where a request for work entered the app; stored on the task by `createWork`. */
export const WORK_ORIGIN_KINDS = [
  "board",
  "session",
  "crew",
  "room",
  "voice",
  "automation",
  "steward",
  "goal",
  "mobile",
  /** An Assistant job: its epic and the tasks it plans. */
  "assistant",
] as const;
export type WorkOrigin = {
  kind: (typeof WORK_ORIGIN_KINDS)[number];
  sessionId?: string;
  messageId?: string;
  automationRunId?: string;
};

export type HostTaskInput = {
  budget?: TaskRunBudget;
  preflightRequirements?: TaskPreflightRequirement[];
  workflowId?: string;
  workflowVersion?: number;
  /** Who runs the task. A crew's workers are separate tasks. Absent counts as one agent. */
  executor?: WorkExecutor;
  /** Subagents and advisor for this task. Absent follows Settings > Models. */
  helpers?: WorkHelpers;
  /** Host-owned Crew assignment and its independently selected reviewer. */
  crewRunId?: string;
  crewScopes?: string[];
  /** Working-copy snapshot the independent crew reviewer inspected. */
  crewReviewFingerprint?: string;
  reviewerConfig?: {
    harness: RemoteProvider;
    model: string;
    modelSettings: Record<string, string>;
    instructions: string;
  };
  id: string;
  title: string;
  prompt: string;
  attachments?: RemoteAttachment[];
  /** The host's ID for the project folder. */
  projectId: string;
  harness: RemoteProvider;
  /** Local profile on the executing host. Absent retains legacy host default. */
  providerAccountId?: string;
  modelChoice?: ModelRoutingItemChoice;
  model: string;
  modelSettings: Record<string, string>;
  runtimeMode: RuntimeMode;
  /** Stop a run still going after this long; zero means off. */
  maxRunMinutes: number;
  /** Use the Work default at first execution; keep the resolved value on retries. */
  inheritMaxRunMinutes?: true;
  /** Run on a new branch in its own worktree when the project is a git
   * repository. A task saved before this existed counts as true. */
  isolate?: boolean;
  workspace?: TaskWorkspace;
  /** Persisted board/queue order. */
  position?: number;
  /** A shell command that must exit with zero before the task reaches review. */
  verifyCommand?: string;
  /** Have a second agent review the result. Counts as true when absent. */
  review?: boolean;
  /** Legacy preference, accepted for migration only. The Host suspends it and
   * requires a fresh SHA-bound owner approval for integration delivery. */
  autoMerge?: boolean;
  /** Keep correcting actionable failures while work progresses. Owner stops,
   * unchanged attempts and genuinely unavailable resources still require input. */
  continueUntilDone?: boolean;
  /** The epic this task was planned for. */
  epicId?: string;
  /** Where the task came from. Absent counts as manual or planned by an epic. */
  source?: TaskSource;
  /** The owner's words, unchanged; `prompt` adds any short context after them. */
  request?: string;
  /** The entry point and message that asked for this task. */
  origin?: WorkOrigin;
  /** The steward that proposed this task. */
  stewardId?: string;
  automationId?: string;
  automationRunId?: string;
  /** Tasks that must be done (merged) before this one starts. */
  dependsOn?: string[];
  /** The sprint this task was created for; kept until the sprint Host applies it. */
  sprintIntent?: TaskSprintIntent;
};

/** Wire-only clear sentinel; persisted tasks keep a normalized optional profile. */
export type HostTaskWireInput = Omit<HostTaskInput, "reviewerConfig" | "maxRunMinutes"> & {
  maxRunMinutes?: number;
  reviewerConfig?: HostTaskInput["reviewerConfig"] | null;
};

/** Task-specific extension of the frozen workspace review; these ignored outputs need explicit review too. */
export interface TaskDeliveryArtifactsPreview {
  paths: string[];
  hashes: Record<string, string>;
  sourceFingerprint: string;
  targetFingerprint: string;
  targetHashes: Record<string, string | null>;
  blockers: string[];
}
export type TaskDeliveryReview = BranchDeliveryPlan & { artifacts?: TaskDeliveryArtifactsPreview };

export type HostTask = HostTaskInput & {
  /** How the executor, model and helpers were chosen at start; Host-written. */
  resolved?: WorkResolved;
  /** Why the task stopped; Host-written, and the owner configuration parser never accepts it. */
  stop?: TaskStop;
  /** Why a queued task has not started; Host-written. */
  wait?: TaskWait;
  /** The exact crew coordinator Work occurrence is waiting or has unknown dispatch. */
  /** Host-resolved reviewer routing target. */
  reviewerTarget?: ModelRoutingTarget;
  /** Owner-only invocation identity; scheduler retries retain the same occurrence. */
  workInvocationId?: string;
  /** First execution freezes the inherited runtime across repairs and recovery. */
  runtimeLimitResolvedAt?: number;
  /** Registry identity survives directory retirement; paths are only materialization hints. */
  workspaceId?: string;
  /** Durable attempt identity keeps prepare retries idempotent without reusing an already delivered workspace. */
  workspaceGenerationId?: string;
  workspaceActivityId?: string;
  deliveryState?: "awaitingOwner" | "merged" | "published";
  deliveryOperationId?: string;
  artifactDeliveryPending?: boolean;
  /** An incomplete artifact delivery fences directory retirement until its receipt reconciles. */
  artifactDeliveryActivityId?: string;
  /** Owner-reviewed ignored outputs, bound to the same opaque delivery plan token. */
  deliveryArtifacts?: TaskDeliveryArtifactsPreview & {
    planToken: string;
    sourceHead: string;
    targetDirectory: string;
  };
  /** Persisted autoMerge settings are suspended until a fresh SHA-bound owner approval. */
  deliveryApprovalRequired?: boolean;
  finalization?: {
    branch: string;
    head: string;
    status: string;
    diff: string;
    fingerprint: string;
    clean: boolean;
  };
  evaluation?: {
    accepted: boolean;
    reviewMinutes: number;
    corrections: number;
    recordedAt: number;
  };
  budgetUsage?: TaskRunBudgetUsage;
  preflight?: TaskPreflightReport;
  /** Durable, host-owned identity of this task's current crew execution. */
  crewExecutionId?: string;
  status: TaskStatus;
  sessionId?: string;
  /** The session turn this task started. */
  runId?: string;
  /** Host-projected delivered supervisor writes; unknown outcomes remain separate. */
  assistantFollowups?: { delivered: number; unconfirmed: number };
  /** Diagnostic only: the exact current run has had no observed output for 15 min. */
  runStall?: { sessionId: string; runId: string; lastActivityAt: number; detectedAt: number };
  /** Why the task is blocked. */
  error?: string;
  /** Failed checks carried into the next worker run, including via To do. */
  retryFeedback?: string;
  /** Automatic correction runs used by an epic/steward task, persisted across restarts. */
  repairAttempts?: number;
  /** Host-owned committed-conflict recovery identity; never accepted from task input. */
  conflictRecovery?: {
    childId: string;
    sourceHead: string;
    targetHead: string;
    targetDirectory: string;
    targetBranch: string;
    /** One attempted peer message; unknown delivery is never replayed. */
    peer?: {
      taskId: string;
      createdAt: number;
      workInvocationId: string;
      sessionId: string;
      runId: string;
      commandId: string;
    };
  };
  conflictParent?: {
    id: string;
    createdAt: number;
    workInvocationId?: string;
    sourceHead: string;
    targetHead: string;
    targetDirectory: string;
    targetBranch: string;
  };
  repairAdvisor?: {
    requestId: string;
    sessionId: string;
    findings: string;
    feedback: string;
    error: string;
    fingerprint: string;
    runtimeRetryNotice?: {
      id: string;
      kind?: "remaining_finding" | "external_check" | "auto_continued" | "info";
      message: string;
      at: number;
    };
    takeover?: boolean;
  };

  /** Failed reviews since the owner last changed the task instructions. */
  reviewFailureCount?: number;
  /** One independent recovery worker per owner instruction revision. */
  blockedTakeover?: {
    at: number;
    previousSessionId?: string;
    blocker: string;
  };
  /** The finding that triggered the latest automatic correction. */
  repairNote?: string;
  /** The failed check plus working-copy contents, used to stop unchanged retries. */
  checkFailureFingerprint?: string;
  /** Non-blocking items the owner should see once the task finishes (remaining
   * findings, unavailable external checks, auto-continued limits). The task
   * keeps running instead of stopping for them. */
  ownerNotices?: TaskOwnerNotice[];
  /** The task finished after exhausting automatic correction with open
   * findings; review PASS is not claimed. */
  completedWithFindings?: boolean;
  /** Bounded, durable outcomes; worker summaries are claims, not acceptance evidence. */
  attemptHistory?: {
    attempt: number;
    at: number;
    workerSessionId?: string;
    reviewerSessionId: string;
    workerSummary: string;
    verdict: "pass" | "fail";
    reviewOnly?: boolean;
    note: string;
    findings: string[];
    workspaceFingerprint?: string;
  }[];
  /** An owner-requested recheck must never launch another worker implicitly. */
  reviewOnly?: boolean;
  /** Durable review findings; absent on hosts predating task notes. */
  reviewNotes?: TaskReviewNote[];
  /** The branch an isolated task works on, and the worktree it is checked
   * out in. Kept until the task is merged or discarded. */
  branch?: string;
  worktreeCwd?: string;
  /** The branch the project was on when the task branch was created, and the
   * commit the task branch started from. */
  baseBranch?: string;
  baseCommit?: string;
  /** Checkout selected for delivery, independent of the task's working copy. */
  deliveryCwd?: string;
  /** Delivery is recorded separately from implementation completion. The branch is retained. */
  merged?: boolean;
  /** The merge happened on its own, and when. */
  autoMerged?: boolean;
  mergedAt?: number;
  /** Integration commit needed by same-project dependent tasks. */
  deliveredCommit?: string;
  /** Ignored local output paths delivered alongside this task, for dependency transfer. */
  artifactPaths?: string[];
  artifactHashes?: Record<string, string>;
  /** Legacy intent only; never an authorization to deliver without a fresh owner plan. */
  deliveryRequested?: boolean;
  /** Dependency outputs have been copied into this task's retained checkout. */
  dependencyArtifactsPrepared?: boolean;
  verification?: TaskVerification;
  /** The reviewer's session turn while it is still running. */
  reviewer?: {
    sessionId?: string;
    runId?: string;
    startedAt: number;
    /** New reviews must explicitly report evidence for every acceptance criterion. */
    acceptanceRequired?: boolean;
    /** Working-copy contents inspected by this reviewer, when available. */
    workspaceFingerprint?: string;
    error?: string;
    /** Format-only follow-ups; these do not launch another implementation worker. */
    verdictRepairAttempts?: number;
    verdictRepairPending?: boolean;
    /** Trusted host interruption; waits for daily capacity without rereviewing from scratch. */
    recoveryPending?: boolean;
  };
  /** What the task branch changes, for a task in review. */
  diffStat?: string;
  /** Why the last attempt to merge a reviewed task failed. */
  mergeError?: string;
  /** Owner follow-up after a delivery into a checkout with uncommitted edits. */
  deliveryNote?: string;
  /** Models are only used for conflicts in the retained task checkout. */
  mergeRepair?: {
    baseHead: string;
    conflicts: string[];
    attempts: number;
    prepared?: boolean;
    /** A flattened task delta to replay after the delivery history was replaced. */
    replayCommit?: string;
    /** Persisted before applying so interrupted replay can resume without discarding files. */
    replayStarted?: boolean;
  };
  /** Original results retained when replaying onto a replacement Git history. */
  historyRecovery?: Array<{
    branch: string;
    worktreeCwd?: string;
    baseCommit: string;
    head: string;
  }>;
  /** Retry unchanged checkout failures with backoff, without another agent. */
  mergeRetry?: { fingerprint: string; after: number };
  /** Cleanup failure does not discard the retained working copy's location. */
  cleanupError?: string;
  cleanupRetryAfter?: number;
  cleanupArchives?: string[];
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
};

export function isTaskStatus(value: unknown): value is TaskStatus {
  return TASK_STATUSES.some((status) => status === value);
}

/** Where a new task may start: on the queue, or as a to-do item. */
export function isNewTaskStatus(value: unknown): value is "todo" | "queued" {
  return value === "todo" || value === "queued";
}

export const EMPTY_PROMPT_ERROR = "Add a description before starting this task with an agent.";

/** The dependencies a task still waits for: those not done yet. A dependency
 * that was deleted no longer holds the task back. */
export function unfinishedDependencies<T extends Pick<HostTask, "id" | "status">>(
  task: Pick<HostTask, "dependsOn">,
  tasks: readonly T[],
): T[] {
  return (task.dependsOn ?? []).flatMap((id) => {
    const dependency = tasks.find((entry) => entry.id === id);
    return dependency &&
      (dependency.status !== "done" ||
        ("branch" in dependency &&
          Boolean(dependency.branch) &&
          !("merged" in dependency && dependency.merged)))
      ? [dependency]
      : [];
  });
}

/** Reads the reviewer's reply: its last line must be `VERDICT: PASS` or
 * `VERDICT: FAIL - <why>`. Anything else fails the review. */
export function parseReviewVerdict(reply: string): {
  verdict: "pass" | "fail";
  note: string;
} {
  const line = (reply.trim().split(/\r?\n/).pop() ?? "").replace(/[*_`]/g, "").trim();
  const match = /^VERDICT:\s*(PASS|FAIL)\b\s*[-–—:.]?\s*(.*)$/i.exec(line);
  if (!match) return { verdict: "fail", note: NO_VERDICT };
  const note = truncateCodeUnits(match[2].trim(), 300);
  return match[1].toUpperCase() === "PASS"
    ? { verdict: "pass", note }
    : { verdict: "fail", note: note || "The reviewer gave no reason." };
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Validates what a desktop sent. Throws with the reason on bad input. */
export function parseHostTask(input: unknown): HostTaskInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid task");
  const v = input as Record<string, unknown>;
  if (
    v.workflowId !== undefined &&
    (typeof v.workflowId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(v.workflowId))
  )
    throw new Error("Invalid task workflow identity.");
  if (
    v.workflowVersion !== undefined &&
    (!Number.isSafeInteger(v.workflowVersion) || Number(v.workflowVersion) < 1)
  )
    throw new Error("Invalid task workflow version.");
  const executor = parseWorkExecutor(v.executor);
  const helpers = parseWorkHelpers(v.helpers);
  if (executor?.kind === "crew" && v.crewRunId)
    throw new Error("A crew assignment cannot start another team task.");
  if (executor?.kind === "crew") {
    // The Host names the field to change; nothing is dropped silently.
    const conflict = crewIncompatibility({
      isolate: v.isolate as boolean | undefined,
      workspace: v.workspace,
      review: v.review as boolean | undefined,
      autoMerge: v.autoMerge as boolean | undefined,
      continueUntilDone: v.continueUntilDone as boolean | undefined,
      modelChoice: v.modelChoice as { kind: string } | undefined,
    });
    if (conflict) throw new Error(`${conflict.field}: ${conflict.reason}`);
  }
  if (v.crewRunId !== undefined && (typeof v.crewRunId !== "string" || !ID.test(v.crewRunId)))
    throw new Error("Invalid crew run");
  let reviewerConfig: HostTaskInput["reviewerConfig"];
  if (v.reviewerConfig !== undefined && v.reviewerConfig !== null) {
    const r = v.reviewerConfig as Record<string, unknown>;
    if (
      !r ||
      !isRemoteProvider(r.harness) ||
      typeof r.model !== "string" ||
      !r.model.trim() ||
      r.model.length > 200 ||
      typeof r.instructions !== "string" ||
      r.instructions.length > 12000 ||
      !r.modelSettings ||
      typeof r.modelSettings !== "object" ||
      Array.isArray(r.modelSettings) ||
      Object.values(r.modelSettings).some((x) => typeof x !== "string")
    )
      throw new Error("Invalid crew reviewer");
    reviewerConfig = {
      harness: r.harness,
      model: r.model,
      modelSettings: r.modelSettings as Record<string, string>,
      instructions: r.instructions,
    };
  }
  if (typeof v.id !== "string" || !ID.test(v.id)) throw new Error("Invalid task ID");
  if (typeof v.title !== "string" || !v.title.trim() || v.title.length > 200)
    throw new Error("Task title is required and must be under 200 characters.");
  // A to-do item may have no description; the host asks for one before an
  // agent starts the task.
  if (typeof v.prompt !== "string" || v.prompt.length > 256_000 || v.prompt.includes("\0"))
    throw new Error("Invalid task description.");
  if (typeof v.projectId !== "string" || !ID.test(v.projectId))
    throw new Error("Choose a project for this task.");
  if (!isRemoteProvider(v.harness)) throw new Error("Invalid task agent");
  if (typeof v.model !== "string" || !v.model.trim() || v.model.length > 200)
    throw new Error("Invalid task model");
  if (!RUNTIME_MODES.includes(v.runtimeMode as never)) throw new Error("Invalid task run mode.");
  const settings = v.modelSettings ?? {};
  if (
    typeof settings !== "object" ||
    Array.isArray(settings) ||
    Object.values(settings as object).some((value) => typeof value !== "string")
  )
    throw new Error("Invalid model settings");
  const limit = v.maxRunMinutes ?? 0;
  if (v.inheritMaxRunMinutes !== undefined && v.inheritMaxRunMinutes !== true)
    throw new Error("Invalid task run limit");
  if (!Number.isInteger(limit) || Number(limit) < 0 || Number(limit) > 10_080)
    throw new Error("Invalid task run limit");
  if (
    (v.isolate !== undefined && typeof v.isolate !== "boolean") ||
    (v.review !== undefined && typeof v.review !== "boolean") ||
    (v.autoMerge !== undefined && typeof v.autoMerge !== "boolean") ||
    (v.continueUntilDone !== undefined && typeof v.continueUntilDone !== "boolean")
  )
    throw new Error("Invalid task options");
  const check = v.verifyCommand ?? "";
  const workspace = parseTaskWorkspace(v.workspace);
  if (v.position !== undefined && (!Number.isSafeInteger(v.position) || Number(v.position) < 0))
    throw new Error("Invalid task position");
  if (typeof check !== "string" || check.length > 4000 || check.includes("\0"))
    throw new Error("Invalid check command");
  if (v.epicId !== undefined && (typeof v.epicId !== "string" || !ID.test(v.epicId)))
    throw new Error("Invalid task epic");
  if (v.source !== undefined && !TASK_SOURCES.some((source) => source === v.source))
    throw new Error("Invalid task source");
  if (v.stewardId !== undefined && (typeof v.stewardId !== "string" || !ID.test(v.stewardId)))
    throw new Error("Invalid task steward");
  for (const field of ["automationId", "automationRunId"])
    if (v[field] !== undefined && (typeof v[field] !== "string" || !ID.test(v[field] as string)))
      throw new Error("Invalid task automation origin");
  if (
    v.dependsOn !== undefined &&
    (!Array.isArray(v.dependsOn) ||
      v.dependsOn.length > 20 ||
      v.dependsOn.some((id) => typeof id !== "string" || !ID.test(id) || id === v.id))
  )
    throw new Error("Invalid task dependencies");
  return {
    id: v.id,
    ...(v.budget === undefined ? {} : { budget: parseTaskRunBudget(v.budget) }),
    ...(v.preflightRequirements === undefined
      ? {}
      : { preflightRequirements: parseTaskPreflightRequirements(v.preflightRequirements) }),
    ...(typeof v.workflowId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v.workflowId)
      ? { workflowId: v.workflowId }
      : {}),
    ...(Number.isSafeInteger(v.workflowVersion) && Number(v.workflowVersion) > 0
      ? { workflowVersion: Number(v.workflowVersion) }
      : {}),
    ...(executor ? { executor } : {}),
    ...(helpers ? { helpers } : {}),
    ...(typeof v.crewRunId === "string" ? { crewRunId: v.crewRunId } : {}),
    ...(v.crewScopes === undefined ? {} : { crewScopes: parseCrewScopes(v.crewScopes) }),
    ...(reviewerConfig || v.reviewerConfig === null ? { reviewerConfig } : {}),
    title: v.title.trim(),
    prompt: v.prompt,
    ...parseWorkFiles(v.attachments),
    projectId: v.projectId,
    harness: v.harness,
    ...(v.providerAccountId === undefined
      ? {}
      : { providerAccountId: parseProviderAccountId(v.providerAccountId, v.harness) }),
    ...(v.modelChoice === undefined
      ? {}
      : { modelChoice: ModelRoutingItemChoiceSchema.parse(v.modelChoice) }),
    model: v.model,
    modelSettings: settings as Record<string, string>,
    runtimeMode: v.runtimeMode as RuntimeMode,
    maxRunMinutes: Number(limit),
    inheritMaxRunMinutes:
      v.maxRunMinutes === undefined || v.inheritMaxRunMinutes === true ? true : undefined,
    ...(executor?.kind === "crew"
      ? { isolate: false }
      : v.isolate === undefined
        ? {}
        : { isolate: v.isolate as boolean }),
    ...(workspace ? { workspace } : {}),
    ...(v.position !== undefined ? { position: Number(v.position) } : {}),
    ...(check.trim() ? { verifyCommand: check.trim() } : {}),
    review: executor?.kind === "crew" ? false : v.review !== false,
    ...(v.autoMerge === true ? { autoMerge: true } : {}),
    ...(v.continueUntilDone === true ? { continueUntilDone: true } : {}),
    ...(typeof v.epicId === "string" ? { epicId: v.epicId } : {}),
    ...(typeof v.source === "string" ? { source: v.source as TaskSource } : {}),
    ...(typeof v.request === "string" ? { request: v.request } : {}),
    ...(v.origin === undefined ? {} : { origin: parseWorkOrigin(v.origin) }),
    ...(typeof v.stewardId === "string" ? { stewardId: v.stewardId } : {}),
    ...(typeof v.automationId === "string" ? { automationId: v.automationId } : {}),
    ...(typeof v.automationRunId === "string" ? { automationRunId: v.automationRunId } : {}),
    ...(Array.isArray(v.dependsOn) ? { dependsOn: [...new Set(v.dependsOn as string[])] } : {}),
    ...(v.sprintIntent === undefined
      ? {}
      : { sprintIntent: TaskSprintIntentSchema.parse(v.sprintIntent) }),
  };
}

export function parseWorkOrigin(value: unknown): WorkOrigin {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== "object" || !WORK_ORIGIN_KINDS.some((kind) => kind === v.kind))
    throw new Error("Invalid task origin");
  const text = (key: string) => {
    const field = v[key];
    if (field === undefined) return {};
    if (typeof field !== "string" || !field || field.length > 200)
      throw new Error("Invalid task origin");
    return { [key]: field };
  };
  return {
    kind: v.kind as WorkOrigin["kind"],
    ...text("sessionId"),
    ...text("messageId"),
    ...text("automationRunId"),
  };
}

/** Why a task in review cannot be merged on its own, or undefined when every
 * configured check ran and passed. */
export function autoMergeBlocker(
  task: Pick<HostTask, "verifyCommand" | "review" | "verification">,
): string | undefined {
  const command = Boolean(task.verifyCommand);
  const reviewer = task.review !== false;
  // Explicit automatic merge also applies when the owner disabled checks.
  const { verification } = task;
  if (command) {
    const result = verification?.command;
    if (!result || result.timedOut || result.exitCode !== 0)
      return "Not merged automatically: the check command did not pass";
  }
  if (reviewer && verification?.review?.verdict !== "pass")
    return "Not merged automatically: the reviewer did not pass it";
  return undefined;
}

/** Keep navigation available while old hosts omit the current session fields.
 * A running review takes precedence over the previous verification result. */
export function taskSessionIds(task: HostTask): {
  worker?: string;
  review?: string;
} {
  const available = (id: string | undefined) => (id?.trim() ? id : undefined);
  const attempts = [...(task.attemptHistory ?? [])].reverse();
  const latestNote = [...(task.reviewNotes ?? [])]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .find((note) => available(note.sessionId) || note.sessionIds?.some(available));
  return {
    worker:
      available(task.sessionId) ??
      available(task.blockedTakeover?.previousSessionId) ??
      attempts.map((entry) => available(entry.workerSessionId)).find(Boolean),
    review:
      available(task.status === "verifying" ? task.reviewer?.sessionId : undefined) ??
      available(task.verification?.review?.sessionId) ??
      available(task.reviewer?.sessionId) ??
      attempts.map((entry) => available(entry.reviewerSessionId)).find(Boolean) ??
      available(latestNote?.sessionId) ??
      [...(latestNote?.sessionIds ?? [])].reverse().map(available).find(Boolean),
  };
}
