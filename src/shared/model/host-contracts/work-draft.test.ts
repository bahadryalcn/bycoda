// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseWorkDraft, WorkDraftSchema, workRecordId } from "./work-draft";

const base = {
  requestId: "req-1",
  request: "Refresh the mobile sign-in flow.",
  projectIds: ["p1"],
  shape: "task",
  when: { kind: "now" },
  executor: { kind: "agent" },
  execution: { harness: "codex", model: "gpt-5", runtimeMode: "full-access" },
  origin: { kind: "board" },
} as const;

const draft = (patch: Record<string, unknown>) => ({ ...base, ...patch });
const daily = { scheduleKind: "daily", minute: 0, time: "09:00", dayOfWeek: 1 };
const rejection = (value: unknown) => {
  const parsed = WorkDraftSchema.safeParse(value);
  return parsed.success ? undefined : parsed.error.issues[0];
};

describe("WorkDraftSchema", () => {
  it("accepts a task, a plan and repeats", () => {
    expect(parseWorkDraft(base).shape).toBe("task");
    expect(
      parseWorkDraft(
        draft({
          shape: "plan",
          when: { kind: "later" },
          projectIds: ["p1", "p2"],
          plan: { approvePlan: true, maxRunningTasks: 2, finalReview: true },
          sprintIntent: { environmentId: "host", sprintId: "s1", storyPoints: 3 },
        }),
      ).projectIds,
    ).toEqual(["p1", "p2"]);
    expect(
      parseWorkDraft(
        draft({ when: { kind: "repeat", schedule: daily, limits: { maxRunsPerDay: 1 } } }),
      ).when.kind,
    ).toBe("repeat");
    expect(
      parseWorkDraft(
        draft({
          projectIds: [],
          when: {
            kind: "repeat",
            schedule: { ...daily, scheduleKind: "once", runAt: 1_800_000_000_000 },
          },
        }),
      ).projectIds,
    ).toEqual([]);
    expect(
      parseWorkDraft(
        draft({ when: { kind: "repeat", trigger: { kind: "event", event: "task.finished" } } }),
      ).when,
    ).toMatchObject({ trigger: { event: "task.finished" } });
  });

  it("rejects a repeat without exactly one schedule or trigger", () => {
    expect(rejection(draft({ when: { kind: "repeat" } }))?.message).toMatch(
      /schedule or a trigger/,
    );
    expect(
      rejection(
        draft({
          when: {
            kind: "repeat",
            schedule: daily,
            trigger: { kind: "continuous", minimumGapMinutes: 5 },
          },
        }),
      )?.message,
    ).toMatch(/schedule or a trigger/);
  });

  it("ties runAt to a one-time schedule", () => {
    expect(
      rejection(draft({ when: { kind: "repeat", schedule: { ...daily, scheduleKind: "once" } } }))
        ?.path,
    ).toEqual(["when", "schedule", "runAt"]);
    expect(
      rejection(draft({ when: { kind: "repeat", schedule: { ...daily, runAt: 1 } } }))?.path,
    ).toEqual(["when", "schedule", "runAt"]);
  });

  it("rejects an event trigger without a project (K7)", () => {
    const issue = rejection(
      draft({
        projectIds: [],
        when: { kind: "repeat", trigger: { kind: "event", event: "task.blocked" } },
      }),
    );
    expect(issue?.path).toEqual(["projectIds"]);
    expect(issue?.message).toMatch(/K7/);
  });

  it("checks project counts per shape", () => {
    expect(rejection(draft({ projectIds: [] }))?.message).toMatch(/exactly one project/);
    expect(rejection(draft({ projectIds: ["p1", "p2"] }))?.message).toMatch(/exactly one/);
    expect(rejection(draft({ shape: "plan", projectIds: [] }))?.message).toMatch(/at least one/);
    expect(rejection(draft({ shape: "plan", projectIds: ["p1", "p1"] }))?.message).toMatch(
      /only once/,
    );
    expect(
      rejection(draft({ shape: "plan", projectIds: Array.from({ length: 9 }, (_, i) => `p${i}`) })),
    ).toBeDefined();
    // K11: a repeating plan runs in exactly one project.
    const repeat = { kind: "repeat", schedule: daily };
    expect(
      rejection(draft({ shape: "plan", when: repeat, projectIds: ["p1", "p2"] }))?.message,
    ).toMatch(/exactly one project/);
    expect(parseWorkDraft(draft({ shape: "plan", when: repeat })).shape).toBe("plan");
  });

  it("runs one agent when no executor is given", () => {
    const { executor: _, ...withoutExecutor } = base;
    expect(parseWorkDraft(withoutExecutor).executor).toEqual({ kind: "agent" });
  });

  it("rejects plan options on a task and a sprint on a repeat", () => {
    expect(rejection(draft({ plan: { approvePlan: true } }))?.path).toEqual(["plan"]);
    expect(
      rejection(
        draft({
          when: { kind: "repeat", schedule: daily },
          sprintIntent: { environmentId: "host", sprintId: "s1" },
        }),
      )?.path,
    ).toEqual(["sprintIntent"]);
  });

  it("rejects a crew with options it cannot honour", () => {
    const crew = { kind: "crew", crewDefinitionId: "ui-crew" };
    expect(parseWorkDraft(draft({ executor: crew })).executor).toEqual(crew);
    const isolated = rejection(draft({ executor: crew, workspace: { isolate: true } }));
    expect(isolated?.path).toEqual(["workspace", "isolate"]);
    expect(isolated?.message).toMatch(/shared project folder/);
    expect(rejection(draft({ executor: crew, review: { enabled: true } }))?.path).toEqual([
      "review",
      "enabled",
    ]);
    expect(
      rejection(
        draft({
          executor: crew,
          execution: { ...base.execution, modelChoice: { kind: "fixed" } },
        }),
      )?.path,
    ).toEqual(["execution", "modelChoice"]);
    // An agent may isolate.
    expect(parseWorkDraft(draft({ workspace: { isolate: true } })).workspace?.isolate).toBe(true);
  });

  it("rejects branches for projects outside the draft, 0 as a time limit and unknown keys", () => {
    expect(
      rejection(draft({ workspace: { targets: { other: { branchName: "x" } } } }))?.path,
    ).toEqual(["workspace", "targets"]);
    expect(rejection(draft({ maxRunMinutes: 0 }))).toBeDefined();
    expect(rejection(draft({ status: "queued" }))).toBeDefined();
    expect(() => parseWorkDraft(draft({ requestId: "" }))).toThrow();
  });

  it("allows an empty request only for a titled To do (later) task", () => {
    expect(
      parseWorkDraft(draft({ when: { kind: "later" }, title: "Reminder", request: "" })),
    ).toMatchObject({ title: "Reminder", request: "", when: { kind: "later" } });
    expect(rejection(draft({ when: { kind: "later" }, request: "" }))?.path).toEqual(["request"]);
    expect(
      rejection(draft({ when: { kind: "now" }, title: "Reminder", request: "" }))?.path,
    ).toEqual(["request"]);
    expect(
      rejection(draft({ shape: "plan", when: { kind: "later" }, title: "Plan", request: "" }))
        ?.path,
    ).toEqual(["request"]);
  });
});

describe("workRecordId", () => {
  it("derives the record id the Host gives a request", async () => {
    // sha256(JSON.stringify("req-1")), the Host's host/work/compose.ts formula.
    await expect(workRecordId("req-1")).resolves.toBe("work-04c6407087ae9b7bec2c2a9ffb14a6f5");
  });
});
