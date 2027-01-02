import { parseWorkFiles } from "../public/workFileRefs";
import type { RemoteAttachment } from "../../connections/public/protocol";
import { errorText } from "../../../shared/lib/errors";
import { SprintIntentSchema } from "../../../shared/model/host-contracts/epics";
import {
  crewIncompatibility,
  parseWorkExecutor,
  parseWorkHelpers,
  type WorkExecutor,
  type WorkHelpers,
} from "../../../shared/model/host-contracts/work-executor";
import {
  ModelRoutingItemChoiceSchema,
  type ModelRoutingItemChoice,
} from "../../../shared/model/host-contracts/model-routing";
import { isRemoteProvider } from "../../connections/public/protocol";
import { type RemoteProvider } from "../../connections";
import { parseProviderAccountId } from "../../providers/model/providerAccountId";
import { RUNTIME_MODES, type RuntimeMode } from "../../sessions/model/session";
import { parseTaskWorkspace, type TaskWorkspace } from "./taskWorkspace";
import { readTaskInstructions } from "./taskInstructions";
import type { TaskAcceptanceReport } from "./taskAcceptance";
import { parseTaskRunBudget, type TaskRunBudget, type TaskRunBudgetUsage } from "./taskBudget";
import { parseWorkOrigin, type WorkOrigin } from "./hostTasks";

/** One main job a machine's host breaks into tasks across several of its
 * projects and carries out. The host advertises this capability when it has
 * it. */
export const HOST_EPICS = "epics";
/** Independent integrated acceptance after every planned task is delivered. */
export const HOST_EPIC_FINAL_REVIEW = "epics.final-review";
/** Approve and replan take the reviewed `expectedUpdatedAt` and refuse a changed epic. */
export const HOST_EPIC_DECISION_GUARD = "epics.decision-guard";
export const EPIC_FINAL_ACCEPTANCE_CRITERIA = [
  "The integrated result satisfies the complete original epic and its explicit acceptance requirements.",
  "The delivered tasks work together correctly in the required end-to-end workflow, with concrete verification evidence.",
] as const;

export const EPIC_STATUSES = [
  "planning",
  "awaiting-approval",
  "running",
  "done",
  "blocked",
  "cancelled",
] as const;
export type EpicStatus = (typeof EPIC_STATUSES)[number];

/** How many projects one epic may span, and how many tasks its plan may have. */
export const MAX_EPIC_PROJECTS = 8;
export const MAX_PLAN_TASKS = 20;

export const EPIC_CANCELLED = "Epic cancelled";

/** What every task of an epic is checked with before review. */
export type EpicVerifyDefaults = {
  /** A check command per project, by the host's project ID. */
  verifyCommand?: Record<string, string>;
  /** Have a second agent review each task's result. */
  review: boolean;
};
/** Optional planner model identity only. Epic permissions, time limits, workers
 * and independent reviewers keep their existing execution settings. */
export type EpicPlannerExecution = {
  harness: RemoteProvider;
  providerAccountId?: string;
  model: string;
  modelSettings: Record<string, string>;
};

export type HostEpicInput = {
  /** False runs tasks directly in the selected checkout without a task branch. */
  isolate?: boolean;
  workspaces?: Record<string, TaskWorkspace>;
  maxRunningTasks?: number;
  manualStart?: boolean;
  id: string;
  title: string;
  /** The main job, as the owner wrote it. */
  prompt: string;
  attachments?: RemoteAttachment[];
  /** The host's IDs for the projects the work may be spread over. */
  projectIds: string[];
  /** The project the planner runs in; one of `projectIds`. */
  leadProjectId: string;
  /** Who runs each planned task. Absent is one agent. */
  executor?: WorkExecutor;
  /** Subagents and advisor for the planner and each task. Absent follows Settings > Models. */
  helpers?: WorkHelpers;
  harness: RemoteProvider;
  /** Local profile inherited by the planner and planned tasks. */
  providerAccountId?: string;
  modelChoice?: ModelRoutingItemChoice;
  model: string;
  modelSettings: Record<string, string>;
  plannerExecution?: EpicPlannerExecution;
  runtimeMode: RuntimeMode;
  /** Stop the planner, or any of the epic's runs, after this long; zero
   * means off. */
  maxRunMinutes: number;
  verifyDefaults: EpicVerifyDefaults;
  /** Wait for the owner to approve the plan before any task is created. */
  approvePlan: boolean;
  /** Optional size-aware admission; absent preserves approvePlan for legacy callers. */
  planApprovalPolicy?: "always" | "large" | "never";
  /** Merge every task the epic creates once its checks pass, without waiting
   * for approval. Absent counts as false. */
  autoMerge?: boolean;
  /** Planned tasks keep correcting actionable failures while making progress. */
  continueUntilDone?: boolean;
  /** New epics may require an independent final review of the original outcome. */
  finalReview?: boolean;
  budget?: TaskRunBudget;
  /** The automation occurrence that planned this epic, as tasks record it. */
  automationId?: string;
  automationRunId?: string;
  /** Copied to every planned task; the sprint Host applies it on ingest. */
  sprintIntent?: { environmentId: string; sprintId: string };
  /** Where the epic came from, as a task records it; an assistant job is `assistant`. */
  origin?: WorkOrigin;
};

export type EpicFinalAcceptance = {
  /** A deleted child cannot be certified by retrying the same review. */
  missingTask?: boolean;
  status: "pending" | "running" | "passed" | "failed";
  taskFingerprint: string;
  /** Current child identity that invalidated this recorded review. */
  invalidatedTaskFingerprint?: string;
  /** Stable launch receipt across a host interruption before session persistence. */
  requestId?: string;
  workspaceFingerprint?: string;
  /** Snapshots unavailable for one or more delivered outputs; not proof of freshness. */
  freshnessUnknown?: boolean;
  /** Prevent duplicate machine-minute accounting while an async snapshot settles. */
  accountedRunId?: string;
  sessionId?: string;
  runId?: string;
  /** Authoritative execution identity captured from the accepted reviewer session. */
  executionWorkspace?: { cwd: string; workspaceId?: string };
  startedAt?: number;
  completedAt?: number;
  note?: string;
  error?: string;
  recoveryPending?: boolean;
  formatRepairAttempts?: number;
  /** A counted format-repair turn that has not launched yet; resumed without counting again. */
  formatRepairPending?: boolean;
  acceptance?: TaskAcceptanceReport;
};

/** One task of a plan, as the planner wrote it. */
export type EpicPlanTask = {
  key: string;
  /** The project's path on the host, exactly as listed to the planner. */
  project: string;
  title: string;
  prompt: string;
  /** Keys of the tasks that must be done first. */
  dependsOn: string[];
  /** The host's ID for `project`, added by the host. */
  projectId?: string;
};

export type EpicPlan = {
  tasks: EpicPlanTask[];
  /** The planner judged the job small and low-risk. */
  simple?: true;
};

/** A plan may be marked simple only while it stays this small. */
const MAX_SIMPLE_PLAN_TASKS = 2;

/** Which independent reviews a planned epic runs, within the owner's settings.
 * A simple plan runs configured checks only. One task needs no final review:
 * its own review already covered the whole job. */
export function epicPlanReviews(epic: {
  finalReview?: boolean;
  verifyDefaults: { review: boolean };
  plan?: EpicPlan;
}): { task: boolean; final: boolean } {
  const tasks = epic.plan?.tasks.length ?? 0;
  const simple = epic.plan?.simple === true;
  return {
    task: epic.verifyDefaults.review && !simple,
    final: epic.finalReview === true && !simple && tasks !== 1,
  };
}

/** Evaluate the accepted owner's policy against the parsed plan, before tasks exist. */
export function epicPlanNeedsApproval(
  epic: Pick<HostEpicInput, "approvePlan" | "planApprovalPolicy" | "projectIds"> & {
    plan?: EpicPlan;
  },
): boolean {
  switch (epic.planApprovalPolicy) {
    case undefined:
      return epic.approvePlan;
    case "always":
      return true;
    case "never":
      return false;
    case "large":
      return !epic.plan || epic.plan.tasks.length >= 4 || new Set(epic.projectIds).size > 1;
    default:
      return true;
  }
}

/** Operational settings editable without replanning or changing execution identity. */
export type EpicSettings = {
  autoMerge: boolean;
  continueUntilDone: boolean;
  /** Zero uses the machine limit. */
  maxRunningTasks: number;
  maxRunMinutes: number;
  budget?: TaskRunBudget;
};

export type HostEpic = HostEpicInput & {
  /** An owner changed the limit to zero before approval. New tasks must not inherit. */
  runLimitExplicit?: boolean;
  /** A restored epic is quiescent until a separate owner restart decision. */
  awaitingOwnerRestart?: boolean;
  /** Persisted automatic delivery is suspended pending a fresh task-level review. */
  deliveryApprovalRequired?: boolean;
  status: EpicStatus;
  plan?: EpicPlan;
  /** Why planning failed, for an epic blocked before it had tasks. */
  planError?: string;
  /** Why the epic is blocked once it has tasks, e.g. "1 of 3 tasks blocked: …". */
  error?: string;
  /** Tasks of a cancelled epic that would not stop; cancelling again retries them. */
  unstoppedTaskIds?: string[];
  /** Host-owned final acceptance; never accepted from a creation request. */
  finalAcceptance?: EpicFinalAcceptance;
  finalAcceptanceHistory?: EpicFinalAcceptance[];
  budgetUsage?: TaskRunBudgetUsage;
  budgetStop?: string;
  /** What the owner asked the planner to change, for the next plan. */
  feedback?: string;
  /** The planner's session turn, kept after it finished. */
  plannerSessionId?: string;
  plannerRunId?: string;
  plannerStartedAt?: number;
  /** Durable planning occurrence, retained while capacity waits. */
  plannerRequestId?: string;
  /** Bounded format-repair turns, independent of trusted host interruptions. */
  plannerRepairAttempts?: number;
  /** A retained planner awaits recovery, possibly held by the daily limit. */
  plannerRecoveryPending?: boolean;
  /** The tasks created from the plan, in the plan's order. */
  taskIds: string[];
  createdAt: number;
  updatedAt: number;
};

export function isEpicStatus(value: unknown): value is EpicStatus {
  return EPIC_STATUSES.some((status) => status === value);
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
function parseEpicPlannerExecution(value: unknown): EpicPlannerExecution {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid epic planner execution.");
  const selected = value as Record<string, unknown>;
  if (
    Object.keys(selected).some(
      (key) => !["harness", "model", "modelSettings", "providerAccountId"].includes(key),
    ) ||
    !isRemoteProvider(selected.harness) ||
    typeof selected.model !== "string" ||
    !selected.model.trim() ||
    selected.model.length > 200
  )
    throw new Error("Invalid epic planner execution.");
  const settings = selected.modelSettings ?? {};
  if (
    !settings ||
    typeof settings !== "object" ||
    Array.isArray(settings) ||
    Object.values(settings).some((value) => typeof value !== "string")
  )
    throw new Error("Invalid epic planner execution.");
  return {
    harness: selected.harness,
    model: selected.model,
    modelSettings: { ...(settings as Record<string, string>) },
    ...(selected.providerAccountId === undefined
      ? {}
      : {
          providerAccountId: parseProviderAccountId(selected.providerAccountId, selected.harness),
        }),
  };
}

/** Validates what a desktop sent. Throws with the reason on bad input. */
export function parseHostEpic(input: unknown): HostEpicInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid epic");
  const v = input as Record<string, unknown>;
  if (typeof v.id !== "string" || !ID.test(v.id)) throw new Error("Invalid epic ID");
  if (typeof v.title !== "string" || !v.title.trim() || v.title.length > 200)
    throw new Error("Epic title is required and must be under 200 characters.");
  if (
    typeof v.prompt !== "string" ||
    !v.prompt.trim() ||
    v.prompt.length > 256_000 ||
    v.prompt.includes("\0")
  )
    throw new Error("Describe the job for this epic.");
  if (
    !Array.isArray(v.projectIds) ||
    v.projectIds.length < 1 ||
    v.projectIds.some((id) => typeof id !== "string" || !ID.test(id))
  )
    throw new Error("Choose at least one project for this epic.");
  const projectIds = [...new Set(v.projectIds as string[])];
  if (projectIds.length > MAX_EPIC_PROJECTS)
    throw new Error(`An epic can span at most ${MAX_EPIC_PROJECTS} projects.`);
  if (typeof v.leadProjectId !== "string" || !projectIds.includes(v.leadProjectId))
    throw new Error("The lead project must be one of the epic’s projects.");
  const executor = parseWorkExecutor(v.executor);
  const helpers = parseWorkHelpers(v.helpers);
  if (executor?.kind === "crew") {
    if (projectIds.length !== 1)
      throw new Error("A crew epic must use one project and a valid crew.");
    const conflict = crewIncompatibility({
      isolate: v.isolate as boolean | undefined,
      workspace: v.workspaces && Object.keys(v.workspaces as object).length ? true : undefined,
      modelChoice: v.modelChoice as { kind: string } | undefined,
    });
    if (conflict) throw new Error(`${conflict.field}: ${conflict.reason}`);
  }
  if (!isRemoteProvider(v.harness)) throw new Error("Invalid epic agent");
  if (typeof v.model !== "string" || !v.model.trim() || v.model.length > 200)
    throw new Error("Invalid epic model");
  if (!RUNTIME_MODES.includes(v.runtimeMode as never)) throw new Error("Invalid epic run mode.");
  const settings = v.modelSettings ?? {};
  if (
    typeof settings !== "object" ||
    Array.isArray(settings) ||
    Object.values(settings as object).some((value) => typeof value !== "string")
  )
    throw new Error("Invalid model settings");
  const limit = v.maxRunMinutes ?? 0;
  if (
    v.maxRunningTasks !== undefined &&
    (!Number.isSafeInteger(v.maxRunningTasks) || Number(v.maxRunningTasks) < 1)
  )
    throw new Error("Invalid epic concurrency");
  if (v.manualStart !== undefined && typeof v.manualStart !== "boolean")
    throw new Error("Invalid epic start mode");
  const workspaces: Record<string, TaskWorkspace> = {};
  if (v.workspaces !== undefined) {
    if (!v.workspaces || typeof v.workspaces !== "object" || Array.isArray(v.workspaces))
      throw new Error("Invalid epic workspaces");
    for (const [projectId, raw] of Object.entries(v.workspaces)) {
      if (!projectIds.includes(projectId))
        throw new Error("Workspace project is outside this epic");
      const workspace = parseTaskWorkspace(raw);
      if (workspace?.branchName) throw new Error("Choose a base branch for epic tasks");
      if (workspace) workspaces[projectId] = workspace;
    }
  }
  if (!Number.isInteger(limit) || Number(limit) < 0 || Number(limit) > 10_080)
    throw new Error("Invalid epic run limit");
  if (
    v.planApprovalPolicy !== undefined &&
    !["always", "large", "never"].includes(String(v.planApprovalPolicy))
  )
    throw new Error("Invalid epic plan approval policy");
  if (
    (v.approvePlan !== undefined && typeof v.approvePlan !== "boolean") ||
    (v.isolate !== undefined && typeof v.isolate !== "boolean") ||
    (v.autoMerge !== undefined && typeof v.autoMerge !== "boolean") ||
    (v.continueUntilDone !== undefined && typeof v.continueUntilDone !== "boolean") ||
    (v.finalReview !== undefined && typeof v.finalReview !== "boolean")
  )
    throw new Error("Invalid epic options");
  for (const field of ["automationId", "automationRunId"])
    if (v[field] !== undefined && (typeof v[field] !== "string" || !ID.test(v[field] as string)))
      throw new Error("Invalid epic automation origin");
  const verify = v.verifyDefaults ?? {};
  if (typeof verify !== "object" || Array.isArray(verify)) throw new Error("Invalid epic checks");
  const { verifyCommand, review } = verify as Record<string, unknown>;
  if (review !== undefined && typeof review !== "boolean") throw new Error("Invalid epic checks");
  const commands: Record<string, string> = {};
  if (verifyCommand !== undefined) {
    if (!verifyCommand || typeof verifyCommand !== "object" || Array.isArray(verifyCommand))
      throw new Error("Invalid check command");
    for (const [projectId, command] of Object.entries(verifyCommand)) {
      if (
        !projectIds.includes(projectId) ||
        typeof command !== "string" ||
        command.length > 4000 ||
        command.includes("\0")
      )
        throw new Error("Invalid check command");
      if (command.trim()) commands[projectId] = command.trim();
    }
  }
  return {
    id: v.id,
    title: v.title.trim(),
    prompt: v.prompt,
    ...parseWorkFiles(v.attachments),
    projectIds,
    leadProjectId: v.leadProjectId,
    ...(executor ? { executor } : {}),
    ...(helpers ? { helpers } : {}),
    harness: v.harness,
    ...(v.providerAccountId === undefined
      ? {}
      : { providerAccountId: parseProviderAccountId(v.providerAccountId, v.harness) }),
    ...(v.modelChoice === undefined
      ? {}
      : { modelChoice: ModelRoutingItemChoiceSchema.parse(v.modelChoice) }),
    model: v.model,
    modelSettings: settings as Record<string, string>,
    ...(v.plannerExecution === undefined
      ? {}
      : { plannerExecution: parseEpicPlannerExecution(v.plannerExecution) }),
    runtimeMode: v.runtimeMode as RuntimeMode,
    maxRunMinutes: Number(limit),
    ...(typeof v.isolate === "boolean" ? { isolate: v.isolate } : {}),
    ...(Object.keys(workspaces).length ? { workspaces } : {}),
    ...(v.maxRunningTasks !== undefined ? { maxRunningTasks: Number(v.maxRunningTasks) } : {}),
    ...(v.manualStart === true ? { manualStart: true } : {}),
    verifyDefaults: {
      ...(Object.keys(commands).length ? { verifyCommand: commands } : {}),
      review: review !== false,
    },
    approvePlan: v.approvePlan === true,
    ...(v.planApprovalPolicy === undefined
      ? {}
      : { planApprovalPolicy: v.planApprovalPolicy as HostEpicInput["planApprovalPolicy"] }),
    ...(v.autoMerge === true ? { autoMerge: true } : {}),
    ...(v.continueUntilDone === true ? { continueUntilDone: true } : {}),
    ...(v.finalReview === true ? { finalReview: true } : {}),
    ...(v.budget === undefined ? {} : { budget: parseTaskRunBudget(v.budget) }),
    ...(typeof v.automationId === "string" ? { automationId: v.automationId } : {}),
    ...(typeof v.automationRunId === "string" ? { automationRunId: v.automationRunId } : {}),
    ...(v.sprintIntent === undefined
      ? {}
      : {
          sprintIntent: (({ environmentId, sprintId }) => ({ environmentId, sprintId }))(
            SprintIntentSchema.parse(v.sprintIntent),
          ),
        }),
    ...(v.origin === undefined ? {} : { origin: parseWorkOrigin(v.origin) }),
  };
}

const PLAN_KEY = /^[A-Za-z0-9_.-]{1,64}$/;

/** The text of the last fenced code block marked `json`, or of the last
 * unmarked one when none is marked. */
export function lastJsonBlock(text: string): string | undefined {
  const marked: string[] = [];
  const unmarked: string[] = [];
  for (const match of text.matchAll(/```([^\n`]*)\r?\n([\s\S]*?)```/g)) {
    const info = match[1].trim().toLowerCase();
    if (info === "json" || info === "jsonc") marked.push(match[2]);
    else if (!info) unmarked.push(match[2]);
  }
  return marked.length ? marked[marked.length - 1] : unmarked[unmarked.length - 1];
}

/** Compares project paths the way a planner may write them back: with either
 * slash and with or without a trailing one. */
function pathKey(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/(.)\/+$/, "$1");
}

/** The listed project a planner's `project` names, matched exactly first and
 * then, when that is unambiguous, ignoring case. */
function matchProject(value: string, allowed: readonly string[]): string | undefined {
  const key = pathKey(value);
  const exact = allowed.find((path) => pathKey(path) === key);
  if (exact) return exact;
  const loose = allowed.filter((path) => pathKey(path).toLowerCase() === key.toLowerCase());
  return loose.length === 1 ? loose[0] : undefined;
}

/** Reads the plan at the end of the planner's reply: the last fenced json
 * block, `{"tasks":[{"key","project","title","prompt","dependsOn"}]}`, with 1
 * to 20 tasks, unique keys, every project from `allowedProjects`, and
 * dependencies on tasks of the plan that form no cycle. Throws with the
 * precise reason when the plan is missing or invalid. */
export function parseEpicPlan(text: string, allowedProjects: readonly string[]): EpicPlan {
  const block = lastJsonBlock(text);
  if (block === undefined)
    throw new Error("The planner’s reply has no ```json block with the plan.");
  let raw: unknown;
  try {
    raw = JSON.parse(block);
  } catch (error) {
    throw new Error(`The plan is not valid JSON: ${errorText(error)}`);
  }
  const list =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>).tasks
      : undefined;
  if (!Array.isArray(list)) throw new Error("The plan must be an object with a “tasks” list.");
  if (list.length === 0) throw new Error("The plan has no tasks.");
  if (list.length > MAX_PLAN_TASKS)
    throw new Error(`The plan has ${list.length} tasks; at most ${MAX_PLAN_TASKS} are allowed.`);
  const tasks: EpicPlanTask[] = [];
  const keys = new Set<string>();
  list.forEach((entry, index) => {
    const at = `Task ${index + 1}`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new Error(`${at} is not an object.`);
    const v = entry as Record<string, unknown>;
    if (typeof v.key !== "string" || !PLAN_KEY.test(v.key))
      throw new Error(`${at} needs a “key”: a short ID of letters, digits, “-”, “_” or “.”.`);
    const name = `Task “${v.key}”`;
    if (keys.has(v.key)) throw new Error(`The key “${v.key}” is used twice.`);
    keys.add(v.key);
    if (typeof v.project !== "string" || !v.project.trim())
      throw new Error(`${name} has no “project”.`);
    const project = matchProject(v.project, allowedProjects);
    if (!project)
      throw new Error(`${name} is for “${v.project}”, which is not one of this epic’s projects.`);
    if (typeof v.title !== "string" || !v.title.trim() || v.title.length > 200)
      throw new Error(`${name} needs a “title” under 200 characters.`);
    const structured = readTaskInstructions(v.prompt);
    const prompt =
      typeof v.prompt === "string" ? v.prompt : structured ? JSON.stringify(structured) : "";
    if (!prompt.trim() || prompt.length > 256_000 || prompt.includes("\0"))
      throw new Error(`${name} has no “prompt”.`);
    const dependsOn = v.dependsOn ?? [];
    if (!Array.isArray(dependsOn) || dependsOn.some((key) => typeof key !== "string"))
      throw new Error(`${name}: “dependsOn” must be a list of task keys.`);
    tasks.push({
      key: v.key,
      project,
      title: v.title.trim(),
      prompt,
      dependsOn: [...new Set(dependsOn as string[])],
    });
  });
  for (const task of tasks)
    for (const key of task.dependsOn)
      if (!keys.has(key))
        throw new Error(`Task “${task.key}” depends on “${key}”, which is not in the plan.`);
  const cycle = findCycle(tasks);
  if (cycle) throw new Error(`The plan’s dependencies form a cycle: ${cycle.join(" → ")}.`);
  const simple =
    (raw as Record<string, unknown>).simple === true && tasks.length <= MAX_SIMPLE_PLAN_TASKS;
  return { tasks, ...(simple ? { simple: true as const } : {}) };
}

/** A dependency cycle among the tasks, as the keys around it with the first
 * repeated at the end, or null when there is none. */
function findCycle(tasks: readonly EpicPlanTask[]): string[] | null {
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (key: string): string[] | null => {
    const at = path.indexOf(key);
    if (at >= 0) return [...path.slice(at), key];
    if (done.has(key)) return null;
    path.push(key);
    for (const next of byKey.get(key)?.dependsOn ?? []) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    path.pop();
    done.add(key);
    return null;
  };
  for (const task of tasks) {
    const cycle = visit(task.key);
    if (cycle) return cycle;
  }
  return null;
}
