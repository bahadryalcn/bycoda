import { describe, expect, it } from "vitest";
import { epicPlanReviews, parseEpicPlan, parseHostEpic } from "./hostEpics";
import { parseHostTask, unfinishedDependencies } from "./hostTasks";

const PROJECTS = ["/work/app", "/work/api", "C:\\work\\site"];

const fenced = (value: unknown, info = "json") =>
  `Here is the plan.\n\n\`\`\`${info}\n${typeof value === "string" ? value : JSON.stringify(value)}\n\`\`\``;

const entry = (key: string, overrides: Record<string, unknown> = {}) => ({
  key,
  project: "/work/app",
  title: `Do ${key}`,
  prompt: `Instructions for ${key}`,
  dependsOn: [],
  ...overrides,
});

const parse = (value: unknown, info?: string) => parseEpicPlan(fenced(value, info), PROJECTS);

describe("parseEpicPlan", () => {
  it("reads the tasks of the last json block", () => {
    const reply = [
      "An early draft:",
      fenced({ tasks: [entry("draft")] }),
      "And the final plan:",
      fenced({
        tasks: [
          entry("api", { project: "/work/api" }),
          entry("app", { dependsOn: ["api", "api"] }),
        ],
      }),
    ].join("\n\n");
    expect(parseEpicPlan(reply, PROJECTS)).toEqual({
      tasks: [
        {
          key: "api",
          project: "/work/api",
          title: "Do api",
          prompt: "Instructions for api",
          dependsOn: [],
        },
        {
          key: "app",
          project: "/work/app",
          title: "Do app",
          prompt: "Instructions for app",
          dependsOn: ["api"],
        },
      ],
    });
  });

  it("prefers a block marked json, and takes an unmarked one otherwise", () => {
    const reply = `${fenced({ tasks: [entry("marked")] })}\n\n\`\`\`ts\nconst x = 1;\n\`\`\``;
    expect(parseEpicPlan(reply, PROJECTS).tasks[0].key).toBe("marked");
    expect(parse({ tasks: [entry("plain")] }, "").tasks[0].key).toBe("plain");
  });

  it("treats missing dependsOn as none and trims titles", () => {
    const { dependsOn, ...rest } = entry("one", { title: "  Do one  " });
    expect(parse({ tasks: [rest] }).tasks[0]).toMatchObject({
      title: "Do one",
      dependsOn: [],
    });
  });

  it("matches projects written with other slashes or case, to the listed path", () => {
    expect(parse({ tasks: [entry("a", { project: "C:/work/site/" })] }).tasks[0].project).toBe(
      "C:\\work\\site",
    );
    expect(parse({ tasks: [entry("a", { project: "/WORK/API" })] }).tasks[0].project).toBe(
      "/work/api",
    );
    // Ambiguous ignoring case: only an exact match counts.
    expect(() =>
      parseEpicPlan(fenced({ tasks: [entry("a", { project: "/x/A" })] }), ["/x/a", "/X/a"]),
    ).toThrow("not one of this epic’s projects");
  });

  it.each([
    ["no block", "I have no plan.", "The planner’s reply has no ```json block with the plan."],
    ["invalid JSON", fenced("{tasks: [}"), "The plan is not valid JSON:"],
    [
      "a list instead of an object",
      fenced([entry("a")]),
      "The plan must be an object with a “tasks” list.",
    ],
    ["no tasks list", fenced({ steps: [] }), "The plan must be an object with a “tasks” list."],
    ["an empty list", fenced({ tasks: [] }), "The plan has no tasks."],
    [
      "too many tasks",
      fenced({ tasks: Array.from({ length: 21 }, (_, i) => entry(`t${i}`)) }),
      "The plan has 21 tasks; at most 20 are allowed.",
    ],
    ["a task that is not an object", fenced({ tasks: ["a"] }), "Task 1 is not an object."],
    [
      "a missing key",
      fenced({ tasks: [entry("a"), { ...entry("b"), key: undefined }] }),
      "Task 2 needs a “key”",
    ],
    ["a key with spaces", fenced({ tasks: [entry("two words")] }), "Task 1 needs a “key”"],
    ["a duplicate key", fenced({ tasks: [entry("a"), entry("a")] }), "The key “a” is used twice."],
    ["no project", fenced({ tasks: [entry("a", { project: "" })] }), "Task “a” has no “project”."],
    [
      "a project not in the list",
      fenced({ tasks: [entry("a", { project: "/work/other" })] }),
      "Task “a” is for “/work/other”, which is not one of this epic’s projects.",
    ],
    [
      "no title",
      fenced({ tasks: [entry("a", { title: " " })] }),
      "Task “a” needs a “title” under 200 characters.",
    ],
    [
      "a long title",
      fenced({ tasks: [entry("a", { title: "x".repeat(201) })] }),
      "Task “a” needs a “title”",
    ],
    ["no prompt", fenced({ tasks: [entry("a", { prompt: "" })] }), "Task “a” has no “prompt”."],
    [
      "dependsOn that is not a list",
      fenced({ tasks: [entry("a", { dependsOn: "b" })] }),
      "Task “a”: “dependsOn” must be a list of task keys.",
    ],
    [
      "an unknown dependency",
      fenced({ tasks: [entry("a", { dependsOn: ["ghost"] })] }),
      "Task “a” depends on “ghost”, which is not in the plan.",
    ],
    [
      "a task depending on itself",
      fenced({ tasks: [entry("a", { dependsOn: ["a"] })] }),
      "The plan’s dependencies form a cycle: a → a.",
    ],
    [
      "a longer cycle",
      fenced({
        tasks: [
          entry("root"),
          entry("a", { dependsOn: ["root", "c"] }),
          entry("b", { dependsOn: ["a"] }),
          entry("c", { dependsOn: ["b"] }),
        ],
      }),
      "The plan’s dependencies form a cycle: a → c → b → a.",
    ],
  ])("refuses %s", (_, reply, error) => {
    expect(() => parseEpicPlan(reply, PROJECTS)).toThrow(error);
  });

  it("accepts a diamond of dependencies", () => {
    expect(
      parse({
        tasks: [
          entry("base"),
          entry("left", { dependsOn: ["base"] }),
          entry("right", { dependsOn: ["base"] }),
          entry("top", { dependsOn: ["left", "right"] }),
        ],
      }).tasks,
    ).toHaveLength(4);
  });

  it("accepts exactly 20 tasks", () => {
    expect(
      parse({ tasks: Array.from({ length: 20 }, (_, i) => entry(`t${i}`)) }).tasks,
    ).toHaveLength(20);
  });
});

describe("parseHostEpic", () => {
  it("keeps where an epic came from, an assistant job included", () => {
    const input = {
      id: "assistant-job",
      title: "Job",
      prompt: "Work",
      projectIds: ["one"],
      leadProjectId: "one",
      harness: "codex",
      model: "model",
      runtimeMode: "supervised",
    };
    expect(parseHostEpic({ ...input, origin: { kind: "assistant" } }).origin).toEqual({
      kind: "assistant",
    });
    expect(parseHostEpic(input).origin).toBeUndefined();
    expect(() => parseHostEpic({ ...input, origin: { kind: "elsewhere" } })).toThrow("origin");
  });
  it("preserves a crew for a single-project epic and rejects ambiguous scope", () => {
    const input = {
      id: "epic",
      title: "Epic",
      prompt: "Work",
      projectIds: ["one"],
      leadProjectId: "one",
      harness: "codex",
      model: "model",
      runtimeMode: "supervised",
      executor: { kind: "crew", crewDefinitionId: "crew" },
    };
    expect(parseHostEpic(input).executor).toEqual({
      kind: "crew",
      crewDefinitionId: "crew",
    });
    expect(() => parseHostEpic({ ...input, projectIds: ["one", "two"] })).toThrow("one project");
    expect(() =>
      parseHostEpic({
        ...input,
        executor: { kind: "crew", crewDefinitionId: "bad id" },
      }),
    ).toThrow("Invalid executor");
    expect(() => parseHostEpic({ ...input, isolate: true })).toThrow(/^isolate: /);
    // Auto may span several projects; each task decides when it starts.
    expect(
      parseHostEpic({
        ...input,
        projectIds: ["one", "two"],
        executor: { kind: "auto" },
      }).executor,
    ).toEqual({ kind: "auto" });
  });
  it("persists optional planner identity separately and rejects permission/lifecycle overrides", () => {
    const input = {
      id: "role-epic",
      title: "Role epic",
      prompt: "Scoped",
      projectIds: ["one"],
      leadProjectId: "one",
      harness: "claude",
      model: "worker-saved",
      modelSettings: { effort: "high" },
      runtimeMode: "supervised",
    };
    const plannerExecution = {
      harness: "codex",
      model: "planner-saved",
      modelSettings: { effort: "low" },
      providerAccountId: "planner-account",
    };
    const parsed = parseHostEpic({ ...input, plannerExecution });
    expect(parsed).toMatchObject({ ...input, plannerExecution });
    expect(parseHostEpic(input).plannerExecution).toBeUndefined();
    plannerExecution.modelSettings.effort = "mutated";
    expect(parsed.plannerExecution!.modelSettings.effort).toBe("low");
    for (const override of [
      { runtimeMode: "full-access" },
      { maxRunMinutes: 0 },
      { projectIds: ["outside"] },
      { harness: "unknown" },
      { model: "" },
      { modelSettings: { effort: 1 } },
    ])
      expect(() =>
        parseHostEpic({
          ...input,
          plannerExecution: { ...plannerExecution, ...override },
        }),
      ).toThrow("planner execution");
  });
  it("validates and preserves continuous execution without changing legacy defaults", () => {
    const input = {
      id: "goal",
      title: "Complete report",
      prompt: "Finish all sections",
      projectIds: ["project"],
      leadProjectId: "project",
      harness: "claude",
      model: "claude:test",
      modelSettings: {},
      runtimeMode: "auto",
      maxRunMinutes: 0,
      verifyDefaults: { review: true },
      approvePlan: false,
    };
    expect(parseHostEpic({ ...input, continueUntilDone: true }).continueUntilDone).toBe(true);
    expect(parseHostEpic(input).continueUntilDone).toBeUndefined();
    expect(() => parseHostEpic({ ...input, continueUntilDone: 1 })).toThrow("Invalid epic options");
  });
  const epic = (overrides: Record<string, unknown> = {}) => ({
    id: "goal",
    title: " Launch ",
    prompt: "Ship it",
    projectIds: ["app", "api", "app"],
    leadProjectId: "app",
    harness: "claude",
    model: "claude:test",
    runtimeMode: "auto",
    ...overrides,
  });

  it("fills in defaults and drops duplicate projects", () => {
    expect(parseHostEpic(epic())).toEqual({
      id: "goal",
      title: "Launch",
      prompt: "Ship it",
      projectIds: ["app", "api"],
      leadProjectId: "app",
      harness: "claude",
      model: "claude:test",
      modelSettings: {},
      runtimeMode: "auto",
      maxRunMinutes: 0,
      verifyDefaults: { review: true },
      approvePlan: false,
    });
  });

  it("retains the accepted plan approval policy and rejects unknown policies", () => {
    for (const policy of ["always", "large", "never"] as const)
      expect(parseHostEpic(epic({ planApprovalPolicy: policy })).planApprovalPolicy).toBe(policy);
    expect(parseHostEpic(epic()).planApprovalPolicy).toBeUndefined();
    expect(() => parseHostEpic(epic({ planApprovalPolicy: "guess" }))).toThrow(
      "Invalid epic plan approval policy",
    );
  });

  it("opts new epics into final review without trusting caller-supplied results", () => {
    const parsed = parseHostEpic(
      epic({
        finalReview: true,
        finalAcceptance: { status: "passed", taskFingerprint: "forged" },
      }),
    );
    expect(parsed.finalReview).toBe(true);
    expect(parsed).not.toHaveProperty("finalAcceptance");
    expect(parseHostEpic(epic()).finalReview).toBeUndefined();
    expect(() => parseHostEpic(epic({ finalReview: "yes" }))).toThrow("Invalid epic options");
    expect(parseHostEpic(epic({ budget: { maxAttempts: 3 } })).budget).toEqual({
      maxAttempts: 3,
      warningPercent: 80,
    });
    expect(() => parseHostEpic(epic({ budget: { maxTokens: -1 } }))).toThrow(
      "Invalid run budget limit",
    );
  });

  it("keeps check commands for the epic's projects only", () => {
    expect(
      parseHostEpic(
        epic({
          approvePlan: true,
          verifyDefaults: {
            review: false,
            verifyCommand: { api: " npm test ", app: "  " },
          },
        }),
      ),
    ).toMatchObject({
      approvePlan: true,
      verifyDefaults: { review: false, verifyCommand: { api: "npm test" } },
    });
    expect(() =>
      parseHostEpic(epic({ verifyDefaults: { verifyCommand: { other: "x" } } })),
    ).toThrow("Invalid check command");
  });

  it.each([
    [{ projectIds: [] }, "Choose at least one project for this epic."],
    [
      {
        projectIds: Array.from({ length: 9 }, (_, i) => `p${i}`),
        leadProjectId: "p0",
      },
      "An epic can span at most 8 projects.",
    ],
    [{ leadProjectId: "elsewhere" }, "The lead project must be one of the epic’s projects."],
    [{ title: "" }, "Epic title is required"],
    [{ prompt: " " }, "Describe the job for this epic."],
    [{ harness: "nope" }, "Invalid epic agent"],
    [{ approvePlan: "yes" }, "Invalid epic options"],
  ])("refuses %o", (overrides, error) => {
    expect(() => parseHostEpic(epic(overrides))).toThrow(error);
  });
});

describe("task dependencies", () => {
  it("lists the dependencies that are not done, ignoring deleted ones", () => {
    const tasks = [
      { id: "a", status: "done" as const },
      { id: "b", status: "review" as const },
    ];
    expect(unfinishedDependencies({ dependsOn: ["a", "b", "gone"] }, tasks)).toEqual([tasks[1]]);
    expect(unfinishedDependencies({}, tasks)).toEqual([]);
  });

  it("validates a task's epic and dependencies", () => {
    const base = {
      id: "t1",
      title: "Task",
      prompt: "Do it",
      projectId: "p",
      harness: "claude",
      model: "claude:test",
      runtimeMode: "auto",
    };
    expect(parseHostTask({ ...base, epicId: "g", dependsOn: ["a", "a", "b"] })).toMatchObject({
      epicId: "g",
      dependsOn: ["a", "b"],
    });
    expect(parseHostTask(base)).not.toHaveProperty("dependsOn");
    expect(() => parseHostTask({ ...base, dependsOn: ["t1"] })).toThrow(
      "Invalid task dependencies",
    );
    expect(() => parseHostTask({ ...base, epicId: "bad id" })).toThrow("Invalid task epic");
  });
});

describe("epicPlanReviews", () => {
  const task = (key: string) => ({
    key,
    project: PROJECTS[0],
    title: key,
    prompt: "do",
    dependsOn: [],
  });
  const epic = (keys: string[], simple?: true) => ({
    finalReview: true,
    verifyDefaults: { review: true },
    plan: { tasks: keys.map(task), ...(simple ? { simple } : {}) },
  });

  it("keeps the task review but skips the final review for one task", () => {
    expect(epicPlanReviews(epic(["a"]))).toEqual({ task: true, final: false });
  });

  it("runs both reviews for a larger plan", () => {
    expect(epicPlanReviews(epic(["a", "b"]))).toEqual({
      task: true,
      final: true,
    });
  });

  it("runs no reviewer for a simple plan", () => {
    expect(epicPlanReviews(epic(["a", "b"], true))).toEqual({
      task: false,
      final: false,
    });
  });

  it("never adds a review the owner turned off", () => {
    expect(
      epicPlanReviews({
        ...epic(["a", "b"]),
        finalReview: false,
        verifyDefaults: { review: false },
      }),
    ).toEqual({ task: false, final: false });
  });

  it("accepts the simple mark only on a small plan", () => {
    const plan = (count: number) => ({
      simple: true,
      tasks: Array.from({ length: count }, (_, index) => ({
        key: `t${index}`,
        project: PROJECTS[0],
        title: "t",
        prompt: "do",
      })),
    });
    expect(parse(plan(2)).simple).toBe(true);
    expect(parse(plan(3)).simple).toBeUndefined();
  });
});
