import { describe, expect, it } from "vitest";
import { parseWorkDraft } from "../../../shared/model/host-contracts/work-draft";
import {
  applyTriggers,
  newAutomationDraft,
  type AutomationDraft,
} from "../../automations/public/repeatDraft";
import type { BoardEpic } from "./epicClient";
import { newTaskDraft } from "./taskClient";
import {
  automationDraftFromComposer,
  composerAction,
  composerDraftFromAutomation,
  composerDraftFromEpic,
  composerDroppedFields,
  epicSettingsFromComposer,
  newComposerDraft,
  repeatTriggerIssue,
  withComposerChoice,
  workDraftFromComposer,
  type WorkComposerDraft,
} from "./workComposerDraft";

const base = (): WorkComposerDraft =>
  newComposerDraft({
    ...newTaskDraft("/repo", "codex", "gpt-5"),
    prompt: "Refresh the sign-in flow.\nKeep the error screen.",
  });

describe("composerAction", () => {
  it("names one action for each choice (plan table 3.2)", () => {
    const label = (shape: "task" | "plan", when: "now" | "later" | "repeat") =>
      composerAction(withComposerChoice(base(), { shape, when }));
    expect(label("task", "now")).toBe("Start");
    expect(label("task", "later")).toBe("Add to To do");
    expect(label("plan", "now")).toBe("Plan");
    expect(label("plan", "later")).toBe("Save plan draft");
    expect(label("task", "repeat")).toBe("Schedule");
    expect(label("plan", "repeat")).toBe("Schedule");
    expect(composerAction({ ...base(), id: "task-1" })).toBe("Save");
  });
});

describe("composerDroppedFields (B31)", () => {
  it("names the set fields a plan cannot keep", () => {
    const draft = {
      ...base(),
      reviewerConfig: {
        harness: "codex" as const,
        model: "gpt-5",
        modelSettings: {},
        instructions: "",
      },
      preflightRequirements: [{ kind: "skill" as const, id: "release" }],
      workflowId: "template-1",
    };
    expect(composerDroppedFields(withComposerChoice(draft, { shape: "plan" }))).toEqual([
      "Reviewer profile",
      "Resources",
      "Template",
    ]);
    expect(composerDroppedFields(draft)).toEqual([]);
  });

  it("names the set fields a repeat cannot keep, and nothing for defaults", () => {
    expect(composerDroppedFields(withComposerChoice(base(), { when: "repeat" }))).toEqual([]);
    const draft = withComposerChoice(
      {
        ...base(),
        verifyCommand: "npm test",
        budget: { maxAttempts: 3 },
        workspace: { baseBranch: "main" },
        isolate: true,
        autoMerge: true,
        plan: { approvePlan: true, finalReview: true },
      },
      { shape: "plan", when: "repeat" },
    );
    expect(composerDroppedFields(draft)).toEqual([
      "Check command",
      "Run budget",
      "Working branch",
      "Merge when checks pass",
      "Review the plan before starting",
      "Final review",
    ]);
  });

  it("names a plan's other projects when the choice runs in one project (K11)", () => {
    const draft = withComposerChoice({ ...base(), planCwds: ["/api"] }, { shape: "plan" });
    expect(composerDroppedFields(draft)).toEqual([]);
    expect(composerDroppedFields(withComposerChoice(draft, { when: "repeat" }))).toEqual([
      "Other projects",
      "Final review",
    ]);
    expect(composerDroppedFields(withComposerChoice(draft, { shape: "task" }))).toEqual([
      "Other projects",
    ]);
  });

  it("keeps the dropped values on the draft, so switching back restores them", () => {
    const draft = { ...base(), verifyCommand: "npm test" };
    const back = withComposerChoice(withComposerChoice(draft, { when: "repeat" }), { when: "now" });
    expect(back.verifyCommand).toBe("npm test");
    expect(composerDroppedFields(back)).toEqual([]);
  });
});

describe("Host automation edit", () => {
  const automation = (): AutomationDraft => ({
    ...newAutomationDraft("/repo", "codex", "gpt-5"),
    id: "nightly",
    hostMachineId: "m1",
    name: "Nightly plan",
    prompt: "Plan the week.",
    runInBackground: true,
    workspaceMode: "worktree",
    maxRunMinutes: 30,
    hostAction: "plan",
  });

  it("opens a saved automation as a repeat edit that keeps its kind", () => {
    const draft = composerDraftFromAutomation(automation());
    expect(draft).toMatchObject({
      id: "nightly",
      machineId: "m1",
      title: "Nightly plan",
      prompt: "Plan the week.",
      shape: "plan",
      when: "repeat",
      isolate: true,
      maxRunMinutes: 30,
      // Absent review follows the one work default: reviewed unless a crew runs it.
      review: true,
    });
    expect(composerDroppedFields(draft)).toEqual([]);
    expect(composerAction(draft)).toBe("Save");
  });

  it("saves back the action and the review choice with the edited fields", () => {
    const draft = composerDraftFromAutomation(automation());
    const saved = automationDraftFromComposer({
      ...draft,
      title: "Weekly plan",
      review: false,
      isolate: false,
    });
    expect(saved).toMatchObject({
      id: "nightly",
      name: "Weekly plan",
      hostAction: "plan",
      hostReview: false,
      workspaceMode: "current",
      runInBackground: true,
    });
    const task = automationDraftFromComposer(
      composerDraftFromAutomation({ ...automation(), hostAction: undefined, hostReview: false }),
    );
    expect(task.hostAction).toBeUndefined();
    expect(task.hostReview).toBe(false);
  });

  it("clears attachments when draft.attachments is removed as undefined", () => {
    const withFiles = composerDraftFromAutomation({
      ...automation(),
      attachments: [{ id: "f1", name: "a.png", kind: "image", mimeType: "image/png", size: 10 }],
    });
    expect(
      automationDraftFromComposer({ ...withFiles, attachments: undefined }).attachments,
    ).toEqual([]);
  });
});

describe("epic edit", () => {
  const epic = (): BoardEpic =>
    ({
      id: "epic-1",
      machineId: "m1",
      machineName: "PC",
      title: "Sign-in",
      prompt: "Refresh the sign-in flow.",
      projectIds: ["p1", "p2"],
      leadProjectId: "p2",
      projects: [
        { id: "p1", cwd: "/web", name: "web" },
        { id: "p2", cwd: "/api", name: "api" },
      ],
      harness: "codex",
      model: "gpt-5",
      modelSettings: {},
      runtimeMode: "auto",
      maxRunMinutes: 30,
      maxRunningTasks: 2,
      verifyDefaults: { review: true },
      approvePlan: true,
      continueUntilDone: true,
      budget: { maxAttempts: 2 },
      status: "running",
      createdAt: 1,
      updatedAt: 2,
    }) as BoardEpic;

  it("opens a saved epic as a plan edit with its lead first", () => {
    const draft = composerDraftFromEpic(epic());
    expect(draft).toMatchObject({
      id: "epic-1",
      machineId: "m1",
      cwd: "/api",
      planCwds: ["/web"],
      shape: "plan",
      when: "now",
      maxRunMinutes: 30,
      continueUntilDone: true,
      plan: { approvePlan: true, maxRunningTasks: 2 },
      epic: { planning: false, hadBudget: true },
    });
    expect(composerAction(draft)).toBe("Save");
    expect(composerDroppedFields(draft)).toEqual([]);
  });

  it("saves only what epics.update changes", () => {
    const draft = composerDraftFromEpic(epic());
    expect(
      epicSettingsFromComposer({
        ...draft,
        title: "Ignored",
        continueUntilDone: false,
        maxRunMinutes: 0,
        plan: { ...draft.plan, maxRunningTasks: undefined },
        budget: undefined,
      }),
    ).toEqual({
      autoMerge: false,
      continueUntilDone: false,
      maxRunningTasks: 0,
      maxRunMinutes: 0,
      budget: {},
    });
    // An epic that never had a budget sends none.
    const plain = composerDraftFromEpic({ ...epic(), budget: undefined });
    expect(epicSettingsFromComposer(plain)).not.toHaveProperty("budget");
  });
});

describe("workDraftFromComposer", () => {
  it("makes a task draft the Host accepts, with the Host default time and title", () => {
    const wire = workDraftFromComposer(base(), ["p1"], "req-1");
    expect(() => parseWorkDraft(wire)).not.toThrow();
    expect(wire).toMatchObject({
      requestId: "req-1",
      request: "Refresh the sign-in flow.\nKeep the error screen.",
      projectIds: ["p1"],
      shape: "task",
      when: { kind: "now" },
      origin: { kind: "board" },
      review: { enabled: false },
      continueUntilDone: true,
    });
    // B14: 0 is the Host default and is not sent. B15: an empty title is derived by the Host.
    expect(wire).not.toHaveProperty("maxRunMinutes");
    expect(wire).not.toHaveProperty("title");
    expect(wire).not.toHaveProperty("executor");
  });

  it("sends plan options only for a plan", () => {
    const plan = withComposerChoice(
      { ...base(), plan: { approvePlan: true, maxRunningTasks: 2, finalReview: true } },
      { shape: "plan", when: "later" },
    );
    const wire = workDraftFromComposer(plan, ["p1"], "req-2");
    expect(() => parseWorkDraft(wire)).not.toThrow();
    expect(wire).toMatchObject({
      shape: "plan",
      when: { kind: "later" },
      plan: { approvePlan: true, maxRunningTasks: 2, finalReview: true },
    });
    expect(workDraftFromComposer(base(), ["p1"], "req-3")).not.toHaveProperty("plan");
  });

  it("sends a repeat's schedule and limits, and none of what a repeat cannot keep", () => {
    const draft = withComposerChoice(
      { ...base(), verifyCommand: "npm test", maxRunMinutes: 30 },
      { when: "repeat" },
    );
    const wire = workDraftFromComposer(
      { ...draft, repeat: { ...draft.repeat!, maxRunsPerDay: 2 } },
      ["p1"],
      "req-4",
    );
    expect(() => parseWorkDraft(wire)).not.toThrow();
    expect(wire.when).toEqual({
      kind: "repeat",
      schedule: { scheduleKind: "weekdays", minute: 0, time: "09:00", dayOfWeek: 1 },
      limits: { maxRunsPerDay: 2, missedRunGraceMinutes: 720 },
    });
    expect(wire.maxRunMinutes).toBe(30);
    expect(wire.review).toEqual({ enabled: false });
    expect(wire).not.toHaveProperty("continueUntilDone");
  });

  it("sends a Host event trigger instead of a schedule", () => {
    const draft = withComposerChoice(base(), { when: "repeat" });
    const wire = workDraftFromComposer(
      {
        ...draft,
        repeat: { ...draft.repeat!, hostTrigger: { kind: "event", event: "task.finished" } },
      },
      ["p1"],
      "req-5",
    );
    expect(wire.when).toEqual({
      kind: "repeat",
      trigger: { kind: "event", event: "task.finished" },
      limits: { missedRunGraceMinutes: 720 },
    });
  });

  it("keeps a task's resources and template, and sends neither for a plan", () => {
    const draft = {
      ...base(),
      preflightRequirements: [{ kind: "skill" as const, id: "release", required: true }],
      workflowId: "release",
      workflowVersion: 4,
    };
    const wire = workDraftFromComposer(draft, ["p1"], "req-7");
    expect(() => parseWorkDraft(wire)).not.toThrow();
    expect(wire).toMatchObject({
      preflightRequirements: [{ kind: "skill", id: "release", required: true }],
      workflow: { id: "release", version: 4 },
    });
    const plan = workDraftFromComposer(withComposerChoice(draft, { shape: "plan" }), ["p1"], "r");
    expect(plan).not.toHaveProperty("preflightRequirements");
    expect(plan).not.toHaveProperty("workflow");
  });

  it("puts a plan or task in the current sprint, but never a repeat (K12)", () => {
    const sprintIntent = { environmentId: "env-1", sprintId: "sprint-1" };
    const draft = { ...base(), sprintIntent };
    const plan = workDraftFromComposer(withComposerChoice(draft, { shape: "plan" }), ["p1"], "r1");
    expect(() => parseWorkDraft(plan)).not.toThrow();
    expect(plan.sprintIntent).toEqual(sprintIntent);
    const task = workDraftFromComposer(draft, ["p1"], "r2");
    expect(() => parseWorkDraft(task)).not.toThrow();
    expect(task.sprintIntent).toEqual(sprintIntent);
    const repeat = workDraftFromComposer(
      withComposerChoice(draft, { shape: "plan", when: "repeat" }),
      ["p1"],
      "r3",
    );
    expect(() => parseWorkDraft(repeat)).not.toThrow();
    expect(repeat).not.toHaveProperty("sprintIntent");
  });

  it("rejects a triggerless repeat or invalid continuous gap instead of fabricating a schedule", () => {
    const draft = withComposerChoice(base(), { when: "repeat" });
    const triggerless = { ...draft, repeat: applyTriggers(draft.repeat!, []) };
    expect(repeatTriggerIssue(triggerless.repeat)).toBe(
      "Choose one schedule or event to continue.",
    );
    expect(() => workDraftFromComposer(triggerless, ["p1"], "r-no-trigger")).toThrow(
      /schedule or event/,
    );
    expect(
      repeatTriggerIssue({
        ...draft.repeat!,
        triggers: [],
        hostTrigger: { kind: "continuous", minimumGapMinutes: 0 },
      }),
    ).toMatch(/minimum gap/i);
    expect(
      repeatTriggerIssue({
        ...draft.repeat!,
        triggers: [],
        hostTrigger: { kind: "continuous", minimumGapMinutes: 10_081 },
      }),
    ).toMatch(/minimum gap/i);
    expect(
      repeatTriggerIssue({
        ...draft.repeat!,
        triggers: [],
        hostTrigger: { kind: "continuous", minimumGapMinutes: 1.5 },
      }),
    ).toMatch(/minimum gap/i);
    expect(
      repeatTriggerIssue({
        ...draft.repeat!,
        triggers: [],
        hostTrigger: { kind: "continuous", minimumGapMinutes: 15 },
      }),
    ).toBeUndefined();
    expect(
      repeatTriggerIssue({ ...draft.repeat!, triggers: [], hostRunAt: 1_800_000_000_000 }),
    ).toBeUndefined();
  });

  it("omits task branchName on plans and warns in composerDroppedFields", () => {
    const draft = withComposerChoice(
      { ...base(), isolate: true, workspace: { baseBranch: "main", branchName: "mc/feat" } },
      { shape: "plan" },
    );
    expect(composerDroppedFields(draft)).toContain("Task branch name");
    const wire = workDraftFromComposer(draft, ["p1"], "r-plan-branch");
    expect(wire.workspace?.targets?.p1).toEqual({ baseBranch: "main" });
    const branchOnly = withComposerChoice(
      { ...base(), isolate: true, workspace: { branchName: "mc/only" } },
      { shape: "plan" },
    );
    expect(
      workDraftFromComposer(branchOnly, ["p1"], "r-plan-only").workspace?.targets,
    ).toBeUndefined();
  });

  it("omits project-only fields for a projectless repeating task (K10)", () => {
    const draft = withComposerChoice(
      {
        ...base(),
        cwd: "",
        isolate: true,
        helpers: { mode: "off" },
        executor: { kind: "auto" },
      },
      { when: "repeat" },
    );
    expect(composerDroppedFields(draft)).toEqual(
      expect.arrayContaining(["Execution mode", "Helpers", "Run with"]),
    );
    const wire = workDraftFromComposer(draft, [], "r-projectless");
    expect(() => parseWorkDraft(wire)).not.toThrow();
    expect(wire.projectIds).toEqual([]);
    expect(wire).not.toHaveProperty("workspace");
    expect(wire).not.toHaveProperty("helpers");
    expect(wire).not.toHaveProperty("executor");
  });

  it("sends every project of a plan, the lead first", () => {
    const plan = withComposerChoice({ ...base(), planCwds: ["/api", "/web"] }, { shape: "plan" });
    const wire = workDraftFromComposer(plan, ["p1", "p2", "p3"], "req-8");
    expect(() => parseWorkDraft(wire)).not.toThrow();
    expect(wire.projectIds).toEqual(["p1", "p2", "p3"]);
  });

  it("keeps a crew executor and the branch target under the project", () => {
    const wire = workDraftFromComposer(
      {
        ...base(),
        title: "  Sign-in  ",
        executor: { kind: "crew", crewDefinitionId: "crew-1" },
        continueUntilDone: false,
        workspace: { baseBranch: "main" },
        isolate: false,
        maxRunMinutes: 45,
      },
      ["p1"],
      "req-6",
    );
    expect(wire).toMatchObject({
      title: "Sign-in",
      executor: { kind: "crew", crewDefinitionId: "crew-1" },
      workspace: { isolate: false, targets: { p1: { baseBranch: "main" } } },
      maxRunMinutes: 45,
    });
  });
});
