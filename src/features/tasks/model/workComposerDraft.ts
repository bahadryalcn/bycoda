import { workFileRefs } from "../public/workFileRefs";
import { t } from "../../../shared/i18n";
import type { WorkDraft, WorkDraftWhen } from "../../../shared/model/host-contracts/work-draft";
import {
  applyTriggers,
  createAutomationTrigger,
  newAutomationDraft,
  type AutomationDraft,
} from "../../automations/public/repeatDraft";
import type { BoardEpic } from "./epicClient";
import type { EpicSettings } from "./hostEpics";
import type { TaskDraft } from "./taskClient";

export type ComposerShape = "task" | "plan";
export type ComposerWhen = "now" | "later" | "repeat";
export type ComposerPlan = { approvePlan: boolean; maxRunningTasks?: number; finalReview: boolean };

/** What the work composer edits: a task draft plus how and when it runs. Fields the chosen shape
 * or when cannot keep stay on the draft, so switching back restores them. */
export type WorkComposerDraft = TaskDraft & {
  shape: ComposerShape;
  when: ComposerWhen;
  plan: ComposerPlan;
  /** The repeat's trigger and limits, as a background automation draft so the automation trigger
   * control edits it unchanged. Set once Repeat is chosen. */
  repeat?: AutomationDraft;
  /** A plan's other projects after the lead `cwd`, on the same machine; at most
   * `WORK_DRAFT_MAX_PROJECTS` in all. A task and a repeating plan run in one (K11). */
  planCwds?: string[];
  /** The sprint the board is showing; tasks and plans carry it while repeats never do (K12). */
  sprintIntent?: WorkDraft["sprintIntent"];
  /** Set when this edits a saved epic; `planning` locks its run limit until planning ends, and
   * `hadBudget` sends an emptied budget so the Host clears it. */
  epic?: { planning: boolean; hadBudget?: true };
};

/** The wire draft without its parsed-only `executor` default. */
export type WorkDraftWire = Omit<WorkDraft, "executor"> & { executor?: WorkDraft["executor"] };

export function newComposerDraft(
  task: TaskDraft,
  patch: Partial<Pick<WorkComposerDraft, "shape" | "when">> = {},
): WorkComposerDraft {
  return withComposerChoice(
    {
      ...task,
      shape: "task",
      when: task.status === "todo" ? "later" : "now",
      plan: { approvePlan: false, finalReview: true },
    },
    patch,
  );
}

/** Changes how or when; Repeat brings a weekday-morning trigger the first time. */
export function withComposerChoice(
  draft: WorkComposerDraft,
  choice: Partial<Pick<WorkComposerDraft, "shape" | "when">>,
): WorkComposerDraft {
  const next = { ...draft, ...choice };
  if (next.when === "repeat" && !next.repeat)
    next.repeat = applyTriggers(
      { ...newAutomationDraft(next.cwd, next.harness, next.model), runInBackground: true },
      [createAutomationTrigger("time", "weekdays")],
    );
  return next;
}

/** The one primary action for the choice (plan table 3.2). Edit keeps the record kind. */
export function composerAction(draft: Pick<WorkComposerDraft, "id" | "shape" | "when">): string {
  if (draft.id) return t("Save");
  if (draft.when === "repeat") return t("Schedule");
  if (draft.shape === "plan") return draft.when === "later" ? t("Save plan draft") : t("Plan");
  return draft.when === "later" ? t("Add to To do") : t("Start");
}

const hasBudget = (draft: TaskDraft) =>
  Object.values(draft.budget ?? {}).some((value) => typeof value === "number" && value > 0);
const hasBranch = (draft: TaskDraft) =>
  Object.values(draft.workspace ?? {}).some((value) => Boolean(value));

/**
 * The set fields the chosen shape and when cannot keep (B31). Defaults are not named, so a fresh
 * draft never warns (`continueUntilDone` defaults to `true` on `newTaskDraft`, so it is omitted).
 * A task keeps everything; a plan and a repeat route to owners that hold less.
 */
export function composerDroppedFields(draft: WorkComposerDraft): string[] {
  const repeat = draft.when === "repeat";
  const plan = draft.shape === "plan";
  const projectless = repeat && !plan && !draft.cwd;
  const otherProjects = Boolean(draft.planCwds?.length) && (!plan || repeat);
  if (!plan && !repeat) return otherProjects ? [t("Other projects")] : [];
  const fields: [boolean, () => string][] = [
    [otherProjects, () => t("Other projects")],
    [repeat && Boolean(draft.verifyCommand.trim()), () => t("Check command")],
    [repeat && hasBudget(draft), () => t("Run budget")],
    [repeat && hasBranch(draft), () => t("Working branch")],
    [plan && !repeat && Boolean(draft.workspace?.branchName), () => t("Task branch name")],
    [projectless && draft.isolate !== undefined, () => t("Execution mode")],
    [
      projectless && Boolean(draft.helpers && draft.helpers.mode !== "settings"),
      () => t("Helpers"),
    ],
    [
      projectless && Boolean(draft.executor && draft.executor.kind !== "agent"),
      () => t("Run with"),
    ],
    [repeat && draft.autoMerge && draft.isolate === true, () => t("Merge when checks pass")],
    [Boolean(draft.reviewerConfig), () => t("Reviewer profile")],
    [Boolean(draft.preflightRequirements?.length), () => t("Resources")],
    [Boolean(draft.workflowId), () => t("Template")],
    [repeat && plan && draft.plan.approvePlan, () => t("Review the plan before starting")],
    [
      repeat && plan && Boolean(draft.plan.maxRunningTasks),
      () => t("Concurrent tasks in this epic"),
    ],
    [repeat && plan && draft.plan.finalReview, () => t("Final review")],
  ];
  return fields.filter(([dropped]) => dropped).map(([, label]) => label());
}

/** A saved Host automation as a repeat edit: its kind stays, the trigger stays on `repeat`. */
export function composerDraftFromAutomation(automation: AutomationDraft): WorkComposerDraft {
  const crew = automation.workExecutor?.kind === "crew";
  return {
    id: automation.id,
    machineId: automation.hostMachineId,
    title: automation.name,
    prompt: automation.prompt,
    ...(automation.attachments ? { attachments: automation.attachments } : {}),
    cwd: automation.cwd,
    harness: automation.harness,
    ...(automation.providerAccountId ? { providerAccountId: automation.providerAccountId } : {}),
    ...(automation.modelChoice ? { modelChoice: automation.modelChoice } : {}),
    model: automation.model,
    modelSettings: automation.modelSettings,
    runtimeMode: automation.runtimeMode,
    ...(automation.workExecutor ? { executor: automation.workExecutor } : {}),
    ...(automation.workHelpers ? { helpers: automation.workHelpers } : {}),
    maxRunMinutes: automation.maxRunMinutes,
    isolate:
      automation.workspaceMode === "worktree"
        ? true
        : automation.workspaceMode === "current"
          ? false
          : undefined,
    verifyCommand: "",
    // Absent follows the one work default: reviewed unless a crew runs it.
    review: automation.hostReview ?? !crew,
    autoMerge: false,
    continueUntilDone: false,
    shape: automation.hostAction === "plan" ? "plan" : "task",
    when: "repeat",
    plan: { approvePlan: false, finalReview: false },
    repeat: automation,
  };
}

/** A saved epic as a plan edit. Only what `epics.update` changes is editable (run limit, task
 * concurrency, budget, keep fixing); the rest shows as it was planned. */
export function composerDraftFromEpic(epic: BoardEpic): WorkComposerDraft {
  const lead =
    epic.projects.find((project) => project.id === epic.leadProjectId) ?? epic.projects[0];
  return {
    id: epic.id,
    machineId: epic.machineId,
    title: epic.title,
    prompt: epic.prompt,
    ...workFileRefs(epic.attachments),
    cwd: lead?.cwd ?? "",
    planCwds: epic.projects.filter((project) => project !== lead).map((project) => project.cwd),
    harness: epic.harness,
    ...(epic.providerAccountId ? { providerAccountId: epic.providerAccountId } : {}),
    ...(epic.modelChoice ? { modelChoice: epic.modelChoice } : {}),
    model: epic.model,
    modelSettings: epic.modelSettings,
    runtimeMode: epic.runtimeMode,
    ...(epic.executor ? { executor: epic.executor } : {}),
    ...(epic.helpers ? { helpers: epic.helpers } : {}),
    maxRunMinutes: epic.maxRunMinutes,
    ...(epic.budget ? { budget: epic.budget } : {}),
    isolate: epic.isolate,
    verifyCommand: "",
    review: epic.verifyDefaults.review,
    autoMerge: Boolean(epic.autoMerge),
    continueUntilDone: Boolean(epic.continueUntilDone),
    shape: "plan",
    when: "now",
    plan: {
      approvePlan: epic.approvePlan,
      ...(epic.maxRunningTasks ? { maxRunningTasks: epic.maxRunningTasks } : {}),
      finalReview: Boolean(epic.finalReview),
    },
    epic: { planning: epic.status === "planning", ...(epic.budget ? { hadBudget: true } : {}) },
  };
}

/** The epic edit back as the settings `epics.update` saves. 0 tasks uses the machine limit; a
 * 0 run limit turns the epic's limit off; an emptied budget clears the one it had. */
export function epicSettingsFromComposer(draft: WorkComposerDraft): EpicSettings {
  return {
    autoMerge: draft.autoMerge,
    continueUntilDone: draft.continueUntilDone,
    maxRunningTasks: draft.plan.maxRunningTasks ?? 0,
    maxRunMinutes: draft.maxRunMinutes ?? 0,
    ...(draft.budget ? { budget: draft.budget } : draft.epic?.hadBudget ? { budget: {} } : {}),
  };
}

/** The edited repeat back as the automation draft its save sends, with `action` and `review`. */
export function automationDraftFromComposer(draft: WorkComposerDraft): AutomationDraft {
  const repeat = draft.repeat!;
  return {
    ...repeat,
    ...(draft.attachments !== undefined
      ? { attachments: draft.attachments }
      : repeat.attachments?.length
        ? { attachments: [] }
        : {}),
    name: draft.title.trim() || repeat.name,
    prompt: draft.prompt,
    harness: draft.harness,
    providerAccountId: draft.providerAccountId,
    modelChoice: draft.modelChoice,
    model: draft.model,
    modelSettings: draft.modelSettings,
    runtimeMode: draft.runtimeMode,
    workExecutor: draft.executor,
    workHelpers: draft.helpers,
    maxRunMinutes: draft.maxRunMinutes ?? 0,
    workspaceMode:
      draft.isolate === true ? "worktree" : draft.isolate === false ? "current" : undefined,
    hostAction: draft.shape === "plan" ? "plan" : undefined,
    hostReview: draft.review,
    runInBackground: true,
  };
}

/** Why a repeat's trigger cannot be saved yet, or undefined when ready. */
export function repeatTriggerIssue(repeat: AutomationDraft | undefined): string | undefined {
  if (!repeat) return t("Choose one schedule or event to continue.");
  if (repeat.hostRunAt !== undefined) {
    return Number.isSafeInteger(repeat.hostRunAt) && repeat.hostRunAt > 0
      ? undefined
      : t("Choose one schedule or event to continue.");
  }
  if (repeat.hostTrigger) {
    if (repeat.hostTrigger.kind === "continuous") {
      const gap = repeat.hostTrigger.minimumGapMinutes;
      if (!Number.isSafeInteger(gap) || gap < 1 || gap > 10_080)
        return t("Choose a minimum gap between 1 and 10,080 minutes.");
    }
    return undefined;
  }
  if (repeat.triggers.length === 1 && repeat.triggers[0].kind === "time") return undefined;
  return t("Choose one schedule or event to continue.");
}

function repeatWhen(repeat: AutomationDraft): WorkDraftWhen {
  const issue = repeatTriggerIssue(repeat);
  if (issue) throw new Error(issue);
  const limits = {
    ...(repeat.maxRunsPerDay > 0 ? { maxRunsPerDay: repeat.maxRunsPerDay } : {}),
    missedRunGraceMinutes: repeat.missedRunGraceMinutes,
  };
  if (repeat.hostRunAt !== undefined) {
    return {
      kind: "repeat",
      schedule: {
        scheduleKind: "once",
        minute: repeat.minute,
        time: repeat.time,
        dayOfWeek: repeat.dayOfWeek,
        runAt: repeat.hostRunAt,
      },
      limits,
    };
  }
  if (repeat.hostTrigger) return { kind: "repeat", trigger: repeat.hostTrigger, limits };
  const time = repeat.triggers.find((trigger) => trigger.kind === "time")!;
  return {
    kind: "repeat",
    schedule: {
      scheduleKind: time.scheduleKind ?? repeat.scheduleKind,
      minute: time.minute ?? repeat.minute,
      time: time.time ?? repeat.time,
      dayOfWeek: time.dayOfWeek ?? repeat.dayOfWeek,
    },
    limits,
  };
}

/** The one `WorkDraft` every create surface sends. The Host derives an empty title (B15) and
 * uses its own run time for 0 (B14); what the chosen owner cannot keep is not sent.
 * `projectIds` are the Host ids of `cwd` and then `planCwds`; only a plan sends more than one. */
export function workDraftFromComposer(
  draft: WorkComposerDraft,
  projectIds: readonly string[],
  requestId: string,
): WorkDraftWire {
  const repeat = draft.when === "repeat";
  const plan = draft.shape === "plan";
  const taskOnly = !plan && !repeat;
  const projectless = repeat && !plan && projectIds.length === 0;
  const projectId = projectIds[0];
  const title = draft.title.trim();
  const rawWorkspace = draft.workspace;
  // Epics accept baseBranch/checkoutCwd per project, never a task branchName.
  const planWorkspace =
    rawWorkspace && (rawWorkspace.baseBranch || rawWorkspace.checkoutCwd)
      ? {
          ...(rawWorkspace.baseBranch ? { baseBranch: rawWorkspace.baseBranch } : {}),
          ...(rawWorkspace.checkoutCwd ? { checkoutCwd: rawWorkspace.checkoutCwd } : {}),
        }
      : undefined;
  const branch =
    !repeat && projectId
      ? plan
        ? planWorkspace
        : hasBranch(draft)
          ? rawWorkspace
          : undefined
      : undefined;
  const verifyCommand = repeat ? "" : draft.verifyCommand.trim();
  const reviewer = !repeat && !plan && draft.review ? draft.reviewerConfig : undefined;
  return {
    requestId,
    request: draft.prompt,
    ...workFileRefs(draft.attachments),
    ...(title ? { title } : {}),
    projectIds: plan && !repeat ? [...projectIds] : projectIds.slice(0, 1),
    shape: draft.shape,
    when: repeat ? repeatWhen(draft.repeat!) : { kind: draft.when },
    ...(!projectless && draft.executor && draft.executor.kind !== "agent"
      ? { executor: draft.executor }
      : {}),
    ...(!projectless && draft.helpers && draft.helpers.mode !== "settings"
      ? { helpers: draft.helpers }
      : {}),
    execution: {
      harness: draft.harness,
      model: draft.model,
      modelSettings: draft.modelSettings,
      runtimeMode: draft.runtimeMode,
      ...(draft.providerAccountId ? { providerAccountId: draft.providerAccountId } : {}),
      ...(draft.modelChoice ? { modelChoice: draft.modelChoice } : {}),
    },
    ...(!projectless && (draft.isolate !== undefined || branch)
      ? {
          workspace: {
            ...(draft.isolate === undefined ? {} : { isolate: draft.isolate }),
            ...(branch ? { targets: { [projectId!]: branch } } : {}),
          },
        }
      : {}),
    review: {
      enabled: draft.review,
      ...(verifyCommand ? { verifyCommand } : {}),
      ...(reviewer ? { reviewer } : {}),
    },
    ...(!repeat && draft.autoMerge && draft.isolate === true ? { autoMerge: true } : {}),
    ...(!repeat && draft.continueUntilDone ? { continueUntilDone: true } : {}),
    ...(draft.maxRunMinutes ? { maxRunMinutes: draft.maxRunMinutes } : {}),
    ...(!repeat && hasBudget(draft) ? { budget: draft.budget } : {}),
    ...(plan && !repeat
      ? {
          plan: {
            approvePlan: draft.plan.approvePlan,
            ...(draft.plan.maxRunningTasks ? { maxRunningTasks: draft.plan.maxRunningTasks } : {}),
            finalReview: draft.plan.finalReview,
          },
        }
      : {}),
    ...(taskOnly && draft.preflightRequirements?.length
      ? { preflightRequirements: draft.preflightRequirements }
      : {}),
    ...(taskOnly && draft.workflowId
      ? { workflow: { id: draft.workflowId, version: Math.max(1, draft.workflowVersion ?? 1) } }
      : {}),
    ...(!repeat && draft.sprintIntent ? { sprintIntent: draft.sprintIntent } : {}),
    origin: draft.origin ?? { kind: "board" },
  };
}
