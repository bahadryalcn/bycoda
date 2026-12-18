import { afterEach, expect, it, vi } from "vitest";
import { buildTaskStop } from "../../../src/shared/model/host-contracts/task-stop";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HostStore } from "../../store";
import { HostTasks } from "../../tasks/tasks";
import { HostEpics } from "../../epics/epics";
import { HostAssistant, type AssistantPorts } from "../service";
import type { AssistantRepository } from "../repository";
import { ASSISTANT_PRESENCE_FRESH_MS } from "../../../src/shared/model/host-contracts/assistant";
import { assistantExecutionPorts } from "./assistant-runtime";
import { createAssistantChiefContext } from "../chief/assistant-chief-context";
import type { HostEngine } from "../../engine";
import type { HostEpic } from "../../../src/features/tasks/model/hostEpics";
import type { HostTask } from "../../../src/features/tasks/model/hostTasks";
import type { HostSession } from "../../../src/features/connections/model/protocol";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const execution = {
  harness: "codex" as const,
  model: "fixture-model",
  modelSettings: {},
  runtimeMode: "supervised" as const,
  maxRunMinutes: 60,
};
async function fixture(extra: AssistantPorts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "assistant-integration-")),
    path = join(dir, "host.db");
  const clock = { now: Date.now() };
  const engine = {
    command: vi.fn(async () => {
      throw new Error("No external engine effects in this fixture");
    }),
    updateSession: vi.fn(async () => {
      throw new Error("No external engine effects in this fixture");
    }),
  } as unknown as HostEngine;
  let store: HostStore, tasks: HostTasks, epics: HostEpics, service: HostAssistant;
  async function open() {
    store = new HostStore(path);
    await store.ready;
    tasks = new HostTasks(store, engine, () => clock.now);
    // The fixture supplies child states and sessions. Let the scheduler reconcile them without launching workers.
    tasks.assistantTaskAdmission = async () => false;
    epics = new HostEpics(store, engine, tasks, () => clock.now);
    await epics.ready;
    service = new HostAssistant(store, {
      ...assistantExecutionPorts(store, epics, tasks),
      chiefWake: async () => ({ actions: [], tokens: 10 }),
      now: () => clock.now,
      onError: () => {},
      ...extra,
    });
    await service.ready;
  }
  await open();
  const project = await store!.addProject(dir, "Fixture");
  const request = (input: unknown) => service.request(input, "owner");
  const snapshot = async () => (await request({ op: "snapshot" })).snapshot!;
  const configure = async (
    autonomy: "report" | "jobs" | "chief" = "jobs",
    patch: Record<string, unknown> = {},
  ) =>
    request({
      op: "profile.update",
      expectedVersion: (await snapshot()).profile.version,
      patch: {
        name: "Fixture",
        setupComplete: true,
        enabled: true,
        dailyTokenBudget: 100000,
        autonomy,
        execution,
        planApproval: "always",
        ...patch,
      },
    });
  let seeded = 0;
  async function seed(status: HostEpic["status"] = "running") {
    await configure("report");
    const job = (
      await request({
        op: "jobs.create",
        title: "Fixture job",
        // Distinct text: an active job with the same request and project is reused.
        request: `Read fixture state ${++seeded}`,
        projectId: project.id,
        idempotencyKey: `job-${Math.random()}`,
      })
    ).job!;
    const task = {
      ...execution,
      id: `task-${job.id}`,
      epicId: `assistant-${job.id}`,
      projectId: project.id,
      title: "Fixture child",
      prompt: "Fixture",
      status: "queued",
      review: false,
      repairAttempts: 0,
      createdAt: clock.now,
      updatedAt: clock.now,
    } as HostTask;
    const epic = {
      ...execution,
      id: `assistant-${job.id}`,
      title: job.title,
      prompt: job.request,
      projectIds: [project.id],
      leadProjectId: project.id,
      verifyDefaults: { review: true },
      approvePlan: true,
      autoMerge: false,
      isolate: false,
      finalReview: false,
      taskIds: status === "awaiting-approval" ? [] : [task.id],
      status,
      createdAt: clock.now,
      updatedAt: clock.now,
    } as HostEpic;
    await saveEpic(epic);
    await saveTask(task);
    return { job, epic, task };
  }
  async function saveEpic(epic: HostEpic) {
    await store.db
      .prepare("INSERT OR REPLACE INTO goals(id,value) VALUES (?,?)")
      .run(epic.id, JSON.stringify(epic));
  }
  async function saveTask(task: HostTask) {
    await store.db
      .prepare("INSERT OR REPLACE INTO tasks(id,value) VALUES (?,?)")
      .run(task.id, JSON.stringify(task));
  }
  async function saveSession(
    id: string,
    tokens: number | null = 100,
    status: HostSession["status"] = "idle",
    operationId?: string,
  ) {
    const prior = await store.find(id);
    return store.save(
      {
        ...prior,
        projectId: project.id,
        revision: (prior?.revision ?? 0) + 1,
        status,
        updatedAt: clock.now,
        session: {
          ...execution,
          id,
          cwd: dir,
          title: id,
          blocks: [
            {
              id: `block-${id}`,
              role: "user",
              text: "Fixture",
              startedAt: clock.now,
              durationMs: status === "idle" ? 1 : undefined,
              ...(tokens === null ? {} : { turnMetrics: { inputTokens: tokens, outputTokens: 0 } }),
              ...(operationId
                ? {
                    author: {
                      kind: "assistant" as const,
                      name: "Fixture",
                      reason: "nudge" as const,
                      jobId: "fixture",
                      operationId,
                    },
                  }
                : {}),
            },
          ],
        },
      } as HostSession,
      {},
    );
  }
  async function close() {
    await service.close();
    await tasks.close();
    await store.close();
  }
  cleanups.push(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    clock,
    project,
    engine,
    get store() {
      return store;
    },
    get tasks() {
      return tasks;
    },
    get epics() {
      return epics;
    },
    get service() {
      return service;
    },
    request,
    snapshot,
    configure,
    seed,
    saveEpic,
    saveTask,
    saveSession,
    restart: async () => {
      await close();
      await open();
    },
    job: async (id: string) => (await snapshot()).jobs.find((job) => job.id === id)!,
  };
}

it("persists late worker/reviewer identity without progress changes and reconciles actual per-turn metrics once", async () => {
  const f = await fixture();
  const { job, epic, task } = await f.seed();
  await f.configure();
  await f.service.tick();
  expect((await f.job(job.id)).progress).toEqual({ done: 0, total: 1 });
  await f.saveSession("worker", 200);
  task.sessionId = "worker";
  await f.saveTask(task);
  await f.service.tick();
  expect((await f.job(job.id)).sessionIds).toContain("worker");
  expect((await f.store.session("worker")).managedBy).toEqual(
    expect.objectContaining({ assistant: true, jobId: job.id }),
  );
  await f.saveSession("reviewer", 50);
  task.reviewer = { sessionId: "reviewer" } as HostTask["reviewer"];
  await f.saveTask(task);
  await f.service.tick();
  expect((await f.job(job.id)).sessionIds).toEqual(expect.arrayContaining(["worker", "reviewer"]));
  await f.saveSession("planner", 75);
  epic.plannerSessionId = "planner";
  await f.saveEpic(epic);
  await f.service.tick();
  expect((await f.snapshot()).usage.observedWorkerTokens).toBe(325);
  await f.service.tick();
  expect((await f.snapshot()).usage.workerTokens).toBe(325);
  await f.saveSession("reviewer", null);
  await f.service.tick();
  expect((await f.job(job.id)).tokensComplete).toBe(false);
  expect((await f.snapshot()).usage.workerUsageIncomplete).toBe(true);
});

it("separates reporting, Epic/Task execution and Chief interventions without widening session ownership", async () => {
  const wake = vi.fn(async () => ({ actions: [], tokens: 0 })),
    replan = vi.fn(async () => {}),
    manage = vi.fn(async () => {});
  const f = await fixture({ chiefWake: wake, replanEpic: replan, manageSession: manage });
  const { job } = await f.seed("awaiting-approval");
  await f.service.tick();
  expect((await f.job(job.id)).epicId).toBeUndefined();
  expect(wake).not.toHaveBeenCalled();
  await f.configure("jobs");
  await f.service.tick();
  let current = await f.job(job.id);
  expect(current.epicId).toBe(`assistant-${job.id}`);
  expect(current.status).toBe("waiting");
  expect(wake).not.toHaveBeenCalled();
  expect(await f.service.supervisionAllowed()).toBe(false);
  const nudge = {
    op: "sessions.nudge",
    jobId: job.id,
    sessionId: "worker",
    requestId: "autonomy-nudge",
    text: "Continue",
    reason: "nudge",
  };
  await expect(f.service.request(nudge, "chief")).rejects.toThrow("supervisor grant");
  await expect(
    f.service.request(
      { op: "jobs.replan", id: job.id, expectedVersion: current.version, feedback: "Recover" },
      "chief",
    ),
  ).rejects.toThrow("Chief autonomy");
  expect(manage).not.toHaveBeenCalled();
  expect(replan).not.toHaveBeenCalled();
  await f.configure("chief");
  await f.service.tick();
  expect(wake).toHaveBeenCalledOnce();
  expect(await f.service.supervisionAllowed()).toBe(true);
  await f.service.request(nudge, "chief");
  expect(manage).toHaveBeenCalledOnce();
  await f.configure("jobs");
  f.clock.now += 3600000;
  await f.service.tick();
  expect(wake).toHaveBeenCalledOnce();
  await expect(
    f.service.request({ ...nudge, requestId: "after-downgrade" }, "chief"),
  ).rejects.toThrow("supervisor grant");
  for (const autonomy of ["report", "jobs", "chief"] as const) {
    await f.configure(autonomy);
    current = await f.job(job.id);
    await f.request({
      op: "jobs.replan",
      id: job.id,
      expectedVersion: current.version,
      feedback: "Explicit owner request",
    });
  }
  expect(replan).toHaveBeenCalledTimes(3);
});

it("settles a correlated send reservation against observed usage without summing both", async () => {
  const f = await fixture();
  const { job, task } = await f.seed();
  await f.configure("chief");
  await f.service.tick();
  await f.service.reserveSessionTokens({
    requestId: "operation:send",
    jobId: job.id,
    phase: "send",
    estimatedTokens: 500,
  });
  await f.saveSession("worker", 200, "idle", "operation");
  task.sessionId = "worker";
  await f.saveTask(task);
  await f.service.tick();
  const usage = (await f.snapshot()).usage;
  expect(usage.observedWorkerTokens).toBe(200);
  expect(usage.reservedWorkerTokens).toBe(0);
  expect(usage.workerTokens).toBe(200);
});

it("retains pending event delivery across restart and bounds periodic active-job review", async () => {
  const wake = vi.fn(async () => ({ actions: [], tokens: 10 }));
  wake.mockRejectedValueOnce(new Error("Fixture preflight unavailable"));
  const f = await fixture({ chiefWake: wake });
  await f.seed("awaiting-approval");
  await f.configure("chief");
  await f.service.tick();
  expect(wake).toHaveBeenCalledOnce();
  await f.restart();
  f.clock.now += 61000;
  await f.service.tick();
  expect(wake).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 4; i++) await f.service.tick();
  expect(wake).toHaveBeenCalledTimes(2);
  f.clock.now += 1800000;
  await f.service.tick();
  expect(wake).toHaveBeenCalledTimes(3);
  const activity = (await f.snapshot()).activity;
  expect(activity.some((event) => event.kind === "chief.woke")).toBe(true);
});

it("keeps a blocked epic recoverable and follows running children while its job is manually paused", async () => {
  const awake = vi.fn(async (requested: boolean) => ({
    supported: true,
    requested,
    active: requested,
  }));
  const f = await fixture({ keepAwake: awake });
  // Keep the default 09:00 briefing lookahead from independently requesting wakefulness.
  const noon = new Date(f.clock.now);
  noon.setHours(12, 0, 0, 0);
  f.clock.now = noon.getTime();
  const { job, task } = await f.seed();
  task.status = "blocked";
  await f.saveTask(task);
  await f.configure("jobs", { keepAwakeWhileWorking: true, keepAwakeWhileAway: false });
  await f.epics.tick();
  await f.service.tick();
  expect((await f.job(job.id)).status).toBe("waiting");
  task.status = "queued";
  await f.saveSession("worker", 100, "running");
  task.sessionId = "worker";
  await f.saveTask(task);
  await f.epics.tick();
  await f.service.tick();
  let current = await f.job(job.id);
  expect(current.status).toBe("running");
  await f.request({
    op: "jobs.control",
    id: job.id,
    expectedVersion: current.version,
    action: "pause",
  });
  await f.service.tick();
  expect((await f.job(job.id)).status).toBe("paused");
  expect(awake).toHaveBeenLastCalledWith(true);
  await f.saveSession("worker", 100, "idle");
  await f.service.tick();
  expect(awake).toHaveBeenLastCalledWith(false);
});

it("keeps an idle away computer awake by default and honors the separate opt out", async () => {
  const awake = vi.fn(async (requested: boolean) => ({
    supported: true,
    requested,
    active: requested,
  }));
  const f = await fixture({ keepAwake: awake });
  await f.configure("report");
  await f.request({ op: "presence.set", state: "away" });
  await f.service.tick();
  expect(awake).toHaveBeenLastCalledWith(true);
  await f.configure("report", { keepAwakeWhileAway: false });
  expect(awake).toHaveBeenLastCalledWith(false);
});

it("recovers the same completed Chief receipt after a core restart without another provider call", async () => {
  let context: ReturnType<typeof createAssistantChiefContext>;
  const text = vi.fn(async () => ({ text: '{"actions":[]}' }));
  const f = await fixture({ chiefWake: (input) => context.wake(input) });
  context = createAssistantChiefContext(f.store, text);
  await f.seed("awaiting-approval");
  await f.configure("chief");
  await f.service.tick();
  expect(text).toHaveBeenCalledOnce();
  const row = await f.store.db
    .prepare("SELECT value FROM assistant_runtime WHERE id='chiefIntent'")
    .get();
  const persisted = JSON.parse(row!.value),
    intent = { ...persisted.value, status: "running" };
  await f.store.db
    .prepare(
      "INSERT OR REPLACE INTO assistant_runtime(id,value,version,updated_at) VALUES(?,?,?,?)",
    )
    .run(
      "chiefPendingIntent",
      JSON.stringify({ ...persisted, id: "chiefPendingIntent", value: intent }),
      1,
      f.clock.now,
    );
  await f.restart();
  context = createAssistantChiefContext(f.store, text);
  await f.service.tick();
  expect(text).toHaveBeenCalledOnce();
  expect(
    JSON.parse(
      (await f.store.db
        .prepare("SELECT value FROM assistant_runtime WHERE id='chiefIntent'")
        .get())!.value,
    ).value.operationId,
  ).toBe(intent.operationId);
});

it("keeps owner requests moving while a Chief model turn runs and never starts a second wake", async () => {
  let finish!: () => void;
  const held = new Promise<void>((resolve) => (finish = resolve));
  const wake = vi.fn(async () => {
    await held;
    return { actions: [], tokens: 10 };
  });
  const f = await fixture({ chiefWake: wake });
  await f.seed("awaiting-approval");
  await f.configure("chief");
  const tick = f.service.tick();
  await vi.waitFor(() => expect(wake).toHaveBeenCalledOnce());
  // Before, every assistant.request (voice start included) waited for the
  // provider call and the desktop reported RPC_TIMEOUT after 30 s.
  const owner = Promise.all([
    f.request({ op: "threads.open" }),
    f.request({ op: "presence.set", state: "present" }),
    f.service.tick(),
  ]);
  const raced = await Promise.race([
    owner.then(() => "answered"),
    new Promise((resolve) => setTimeout(() => resolve("queued"), 2000)),
  ]);
  expect(raced).toBe("answered");
  expect(wake).toHaveBeenCalledOnce();
  finish();
  await tick;
  expect((await f.snapshot()).chiefReview?.blocked ?? false).toBe(false);
  await f.restart();
});

it("parks uncertain reasoning across restart until a narrow owner retry creates a new review", async () => {
  const wake = vi.fn(async () => {
    throw Object.assign(new Error("Fixture uncertain reasoning"), {
      code: "ASSISTANT_CHIEF_CONTEXT_UNKNOWN",
    });
  });
  const f = await fixture({ chiefWake: wake });
  await f.seed("awaiting-approval");
  await f.configure("chief");
  await f.service.tick();
  expect(wake).toHaveBeenCalledOnce();
  await f.restart();
  f.clock.now += 3600000;
  await f.service.tick();
  expect(wake).toHaveBeenCalledOnce();
  expect((await f.snapshot()).activity.some((event) => event.kind === "chief.contextUnknown")).toBe(
    true,
  );
  expect((await f.snapshot()).chiefReview?.blocked).toBe(true);
  await expect(f.service.request({ op: "chief.retry" }, "assistant")).rejects.toThrow("owner");
  await f.request({ op: "chief.retry" });
  // The review runs after the RPC answers; its model turn may take minutes.
  await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2));
  expect((await f.snapshot()).paused).toBe(false);
});

it("refunds a known zero-provider context preflight and parks it until capacity changes without draining daily budget", async () => {
  let context: ReturnType<typeof createAssistantChiefContext>;
  const text = vi.fn(async () => ({ text: '{"actions":[]}' }));
  const f = await fixture({ chiefWake: (input) => context.wake(input) });
  context = createAssistantChiefContext(f.store, text);
  await f.seed("awaiting-approval");
  const rule = "Owner preference ".repeat(230);
  await f.request({
    op: "memory.save",
    kind: "rule",
    scope: "all",
    source: "typed",
    text: rule,
    quote: rule,
    active: true,
    forbiddenTerms: [],
  });
  await f.configure("chief", { perWakeTokenCap: 1000 });
  await f.service.tick();
  expect(text).not.toHaveBeenCalled();
  let snap = await f.snapshot();
  expect(snap.usage.chiefTokens).toBe(0);
  expect(snap.chiefReview?.blocked).toBe(true);
  for (let i = 0; i < 3; i++) {
    f.clock.now += 3600000;
    await f.service.tick();
  }
  expect((await f.snapshot()).usage.chiefTokens).toBe(0);
  expect(text).not.toHaveBeenCalled();
  await f.configure("chief", { perWakeTokenCap: 8000 });
  await f.service.tick();
  expect(text).toHaveBeenCalledOnce();
  expect((await f.snapshot()).chiefReview).toBeUndefined();
});

it("simulates five unattended jobs, actual usage thresholds, restart, and independent owner pause without polling messages", async () => {
  const wake = vi.fn(async () => ({ actions: [], tokens: 0 }));
  const f = await fixture({ chiefWake: wake });
  f.clock.now = Math.floor(Date.now() / 86400000) * 86400000 + 900000;
  const jobs = [];
  for (let i = 0; i < 5; i++) jobs.push(await f.seed(i === 1 ? "awaiting-approval" : "running"));
  for (const [index, entry] of jobs.entries()) {
    await f.saveSession(`night-${index}`, index === 0 ? 70000 : 0);
    entry.task.sessionId = `night-${index}`;
    if (index === 2) entry.task.status = "blocked";
    if (index === 3) entry.task.status = "done";
    await f.saveTask(entry.task);
  }
  await f.configure("chief");
  await f.epics.tick();
  await f.service.tick();
  expect((await f.job(jobs[2].job.id)).status).toBe("waiting");
  expect((await f.job(jobs[1].job.id)).status).toBe("waiting");
  expect((await f.job(jobs[3].job.id)).status).toBe("done");
  for (let interval = 1; interval <= 32; interval++) {
    f.clock.now += 15 * 60000;
    await f.service.tick();
    if (interval === 16) await f.restart();
  }
  expect(wake.mock.calls.length).toBeLessThanOrEqual(18);
  const calls = wake.mock.calls.length;
  await f.service.tick();
  await f.service.tick();
  expect(wake).toHaveBeenCalledTimes(calls);
  await f.saveSession("night-0", 80000);
  await f.service.tick();
  expect((await f.snapshot()).usage.mode).toBe("report");
  expect(
    await f.store.db
      .prepare("SELECT goal_id FROM task_goal_reason_holds WHERE goal_id=?")
      .get(jobs[0].epic.id),
  ).toBeUndefined();
  await f.saveSession("night-0", 100000);
  await f.service.tick();
  expect((await f.snapshot()).usage.mode).toBe("paused");
  await expect(f.tasks.startTask(jobs[0].task.id)).rejects.toThrow("epic is paused");
  await f.tasks.setEpicPaused(jobs[0].epic.id, true);
  f.clock.now += 86400000;
  await f.service.tick();
  expect((await f.snapshot()).usage.mode).toBe("run");
  await expect(f.tasks.startTask(jobs[0].task.id)).rejects.toThrow("epic is paused");
  expect((f.engine.command as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
});

it("keeps manual away and DND sticky while automatic idle, lock and failed reads stay separate", async () => {
  const observation = { supported: true, locked: false, idleMs: 0 };
  let fails = false;
  const f = await fixture({
    readPresence: async () => {
      if (fails) throw new Error("Fixture presence unavailable");
      return observation;
    },
  });
  await f.configure();
  await f.service.tick();
  expect((await f.snapshot()).effectivePresence).toBe("present");
  await f.request({ op: "presence.set", state: "away" });
  f.clock.now += 61000;
  await f.service.tick();
  expect((await f.snapshot()).presence.state).toBe("away");
  expect((await f.snapshot()).automaticPresence!.state).toBe("present");
  expect((await f.snapshot()).effectivePresence).toBe("away");
  await f.request({ op: "presence.set", state: "dnd" });
  observation.locked = true;
  f.clock.now += 61000;
  await f.service.tick();
  expect((await f.snapshot()).effectivePresence).toBe("dnd");
  expect((await f.snapshot()).automaticPresence!.state).toBe("locked");
  await f.request({ op: "presence.set", state: "present" });
  observation.locked = false;
  observation.idleMs = 600000;
  f.clock.now += 61000;
  await f.service.tick();
  expect((await f.snapshot()).effectivePresence).toBe("idle");
  observation.idleMs = 3600000;
  f.clock.now += 61000;
  await f.service.tick();
  expect((await f.snapshot()).effectivePresence).toBe("away");
  fails = true;
  f.clock.now += 61000;
  await f.service.tick();
  // One failed read keeps the previous good (away) reading instead of replacing it.
  let kept = await f.snapshot();
  expect(kept.effectivePresence).toBe("away");
  expect(kept.automaticPresence!.state).toBe("away");
  fails = false;
  observation.idleMs = 0;
  f.clock.now += 61000;
  await f.service.tick();
  expect((await f.snapshot()).effectivePresence).toBe("present");
  f.clock.now += ASSISTANT_PRESENCE_FRESH_MS + 1000;
  expect((await f.snapshot()).effectivePresence).toBe("away");
});

it("keeps the last good presence through one failed read, then reports away and never unknown", async () => {
  const observation = { supported: true, locked: false, idleMs: 0 };
  let fails = false;
  const f = await fixture({
    readPresence: async () => {
      if (fails) throw new Error("Fixture presence unavailable");
      return observation;
    },
  });
  await f.configure();
  await f.service.tick();
  const good = (await f.snapshot()).automaticPresence!;
  expect((await f.snapshot()).effectivePresence).toBe("present");
  fails = true;
  f.clock.now += 61000;
  await f.service.tick();
  let snapshot = await f.snapshot();
  expect(snapshot.effectivePresence).toBe("present");
  expect(snapshot.automaticPresence).toMatchObject({ state: "present", updatedAt: good.updatedAt });
  for (let i = 0; i < 6; i += 1) {
    f.clock.now += 61000;
    await f.service.tick();
  }
  expect(f.clock.now - good.updatedAt).toBeGreaterThan(ASSISTANT_PRESENCE_FRESH_MS);
  snapshot = await f.snapshot();
  expect(snapshot.effectivePresence).toBe("away");
  expect(snapshot.automaticPresence).toBeUndefined();
});

it("rereads an away computer within seconds of owner activity instead of the next minute tick", async () => {
  const observation = { supported: true, locked: false, idleMs: 3600000 };
  const readPresence = vi.fn(async () => observation);
  const f = await fixture({ readPresence });
  await f.configure();
  await f.service.tick();
  expect(await f.service.nativePresenceStatus()).toMatchObject({
    state: "away",
    choice: "present",
  });
  observation.idleMs = 0;
  // Within the 15 s floor the last reading stands.
  f.clock.now += 5000;
  f.service.refreshPresenceSoon();
  await vi.waitFor(() => expect(readPresence).toHaveBeenCalledTimes(1));
  f.clock.now += 11000;
  f.service.refreshPresenceSoon();
  f.service.refreshPresenceSoon();
  await vi.waitFor(async () =>
    expect(await f.service.nativePresenceStatus()).toMatchObject({ state: "present" }),
  );
  expect(readPresence).toHaveBeenCalledTimes(2);
  // A present owner is not reread on every activity beat.
  f.clock.now += 16000;
  f.service.refreshPresenceSoon();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(readPresence).toHaveBeenCalledTimes(2);
  await f.request({ op: "presence.set", state: "dnd" });
  expect(await f.service.nativePresenceStatus()).toMatchObject({ state: "dnd", choice: "dnd" });
});

it("invalidates the Telegram target learned by a concurrent reader before profile commit", async () => {
  const f = await fixture();
  await f.configure();
  const { profile } = await f.snapshot();
  const { repository } = f.service as unknown as { repository: AssistantRepository };
  await f.store.transaction(async () => {
    await repository.put("profile", {
      ...profile,
      id: "profile",
      createdAt: f.clock.now,
      updatedAt: f.clock.now,
      notificationTelegram: { accountId: "telegram", conversationId: "owner" },
    });
    expect(await f.store.db.outsideScope(() => f.service.hasTelegramDeliveryTarget())).toBe(false);
  });
  expect(await f.service.hasTelegramDeliveryTarget()).toBe(true);
});

it("avoids repeated SQLite reads on idle presence heartbeats and unconfigured Telegram checks", async () => {
  const readPresence = vi.fn(async () => ({ supported: true, locked: false, idleMs: 0 }));
  const f = await fixture({ readPresence });
  const beat = async () => {
    f.service.refreshPresenceSoon();
    await (f.service as unknown as { presenceRefresh?: Promise<void> }).presenceRefresh;
  };
  // Disabled / unconfigured Assistant: initial checks learn state, subsequent idle beats do 0 reads.
  expect(await f.service.hasTelegramDeliveryTarget()).toBe(false);
  await beat();

  const prepare = vi.spyOn(f.store.db, "prepare");
  for (let i = 0; i < 10; i++) {
    f.clock.now += 5000;
    await beat();
    expect(await f.service.hasTelegramDeliveryTarget()).toBe(false);
  }
  expect(prepare).not.toHaveBeenCalled();

  // Configuring Assistant invalidates cached state; once present, heartbeats stay zero-read.
  await f.configure();
  await f.service.tick();
  expect(await f.service.hasTelegramDeliveryTarget()).toBe(false);
  await beat();
  prepare.mockClear();
  for (let i = 0; i < 10; i++) {
    f.clock.now += 5000;
    await beat();
    expect(await f.service.hasTelegramDeliveryTarget()).toBe(false);
  }
  expect(prepare).not.toHaveBeenCalled();
});

it("reports away when the desktop presence has never been read", async () => {
  const f = await fixture({ readPresence: async () => ({ supported: false, locked: true }) });
  await f.configure();
  await f.service.tick();
  const snapshot = await f.snapshot();
  expect(snapshot.effectivePresence).toBe("away");
  expect(snapshot.automaticPresence).toBeUndefined();
  expect(await f.service.nativePresenceStatus()).toMatchObject({ state: "away" });
});

it("avoids write transactions on unchanged presence ticks while persisting transitions and restart recovery", async () => {
  const observation: { supported: boolean; locked: boolean; idleMs?: number } = {
    supported: true,
    locked: false,
    idleMs: 0,
  };
  const f = await fixture({ readPresence: async () => ({ ...observation }) });
  await f.configure();
  // Pause supervision and daily briefing schedule so tick() exercises syncPresence alone.
  await f.request({ op: "pauseAll" });
  await f.request({ op: "briefing.schedule", enabled: false, time: "09:00" });
  await f.service.tick();
  expect((await f.snapshot()).effectivePresence).toBe("present");

  // Unchanged present ticks past ASSISTANT_PRESENCE_FRESH_MS open zero write transactions
  // and still keep effectivePresence fresh.
  const txSpy = vi.spyOn(f.store, "transaction");
  for (let i = 0; i < 6; i++) {
    f.clock.now += 61_000;
    await f.service.tick();
  }
  expect(txSpy).not.toHaveBeenCalled();
  const livePresentAt = f.clock.now;
  let snap = await f.snapshot();
  expect(snap.effectivePresence).toBe("present");
  expect(snap.automaticPresence).toMatchObject({ state: "present", updatedAt: livePresentAt });

  // Clean restart flushes the live presence timestamp so restarted Host stays present and
  // retains the 5-minute grace period on a single failed probe.
  txSpy.mockRestore();
  await f.restart();
  snap = await f.snapshot();
  expect(snap.effectivePresence).toBe("present");
  expect(snap.automaticPresence).toMatchObject({ state: "present", updatedAt: livePresentAt });
  observation.supported = false;
  observation.locked = true;
  f.clock.now += 61_000;
  await f.service.tick();
  expect((await f.snapshot()).effectivePresence).toBe("present");

  // After > ASSISTANT_PRESENCE_FRESH_MS of failed probes, presence transitions to away/unsupported
  // and subsequent unsupported ticks open zero write transactions.
  for (let i = 0; i < 5; i++) {
    f.clock.now += 61_000;
    await f.service.tick();
  }
  expect((await f.snapshot()).effectivePresence).toBe("away");
  expect((await f.snapshot()).automaticPresence).toBeUndefined();
  const unsupportedTxSpy = vi.spyOn(f.store, "transaction");
  for (let i = 0; i < 3; i++) {
    f.clock.now += 61_000;
    await f.service.tick();
  }
  expect(unsupportedTxSpy).not.toHaveBeenCalled();
  unsupportedTxSpy.mockRestore();

  // Real transition back to present after >= 30m away persists across restart and creates return briefing.
  await f.request({
    op: "memory.save",
    kind: "fact",
    text: "Noted while away",
    scope: "all",
    source: "typed",
  });
  await f.restart();
  f.clock.now += 31 * 60_000;
  observation.supported = true;
  observation.locked = false;
  observation.idleMs = 0;
  await f.service.tick();
  snap = await f.snapshot();
  expect(snap.effectivePresence).toBe("present");
  expect(snap.briefing).not.toBeNull();
});

it("persists one return briefing and deferred notifications through restart, quiet hours and owner acknowledgement", async () => {
  const observation = { supported: true, locked: false, idleMs: 0 };
  const f = await fixture({ readPresence: async () => observation });
  const { task } = await f.seed("awaiting-approval");
  // The briefing counts board work waiting for the owner, as the daily summary does (B53).
  await f.saveTask({ ...task, status: "review" });
  await f.configure("jobs", { quietStart: 0, quietEnd: 0 });
  await f.service.tick();
  observation.locked = true;
  f.clock.now += 61000;
  await f.service.tick();
  f.clock.now += 31 * 60000;
  await f.service.tick();
  observation.locked = false;
  f.clock.now += 16000;
  await f.service.tick();
  let snap = await f.snapshot();
  expect(snap.briefing).not.toBeNull();
  expect(snap.notifications!.filter((n) => n.kind === "briefing")).toHaveLength(1);
  expect(snap.notifications!.every((n) => n.eligible)).toBe(true);
  const briefingId = snap.briefing!.id;
  await f.service.tick();
  expect((await f.snapshot()).briefing!.id).toBe(briefingId);
  const hour = new Date(f.clock.now).getHours();
  await f.configure("jobs", { quietStart: hour, quietEnd: (hour + 1) % 24 });
  expect((await f.snapshot()).notifications!.every((n) => n.deferredReason === "quiet")).toBe(true);
  await f.request({ op: "presence.set", state: "dnd" });
  await f.restart();
  snap = await f.snapshot();
  expect(snap.notifications!.every((n) => n.deferredReason === "dnd")).toBe(true);
  await expect(
    f.service.request({ op: "notifications.ack", id: briefingId }, "assistant"),
  ).rejects.toThrow("owner");
  await f.request({ op: "notifications.ack", id: briefingId });
  expect((await f.snapshot()).notifications!.some((n) => n.id === briefingId)).toBe(false);
  await f.restart();
  expect((await f.snapshot()).notifications!.some((n) => n.id === briefingId)).toBe(false);
});

it("prepares daily summaries once per date while away without treating preparation as delivery", async () => {
  const f = await fixture({ readPresence: async () => ({ supported: false, locked: true }) });
  await f.configure();
  await f.request({ op: "presence.set", state: "away" });
  const day = new Date(f.clock.now).toISOString().slice(0, 10);
  await f.request({ op: "briefing.daily", day });
  await f.request({ op: "briefing.daily", day });
  let notifications = (await f.snapshot()).notifications!;
  expect(notifications.filter((n) => n.kind === "briefing")).toHaveLength(1);
  expect(notifications[0].eligible).toBe(false);
  await f.restart();
  await f.request({ op: "briefing.daily", day });
  notifications = (await f.snapshot()).notifications!;
  expect(notifications.filter((n) => n.kind === "briefing")).toHaveLength(1);
  await expect(f.service.request({ op: "briefing.daily", day }, "chief")).rejects.toThrow("owner");
  await expect(f.request({ op: "briefing.daily", day: "2026-99-99" })).rejects.toThrow("calendar");
});

it("admits opted-in task notifications once, fences revocation and hides them without delivery admission", async () => {
  let visible = true,
    delivery = false;
  const f = await fixture({
    manualProjectVisible: async () => visible,
    taskNotificationAllowed: async () => delivery,
    readPresence: async () => ({ supported: true, locked: false, idleMs: 0 }),
  });
  const { task } = await f.seed();
  await f.saveTask({ ...task, status: "done", projectId: f.project.id });
  await f.store.db.exec(
    "CREATE TABLE assistant_observation_source_revisions(source TEXT NOT NULL,source_id TEXT NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(source,source_id))",
  );
  await f.store.db
    .prepare("INSERT INTO assistant_observation_source_revisions VALUES('task',?,1)")
    .run(task.id);
  const policy = {
    id: "manualPolicy",
    version: 1,
    createdAt: f.clock.now,
    updatedAt: f.clock.now,
    value: { enabled: true, version: 1, projectIds: [f.project.id] },
  };
  await f.store.db
    .prepare(
      "INSERT OR REPLACE INTO assistant_runtime(id,value,version,updated_at) VALUES(?,?,?,?)",
    )
    .run(policy.id, JSON.stringify(policy), 1, f.clock.now);
  const event = {
    id: "event-a",
    sequence: 1,
    source: "task" as const,
    sourceId: task.id,
    sourceRevision: "db:1",
    change: "updated" as const,
    projectIds: [f.project.id],
    occurredAt: f.clock.now,
  };
  await f.configure("report", { observationTaskDone: false });
  expect(await f.service.acceptObservedTaskEvent(event, () => true)).toBe(false);
  await f.configure("report", { observationTaskDone: true });
  expect(await f.service.acceptObservedTaskEvent(event, () => true)).toBe(true);
  expect(await f.service.acceptObservedTaskEvent(event, () => true)).toBe(true);
  expect((await f.snapshot()).notifications.filter((n) => n.kind === "task.done")).toHaveLength(0);
  delivery = true;
  expect((await f.snapshot()).notifications.filter((n) => n.kind === "task.done")).toHaveLength(1);
  await f.saveTask({
    ...task,
    status: "done",
    projectId: f.project.id,
    createdAt: task.createdAt + 1,
  });
  expect((await f.snapshot()).notifications.filter((n) => n.kind === "task.done")).toHaveLength(0);
  visible = false;
  expect(
    await f.service.acceptObservedTaskEvent({ ...event, id: "event-b", sequence: 2 }, () => true),
  ).toBe(false);
  delivery = false;
  expect((await f.snapshot()).notifications.filter((n) => n.kind === "task.done")).toHaveLength(0);
});

it("authorizes the exact native task handoff only while source, policy, device and task revision match", async () => {
  const f = await fixture({ manualProjectVisible: async () => true });
  const { task } = await f.seed();
  await f.saveTask({ ...task, status: "done", projectId: f.project.id });
  await f.store.db.exec(
    "CREATE TABLE assistant_observation_source_revisions(source TEXT NOT NULL,source_id TEXT NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(source,source_id))",
  );
  await f.store.db
    .prepare("INSERT INTO assistant_observation_source_revisions VALUES('task',?,1)")
    .run(task.id);
  const policy = {
    id: "manualPolicy",
    version: 1,
    createdAt: f.clock.now,
    updatedAt: f.clock.now,
    value: { enabled: true, version: 1, projectIds: [f.project.id] },
  };
  await f.store.db
    .prepare(
      "INSERT OR REPLACE INTO assistant_runtime(id,value,version,updated_at) VALUES(?,?,?,?)",
    )
    .run(policy.id, JSON.stringify(policy), 1, f.clock.now);
  await f.configure("report", {
    observationTaskDone: true,
    notificationAway: "all",
    quietStart: 0,
    quietEnd: 0,
  });
  await f.request({ op: "presence.set", state: "away" });
  const room = (await f.service.globalRoomBinding())!;
  const event = {
    id: "native-task",
    sequence: 1,
    source: "task" as const,
    sourceId: task.id,
    sourceRevision: "db:1",
    change: "updated" as const,
    projectIds: [f.project.id],
    occurredAt: f.clock.now,
  };
  expect(await f.service.acceptObservedTaskEvent(event, () => true)).toBe(true);
  const intent = await f.service.prepareObservedNotification(
    room.id,
    "observation:native-task",
    f.project.id,
    "device",
    () => true,
  );
  expect(intent).not.toBeNull();
  expect(await f.service.authorizeObservedNotification(intent!, "device")).toBe(false);
  expect(await f.service.armObservedNotification(intent!, () => true)).toBe(true);
  expect(await f.service.authorizeObservedNotification(intent!, "other-device")).toBe(false);
  expect(await f.service.authorizeObservedNotification(intent!, "device")).toBe(true);
  await f.store.db
    .prepare(
      "UPDATE assistant_observation_source_revisions SET version=2 WHERE source='task' AND source_id=?",
    )
    .run(task.id);
  expect(await f.service.authorizeObservedNotification(intent!, "device")).toBe(false);
  await f.service.settleObservedNotification(intent!, "unknown");
  expect(
    await f.service.prepareObservedNotification(
      room.id,
      intent!.notificationId,
      f.project.id,
      "device",
      () => true,
    ),
  ).toBeNull();
});

it("rolls back an observed task notification when visibility is revoked before commit", async () => {
  const f = await fixture({
    manualProjectVisible: async () => true,
    taskNotificationAllowed: async () => true,
  });
  const { task } = await f.seed();
  await f.saveTask({ ...task, status: "done", projectId: f.project.id });
  await f.store.db.exec(
    "CREATE TABLE assistant_observation_source_revisions(source TEXT NOT NULL,source_id TEXT NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(source,source_id))",
  );
  await f.store.db
    .prepare("INSERT INTO assistant_observation_source_revisions VALUES('task',?,1)")
    .run(task.id);
  const policy = {
    id: "manualPolicy",
    version: 1,
    createdAt: f.clock.now,
    updatedAt: f.clock.now,
    value: { enabled: true, version: 1, projectIds: [f.project.id] },
  };
  await f.store.db
    .prepare(
      "INSERT OR REPLACE INTO assistant_runtime(id,value,version,updated_at) VALUES(?,?,?,?)",
    )
    .run(policy.id, JSON.stringify(policy), 1, f.clock.now);
  await f.configure("report", { observationTaskDone: true });
  const event = {
    id: "event-revoked",
    sequence: 1,
    source: "task" as const,
    sourceId: task.id,
    sourceRevision: "db:1",
    change: "updated" as const,
    projectIds: [f.project.id],
    occurredAt: f.clock.now,
  };
  let checks = 0;
  await expect(f.service.acceptObservedTaskEvent(event, () => ++checks < 5)).rejects.toThrow(
    "revoked before commit",
  );
  expect((await f.snapshot()).notifications.filter((n) => n.kind === "task.done")).toHaveLength(0);
  expect(
    await f.store.db
      .prepare("SELECT id FROM assistant_runtime WHERE id=?")
      .get("observation-task-event:event-revoked"),
  ).toBeUndefined();
});

it("polls admitted task observations through the existing notification outbox in report mode", async () => {
  let event: Parameters<NonNullable<AssistantPorts["pollObservedTasks"]>>[1] extends (
    event: infer E,
    guard: () => boolean,
  ) => Promise<boolean>
    ? E
    : never;
  const poll = vi.fn<NonNullable<AssistantPorts["pollObservedTasks"]>>(
    async (_projects, accept) => {
      await accept(event, () => true);
    },
  );
  const f = await fixture({
    manualProjectVisible: async () => true,
    taskNotificationAllowed: async () => true,
    observationTasksReady: () => true,
    pollObservedTasks: poll,
    readPresence: async () => ({ supported: true, locked: false, idleMs: 0 }),
  });
  const { task } = await f.seed();
  await f.saveTask({
    ...task,
    stop: buildTaskStop({ code: "input_required", message: "Answer needed." }, 1),
    projectId: f.project.id,
  });
  await f.store.db.exec(
    "CREATE TABLE assistant_observation_source_revisions(source TEXT NOT NULL,source_id TEXT NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(source,source_id))",
  );
  await f.store.db
    .prepare("INSERT INTO assistant_observation_source_revisions VALUES('task',?,1)")
    .run(task.id);
  const policy = {
    id: "manualPolicy",
    version: 1,
    createdAt: f.clock.now,
    updatedAt: f.clock.now,
    value: { enabled: true, version: 1, projectIds: [f.project.id] },
  };
  await f.store.db
    .prepare(
      "INSERT OR REPLACE INTO assistant_runtime(id,value,version,updated_at) VALUES(?,?,?,?)",
    )
    .run(policy.id, JSON.stringify(policy), 1, f.clock.now);
  event = {
    id: "question-event",
    sequence: 1,
    source: "task",
    sourceId: task.id,
    sourceRevision: "db:1",
    change: "updated",
    projectIds: [f.project.id],
    occurredAt: f.clock.now,
  };
  await f.configure("report", { observationTaskNeedsInput: true, quietStart: 0, quietEnd: 0 });
  await f.service.tick();
  expect(poll).toHaveBeenCalledWith([f.project.id], expect.any(Function), expect.any(Function));
  const notices = (await f.snapshot()).notifications.filter(
    (item) => item.kind === "task.needsInput",
  );
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ taskId: task.id, eligible: true });
  expect(f.engine.command).not.toHaveBeenCalled();
});

it("serves owner requests while a task observation poll waits on the desktop", async () => {
  let release!: () => void;
  let entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const poll = vi.fn<NonNullable<AssistantPorts["pollObservedTasks"]>>(async () => {
    entered();
    await held;
  });
  const f = await fixture({
    manualProjectVisible: async () => true,
    taskNotificationAllowed: async () => true,
    observationTasksReady: () => true,
    pollObservedTasks: poll,
    readPresence: async () => ({ supported: true, locked: false, idleMs: 0 }),
  });
  await f.seed();
  const policy = {
    id: "manualPolicy",
    version: 1,
    createdAt: f.clock.now,
    updatedAt: f.clock.now,
    value: { enabled: true, version: 1, projectIds: [f.project.id] },
  };
  await f.store.db
    .prepare(
      "INSERT OR REPLACE INTO assistant_runtime(id,value,version,updated_at) VALUES(?,?,?,?)",
    )
    .run(policy.id, JSON.stringify(policy), 1, f.clock.now);
  await f.configure("report", { observationTaskNeedsInput: true, quietStart: 0, quietEnd: 0 });
  const ticking = f.service.tick();
  const second = f.service.tick();
  await started;
  // A queued owner write finishes while the poll is still held.
  await f.configure("report", { observationTaskDone: true });
  expect(poll).toHaveBeenCalledTimes(1);
  release();
  await Promise.all([ticking, second]);
  expect(poll).toHaveBeenCalledTimes(1);
});

it("honors task-observation opt-out while project visibility is pending", async () => {
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const f = await fixture({
    manualProjectVisible: async () => {
      entered();
      await waiting;
      return true;
    },
    taskNotificationAllowed: async () => true,
  });
  const { task } = await f.seed();
  await f.saveTask({ ...task, status: "done", projectId: f.project.id });
  await f.store.db.exec(
    "CREATE TABLE assistant_observation_source_revisions(source TEXT NOT NULL,source_id TEXT NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(source,source_id))",
  );
  await f.store.db
    .prepare("INSERT INTO assistant_observation_source_revisions VALUES('task',?,1)")
    .run(task.id);
  const policy = {
    id: "manualPolicy",
    version: 1,
    createdAt: f.clock.now,
    updatedAt: f.clock.now,
    value: { enabled: true, version: 1, projectIds: [f.project.id] },
  };
  await f.store.db
    .prepare(
      "INSERT OR REPLACE INTO assistant_runtime(id,value,version,updated_at) VALUES(?,?,?,?)",
    )
    .run(policy.id, JSON.stringify(policy), 1, f.clock.now);
  await f.configure("report", { observationTaskDone: true });
  const event = {
    id: "pending-opt-out",
    sequence: 1,
    source: "task" as const,
    sourceId: task.id,
    sourceRevision: "db:1",
    change: "updated" as const,
    projectIds: [f.project.id],
    occurredAt: f.clock.now,
  };
  const pending = f.service.acceptObservedTaskEvent(event, () => true);
  await started;
  await f.configure("report", { observationTaskDone: false });
  release();
  expect(await pending).toBe(false);
  expect((await f.snapshot()).notifications.filter((n) => n.kind === "task.done")).toEqual([]);
});

it("abandons remaining action receipts on chief.actionUnknown, retires resumed unknown wakes, and keeps reviewing after 129+ failures", async () => {
  let context!: ReturnType<typeof createAssistantChiefContext>;
  let shouldFailReplan = true;
  const replan = vi.fn(async () => {
    if (shouldFailReplan) throw new Error("Epic version changed mid-dispatch");
  });
  const text = vi.fn(async () => ({ text: '{"actions":[]}', tokens: 5 }));
  const f = await fixture({
    chiefWake: (input) => context.wake(input),
    replanEpic: replan,
  });
  context = createAssistantChiefContext(f.store, text, { now: () => f.clock.now });
  const { job } = await f.seed("awaiting-approval");
  await f.configure("chief", {
    dailyTokenBudget: 10000000,
    perWakeTokenCap: 8000,
    chiefWakeLimit: 120,
  });

  const enqueueEvent = async (id: string) => {
    const event = {
      id,
      version: 1,
      createdAt: f.clock.now,
      updatedAt: f.clock.now,
      kind: "job.status",
      summary: `Synthetic event ${id}`,
      jobId: job.id,
    };
    await f.store.db
      .prepare(
        "INSERT OR REPLACE INTO assistant_runtime(id,value,version,updated_at) VALUES(?,?,?,?)",
      )
      .run(
        `chiefEvent:${id}`,
        JSON.stringify({
          id: `chiefEvent:${id}`,
          version: 1,
          createdAt: f.clock.now,
          updatedAt: f.clock.now,
          value: { event },
        }),
        1,
        f.clock.now,
      );
  };

  // 1) Failed action dispatch -> chief.actionUnknown marks failed and subsequent actions abandoned,
  //    and reconcile() clears all of their pins on the next wake.
  const currentJob = await f.job(job.id);
  const twoActionReply = JSON.stringify({
    actions: [
      {
        op: "jobs.replan",
        id: job.id,
        expectedVersion: currentJob.version,
        feedback: "Replan after failure",
      },
      {
        op: "memory.save",
        kind: "fact",
        text: "Should never run after prior action failed",
        scope: "all",
        source: "learned",
        quote: "",
        active: true,
        forbiddenTerms: [],
      },
    ],
  });
  text.mockResolvedValueOnce({ text: twoActionReply, tokens: 10 });
  await f.service.tick();
  expect((await context.status()).unresolvedOperations).toBe(2);
  const intentRow = await f.store.db
    .prepare("SELECT value FROM assistant_runtime WHERE id='chiefPendingIntent'")
    .get();
  const failedActionOpId = JSON.parse(String(intentRow!.value)).value.operationId as string;

  // Second tick observes chiefAction:<op>:0 === "unknown", drops the intent, and marks 0 and 1 abandoned.
  await f.service.tick();
  const receipts = await f.store.db
    .prepare("SELECT id, value FROM assistant_runtime WHERE id IN (?, ?) ORDER BY id")
    .all(`chiefAction:${failedActionOpId}:0`, `chiefAction:${failedActionOpId}:1`);
  expect(receipts.map((row) => [row.id, JSON.parse(String(row.value)).value])).toEqual([
    [`chiefAction:${failedActionOpId}:0`, "abandoned"],
    [`chiefAction:${failedActionOpId}:1`, "abandoned"],
  ]);
  expect((await f.snapshot()).activity.some((event) => event.kind === "chief.actionUnknown")).toBe(
    true,
  );

  // Next wake reconciles and clears the abandoned action pins.
  await enqueueEvent("after-abandoned");
  await f.service.tick();
  expect((await context.status()).unresolvedOperations).toBe(0);

  // 2) Failed wake -> resumeAll retires its index:-1 pin while still blocking replay of the same op.
  await enqueueEvent("fail-wake-resume");
  text.mockRejectedValueOnce(new Error("Transient provider error"));
  await f.service.tick();
  const unknownIntentRow = await f.store.db
    .prepare("SELECT value FROM assistant_runtime WHERE id='chiefPendingIntent'")
    .get();
  const unknownIntent = JSON.parse(String(unknownIntentRow!.value)).value;
  expect((await context.status()).unresolvedOperations).toBe(1);
  expect((await f.snapshot()).chiefReview?.blocked).toBe(true);
  const callsBeforeResume = text.mock.calls.length;
  await f.request({ op: "resumeAll" });
  await vi.waitFor(() => expect(text).toHaveBeenCalledTimes(callsBeforeResume + 1), {
    timeout: 5000,
  });
  await vi.waitFor(async () => expect((await context.status()).unresolvedOperations).toBe(0), {
    timeout: 5000,
  });
  // Retiring the pin never makes the original failed wake operationId replayable.
  await expect(
    context.wake({ ...unknownIntent.input, signal: new AbortController().signal }),
  ).rejects.toMatchObject({ code: "ASSISTANT_CHIEF_CONTEXT_UNKNOWN" });

  // 3) Real chief.retry retires an unknown wake pin as well.
  await enqueueEvent("fail-wake-retry");
  text.mockRejectedValueOnce(new Error("Provider rate limit"));
  await f.service.tick();
  expect((await context.status()).unresolvedOperations).toBe(1);
  const callsBeforeRetry = text.mock.calls.length;
  await f.request({ op: "chief.retry" });
  await vi.waitFor(() => expect(text).toHaveBeenCalledTimes(callsBeforeRetry + 1), {
    timeout: 5000,
  });
  await vi.waitFor(async () => expect((await context.status()).unresolvedOperations).toBe(0), {
    timeout: 5000,
  });

  // 4) Even with 130+ historical unresolved pins plus real failed 10-action dispatches, Chief keeps reviewing.
  const ctxRow = await f.store.db
    .prepare("SELECT value, version FROM assistant_runtime WHERE id='chiefContext:v1'")
    .get();
  const ctxRecord = JSON.parse(String(ctxRow!.value));
  ctxRecord.value.unresolved = Array.from({ length: 130 }, (_, idx) => ({
    operationId: `legacy-failed-${idx}`,
    index: -1,
    status: "unknown",
    at: f.clock.now - (idx < 70 ? 8 * 86_400_000 : 1000 * idx),
  }));
  ctxRecord.version += 1;
  ctxRecord.updatedAt = f.clock.now;
  await f.store.db
    .prepare(
      "UPDATE assistant_runtime SET value=?, version=?, updated_at=? WHERE id='chiefContext:v1'",
    )
    .run(JSON.stringify(ctxRecord), ctxRecord.version, f.clock.now);

  const tenActionReply = JSON.stringify({
    actions: Array.from({ length: 10 }, (_, idx) => ({
      op: "jobs.replan",
      id: job.id,
      expectedVersion: currentJob.version,
      feedback: `Replan attempt ${idx}`,
    })),
  });
  await enqueueEvent("fail-dispatch-batch");
  text.mockResolvedValueOnce({ text: tenActionReply, tokens: 5 });
  await f.service.tick();
  await f.service.tick();

  shouldFailReplan = false;
  await enqueueEvent("final-review");
  const callsBeforeFinal = text.mock.calls.length;
  await f.service.tick();
  expect(text).toHaveBeenCalledTimes(callsBeforeFinal + 1);
  expect((await f.snapshot()).chiefReview?.blocked ?? false).toBe(false);
  // All 70 expired legacy pins + 10 abandoned action pins were cleared; only the 60 recent pins remain.
  expect((await context.status()).unresolvedOperations).toBe(60);
});
