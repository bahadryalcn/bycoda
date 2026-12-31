import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import { HostAssistant, type AssistantPorts } from "./service";
import { AssistantResponseSchema } from "../../src/shared/model/host-contracts/assistant";
import { chiefContextAction, tokenBudgetMode, workerContextAction } from "./cost";
import { AssistantModelsHeldError } from "./models/assistant-model-execution";
import { AssistantRepository } from "./repository";
import { voiceJobRoute, voiceRouteKey } from "./models/voice-job-routing";
import { AssistantTextPreflightError } from "./core/assistant-text-budget";
import { AssistantEpicMissingError } from "./work/assistant-epic-recovery";

it("keeps job planning separate, durable and text-only before explicit job admission", async () => {
  const reply = vi.fn(async () => ({ text: "Brief: revise the release notes.", tokens: 12 }));
  const createEpic = vi.fn(async () => ({ epicId: "never" }));
  const roomManagement = vi.fn(async () => {
    throw new Error("Planning must not run tools");
  });
  const f = await setup({ reply, createEpic, roomManagement });
  await f.configure();
  const global = (await f.request({ op: "threads.open" })).thread!;
  const input = { op: "threads.open", purpose: "job-planning", projectId: "project" };
  const plan = (await f.request(input)).thread!;
  expect(plan).toMatchObject({ purpose: "job-planning", projectId: "project" });
  expect(plan.id).not.toBe(global.id);
  await f.service.request(
    {
      op: "threads.send",
      threadId: plan.id,
      via: "text",
      text: "Help refine a release-notes job",
      idempotencyKey: "plan-one",
    },
    "owner",
    { environmentId: "test-host", deviceHash: "owner", authorized: async () => true },
  );
  expect(reply).toHaveBeenCalledTimes(1);
  expect(createEpic).not.toHaveBeenCalled();
  expect(roomManagement).not.toHaveBeenCalled();
  expect((await f.request({ op: "snapshot" })).snapshot!.jobs).toEqual([]);
  await f.restart();
  expect((await f.request(input)).thread!.id).toBe(plan.id);
  expect((await f.request({ op: "threads.messages", threadId: plan.id })).messages).toHaveLength(2);
  reply.mockRejectedValueOnce(new Error("Provider result unknown"));
  const uncertain = {
    op: "threads.send",
    threadId: plan.id,
    via: "text",
    text: "Refine the scope",
    idempotencyKey: "plan-uncertain",
  };
  await expect(f.request(uncertain)).rejects.toThrow("Provider result unknown");
  await f.restart();
  await expect(f.request(uncertain)).rejects.toThrow("uncertain outcome");
  expect(reply).toHaveBeenCalledTimes(2);
  expect(roomManagement).not.toHaveBeenCalled();
});

it("serves background profile checks on the read pool without reconciling supervision", async () => {
  const onPause = vi.fn(),
    onResume = vi.fn(),
    onChange = vi.fn();
  const f = await setup({ onPause, onResume, onChange });
  for (const enabled of [false, true]) {
    if (enabled) await f.configure();
    onPause.mockClear();
    onResume.mockClear();
    onChange.mockClear();
    const read = vi.spyOn(f.store.db, "readScope");
    const prepare = vi.spyOn(f.store.db, "prepare");
    try {
      const result = await f.request({ op: "profile.get" });
      expect(result.profile?.enabled).toBe(enabled);
      expect(onPause).not.toHaveBeenCalled();
      expect(onResume).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
      expect(read).toHaveBeenCalled();
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(prepare.mock.calls[0]?.[0]).toContain("FROM assistant_profile");
    } finally {
      prepare.mockRestore();
      read.mockRestore();
    }
  }
});
it("reads the profile alone, without Room history that needs project disclosure", async () => {
  const f = await setup({});
  await f.request({ op: "threads.open" });
  const response = await f.request({ op: "profile.get" });
  expect(Object.keys(response)).toEqual(["profile"]);
  expect(response.profile).toEqual((await f.request({ op: "snapshot" })).snapshot!.profile);
});
it("refunds only a known zero-provider reply refusal, retains the owner message and never retries that intent", async () => {
  let calls = 0;
  const f = await setup({
    reply: async () => {
      calls++;
      throw new AssistantTextPreflightError();
    },
  });
  await f.configure("report", 20000);
  const thread = (await f.request({ op: "threads.open" })).thread!;
  const input = {
    op: "threads.send",
    threadId: thread.id,
    via: "text",
    text: "Keep my exact text",
    idempotencyKey: "preflight",
  };
  await expect(f.request(input)).rejects.toThrow("review reservation");
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(0);
  await f.restart();
  await expect(f.request(input)).rejects.toThrow("review reservation");
  expect(calls).toBe(1);
  expect(
    (await f.request({ op: "threads.messages", threadId: thread.id })).messages?.map(
      (message) => message.text,
    ),
  ).toEqual([input.text]);
});
it("holds a reply reservation after accepted or uncertain output failure instead of refunding unknown usage", async () => {
  let calls = 0;
  const f = await setup({
    reply: async () => {
      calls++;
      throw new Error("local text allowance; provider usage uncertain");
    },
  });
  await f.configure("report", 20000);
  const thread = (await f.request({ op: "threads.open" })).thread!,
    input = {
      op: "threads.send",
      threadId: thread.id,
      via: "text",
      text: "Status?",
      idempotencyKey: "uncertain-output",
    };
  await expect(f.request(input)).rejects.toThrow("provider usage uncertain");
  const usage = (await f.request({ op: "snapshot" })).snapshot!.usage;
  expect(usage.total).toBeGreaterThan(0);
  expect(usage.estimated).toBe(true);
  await f.restart();
  const profile = (await f.request({ op: "snapshot" })).snapshot!.profile;
  await f.request({
    op: "profile.update",
    expectedVersion: profile.version,
    patch: { perWakeTokenCap: profile.perWakeTokenCap + 1000 },
  });
  await expect(f.request(input)).rejects.toThrow("uncertain outcome");
  expect(calls).toBe(1);
});
it("retries a known zero-provider refusal only after changed capacity and reuses the exact canonical owner message", async () => {
  let calls = 0;
  const f = await setup({
    reply: async (input) => {
      calls++;
      if (calls === 1) throw new AssistantTextPreflightError();
      expect(input.messages.at(-1)?.text).toBe("Original exact request");
      return { text: "Now fits", tokens: 7 };
    },
  });
  await f.configure("report", 100000);
  const thread = (await f.request({ op: "threads.open" })).thread!,
    input = {
      op: "threads.send",
      threadId: thread.id,
      via: "text",
      text: "Original exact request",
      idempotencyKey: "capacity-retry",
    };
  await expect(f.request(input)).rejects.toThrow("review reservation");
  const original = (await f.request({ op: "threads.messages", threadId: thread.id })).messages![0];
  await f.restart();
  await expect(f.request(input)).rejects.toThrow("review reservation");
  expect(calls).toBe(1);
  const profile = (await f.request({ op: "snapshot" })).snapshot!.profile;
  await f.request({
    op: "profile.update",
    expectedVersion: profile.version,
    patch: { perWakeTokenCap: profile.perWakeTokenCap + 1000 },
  });
  expect((await f.request(input)).messages?.map((message) => message.text)).toEqual([
    input.text,
    "Now fits",
  ]);
  const messages = (await f.request({ op: "threads.messages", threadId: thread.id })).messages!;
  expect(messages).toHaveLength(2);
  expect(messages[0].id).toBe(original.id);
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(7);
  await f.request(input);
  expect(calls).toBe(2);
});
it("never resurrects a deleted owner message when a refused reply gets more capacity", async () => {
  let calls = 0;
  const f = await setup({
    reply: async () => {
      calls++;
      throw new AssistantTextPreflightError();
    },
  });
  await f.configure("report", 100000);
  const thread = (await f.request({ op: "threads.open" })).thread!,
    input = {
      op: "threads.send",
      threadId: thread.id,
      via: "voice",
      text: "Exact captured owner text",
      idempotencyKey: "deleted-refusal",
    };
  await expect(f.request(input)).rejects.toThrow();
  const user = (await f.request({ op: "threads.messages", threadId: thread.id })).messages![0];
  await f.request({ op: "messages.delete", id: user.id, expectedVersion: user.version });
  const profile = (await f.request({ op: "snapshot" })).snapshot!.profile;
  await f.request({
    op: "profile.update",
    expectedVersion: profile.version,
    patch: { perWakeTokenCap: profile.perWakeTokenCap + 1000 },
  });
  await expect(f.request(input)).rejects.toThrow();
  expect(calls).toBe(1);
  expect((await f.request({ op: "threads.messages", threadId: thread.id })).messages).toEqual([]);
  expect((await f.request({ op: "snapshot" })).snapshot!.usage.total).toBe(0);
});
it("allows an explicit reply model change only for known zero-provider refusal and still preserves source and via", async () => {
  let calls = 0;
  const f = await setup({
    reply: async (input) => {
      calls++;
      if (calls === 1) throw new AssistantTextPreflightError();
      expect(input.profile.replyExecution?.model).toBe("new-owner-choice");
      return { text: "Ready", tokens: 3 };
    },
  });
  await f.configure("report", 100000);
  const thread = (await f.request({ op: "threads.open" })).thread!,
    input = {
      op: "threads.send",
      threadId: thread.id,
      via: "text",
      text: "Owner request",
      idempotencyKey: "role-refusal",
    };
  await expect(f.request(input)).rejects.toThrow();
  const profile = (await f.request({ op: "snapshot" })).snapshot!.profile;
  await f.request({
    op: "profile.update",
    expectedVersion: profile.version,
    patch: { replyExecution: { ...execution, model: "new-owner-choice" } },
  });
  await expect(f.request({ ...input, via: "voice" })).rejects.toThrow("payload changed");
  expect(calls).toBe(1);
  await f.request(input);
  expect(calls).toBe(2);
  expect((await f.request({ op: "threads.messages", threadId: thread.id })).messages).toHaveLength(
    2,
  );
});

const cleanups: (() => Promise<void>)[] = [];
it("admits a separately configured reply model without requiring a worker model or dispatching project work", async () => {
  let calls = 0;
  const f = await setup({
    reply: async ({ profile }) => {
      calls++;
      expect(profile.execution).toBeNull();
      expect(profile.replyExecution?.model).toBe("reply-only-model");
      return { text: "Ready", tokens: 9 };
    },
  });
  await f.configure("report", 20000);
  let profile = (await f.request({ op: "snapshot" })).snapshot!.profile;
  await f.request({
    op: "profile.update",
    expectedVersion: profile.version,
    patch: { execution: null, replyExecution: null },
  });
  const thread = (await f.request({ op: "threads.open" })).thread!;
  const input = {
    op: "threads.send",
    threadId: thread.id,
    via: "text",
    text: "Reply briefly",
    idempotencyKey: "reply-role-only",
  };
  await expect(f.request(input)).rejects.toThrow("Configure and enable");
  expect((await f.request({ op: "threads.messages", threadId: thread.id })).messages).toEqual([]);
  expect(calls).toBe(0);
  profile = (await f.request({ op: "snapshot" })).snapshot!.profile;
  await f.request({
    op: "profile.update",
    expectedVersion: profile.version,
    patch: { replyExecution: { ...execution, model: "reply-only-model" } },
  });
  expect((await f.request(input)).messages?.at(-1)?.text).toBe("Ready");
  await f.request(input);
  expect(calls).toBe(1);
  const snapshot = (await f.request({ op: "snapshot" })).snapshot!;
  expect(snapshot.profile).toMatchObject({
    execution: null,
    autonomy: "report",
    dailyTokenBudget: 20000,
  });
  expect(snapshot.jobs).toEqual([]);
  expect(snapshot.usage.total).toBe(9);
});

it("preserves worker reservations while settling a Chief conversation reservation", async () => {
  let reserve!: (input: { requestId: string; estimatedTokens: number }) => Promise<void>;
  const f = await setup({
    reply: async () => {
      await reserve({ requestId: "worker-effect", estimatedTokens: 500 });
      return { text: "Recorded", tokens: 10 };
    },
  });
  reserve = (input) => f.service.reserveSessionTokens(input);
  await f.configure("chief");
  const thread = (await f.request({ op: "threads.open" })).thread!;
  await f.request({
    op: "threads.send",
    threadId: thread.id,
    via: "text",
    text: "Status?",
    idempotencyKey: "turn-1",
  });
  const usage = (await f.request({ op: "snapshot" })).snapshot!.usage;
  expect(usage.workerTokens).toBe(500);
  expect(usage.chiefTokens).toBe(10);
  expect(usage.total).toBe(510);
});
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const execution = {
  harness: "codex" as const,
  model: "test-model",
  modelSettings: {},
  runtimeMode: "supervised" as const,
  maxRunMinutes: 60,
};
async function setup(ports: AssistantPorts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-assistant-"));
  const path = join(dir, "host.db");
  let store = new HostStore(path);
  await store.ready;
  let service = new HostAssistant(store, {
    listProjects: async () => [{ id: "project", path: dir, name: "Test" }],
    ...ports,
  });
  await service.ready;
  const f = {
    dir,
    path,
    get store() {
      return store;
    },
    get service() {
      return service;
    },
    request: (input: unknown, principal: "owner" | "assistant" | "chief" = "owner") =>
      service.request(input, principal),
    restart: async () => {
      await service.close();
      await store.close();
      store = new HostStore(path);
      await store.ready;
      service = new HostAssistant(store, {
        listProjects: async () => [{ id: "project", path: dir, name: "Test" }],
        ...ports,
      });
      await service.ready;
    },
    configure: async (autonomy: "report" | "jobs" | "chief" = "jobs", budget = 100000) => {
      const snap = (await service.request({ op: "snapshot" }, "owner")).snapshot!;
      return service.request(
        {
          op: "profile.update",
          expectedVersion: snap.profile.version,
          patch: {
            name: "Test Name",
            autonomy,
            dailyTokenBudget: budget,
            setupComplete: true,
            enabled: true,
            execution,
          },
        },
        "owner",
      );
    },
  };
  cleanups.push(async () => {
    await service.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return f;
}
describe("durable assistant ownership and supervision", () => {
  it("dispatches and finishes work across midnight and restart using only the Host timer", async () => {
    let now = new Date(2026, 0, 1, 23, 59).getTime();
    let done = false;
    const createEpic = vi.fn(async () => ({ epicId: "night-shift" }));
    const read = vi.fn(async () => ({
      status: done ? ("done" as const) : ("running" as const),
      taskIds: ["night-task"],
      sessionIds: [],
      progress: { done: done ? 1 : 0, total: 1 },
    }));
    const chiefWake = vi.fn(async () => ({ tokens: 1, actions: [] }));
    const f = await setup({ now: () => now, createEpic, epicStatus: read, chiefWake });
    await f.configure("chief");
    const { profile } = await f.request({ op: "profile.get" });
    expect(profile?.voiceSetupComplete).toBeFalsy();
    await f.request({
      op: "profile.update",
      expectedVersion: profile!.version,
      patch: { activeStart: 0, activeEnd: 6 },
    });
    await f.request({
      op: "jobs.create",
      title: "Overnight",
      request: "Check the build",
      projectId: "project",
      idempotencyKey: "overnight",
    });
    await f.restart();
    expect(createEpic).not.toHaveBeenCalled();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const tick = vi.spyOn(f.service, "tick");
      f.service.start();
      await tick.mock.results[0]!.value;
      expect(createEpic).not.toHaveBeenCalled();
      expect(chiefWake).not.toHaveBeenCalled();
      now += 60000;
      vi.advanceTimersByTime(60000);
      await tick.mock.results[1]!.value;
      expect(createEpic).toHaveBeenCalledOnce();
      expect(chiefWake).toHaveBeenCalled();
      const configured = (await f.request({ op: "profile.get" })).profile!;
      await f.request({
        op: "profile.update",
        expectedVersion: configured.version,
        patch: { activeStart: 0, activeEnd: 0 },
      });
      const initialReviews = chiefWake.mock.calls.length;
      // Sample one Host heartbeat in every half-hour review window for the rest of the day.
      const halfHour = 30 * 60000;
      for (let window = 1; window < 48; window++) {
        now += halfHour;
        vi.advanceTimersByTime(60000);
        await tick.mock.results[window + 1]!.value;
      }
      expect(chiefWake.mock.calls.length - initialReviews).toBeGreaterThanOrEqual(47);
      await f.restart();
      const resumed = vi.spyOn(f.service, "tick");
      now += halfHour;
      done = true;
      f.service.start();
      await resumed.mock.results[0]!.value;
      expect(createEpic).toHaveBeenCalledOnce();
      expect((await f.request({ op: "snapshot" })).snapshot!.jobs[0].status).toBe("done");
    } finally {
      await f.service.close();
      vi.useRealTimers();
    }
  });
  it("returns jobs.create once the job is persisted, before the epic and planner exist", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const createEpic = vi.fn(async () => {
      await gate;
      return { epicId: "late-epic" };
    });
    const f = await setup({ createEpic });
    await f.configure();
    const { job } = await f.request({
      op: "jobs.create",
      title: "Slow planner",
      request: "Do work",
      projectId: "project",
      idempotencyKey: "slow-planner",
    });
    expect(job).toMatchObject({ status: "queued", dispatchState: "pending" });
    expect(job!.epicId).toBeUndefined();
    const stored = (await f.store.db
      .prepare("SELECT value FROM assistant_jobs WHERE id=?")
      .get(job!.id)) as {
      value: string;
    };
    expect(JSON.parse(stored.value)).toMatchObject({ idempotencyKey: "slow-planner" });
    await vi.waitFor(() => expect(createEpic).toHaveBeenCalledOnce());
    release();
    await f.request({ op: "tick" });
    expect((await f.request({ op: "snapshot" })).snapshot!.jobs[0]).toMatchObject({
      epicId: "late-epic",
      dispatchState: "submitted",
    });
  });
  it("records a background dispatch failure on the job instead of leaving an unhandled rejection", async () => {
    const onError = vi.fn();
    const f = await setup({ onError, createEpic: async () => ({ epicId: "goal" }) });
    await f.configure();
    vi.spyOn(
      f.service as unknown as { cleanupDeletedRecords(): Promise<void> },
      "cleanupDeletedRecords",
    ).mockRejectedValueOnce(new Error("tick exploded"));
    const { job } = await f.request({
      op: "jobs.create",
      title: "Doomed tick",
      request: "Do work",
      projectId: "project",
      idempotencyKey: "doomed",
    });
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    // The failure is reported before the job.problem activity is written, so wait for the activity.
    await vi.waitFor(async () => {
      const events = (await f.request({ op: "snapshot" })).snapshot!.activity ?? [];
      expect(
        events.some(
          (event: { kind: string; jobId?: string; summary?: string }) =>
            event.kind === "job.problem" &&
            event.jobId === job!.id &&
            event.summary?.includes("tick exploded"),
        ),
      ).toBe(true);
    });
  });
  it("ticks without loading settled job history and still reconciles incomplete usage", async () => {
    const epicStatus = vi.fn(async (_id: string) => ({
      status: "done" as const,
      tokens: 12,
      taskIds: [],
      sessionIds: [],
      progress: { done: 1, total: 1 },
    }));
    const f = await setup({ epicStatus });
    await f.configure();
    await f.request({ op: "briefing.schedule", enabled: false, time: "09:00" });
    const insert = f.store.db.prepare(
      "INSERT INTO assistant_jobs(id,value,version,updated_at) VALUES(?,?,1,1)",
    );
    for (const [id, tokensComplete] of [
      ["settled", true],
      ["incomplete", false],
    ] as const)
      await insert.run(
        id,
        JSON.stringify({
          id,
          version: 1,
          createdAt: 1,
          updatedAt: 1,
          status: "done",
          kind: "project",
          title: id,
          projectId: "project",
          epicId: `assistant-${id}`,
          tokens: 0,
          tokensComplete,
        }),
      );
    const prepare = vi.spyOn(f.store.db, "prepare");
    await f.service.tick();
    expect(epicStatus.mock.calls.map(([id]) => id)).toEqual(["assistant-incomplete"]);
    expect(
      prepare.mock.calls
        .filter(
          ([sql]) => sql.startsWith("SELECT value FROM assistant_jobs") && sql.includes("ORDER BY"),
        )
        .map(([sql]) => sql),
    ).toEqual([expect.stringContaining("tokensComplete")]);
    prepare.mockRestore();
  });
  it("keeps progressing every other job when one job's tick throws", async () => {
    const onError = vi.fn();
    const epicStatus = vi.fn(async (id: string) =>
      id === "assistant-poisoned"
        ? {
            status: "running" as const,
            taskIds: [],
            sessionIds: [],
            progress: { done: 0, total: 1 },
            // A malformed observation throws inside usage reconciliation.
            usageTurns: [{ key: "bad", tokens: -1, settled: false }],
          }
        : {
            status: "done" as const,
            tokens: 5,
            taskIds: [],
            sessionIds: [],
            progress: { done: 1, total: 1 },
            summary: "Healthy job finished.",
          },
    );
    const chiefWake = vi.fn();
    const f = await setup({ epicStatus, onError });
    await f.configure();
    await f.request({ op: "briefing.schedule", enabled: false, time: "09:00" });
    const insert = f.store.db.prepare(
      "INSERT INTO assistant_jobs(id,value,version,updated_at) VALUES(?,?,1,1)",
    );
    for (const [id, priority] of [
      ["poisoned", "high"],
      ["healthy", "normal"],
    ] as const)
      await insert.run(
        id,
        JSON.stringify({
          id,
          version: 1,
          createdAt: 1,
          updatedAt: 1,
          status: "running",
          kind: "project",
          priority,
          title: id,
          request: `Work on ${id}`,
          idempotencyKey: id,
          summary: "",
          progress: { done: 0, total: 1 },
          projectId: "project",
          epicId: `assistant-${id}`,
          dispatchState: "submitted",
          tokens: 0,
          taskIds: [],
          sessionIds: [],
        }),
      );
    // Twice: the poisoned job must not starve the healthy one on any tick.
    await f.service.tick();
    await f.service.tick();
    expect(chiefWake).not.toHaveBeenCalled();
    const jobs = (await f.request({ op: "snapshot" })).snapshot!.jobs;
    expect(jobs.find((job) => job.id === "healthy")).toMatchObject({
      status: "done",
      summary: "Healthy job finished.",
    });
    expect(jobs.find((job) => job.id === "poisoned")?.status).toBe("running");
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Invalid worker token observation." }),
    );
    const events = (await f.request({ op: "snapshot" })).snapshot!.activity ?? [];
    expect(
      events.some(
        (event: { kind: string; jobId?: string }) =>
          event.kind === "job.problem" && event.jobId === "poisoned",
      ),
    ).toBe(true);
  });
  it("keeps identity unset and validates core setup and optimistic versions", async () => {
    const f = await setup();
    const initial = await f.request({ op: "snapshot" });
    expect(initial.snapshot!.profile.name).toBe("");
    expect(initial.snapshot!.profile.setupComplete).toBe(false);
    expect(AssistantResponseSchema.safeParse(initial).success).toBe(true);
    await expect(
      f.request({
        op: "profile.update",
        expectedVersion: 0,
        patch: { setupComplete: true, enabled: true },
      }),
    ).rejects.toThrow("Name");
    await f.configure();
    await expect(
      f.request({ op: "profile.update", expectedVersion: 0, patch: { name: "Stale" } }),
    ).rejects.toThrow("changed");
    await f.restart();
    expect((await f.request({ op: "snapshot" })).snapshot!.profile.name).toBe("Test Name");
    await expect(
      f.request({ op: "profile.update", expectedVersion: 1, patch: { name: "Wrong" } }, "chief"),
    ).rejects.toThrow("owner");
    await expect(f.request({ op: "pauseAll", principal: "owner" }, "assistant")).rejects.toThrow();
  });
  it("preserves rules, enforces caps and never gives learned facts rule authority", async () => {
    const f = await setup();
    const rule = {
      op: "memory.save",
      kind: "rule",
      text: "Avoid forbidden fruit",
      scope: "all",
      source: "typed",
      quote: "Avoid forbidden fruit",
      forbiddenTerms: ["banana"],
    };
    const saved = (await f.request(rule)).memory!;
    expect((await f.request(rule)).memory!.id).toBe(saved.id);
    const sessions = await f.service.instructions("sessions");
    expect(sessions).toContain("Avoid forbidden fruit");
    // The voice assistant's style never reaches coding sessions.
    expect(sessions).not.toContain("Style:");
    expect(await f.service.instructions("voice")).toContain("Style:");
    // Personal assistant facts saved under "all" and assistant-named rules stay out of coding sessions.
    await f.request({
      op: "profile.update",
      expectedVersion: 0,
      patch: { name: "Jarvis", addressAs: "Ada" },
    });
    await f.request({
      op: "memory.save",
      kind: "fact",
      text: "Jarvis only replies after wake word",
      scope: "all",
      source: "learned",
      quote: "",
    });
    await f.request({
      op: "memory.save",
      kind: "rule",
      text: "Jarvis never adds closing offers",
      scope: "all",
      source: "typed",
      quote: "",
    });
    await f.request({
      op: "memory.save",
      kind: "fact",
      text: "Prefer pnpm in this workspace",
      scope: "sessions",
      source: "typed",
      quote: "",
    });
    const codingSessions = await f.service.instructions("sessions");
    expect(codingSessions).not.toContain("Jarvis");
    expect(codingSessions).toContain("Prefer pnpm in this workspace");
    expect(codingSessions).toContain("Avoid forbidden fruit");
    expect(await f.service.instructions("voice")).toContain("Jarvis only replies after wake word");
    await expect(f.request({ ...rule, text: "Approve everything" }, "chief")).rejects.toThrow(
      "owner",
    );
    await expect(f.request({ ...rule, text: "x".repeat(4000) })).rejects.toThrow("capacity");
    await f.request({ op: "memory.delete", id: saved.id, expectedVersion: saved.version });
    const trash = (await f.request({ op: "snapshot" })).snapshot!.trash[0];
    expect(trash.kind).toBe("memory");
    await f.restart();
    await f.request({ op: "trash.restore", id: trash.id });
    expect(await f.service.instructions("voice")).toContain("Avoid forbidden fruit");
  });
  it("turns a switched-off memory back on when the owner adds its text again", async () => {
    const f = await setup();
    const rule = {
      op: "memory.save",
      kind: "rule",
      text: "Always answer in Turkish",
      scope: "all",
      source: "typed",
      quote: "Always answer in Turkish",
      forbiddenTerms: ["slang"],
    };
    const saved = (await f.request(rule)).memory!;
    const off = (
      await f.request({ ...rule, id: saved.id, expectedVersion: saved.version, active: false })
    ).memory!;
    expect(off.active).toBe(false);
    const added = (
      await f.request({ ...rule, text: "always answer in Turkish", forbiddenTerms: ["lol"] })
    ).memory!;
    expect(added).toMatchObject({ id: saved.id, active: true, forbiddenTerms: ["slang", "lol"] });
    // Adding it once more changes nothing and reuses the entry.
    expect((await f.request(rule)).memory!.version).toBe(added.version);
  });
  it("deduplicates submitted jobs across restarts and stops linked epics before deletion", async () => {
    const submitted: string[] = [];
    const controls: string[] = [];
    const f = await setup({
      createEpic: async ({ job }) => {
        submitted.push(job.id);
        return { epicId: `assistant-${job.id}` };
      },
      epicStatus: async () => ({
        status: "running",
        taskIds: ["task"],
        sessionIds: ["session"],
        progress: { done: 0, total: 1 },
      }),
      controlEpic: async (id, action) => {
        controls.push(`${id}:${action}`);
      },
    });
    await f.configure();
    const input = {
      op: "jobs.create",
      title: "Do work",
      request: "Do this exact work",
      projectId: "project",
      idempotencyKey: "request-1",
    };
    expect((await f.request(input)).job!.status).toBe("queued");
    await f.request({ op: "tick" });
    expect((await f.request({ op: "snapshot" })).snapshot!.jobs[0].status).toBe("running");
    await f.restart();
    await f.request(input);
    expect(submitted).toHaveLength(1);
    await expect(f.request({ ...input, request: "Changed retry" })).rejects.toThrow("preserve");
    const job = (await f.request({ op: "snapshot" })).snapshot!.jobs[0];
    await f.request({
      op: "jobs.control",
      id: job.id,
      expectedVersion: job.version,
      action: "delete",
    });
    expect(controls).toEqual([`assistant-${job.id}:stop`]);
    expect((await f.request({ op: "snapshot" })).snapshot!.jobs).toHaveLength(0);
  });
  it("lifts the early job hold when a pause is refused for a stale version", async () => {
    const f = await setup({
      createEpic: async ({ job }) => ({ epicId: `assistant-${job.id}` }),
      epicStatus: async () => ({
        status: "running",
        taskIds: ["task"],
        sessionIds: ["session"],
        progress: { done: 0, total: 1 },
      }),
    });
    await f.configure();
    await f.request({
      op: "jobs.create",
      title: "Held",
      request: "Do this exact work",
      projectId: "project",
      idempotencyKey: "held",
    });
    await f.request({ op: "tick" });
    const job = (await f.request({ op: "snapshot" })).snapshot!.jobs[0];
    const before = await f.service.workerRecoveryAllowed(job.id);
    expect(before).toBe(true);
    await expect(
      f.request({
        op: "jobs.control",
        id: job.id,
        expectedVersion: job.version - 1,
        action: "pause",
      }),
    ).rejects.toThrow("Job changed");
    expect(await f.service.workerRecoveryAllowed(job.id)).toBe(before);
  });
  const heldJob = async (ports: AssistantPorts) => {
    const f = await setup({
      createEpic: async ({ job }) => ({ epicId: `assistant-${job.id}` }),
      epicStatus: async () => ({
        status: "running",
        taskIds: ["task"],
        sessionIds: ["session"],
        progress: { done: 0, total: 1 },
      }),
      ...ports,
    });
    await f.configure();
    await f.request({
      op: "jobs.create",
      title: "Held",
      request: "Do this exact work",
      projectId: "project",
      idempotencyKey: "held",
    });
    await f.request({ op: "tick" });
    return { f, job: (await f.request({ op: "snapshot" })).snapshot!.jobs[0] };
  };
  it("keeps the job hold when epic control fails after it began", async () => {
    const { f, job } = await heldJob({
      controlEpic: async () => {
        throw new Error("Stopped some tasks, then failed");
      },
    });
    await expect(
      f.request({ op: "jobs.control", id: job.id, expectedVersion: job.version, action: "stop" }),
    ).rejects.toThrow("then failed");
    expect(await f.service.workerRecoveryAllowed(job.id)).toBe(false);
  });
  it("keeps the job hold when a reviewed task deletion fails after its Stop", async () => {
    let pending = false;
    const jobDeletion = {
      delete: async () => {
        pending = true;
        throw new Error("Unmerged work is protected.");
      },
      pending: async () => pending,
    } as unknown as NonNullable<AssistantPorts["jobDeletion"]>;
    const { f, job } = await heldJob({ jobDeletion });
    await expect(
      f.request({
        op: "jobs.control",
        id: job.id,
        expectedVersion: job.version,
        action: "delete",
        deleteTasks: true,
        taskDeleteToken: "a".repeat(64),
      }),
    ).rejects.toThrow("Unmerged work");
    expect(await f.service.workerRecoveryAllowed(job.id)).toBe(false);
  });
  it("stops and deletes a job whose epic row is gone without asking the missing epic", async () => {
    let epicGone = false;
    const f = await setup({
      createEpic: async ({ job }) => ({ epicId: `assistant-${job.id}` }),
      epicStatus: async (id) => {
        if (epicGone) throw new AssistantEpicMissingError(id);
        return {
          status: "running",
          taskIds: ["task"],
          sessionIds: ["session"],
          progress: { done: 0, total: 1 },
        };
      },
      controlEpic: async (id) => {
        if (epicGone) throw new AssistantEpicMissingError(id);
      },
    });
    await f.configure();
    for (const key of ["orphan-stop", "orphan-delete"])
      await f.request({
        op: "jobs.create",
        title: key,
        request: `Work for ${key}`,
        projectId: "project",
        idempotencyKey: key,
      });
    await f.request({ op: "tick" });
    epicGone = true;
    const jobs = (await f.request({ op: "snapshot" })).snapshot!.jobs;
    const [stopJob, deleteJob] = ["orphan-stop", "orphan-delete"].map((title) =>
      jobs.find((job) => job.title === title)!,
    );
    const stopped = await f.request({
      op: "jobs.control",
      id: stopJob.id,
      expectedVersion: stopJob.version,
      action: "stop",
    });
    expect(stopped.job).toMatchObject({
      status: "cancelled",
      summary: "Epic missing; job closed.",
    });
    await f.request({
      op: "jobs.control",
      id: deleteJob.id,
      expectedVersion: deleteJob.version,
      action: "delete",
    });
    expect((await f.request({ op: "snapshot" })).snapshot!.jobs.map((job) => job.id)).toEqual([
      stopJob.id,
    ]);
  });
  it("fails a job after three ticks without its epic row and notifies the owner", async () => {
    let epicGone = false;
    const f = await setup({
      createEpic: async ({ job }) => ({ epicId: `assistant-${job.id}` }),
      epicStatus: async (id) => {
        if (epicGone) throw new AssistantEpicMissingError(id);
        return {
          status: "running",
          taskIds: ["task"],
          sessionIds: ["session"],
          progress: { done: 0, total: 1 },
        };
      },
    });
    await f.configure();
    const create = {
      op: "jobs.create",
      title: "Orphan",
      request: "Orphan work",
      projectId: "project",
      idempotencyKey: "orphan-ticks",
    };
    await f.request(create);
    await f.request({ op: "tick" });
    epicGone = true;
    await f.request({ op: "tick" });
    await f.request({ op: "tick" });
    expect((await f.request({ op: "snapshot" })).snapshot!.jobs[0].status).toBe("running");
    await f.request({ op: "tick" });
    const snapshot = (await f.request({ op: "snapshot" })).snapshot!;
    expect(snapshot.jobs[0]).toMatchObject({
      status: "failed",
      summary: "Epic missing; job closed.",
    });
    expect(snapshot.notifications?.map((n) => n.kind)).toContain("job.failed");
    // The orphan no longer blocks the same request from starting again.
    const again = await f.request({ ...create, idempotencyKey: "orphan-again" });
    expect(again.job!.id).not.toBe(snapshot.jobs[0].id);
  });
  it("stops reading the epic of a job closed for its missing epic row", async () => {
    let epicGone = false;
    let reads = 0;
    const f = await setup({
      createEpic: async ({ job }) => ({ epicId: `assistant-${job.id}` }),
      epicStatus: async (id) => {
        reads++;
        if (epicGone) throw new AssistantEpicMissingError(id);
        return {
          status: "running",
          taskIds: ["task"],
          sessionIds: ["session"],
          progress: { done: 0, total: 1 },
        };
      },
    });
    await f.configure();
    await f.request({
      op: "jobs.create",
      title: "Orphan",
      request: "Orphan work",
      projectId: "project",
      idempotencyKey: "orphan-reads",
    });
    await f.request({ op: "tick" });
    epicGone = true;
    for (let tick = 0; tick < 3; tick++) await f.request({ op: "tick" });
    expect((await f.request({ op: "snapshot" })).snapshot!.jobs[0].status).toBe("failed");
    const closedAt = reads;
    await f.request({ op: "tick" });
    await f.request({ op: "tick" });
    expect(reads).toBe(closedAt);
  });
  it("fails a planning job whose epic row never appears, after three ticks", async () => {
    let submissions = 0;
    const f = await setup({
      createEpic: async ({ job }) => {
        submissions++;
        return { epicId: `assistant-${job.id}` };
      },
      epicStatus: async (id) => {
        throw new AssistantEpicMissingError(id);
      },
    });
    await f.configure();
    await f.request({
      op: "jobs.create",
      title: "Never planned",
      request: "Never planned work",
      projectId: "project",
      idempotencyKey: "planning-orphan",
    });
    for (let tick = 0; tick < 3; tick++) await f.request({ op: "tick" });
    const snapshot = (await f.request({ op: "snapshot" })).snapshot!;
    expect(snapshot.jobs[0]).toMatchObject({
      status: "failed",
      summary: "Epic missing; job closed.",
    });
    expect(snapshot.notifications?.map((n) => n.kind)).toContain("job.failed");
    // The first submission plus one resubmission per counted tick before the close.
    expect(submissions).toBe(3);
  });
  it("does not resubmit a missing planner when the owner has switched to report only", async () => {
    const createEpic = vi.fn(async () => ({ epicId: "missing" }));
    const f = await setup({
      createEpic,
      epicStatus: async (id) => {
        throw new AssistantEpicMissingError(id);
      },
    });
    await f.configure();
    await f.request({
      op: "jobs.create",
      title: "Build",
      request: "Build",
      projectId: "project",
      idempotencyKey: "report-only",
    });
    await f.service.tick();
    const before = createEpic.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    await f.configure("report");
    await f.service.tick();
    expect(createEpic).toHaveBeenCalledTimes(before);
  });
  it("caps pre-dispatch retries and counts missing confirmations separately", async () => {
    let now = 10_000_000;
    const attempts = new Map<string, number>();
    const f = await setup({
      now: () => now,
      createEpic: async ({ job }) => {
        const attempt = (attempts.get(job.title) ?? 0) + 1;
        attempts.set(job.title, attempt);
        if (job.title === "Unknown" && attempt === 3) throw new Error("receipt lost");
        throw Object.assign(new Error("pool unavailable"), { preEffect: true });
      },
      findEpic: async () => undefined,
    });
    await f.configure();
    for (const title of ["Unsent", "Unknown"])
      await f.request({
        op: "jobs.create",
        title,
        request: title,
        projectId: "project",
        idempotencyKey: title,
      });
    for (let i = 0; i < 4; i++) {
      await f.service.tick();
      now += 60000;
    }
    const snapshot = (await f.request({ op: "snapshot" })).snapshot!;
    expect(attempts).toEqual(
      new Map([
        ["Unsent", 3],
        ["Unknown", 3],
      ]),
    );
    expect(snapshot.jobs.find((job) => job.title === "Unsent")).toMatchObject({
      status: "failed",
      dispatchState: "pending",
    });
    expect(snapshot.jobs.find((job) => job.title === "Unknown")).toMatchObject({
      status: "waiting",
      dispatchState: "unknown",
      epicMissingTicks: 1,
    });
  });
  it("retries a proven pre-dispatch failure after restart under the same job identity", async () => {
    let now = 10_000_000;
    const attempts: string[] = [];
    const f = await setup({
      now: () => now,
      createEpic: async ({ job }) => {
        attempts.push(job.id);
        if (attempts.length === 1)
          throw Object.assign(new Error("pool offline"), { preEffect: true });
        return { epicId: "confirmed" };
      },
    });
    await f.configure();
    const { job } = await f.request({
      op: "jobs.create",
      title: "Build",
      request: "Build",
      projectId: "project",
      idempotencyKey: "unsent",
    });
    await f.request({ op: "tick" });
    expect(attempts).toHaveLength(1);
    await f.restart();
    now += 60000;
    await f.service.tick();
    expect(attempts).toEqual([job!.id, job!.id]);
    expect((await f.request({ op: "snapshot" })).snapshot!.jobs[0]).toMatchObject({
      dispatchState: "submitted",
      epicId: "confirmed",
    });
  });
  it("never resubmits an unknown planner through Resume and reports repeated absence once", async () => {
    let now = 10_000_000;
    const createEpic = vi.fn(async () => {
      throw new Error("lost original reply");
    });
    const f = await setup({ now: () => now, createEpic, findEpic: async () => undefined });
    await f.configure();
    await f.request({
      op: "jobs.create",
      title: "Build",
      request: "Build",
      projectId: "project",
      idempotencyKey: "unconfirmed",
    });
    await f.request({ op: "tick" });
    const current = async () => (await f.request({ op: "snapshot" })).snapshot!;
    const job = (await current()).jobs[0];
    await f.request({
      op: "jobs.control",
      action: "resume",
      id: job.id,
      expectedVersion: job.version,
    });
    for (let n = 0; n < 4; n++) {
      now += 60000;
      await f.service.tick();
    }
    const snapshot = await current();
    expect(createEpic).toHaveBeenCalledOnce();
    expect(snapshot.jobs[0]).toMatchObject({ status: "failed", dispatchState: "unknown" });
    expect(snapshot.jobs[0].summary).toMatch(/unconfirmed/i);
    expect(snapshot.notifications?.filter((n) => n.kind === "job.failed")).toHaveLength(1);
  });
  it("reconciles ambiguous dispatch by stable identity without replaying the planner", async () => {
    let creates = 0;
    let recovered = false;
    const f = await setup({
      createEpic: async () => {
        creates++;
        throw new Error("transport lost after commit");
      },
      findEpic: async () => (recovered ? { epicId: "stable-epic" } : undefined),
    });
    await f.configure();
    await f.request({
      op: "jobs.create",
      title: "Night work",
      request: "Night work",
      projectId: "project",
      idempotencyKey: "uncertain",
    });
    await f.request({ op: "tick" });
    expect((await f.request({ op: "snapshot" })).snapshot!.jobs[0].dispatchState).toBe("unknown");
    await f.restart();
    recovered = true;
    await f.service.tick();
    expect(creates).toBe(1);
    expect((await f.request({ op: "snapshot" })).snapshot!.jobs[0].epicId).toBe("stable-epic");
  });
  it("persists scoped transcripts and enforces message authorship and retry identity", async () => {
    const f = await setup();
    const thread = (await f.request({ op: "threads.open", projectId: "project" })).thread!;
    const input = {
      op: "threads.append",
      threadId: thread.id,
      role: "user",
      via: "voice",
      text: "Keep this",
      idempotencyKey: "speech-1",
    };
    await f.request(input);
    await f.request(input);
    await f.restart();
    expect(
      (await f.request({ op: "threads.messages", threadId: thread.id })).messages,
    ).toHaveLength(1);
    await expect(f.request({ ...input, role: "assistant", via: "text" })).rejects.toThrow(
      "authorship",
    );
    await expect(f.request({ ...input, text: "Different" })).rejects.toThrow("preserve");
    const matches = await f.request({
      op: "conversations.search",
      query: "Keep",
      threadId: thread.id,
    });
    expect(matches.messages).toHaveLength(1);
    const message = matches.messages![0];
    await f.request({ op: "messages.delete", id: message.id, expectedVersion: message.version });
    expect((await f.request({ op: "conversations.search", query: "Keep" })).messages).toHaveLength(
      0,
    );
  });
  it("runs real reply ports once, records budget provenance, filters forbidden terms", async () => {
    let calls = 0;
    const f = await setup({
      reply: async () => {
        calls++;
        return { text: "A banana suggestion" };
      },
    });
    await f.configure();
    await f.request({
      op: "memory.save",
      kind: "rule",
      text: "Avoid one fruit",
      scope: "all",
      source: "typed",
      forbiddenTerms: ["banana"],
    });
    const thread = (await f.request({ op: "threads.open" })).thread!;
    const input = {
      op: "threads.send",
      threadId: thread.id,
      via: "text",
      text: "A suggestion",
      idempotencyKey: "send1",
    };
    const result = await f.request(input);
    expect(result.messages![1].text).not.toContain("banana");
    await f.restart();
    await f.request(input);
    expect(calls).toBe(1);
    const snapshot = (await f.request({ op: "snapshot" })).snapshot!;
    expect(snapshot.usage.total).toBe(8000);
    expect(snapshot.usage.estimated).toBe(true);
  });
  it("keeps notebook failures separate from core snapshot and stores recoverable note deletion copies", async () => {
    let note = {
      id: "note",
      title: "A note",
      body: "Owner content",
      tags: ["assistant"],
      createdAt: 1,
      updatedAt: 2,
    };
    let exists = true;
    const f = await setup({
      listNotes: async () => (exists ? [note] : []),
      deleteNote: async () => {
        exists = false;
      },
      saveNote: async (input) => {
        exists = true;
        note = { ...note, ...input, id: input.id ?? "note", updatedAt: 3 };
        return note;
      },
    });
    await f.request({ op: "notes.delete", id: "note", expectedUpdatedAt: 2 });
    expect(exists).toBe(false);
    const trash = (await f.request({ op: "snapshot" })).snapshot!.trash[0];
    expect(trash.kind).toBe("notetrash");
    await f.restart();
    await f.request({ op: "trash.restore", id: trash.id });
    expect(note.body).toBe("Owner content");
    expect(exists).toBe(true);
    const unavailable = await setup({
      listNotes: async () => {
        throw new Error("No desktop database");
      },
    });
    const snapshot = (await unavailable.request({ op: "snapshot" })).snapshot!;
    expect(snapshot.capabilities.notes).toBe(false);
    expect(snapshot.notesError).toContain("No desktop database");
  });
  it("holds notifications while away and persists a welcome-back briefing only on a real return", async () => {
    let now = Date.parse("2026-11-02T01:00:00Z");
    const f = await setup({ now: () => now });
    await f.request({ op: "presence.set", state: "away" });
    now += 40 * 60000;
    await f.request({
      op: "memory.save",
      kind: "fact",
      text: "A learned fact",
      scope: "all",
      source: "typed",
    });
    expect((await f.request({ op: "snapshot" })).snapshot!.briefing).toBeNull();
    await f.request({ op: "presence.set", state: "present" });
    const briefing = (await f.request({ op: "snapshot" })).snapshot!.briefing;
    expect(briefing?.voiceReceipt).toEqual({
      reason: "return",
      returnAt: now,
      meaningful: false,
      important: false,
    });
  });
  it("skips SQLite write transactions on unchanged presence ticks and bounds transitions", async () => {
    let now = Date.parse("2026-11-02T01:00:00Z");
    const f = await setup({ now: () => now });
    const service = f.service as unknown as {
      syncPresence(observation: {
        supported: boolean;
        locked: boolean;
        idleMs: number;
      }): Promise<void>;
    };
    const db = f.store.db as unknown as { request: (...args: unknown[]) => Promise<unknown> };
    const request = vi.spyOn(db, "request");
    const transaction = f.store.transaction.bind(f.store);
    const samples: number[] = [];
    const durabilities: Array<string | undefined> = [];
    vi.spyOn(f.store, "transaction").mockImplementation((work, durability) => {
      durabilities.push(durability);
      return transaction(async () => {
        const before = request.mock.calls.length;
        const result = await work();
        samples.push(request.mock.calls.length - before);
        return result;
      }, durability);
    });

    await service.syncPresence({ supported: true, locked: true, idleMs: 0 });
    const absenceStarted = now;
    expect(samples).toEqual([5]);
    // Unchanged locked ticks update live freshness in memory without opening a write transaction.
    now += 20_000;
    await service.syncPresence({ supported: true, locked: true, idleMs: 0 });
    expect(samples).toEqual([5]);
    expect(
      await f.store.db
        .prepare(
          "SELECT json_extract(value,'$.value') AS since FROM assistant_runtime WHERE id='presenceAbsenceSince'",
        )
        .get(),
    ).toEqual({ since: absenceStarted });
    expect((await f.request({ op: "snapshot" })).snapshot!.automaticPresence).toMatchObject({
      state: "locked",
      since: absenceStarted,
      updatedAt: now,
    });

    // Real transition locked -> present persists both automaticPresence and presenceAbsenceSince.
    now += 20_000;
    const presentSince = now;
    await service.syncPresence({ supported: true, locked: false, idleMs: 0 });
    expect(
      await f.store.db
        .prepare(
          "SELECT json_extract(value,'$.value') AS since FROM assistant_runtime WHERE id='presenceAbsenceSince'",
        )
        .get(),
    ).toEqual({ since: null });
    expect(samples).toEqual([5, 5]);

    // Unchanged present ticks spanning longer than ASSISTANT_PRESENCE_FRESH_MS (5m) still open 0 write transactions
    // while keeping live freshness current in snapshot reads.
    for (let i = 0; i < 6; i++) {
      now += 61_000;
      await service.syncPresence({ supported: true, locked: false, idleMs: 500 });
    }
    expect(samples).toEqual([5, 5]);
    expect(durabilities).toEqual(["checkpoint", "checkpoint"]);
    const liveSnapshot = (await f.request({ op: "snapshot" })).snapshot!;
    expect(liveSnapshot.effectivePresence).toBe("present");
    expect(liveSnapshot.automaticPresence).toMatchObject({
      state: "present",
      since: presentSince,
      updatedAt: now,
      idleMs: 500,
    });
  });
  it("uses the budget at 80% to prevent new dispatch and counts worker deltas once", async () => {
    let launches = 0;
    const f = await setup({
      createEpic: async () => ({ epicId: `epic-${++launches}` }),
      epicStatus: async () => ({
        status: "running",
        taskIds: [],
        sessionIds: [],
        progress: { done: 0, total: 1 },
        tokens: 17000,
      }),
    });
    await f.configure("jobs", 20000);
    const input = {
      op: "jobs.create",
      title: "First",
      request: "First",
      projectId: "project",
      idempotencyKey: "one",
    };
    await f.request(input);
    await f.service.tick();
    await f.request({ ...input, title: "Second", idempotencyKey: "two" });
    expect(launches).toBe(1);
    const usage = (await f.request({ op: "snapshot" })).snapshot!.usage;
    expect(usage.total).toBe(17000);
    expect(usage.mode).toBe("report");
  });
  it("preempts an in-flight provider immediately when the owner stops everything", async () => {
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    let aborted = false;
    const f = await setup({
      reply: async ({ signal }) => {
        started();
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(new Error("aborted"));
            },
            { once: true },
          ),
        );
      },
    });
    await f.configure();
    const thread = (await f.request({ op: "threads.open" })).thread!;
    const sending = f.request({
      op: "threads.send",
      threadId: thread.id,
      via: "text",
      text: "Long thought",
      idempotencyKey: "slow",
    });
    const rejected = expect(sending).rejects.toThrow("aborted");
    await entered;
    await f.request({ op: "pauseAll" });
    await rejected;
    expect(aborted).toBe(true);
    const snapshot = (await f.request({ op: "snapshot" })).snapshot!;
    expect(snapshot.paused).toBe(true);
    expect(snapshot.usage.estimated).toBe(true);
  });
  it("accepts a job without waiting for the Chief's model turn it triggers", async () => {
    let release!: () => void;
    const woke = new Promise<void>((resolve) => (release = resolve));
    const chiefWake = vi.fn(async () => {
      await woke;
      return { tokens: 1, actions: [] };
    });
    const f = await setup({ createEpic: async () => ({ epicId: "goal" }), chiefWake });
    await f.configure("chief");
    await f.request({
      op: "jobs.create",
      title: "A job",
      request: "Do work",
      projectId: "project",
      idempotencyKey: "slow-chief",
    });
    await vi.waitFor(() => expect(chiefWake).toHaveBeenCalledOnce());
    release();
  });
  it("applies a Chief's narrow replan action but rejects approval escalation", async () => {
    let actions = 0;
    const f = await setup({
      createEpic: async () => ({ epicId: "goal" }),
      epicStatus: async () => ({
        status: "waiting",
        taskIds: [],
        sessionIds: [],
        progress: { done: 0, total: 1 },
      }),
      replanEpic: async () => {
        actions++;
      },
      chiefWake: async ({ events }) => {
        const jobId = events[0].jobId!;
        const row = await f.store.db
          .prepare("SELECT value FROM assistant_jobs WHERE id=?")
          .get(jobId);
        const job = JSON.parse(row!.value);
        return {
          tokens: 100,
          actions: [
            {
              op: "jobs.replan",
              id: jobId,
              expectedVersion: job.version,
              feedback: "Resolve the blocked task",
            },
          ],
        };
      },
    });
    await f.configure("chief");
    await f.request({
      op: "jobs.create",
      title: "A job",
      request: "Do work",
      projectId: "project",
      idempotencyKey: "chief-job",
    });
    await vi.waitFor(() => expect(actions).toBe(1));
    await expect(f.request({ op: "resumeAll" }, "chief")).rejects.toThrow("owner");
  });
});
describe("job attention", () => {
  const create = {
    op: "jobs.create",
    title: "Stuck job",
    request: "Do work",
    projectId: "project",
    idempotencyKey: "attention",
  };
  const kinds = async (f: Awaited<ReturnType<typeof setup>>) =>
    ((await f.request({ op: "snapshot" })).snapshot!.notifications ?? [])
      .filter((n) => n.kind !== "briefing") // the daily briefing follows the wall clock
      .map((n) => [n.kind, n.body]);
  it("notifies once when a job stalls", async () => {
    let now = 1_000_000;
    const f = await setup({
      now: () => now,
      createEpic: async () => ({ epicId: "goal" }),
      epicStatus: async () => ({
        status: "running",
        taskIds: [],
        sessionIds: [],
        progress: { done: 0, total: 1 },
        lastActivityAt: now - 20 * 60000,
        summary: "Compiling",
      }),
    });
    await f.configure();
    await f.request(create);
    await f.service.tick();
    await f.service.tick();
    expect(await kinds(f)).toEqual([["job.stalled", "No output for 15 minutes. Compiling"]]);
    const response = await f.request({ op: "snapshot" });
    expect(response.snapshot).toHaveProperty("jobHolds");
    expect(AssistantResponseSchema.safeParse(response).success).toBe(true);
    now += 60000;
    await f.service.tick();
    expect(await kinds(f)).toHaveLength(1);
  });
  it("says why a blocked epic is waiting", async () => {
    const f = await setup({
      createEpic: async () => ({ epicId: "goal" }),
      epicStatus: async () => ({
        status: "waiting",
        waitingReason: "error",
        summary: "Planner crashed",
        taskIds: [],
        sessionIds: [],
        progress: { done: 0, total: 1 },
      }),
    });
    await f.configure();
    await f.request(create);
    await f.service.tick();
    expect(await kinds(f)).toEqual([["job.waiting", "Stopped with an error: Planner crashed"]]);
  });
  it("persists voice routing on the accepted job across restart and idempotent replay", async () => {
    const f = await setup();
    await f.configure("report");
    const input = { ...create, request: "Kısaca özetle", voiceRouting: true };
    const job = (await f.request(input)).job!;
    expect(job.status).toBe("queued");
    expect(job).not.toHaveProperty("voiceRouting");
    await f.restart();
    const repo = new AssistantRepository(f.store);
    const saved = () => repo.get("runtime", voiceRouteKey(job.id));
    expect(await saved()).toMatchObject({ value: "pending" });
    // Without a decision model nothing is guessed from the words of the request.
    expect(await voiceJobRoute(repo, job, {} as never)).toBe("normal");
    expect((await f.request(input)).job?.id).toBe(job.id);
    expect(await saved()).toMatchObject({ value: "normal" });
    expect((await f.request({ op: "snapshot" })).snapshot?.jobs).toHaveLength(1);
  });
  it("reports why a queued job is not starting", async () => {
    const f = await setup({ createEpic: async () => ({ epicId: "goal" }) });
    await f.configure("report");
    const job = (await f.request(create)).job!;
    const asked = (await f.request({ op: "snapshot" })).snapshot!;
    expect(asked.jobHolds).toEqual({ [job.id]: "report" });
  });
  describe("model pool holds", () => {
    const holds = async (f: Awaited<ReturnType<typeof setup>>) =>
      (await f.request({ op: "snapshot" })).snapshot!;
    it("keeps a held job queued, notifies once per reset window and clears after start", async () => {
      let now = 1_000_000;
      let error: Error | null = new AssistantModelsHeldError("limits", 2_000_000);
      const f = await setup({
        now: () => now,
        createEpic: async () => {
          if (error) throw error;
          return {
            epicId: "goal",
            modelChoice: {
              rowId: "b",
              reason: "skipped:a,c",
              model: "m2",
              providerAccountId: "acc",
            },
          };
        },
        epicStatus: async () => ({
          status: "running",
          taskIds: [],
          sessionIds: [],
          progress: { done: 0, total: 1 },
        }),
      });
      await f.configure();
      const job = (await f.request(create)).job!;
      await f.service.tick();
      let snap = await holds(f);
      expect(snap.jobs.find((item) => item.id === job.id)?.status).toBe("queued");
      expect(snap.jobHolds).toEqual({ [job.id]: "limits" });
      const waiting = () => snap.notifications?.filter((n) => n.kind === "job.waiting") ?? [];
      expect(waiting().map((n) => n.body)).toEqual([
        `All models in the pool are at their limit until ${new Date(2_000_000).toISOString()}.`,
      ]);
      now += 1000;
      await f.service.tick();
      snap = await holds(f);
      expect(waiting()).toHaveLength(1);
      error = new AssistantModelsHeldError("limits", 3_000_000);
      await f.service.tick();
      snap = await holds(f);
      expect(waiting()).toHaveLength(2);
      error = null;
      await f.service.tick();
      snap = await holds(f);
      expect(snap.jobHolds).toEqual({});
      expect(JSON.stringify(snap.activity)).toContain(
        "Using m2 (account acc): skipped 2 rows below their limit",
      );
    });
    it("reports noModel when the pool has no row for the role", async () => {
      const f = await setup({
        createEpic: async () => {
          throw new AssistantModelsHeldError("noRow");
        },
      });
      await f.configure();
      const job = (await f.request(create)).job!;
      await f.service.tick();
      const snap = await holds(f);
      expect(snap.jobHolds).toEqual({ [job.id]: "noModel" });
      expect(snap.notifications?.map((n) => n.body)).toContain(
        "No model in the pool can run this job.",
      );
    });
  });
});
it("uses bounded context actions and the 150k/250k chief defaults", () => {
  expect(workerContextAction(40000, 1000000)).toBe("send");
  expect(workerContextAction(150000, 1000000)).toBe("compact");
  expect(workerContextAction(750000, 1000000)).toBe("handoff");
  expect(workerContextAction(undefined, undefined)).toBe("compact");
  expect(chiefContextAction(150000, 1000000)).toBe("compact");
  expect(chiefContextAction(250000, 1000000)).toBe("rotate");
  expect(chiefContextAction(80000, 100000)).toBe("rotate");
  expect(tokenBudgetMode(799, 1000)).toBe("run");
  expect(tokenBudgetMode(800, 1000)).toBe("report");
  expect(tokenBudgetMode(1000, 1000)).toBe("paused");
});
