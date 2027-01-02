import { afterEach, describe, expect, it } from "vitest";
import { HostStore } from "../store";
import { HostEngine } from "../engine";
import { HostTasks } from "../tasks/service";
import { composeWork, workDefaults, workKind, type WorkComposePorts } from "./compose";
import type { WorkDraft } from "../../src/shared/model/host-contracts/work-draft";
import {
  parseWorkDraft,
  WORK_REQUEST_USED,
  workRecordId,
} from "../../src/shared/model/host-contracts/work-draft";
import { parseHostAutomation } from "../../src/features/automations/model/hostAutomations";

const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

async function setup() {
  const store = new HostStore(":memory:");
  stores.push(store);
  const project = await store.addProject(process.cwd(), "Compose checks");
  const tasks = new HostTasks(store, new HostEngine(store, {}), () => 1000);
  await tasks.ready;
  const epics: Record<string, unknown>[] = [];
  const automations: Record<string, unknown>[] = [];
  const ports: WorkComposePorts = {
    store,
    tasks,
    epics: {
      create: async (raw) => {
        const epic = raw as Record<string, unknown>;
        if (epics.some((item) => item.id === epic.id)) throw new Error("This epic already exists.");
        epics.push(epic);
        return { id: String(epic.id) };
      },
      exists: async (id) => epics.some((epic) => epic.id === id),
    },
    automations: {
      save: async (raw) => {
        const automation = raw as Record<string, unknown>;
        if (automations.some((item) => item.id === automation.id))
          throw new Error("Automation ID already exists. Choose a new ID.");
        automations.push(automation);
        return { id: String(automation.id) };
      },
      exists: async (id) => automations.some((automation) => automation.id === id),
    },
  };
  const draft = (patch: Partial<Record<keyof WorkDraft, unknown>> = {}): WorkDraft =>
    parseWorkDraft({
      requestId: "request-a",
      request: "Fix the login button label.\nIt says Sing in.",
      projectIds: [project.id],
      shape: "task",
      when: { kind: "now" },
      execution: { harness: "claude", model: "claude:test", runtimeMode: "auto" },
      origin: { kind: "board" },
      ...patch,
    });
  return { store, tasks, epics, automations, ports, draft, projectId: project.id };
}

describe("composeWork routing", () => {
  it("keeps a visual reference on tasks, plans and future occurrences", async () => {
    const { ports, tasks, epics, automations, draft } = await setup();
    const attachments = [
      {
        id: "71043398-eb4f-4486-96d0-13b9de4dcda2",
        name: "target.png",
        kind: "image",
        mimeType: "image/png",
        size: 128,
      },
    ];
    const task = await composeWork(ports, draft({ attachments }));
    const saved = await tasks.get(task.id);
    expect(saved?.attachments).toEqual(attachments);
    await composeWork(ports, draft({ attachments, requestId: "epic", shape: "plan" }));
    expect(epics[0]?.attachments).toEqual(attachments);
    await composeWork(
      ports,
      draft({
        attachments,
        requestId: "repeat",
        when: {
          kind: "repeat",
          schedule: { scheduleKind: "daily", minute: 0, time: "09:00", dayOfWeek: 1 },
        },
      }),
    );
    expect(automations[0]?.attachments).toEqual(attachments);
  });

  it.each([
    ["task", "now", "task"],
    ["task", "later", "task"],
    ["plan", "now", "goal"],
    ["plan", "later", "goal"],
    ["task", "repeat", "automation"],
    ["plan", "repeat", "automation"],
  ] as const)("routes %s / %s to %s before review", (shape, kind, expected) => {
    expect(workKind({ shape, when: { kind } })).toBe(expected);
  });
  it("task now queues one reviewed task through createWork", async () => {
    const { ports, tasks, draft } = await setup();
    const result = await composeWork(ports, draft());
    expect(result.kind).toBe("task");
    const task = await tasks.get(result.id);
    expect(task).toMatchObject({
      status: "queued",
      review: true,
      title: "Fix the login button label.",
      request: "Fix the login button label.\nIt says Sing in.",
      origin: { kind: "board" },
    });
  });

  it("task later saves a to-do item, including a title-only reminder", async () => {
    const { ports, tasks, draft } = await setup();
    const result = await composeWork(ports, draft({ when: { kind: "later" } }));
    expect((await tasks.get(result.id))?.status).toBe("todo");
    const titledOnly = await composeWork(
      ports,
      draft({
        requestId: "req-empty-todo",
        when: { kind: "later" },
        title: "Reminder",
        request: "",
      }),
    );
    expect(await tasks.get(titledOnly.id)).toMatchObject({
      status: "todo",
      title: "Reminder",
      prompt: "",
    });
  });

  it("plan now creates an epic that plans at once", async () => {
    const { ports, epics, draft, projectId } = await setup();
    const result = await composeWork(
      ports,
      draft({ shape: "plan", title: "Login", plan: { approvePlan: true } }),
    );
    expect(result).toEqual({ kind: "goal", id: epics[0]?.id });
    expect(epics[0]).toMatchObject({
      title: "Login",
      prompt: "Fix the login button label.\nIt says Sing in.",
      projectIds: [projectId],
      leadProjectId: projectId,
      approvePlan: true,
      expectedAbsent: true,
      verifyDefaults: { review: true },
      // The epic records where it came from, as a task does.
      origin: { kind: "board" },
    });
    expect(epics[0]?.manualStart).toBeUndefined();
  });

  it("plan later creates an epic that waits for a manual start", async () => {
    const { ports, epics, draft } = await setup();
    await composeWork(ports, draft({ shape: "plan", when: { kind: "later" } }));
    expect(epics[0]?.manualStart).toBe(true);
  });

  it("repeat task saves a task automation", async () => {
    const { ports, automations, draft, projectId } = await setup();
    const result = await composeWork(
      ports,
      draft({
        when: {
          kind: "repeat",
          schedule: { scheduleKind: "daily", minute: 0, time: "09:00", dayOfWeek: 1 },
        },
      }),
    );
    expect(result.kind).toBe("automation");
    expect(automations[0]).toMatchObject({
      projectId,
      autoTitles: { name: true },
      scheduleKind: "daily",
      time: "09:00",
      expectedAbsent: true,
      enabled: true,
    });
    expect(automations[0]?.action).toBeUndefined();
    expect(automations[0]?.maxRunsPerDay).toBeUndefined();
  });

  it("repeat plan saves a plan automation limited to one run a day (K13)", async () => {
    const { ports, automations, draft } = await setup();
    await composeWork(
      ports,
      draft({
        shape: "plan",
        when: { kind: "repeat", trigger: { kind: "event", event: "task.finished" } },
      }),
    );
    // The owner's parser applies the one-run-a-day default, whichever surface saved it.
    expect(parseHostAutomation(automations[0])).toMatchObject({
      action: "plan",
      trigger: { kind: "event", event: "task.finished" },
      maxRunsPerDay: 1,
    });
  });

  it("repeat refuses fields an automation cannot keep instead of dropping them", async () => {
    const { ports, automations, draft } = await setup();
    await expect(
      composeWork(
        ports,
        draft({
          review: { verifyCommand: "pnpm test" },
          when: { kind: "repeat", trigger: { kind: "continuous", minimumGapMinutes: 60 } },
        }),
      ),
    ).rejects.toThrow(/repeat/i);
    expect(automations).toHaveLength(0);
  });

  it("returns a pending sprint when the task targets a sprint", async () => {
    const { ports, tasks, draft } = await setup();
    const result = await composeWork(
      ports,
      draft({ sprintIntent: { environmentId: "env", sprintId: "sprint-a", storyPoints: 3 } }),
    );
    expect(result.sprint).toBe("pending");
    expect((await tasks.get(result.id))?.sprintIntent).toEqual({
      environmentId: "env",
      sprintId: "sprint-a",
      storyPoints: 3,
    });
  });

  it("keeps a board task's required resources and template", async () => {
    const { ports, tasks, draft } = await setup();
    const result = await composeWork(
      ports,
      draft({
        preflightRequirements: [{ kind: "skill", id: "release-notes", required: true }],
        workflow: { id: "release", version: 3 },
      }),
    );
    expect(await tasks.get(result.id)).toMatchObject({
      preflightRequirements: [{ kind: "skill", id: "release-notes", required: true }],
      workflowId: "release",
      workflowVersion: 3,
    });
  });

  it("refuses resources and templates on a plan or a repeat", async () => {
    const { draft } = await setup();
    const resources = { preflightRequirements: [{ kind: "skill", id: "notes" }] };
    expect(() => draft({ shape: "plan", ...resources })).toThrow(/task/i);
    expect(() =>
      draft({
        workflow: { id: "release", version: 1 },
        when: { kind: "repeat", trigger: { kind: "continuous", minimumGapMinutes: 60 } },
      }),
    ).toThrow(/task/i);
  });

  it("gives the record the id the shared contract derives from the request", async () => {
    const { ports, draft } = await setup();
    const result = await composeWork(ports, draft());
    expect(result.id).toBe(await workRecordId("request-a"));
  });

  it("refuses a crew with options a crew does not take, naming the field", async () => {
    const { draft } = await setup();
    expect(() =>
      draft({ executor: { kind: "crew", crewDefinitionId: "crew-a" }, review: { enabled: true } }),
    ).toThrow();
  });
});

describe("composeWork idempotency", () => {
  it("returns the first result for the same requestId and creates nothing more", async () => {
    const { ports, tasks, draft } = await setup();
    const first = await composeWork(ports, draft());
    const again = await composeWork(ports, draft());
    expect(again).toEqual(first);
    expect(await tasks.list()).toHaveLength(1);
  });

  it("returns the first epic for the same requestId", async () => {
    const { ports, epics, draft } = await setup();
    const first = await composeWork(ports, draft({ shape: "plan" }));
    expect(await composeWork(ports, draft({ shape: "plan" }))).toEqual(first);
    expect(epics).toHaveLength(1);
  });

  it("refuses the same requestId with a different draft", async () => {
    const { ports, draft } = await setup();
    await composeWork(ports, draft());
    await expect(composeWork(ports, draft({ request: "Something else" }))).rejects.toThrow(
      /request id/i,
    );
  });

  it("returns a message's task after its settings changed, but not for other words", async () => {
    const { ports, tasks, draft } = await setup();
    const message = (patch: Partial<Record<keyof WorkDraft, unknown>> = {}) =>
      draft({ origin: { kind: "session", sessionId: "chat" }, ...patch });
    const changed = message({
      execution: { harness: "codex", model: "codex:test", runtimeMode: "auto" },
    });
    const first = await composeWork(ports, message(), { sameMessage: true });
    expect(await composeWork(ports, changed, { sameMessage: true })).toEqual(first);
    expect(await tasks.list()).toHaveLength(1);

    // Any other caller is still refused.
    const refused = WORK_REQUEST_USED.different;
    await expect(composeWork(ports, changed)).rejects.toThrow(refused);
    for (const other of [
      message({ request: "Something else" }),
      message({
        attachments: [
          {
            id: "71043398-eb4f-4486-96d0-13b9de4dcda2",
            name: "other.png",
            kind: "image",
            mimeType: "image/png",
            size: 128,
          },
        ],
      }),
      message({ origin: { kind: "session", sessionId: "other" } }),
      message({ projectIds: ["other"] }),
    ])
      await expect(composeWork(ports, other, { sameMessage: true })).rejects.toThrow(refused);
    expect(await tasks.list()).toHaveLength(1);
  });

  it("never makes a deleted task again under its id or lets another shape hijack it", async () => {
    const { ports, tasks, epics, draft } = await setup();
    const first = await composeWork(ports, draft());
    await tasks.delete(first.id);
    for (let attempt = 0; attempt < 2; attempt++)
      await expect(composeWork(ports, draft())).rejects.toThrow(WORK_REQUEST_USED.gone);
    // The consumed receipt stays intact so another shape cannot reuse the deleted task's requestId.
    await expect(composeWork(ports, draft({ shape: "plan" }))).rejects.toThrow(
      WORK_REQUEST_USED.different,
    );
    expect(epics).toHaveLength(0);
  });

  it("never re-creates a deleted epic or automation on requestId replay", async () => {
    const { ports, epics, automations, draft } = await setup();
    const epicDraft = draft({ requestId: "req-deleted-epic", shape: "plan" });
    await composeWork(ports, epicDraft);
    expect(epics).toHaveLength(1);
    epics.length = 0;
    await expect(composeWork(ports, epicDraft)).rejects.toThrow(WORK_REQUEST_USED.gone);
    expect(epics).toHaveLength(0);

    const autoDraft = draft({
      requestId: "req-deleted-auto",
      when: {
        kind: "repeat",
        schedule: { scheduleKind: "daily", minute: 0, time: "09:00", dayOfWeek: 1 },
      },
    });
    await composeWork(ports, autoDraft);
    expect(automations).toHaveLength(1);
    automations.length = 0;
    await expect(composeWork(ports, autoDraft)).rejects.toThrow(WORK_REQUEST_USED.gone);
    expect(automations).toHaveLength(0);
  });
});

describe("workDefaults", () => {
  it("derives status and review from the shape and timing, whatever the source", () => {
    const agent = { kind: "agent" as const };
    expect(workDefaults({ shape: "task", when: "now", executor: agent })).toEqual({
      status: "queued",
      manualStart: false,
      review: true,
    });
    expect(workDefaults({ shape: "task", when: "later", executor: agent }).status).toBe("todo");
    expect(workDefaults({ shape: "plan", when: "later", executor: agent }).manualStart).toBe(true);
    expect(
      workDefaults({ shape: "task", when: "now", executor: agent, review: false }).review,
    ).toBe(false);
    expect(
      workDefaults({
        shape: "task",
        when: "now",
        executor: { kind: "crew", crewDefinitionId: "c" },
      }).review,
    ).toBe(false);
  });
});
