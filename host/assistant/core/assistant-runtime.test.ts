import { expect, it, vi } from "vitest";
const utility = vi.hoisted(() => ({
  text: vi.fn(async () => ({ text: "Reply", tokens: 1 })),
  wake: vi.fn(async () => ({ actions: [], tokens: 1 })),
}));
vi.mock("./assistant-text", () => ({
  assistantText: () => utility.text,
  chiefActions: () => [],
}));
vi.mock("../chief/assistant-chief-context", () => ({
  createAssistantChiefContext: () => ({ wake: utility.wake }),
}));
import { assistantExecutionPorts, readManualSessionUsage } from "./assistant-runtime";
import type { HostStore } from "../../store";
import type { HostEpics } from "../../epics/epics";
import type { HostTasks } from "../../tasks/tasks";
import type { HostNotes } from "../../notes/host-notes";
import type {
  AssistantProfile,
  AssistantJob,
} from "../../../src/shared/model/host-contracts/assistant";
function fixture() {
  utility.text.mockClear();
  utility.wake.mockClear();
  const create = vi.fn(async (raw) => ({ id: raw.id }));
  const list = vi.fn(async () => [] as { id: string }[]);
  const epics = { create, list } as unknown as HostEpics;
  const store = {
    ready: Promise.resolve(),
    transaction: async (fn: () => unknown) => fn(),
    db: {
      scope: async (fn: () => unknown) => fn(),
      exec: async () => undefined,
      prepare: () => ({
        get: async () => undefined,
        run: async () => ({ changes: 0 }),
        all: async () => [],
      }),
    },
    attachmentDir: "test/attachments",
    projects: vi.fn(async () => [{ id: "p1" }]),
  } as unknown as HostStore;
  const tasks = {} as HostTasks;
  return { create, list, store, epics, tasks };
}
it("selects independent reply and Chief utilities before provider context binding without changing worker execution", async () => {
  const f = fixture(),
    ports = assistantExecutionPorts(f.store, f.epics, f.tasks);
  const execution = {
    harness: "codex",
    model: "worker-saved",
    modelSettings: { effort: "high" },
    runtimeMode: "full-access",
    maxRunMinutes: 45,
  } as const;
  const profile = {
    execution,
    chiefExecution: { ...execution, harness: "claude", model: "chief-saved" },
    replyExecution: {
      ...execution,
      model: "reply-saved",
      modelSettings: { effort: "low" },
    },
  } as unknown as AssistantProfile;
  await ports.reply!({
    profile,
    thread: { summary: "" },
    messages: [],
    instructions: "quoted rules",
    tokenCap: 8000,
    signal: new AbortController().signal,
  } as any);
  expect(utility.text.mock.calls[0][0].execution).toMatchObject({
    model: "reply-saved",
    modelSettings: { effort: "low" },
  });
  await ports.chiefWake!({
    profile,
    operationId: "chief-turn",
    stateCard: "canonical",
    events: [],
    tokenCap: 8000,
    signal: new AbortController().signal,
    contextPolicy: { soft: 10000, hard: 20000 },
  });
  expect(utility.wake.mock.calls[0][0].profile.execution).toMatchObject({
    harness: "claude",
    model: "chief-saved",
  });
  expect(profile.execution).toBe(execution);
});
it("passes planning identity separately to a canonical Epic while workers retain their model and permissions", async () => {
  const f = fixture(),
    ports = assistantExecutionPorts(f.store, f.epics, f.tasks),
    execution = {
      harness: "codex",
      model: "worker-saved",
      modelSettings: { effort: "high" },
      runtimeMode: "supervised",
      maxRunMinutes: 30,
    } as const;
  const profile = {
    execution,
    planningExecution: {
      ...execution,
      harness: "claude",
      model: "planner-saved",
      modelSettings: { effort: "low" },
      runtimeMode: "full-access",
    },
    planApproval: "always",
  } as unknown as AssistantProfile;
  await ports.createEpic!({
    job: {
      id: "roles",
      projectId: "p1",
      title: "Scoped job",
      request: "Implement",
    } as AssistantJob,
    profile,
  });
  expect(f.create.mock.calls[0][0]).toMatchObject({
    harness: "codex",
    model: "worker-saved",
    modelSettings: { effort: "high" },
    runtimeMode: "supervised",
    plannerExecution: {
      harness: "claude",
      model: "planner-saved",
      modelSettings: { effort: "low" },
    },
  });
  expect(f.create.mock.calls[0][0].plannerExecution).not.toHaveProperty("runtimeMode");
});
it("uses durable job identity and never enables automatic delivery", async () => {
  const f = fixture();
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks);
  const job = {
    id: "j1",
    projectId: "p1",
    title: "Research",
    request: "Read only",
  } as AssistantJob;
  const profile = {
    execution: {
      harness: "codex",
      model: "chosen-model",
      modelSettings: {},
      runtimeMode: "full-access",
      maxRunMinutes: 30,
    },
    planApproval: "always",
  } as AssistantProfile;
  expect(await ports.createEpic!({ job, profile })).toEqual({
    epicId: "assistant-j1",
  });
  expect(f.create).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "assistant-j1",
      // The epic row must exist before admission or the job waits forever.
      expectedAbsent: true,
      autoMerge: false,
      approvePlan: true,
      projectIds: ["p1"],
      model: "chosen-model",
    }),
  );
  f.list.mockResolvedValue([{ id: "assistant-j1", projectIds: ["p1"], leadProjectId: "p1" }]);
  expect(await ports.findEpic!("j1", job)).toEqual({ epicId: "assistant-j1" });
  await ports.createEpic!({ job, profile });
  expect(f.create).toHaveBeenCalledOnce();
});
it("reports a missing linked epic with its typed code so the job can be resubmitted", async () => {
  const f = fixture();
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks);
  f.list.mockResolvedValue([]);
  await expect(ports.epicStatus!("assistant-j2", undefined, [])).rejects.toMatchObject({
    code: "ASSISTANT_EPIC_MISSING",
    message: "The linked epic is unavailable.",
  });
});
it("reports a missing epic on control with the same typed code, so the job can still be closed", async () => {
  const f = fixture();
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks);
  f.list.mockResolvedValue([]);
  const job = { id: "j2", epicId: "assistant-j2", kind: "project" } as never;
  await expect(ports.controlEpic!("assistant-j2", "stop", job)).rejects.toMatchObject({
    code: "ASSISTANT_EPIC_MISSING",
  });
});
it("gives assigned Claude workers provider compaction while preserving separate planner settings", async () => {
  const f = fixture(),
    ports = assistantExecutionPorts(f.store, f.epics, f.tasks);
  const profile = {
    execution: {
      harness: "claude",
      model: "claude:worker",
      modelSettings: { context: "1m", effort: "high" },
      runtimeMode: "supervised",
      maxRunMinutes: 30,
    },
    planningExecution: {
      harness: "claude",
      model: "claude:planner",
      modelSettings: { effort: "low" },
    },
    planApproval: "always",
    workerSoftContext: 150000,
    workerCompactPercent: 50,
  } as AssistantProfile;
  await ports.createEpic!({
    job: {
      id: "compaction",
      projectId: "p1",
      title: "Work",
      request: "Implement",
    } as AssistantJob,
    profile,
  });
  expect(f.create.mock.calls[0][0]).toMatchObject({
    modelSettings: {
      context: "1m",
      effort: "high",
      autoCompact: "on",
      autoCompactWindow: "150000",
    },
    runtimeMode: "supervised",
    plannerExecution: {
      model: "claude:planner",
      modelSettings: { effort: "low" },
    },
  });
  expect(profile.execution!.modelSettings).not.toHaveProperty("autoCompact");
});
it("refuses to overwrite an owner or project note through an assistant id", async () => {
  const f = fixture();
  const notes = {
    get: vi.fn(async () => ({ id: "owner", tags: [], sourceCwd: undefined })),
    save: vi.fn(),
    delete: vi.fn(),
  } as unknown as HostNotes;
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks, () => notes);
  await expect(
    ports.saveNote!({
      id: "owner",
      title: "New",
      body: "New",
      expectedUpdatedAt: 0,
    }),
  ).rejects.toThrow("not a global assistant note");
  await expect(ports.deleteNote!("owner", 0)).rejects.toThrow("not a global assistant note");
  expect(notes.save).not.toHaveBeenCalled();
  expect(notes.delete).not.toHaveBeenCalled();
});
it("uses actual current-run output for job stalls and treats missing activity as unknown", async () => {
  const f = fixture(),
    now = Date.now(),
    epic = {
      id: "assistant-j1",
      status: "running",
      taskIds: ["task"],
      projectIds: ["p1"],
    };
  f.list.mockResolvedValue([epic]);
  const task = {
    id: "task",
    epicId: epic.id,
    projectId: "p1",
    sessionId: "worker",
  };
  Object.assign(f.tasks, {
    list: vi.fn(async () => [task]),
    hasRunningEpicWork: vi.fn(async () => true),
  });
  const record = {
    projectId: "p1",
    runId: "current",
    status: "running",
    updatedAt: now,
    runActivity: { runId: "current", lastActivityAt: now - 20 * 60000 },
    session: { blocks: [] },
  };
  Object.assign(f.store, { session: vi.fn(async () => record) });
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks);
  expect((await ports.epicStatus!(epic.id)).lastActivityAt).toBe(now - 20 * 60000);
  record.updatedAt = now + 1;
  expect((await ports.epicStatus!(epic.id)).lastActivityAt).toBe(now - 20 * 60000);
  record.runActivity.runId = "previous";
  expect((await ports.epicStatus!(epic.id)).lastActivityAt).toBeUndefined();
  record.runActivity = { runId: "current", lastActivityAt: now + 60000 };
  expect((await ports.epicStatus!(epic.id)).lastActivityAt).toBeUndefined();
});
it("explains why an epic is waiting: error, plan approval or owner input", async () => {
  const f = fixture(),
    ports = assistantExecutionPorts(f.store, f.epics, f.tasks);
  Object.assign(f.tasks, {
    list: vi.fn(async () => []),
    hasRunningEpicWork: vi.fn(async () => false),
  });
  const status = async (epic: Record<string, unknown>) => {
    f.list.mockResolvedValue([{ id: "g", taskIds: [], projectIds: ["p1"], ...epic }] as never);
    return ports.epicStatus!("g");
  };
  expect(await status({ status: "blocked", error: "boom" })).toMatchObject({
    status: "waiting",
    waitingReason: "error",
    summary: "boom",
  });
  expect(await status({ status: "awaiting-approval" })).toMatchObject({
    status: "waiting",
    waitingReason: "planApproval",
  });
  expect(await status({ status: "running" })).not.toHaveProperty("waitingReason");
});
it("keeps mid-turn question answers/steers on the original usage key without prematurely settling or double charging", async () => {
  const f = fixture(),
    epic = {
      id: "assistant-j1",
      status: "running",
      taskIds: ["task"],
      projectIds: ["p1"],
    };
  f.list.mockResolvedValue([epic]);
  Object.assign(f.tasks, {
    list: vi.fn(async () => [
      { id: "task", epicId: epic.id, projectId: "p1", sessionId: "worker" },
    ]),
    hasRunningEpicWork: vi.fn(async () => true),
  });
  const original = {
    id: "root",
    role: "user",
    text: "Original work",
    startedAt: 1000,
    turnMetrics: {
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 2,
      cacheHitPercent: 20,
    },
    durationMs: undefined as number | undefined,
  };
  const record = {
    projectId: "p1",
    runId: "run",
    status: "running",
    session: {
      id: "worker",
      harness: "codex",
      blocks: [
        original,
        {
          id: "answer",
          role: "user",
          text: "Clarification",
          continuationOf: "root",
          startedAt: 1100,
          turnMetrics: { inputTokens: 10, outputTokens: 20 },
        },
      ],
    },
  };
  Object.assign(f.store, { session: vi.fn(async () => record) });
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks);
  const active = await ports.epicStatus!(epic.id);
  expect(active.tokens).toBe(28);
  expect(active.usageTurns).toEqual([
    {
      key: "worker:root",
      tokens: 28,
      at: 1000,
      cacheMetrics: { cacheReadTokens: 2, cacheHitPercent: 20 },
      settled: false,
    },
  ]);
  original.durationMs = 500;
  expect((await ports.epicStatus!(epic.id)).usageTurns![0].settled).toBe(true);
});

it("reads manual cache metrics only from the original accepted authored root turn", async () => {
  const author = {
    kind: "assistant-manual",
    supervisionId: "grant",
    operationId: "op",
  };
  const root = {
    id: "root",
    role: "user",
    text: "Continue",
    author,
    startedAt: 1000,
    turnMetrics: {
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheHitPercent: 0,
    },
  };
  const store = {
    session: async () => ({
      status: "running",
      session: {
        harness: "codex",
        blocks: [
          root,
          {
            ...root,
            id: "continuation",
            continuationOf: "root",
            turnMetrics: { inputTokens: 999, cacheReadTokens: 999 },
          },
        ],
      },
    }),
  } as unknown as HostStore;
  const result = await readManualSessionUsage(store, {
    id: "grant",
    sessionId: "worker",
    enrolledAt: 500,
    source: { harness: "codex" },
  } as any);
  expect(result.turns).toEqual([
    {
      key: "worker:root",
      tokens: 30,
      at: 1000,
      operationId: "op",
      cacheMetrics: { cacheReadTokens: 0, cacheHitPercent: 0 },
      settled: false,
    },
  ]);
  expect(result.incomplete).toBe(false);
});

const poolProfile = {
  execution: {
    harness: "codex",
    model: "profile-model",
    modelSettings: {},
    runtimeMode: "full-access",
    maxRunMinutes: 30,
  },
  planApproval: "always",
} as AssistantProfile;
const poolJob = {
  id: "pool",
  projectId: "p1",
  title: "Work",
  request: "Do",
} as AssistantJob;
const poolChoice = (model: string, providerAccountId?: string) => ({
  execution: {
    harness: "claude" as const,
    model,
    modelSettings: { effort: "low" },
    runtimeMode: "supervised" as const,
    maxRunMinutes: 20,
    ...(providerAccountId ? { providerAccountId } : {}),
  },
  rowId: `row-${model}`,
  reason: "first",
});
it("creates the epic from the selected pool row with its provider account and planner row", async () => {
  const f = fixture();
  const models = vi.fn(async (role: string) =>
    role === "worker" ? poolChoice("claude:worker", "work") : poolChoice("claude:plan", "plan"),
  );
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks, undefined, undefined, models);
  const result = await ports.createEpic!({
    job: poolJob,
    profile: poolProfile,
  });
  expect(f.create.mock.calls[0][0]).toMatchObject({
    harness: "claude",
    model: "claude:worker",
    providerAccountId: "work",
    runtimeMode: "supervised",
    maxRunMinutes: 20,
    plannerExecution: {
      harness: "claude",
      model: "claude:plan",
      providerAccountId: "plan",
    },
  });
  expect(result).toMatchObject({
    epicId: "assistant-pool",
    modelChoice: {
      rowId: "row-claude:worker",
      reason: "first",
      providerAccountId: "work",
    },
  });
});
it("starts both model selections together and waits for planner quota before creating work", async () => {
  const f = fixture();
  let planningStarted = false;
  let overlapped = false;
  const models = async (role: string) => {
    if (role === "planning") {
      planningStarted = true;
      return { held: "limits" as const, nextResetAt: 8000 };
    }
    await Promise.resolve();
    overlapped = planningStarted;
    return poolChoice("claude:worker");
  };
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks, undefined, undefined, models);
  await expect(ports.createEpic!({ job: poolJob, profile: poolProfile })).rejects.toMatchObject({
    held: "limits",
    nextResetAt: 8000,
  });
  expect(f.create).not.toHaveBeenCalled();
  expect(overlapped).toBe(true);
});
it("creates no separate planner when the pool has no planning row", async () => {
  const f = fixture();
  const models = vi.fn(async (role: string) =>
    role === "worker" ? poolChoice("claude:worker") : { held: "noRow" as const },
  );
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks, undefined, undefined, models);
  await ports.createEpic!({ job: poolJob, profile: poolProfile });
  expect(f.create.mock.calls[0][0]).not.toHaveProperty("plannerExecution");
  expect(f.create.mock.calls[0][0]).not.toHaveProperty("providerAccountId");
});
it("throws the typed held error and creates nothing when every pool row is limited", async () => {
  const f = fixture();
  const models = vi.fn(async () => ({
    held: "limits" as const,
    nextResetAt: 9000,
  }));
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks, undefined, undefined, models);
  await expect(ports.createEpic!({ job: poolJob, profile: poolProfile })).rejects.toMatchObject({
    name: "AssistantModelsHeldError",
    held: "limits",
    nextResetAt: 9000,
  });
  expect(f.create).not.toHaveBeenCalled();
});
it("reproduces the profile epic input exactly when the pool is derived", async () => {
  const plain = fixture();
  await assistantExecutionPorts(plain.store, plain.epics, plain.tasks).createEpic!({
    job: poolJob,
    profile: poolProfile,
  });
  const derived = fixture();
  const result = await assistantExecutionPorts(
    derived.store,
    derived.epics,
    derived.tasks,
    undefined,
    undefined,
    async () => null,
  ).createEpic!({ job: poolJob, profile: poolProfile });
  expect(derived.create.mock.calls[0][0]).toEqual(plain.create.mock.calls[0][0]);
  expect(result).toEqual({ epicId: "assistant-pool" });
});
it("reports an epic whose running work waits on a usage limit as waiting for limits", async () => {
  const f = fixture(),
    resetsAt = Date.parse("2026-11-10T18:00:00.000Z");
  f.list.mockResolvedValue([
    { id: "assistant-j1", status: "running", taskIds: ["task"], projectIds: ["p1"] },
  ] as never);
  Object.assign(f.tasks, {
    list: vi.fn(async () => [
      {
        id: "task",
        epicId: "assistant-j1",
        projectId: "p1",
        sessionId: "worker",
        status: "running",
      },
    ]),
    hasRunningEpicWork: vi.fn(async () => true),
  });
  const record = {
    projectId: "p1",
    runId: "run",
    status: "idle",
    updatedAt: 1,
    session: { blocks: [], model: "claude-opus", usageLimit: { resetsAt, resumeAtReset: true } },
  };
  Object.assign(f.store, { session: vi.fn(async () => record) });
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks);
  expect(await ports.epicStatus!("assistant-j1")).toMatchObject({
    status: "waiting",
    waitingReason: "limits",
    summary: "Waiting for the claude-opus limit to reset at 2026-11-10T18:00:00.000Z.",
  });
  // A worker that is running again is not waiting.
  record.status = "running";
  expect(await ports.epicStatus!("assistant-j1")).not.toHaveProperty("waitingReason");
});

it("keeps profile execution on notConfigured and never resolves an existing epic again", async () => {
  const f = fixture();
  const selector = vi.fn(async () => null);
  const ports = assistantExecutionPorts(f.store, f.epics, f.tasks, undefined, undefined, selector);
  const job = {
    id: "legacy-routing",
    projectId: "p1",
    title: "Job",
    request: "Work",
  } as AssistantJob;
  const profile = {
    execution: {
      harness: "codex",
      model: "legacy",
      modelSettings: {},
      runtimeMode: "supervised",
      maxRunMinutes: 25,
    },
  } as AssistantProfile;
  await ports.createEpic!({ job, profile });
  expect(f.create.mock.calls[0][0]).toMatchObject({
    model: "legacy",
    runtimeMode: "supervised",
    maxRunMinutes: 25,
  });
  expect(f.create.mock.calls[0][0]).not.toHaveProperty("plannerExecution");
  f.list.mockResolvedValue([
    { id: "assistant-legacy-routing", projectIds: ["p1"], leadProjectId: "p1" },
  ] as never);
  selector.mockClear();
  await ports.createEpic!({ job, profile });
  expect(selector).not.toHaveBeenCalled();
  expect(f.create).toHaveBeenCalledOnce();
});
