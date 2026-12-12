import { afterEach, describe, expect, it, vi } from "vitest";
import { buildTaskStop } from "../../../src/shared/model/host-contracts/task-stop";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../../store";
import { observeSupervisionClock } from "../../execution/confirmed-silence";
import { HostAssistant, type AssistantPorts } from "../service";
import { describeVerification, NO_VERIFICATION } from "./assistant-epic-verification";
import { assistantJobNotificationBody } from "./assistant-job-holds";
import { storeTrackedWorkReader } from "./assistant-tracked-work-reader";
import { MAX_TRACKED_WORK, TRACKED_TERMINAL_MS } from "./assistant-tracked-work";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const execution = {
  harness: "codex" as const,
  model: "m",
  modelSettings: {},
  runtimeMode: "supervised" as const,
  maxRunMinutes: 60,
};
async function setup(ports: AssistantPorts = {}, autonomy: "report" | "jobs" | "chief" = "jobs") {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-tracked-"));
  const store = new HostStore(join(dir, "host.db"));
  await store.ready;
  await store.db.exec(
    "CREATE TABLE goals(id TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE tasks(id TEXT PRIMARY KEY,value TEXT NOT NULL)",
  );
  const service = new HostAssistant(store, {
    listProjects: async () => [{ id: "project", path: dir, name: "Test" }],
    ...ports,
  });
  await service.ready;
  const snap = (await service.request({ op: "snapshot" }, "owner")).snapshot!;
  await service.request(
    {
      op: "profile.update",
      expectedVersion: snap.profile.version,
      patch: {
        name: "Test Name",
        autonomy,
        dailyTokenBudget: 100000,
        setupComplete: true,
        enabled: true,
        execution,
      },
    },
    "owner",
  );
  cleanups.push(async () => {
    await service.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const put = (table: "goals" | "tasks", value: { id: string; [key: string]: unknown }) =>
    store.db
      .prepare(`INSERT OR REPLACE INTO ${table}(id,value) VALUES(?,?)`)
      .run(value.id, JSON.stringify(value));
  // The daily briefing depends on the wall clock (after 09:00), not on tracked work.
  const notices = async () =>
    (
      ((await service.request({ op: "snapshot" }, "owner")).snapshot!.notifications ?? []) as {
        kind: string;
        title: string;
        body: string;
        id: string;
      }[]
    ).filter((notice) => notice.kind !== "briefing");
  return { store, service, put, notices };
}
const item = (id: string, kind: "goal" | "task" | "crew" | "job" | "automation" = "goal") => ({
  kind,
  id,
  projectId: "project",
  threadId: "thread",
  title: `Work ${id}`,
});
const epic = (over: Record<string, unknown> = {}) => ({
  id: "g1",
  status: "running",
  projectIds: ["project"],
  taskIds: [],
  ...over,
});
const trackedIds = async (f: Awaited<ReturnType<typeof setup>>) =>
  (
    await f.store.db.prepare("SELECT id FROM assistant_runtime WHERE id LIKE 'tracked:%'").all()
  ).map((row) => String(row.id));

describe("tracked direct work", () => {
  it("notifies once when a tracked epic is done and states recorded verification", async () => {
    const f = await setup();
    await f.service.trackDirectWork(item("g1"));
    await f.put("goals", epic());
    await f.service.tick();
    expect(await f.notices()).toEqual([]);
    await f.put(
      "goals",
      epic({ status: "done", finalReview: true, finalAcceptance: { status: "passed" } }),
    );
    await f.service.tick();
    await f.service.tick();
    const done = (await f.notices()).filter((n) => n.kind === "job.done");
    expect(done).toHaveLength(1);
    expect(done[0].title).toBe("Epic: Work g1");
    expect(done[0].body).toBe("Epic is done. Final review accepted the integrated result.");
  });

  it("notifies a failed tracked task", async () => {
    const f = await setup();
    await f.service.trackDirectWork(item("t1", "task"));
    await f.put("tasks", {
      id: "t1",
      status: "blocked",
      stop: buildTaskStop({ code: "run_failed", phase: "worker", message: "Tests crashed" }, 1),
    });
    await f.service.tick();
    expect(await f.notices()).toMatchObject([
      { kind: "job.failed", title: "Task: Work t1", body: "Failed: Tests crashed" },
    ]);
  });

  it("reads a Room job and an automation occurrence without a task from the one projection", async () => {
    const f = await setup();
    await f.store.db.exec(
      "CREATE TABLE IF NOT EXISTS automation_runs(id TEXT PRIMARY KEY,value TEXT NOT NULL)",
    );
    const job = (id: string, status: string, extra: Record<string, unknown> = {}) =>
      f.store.db
        .prepare("INSERT INTO assistant_jobs(id,value,version,updated_at) VALUES(?,?,1,1)")
        .run(id, JSON.stringify({ id, status, sessionIds: [], ...extra }));
    const run = (value: { id: string } & Record<string, unknown>) =>
      f.store.db
        .prepare("INSERT INTO automation_runs(id,value) VALUES(?,?)")
        .run(value.id, JSON.stringify(value));
    await job("j1", "failed", { error: "The model quota ran out. Retry later." });
    await job("j2", "waiting");
    await run({ id: "r1", status: "failed", error: "Host restarted." });
    // An occurrence that started a task reads as that task.
    await run({ id: "r2", status: "running", taskId: "t9" });
    await f.put("tasks", { id: "t9", status: "review" });
    const read = storeTrackedWorkReader(f.store);
    const at = { now: 10, stallMs: 1000 };
    expect(await read({ kind: "job", id: "j1" }, at)).toEqual({
      state: "failed",
      summary: "Failed: The model quota ran out.",
    });
    expect(await read({ kind: "job", id: "j2" }, at)).toEqual({
      state: "waiting",
      waitingReason: "owner",
    });
    expect(await read({ kind: "automation", id: "r1" }, at)).toMatchObject({
      state: "failed",
      summary: "Failed: Host restarted.",
    });
    expect(await read({ kind: "automation", id: "r2" }, at)).toMatchObject({ state: "done" });
    expect(await read({ kind: "job", id: "missing" }, at)).toBeUndefined();
  });

  it("tells a blocked epic what stopped its task, as the task card does", async () => {
    const f = await setup();
    await f.service.trackDirectWork(item("g1"));
    await f.put("tasks", {
      id: "c1",
      epicId: "g1",
      status: "blocked",
      stop: buildTaskStop({ code: "budget_exhausted", message: "Run budget reached." }, 1),
    });
    await f.put(
      "goals",
      epic({ status: "blocked", taskIds: ["c1"], error: "1 of 1 task blocked" }),
    );
    await f.service.tick();
    expect(await f.notices()).toMatchObject([
      { kind: "job.failed", body: "Run budget reached: Run budget reached." },
    ]);
  });

  it("reports a finished task with the recorded checks only", async () => {
    const f = await setup();
    await f.service.trackDirectWork(item("t2", "task"));
    await f.put("tasks", {
      id: "t2",
      status: "review",
      verification: {
        command: { exitCode: 0, output: "", timedOut: false },
        review: { verdict: "pass", note: "", sessionId: "s" },
      },
    });
    await f.service.tick();
    expect((await f.notices())[0].body).toBe(
      "Task is done. The verify command passed for 1 task. Independent review passed for 1 task.",
    );
  });

  it("tracks the same work once", async () => {
    const f = await setup();
    await f.service.trackDirectWork(item("g1"));
    await f.service.trackDirectWork(item("g1"));
    expect(await trackedIds(f)).toHaveLength(1);
  });

  it("keeps at most the bound, dropping terminal then oldest items", async () => {
    let now = 1_000_000;
    const f = await setup({ now: () => now });
    for (let i = 0; i < MAX_TRACKED_WORK; i++) {
      now += 1000;
      await f.service.trackDirectWork(item(`g${i}`));
    }
    await f.put("goals", epic({ id: "g5", status: "cancelled" }));
    await f.service.tick();
    now += 1000;
    await f.service.trackDirectWork(item("extra"));
    const ids = await trackedIds(f);
    expect(ids).toHaveLength(MAX_TRACKED_WORK);
    expect(ids).toContain("tracked:goal:extra");
    expect(ids).not.toContain("tracked:goal:g5");
    expect(ids).toContain("tracked:goal:g0");
  });

  it("drops terminal items after seven days", async () => {
    let now = 1_000_000;
    const f = await setup({ now: () => now });
    await f.service.trackDirectWork(item("g1"));
    await f.put("goals", epic({ status: "cancelled" }));
    await f.service.tick();
    expect(await trackedIds(f)).toHaveLength(1);
    now += TRACKED_TERMINAL_MS + 1000;
    await f.service.tick();
    expect(await trackedIds(f)).toHaveLength(0);
  });
});

describe("Jobs-mode stall recovery", () => {
  async function stalledJob(autonomy: "jobs" | "chief" | "report") {
    const now = 10_000_000;
    const manageSession = vi.fn(async (_input: { sessionId: string; reason: string }) => undefined);
    const f = await setup(
      {
        now: () => now,
        manageSession,
        createEpic: async () => ({ epicId: "goal" }),
        epicStatus: async () => ({
          status: "running",
          taskIds: [],
          sessionIds: ["s1"],
          progress: { done: 0, total: 1 },
          lastActivityAt: now - 20 * 60000,
        }),
      },
      autonomy,
    );
    vi.spyOn(f.store, "session").mockResolvedValue({
      status: "running",
      runId: "run1",
      runActivity: { runId: "run1", lastActivityAt: now - 20 * 60000 },
    } as never);
    await f.service.request(
      {
        op: "jobs.create",
        title: "Job",
        request: "Do work",
        projectId: "project",
        idempotencyKey: "stall",
      },
      "owner",
    );
    return { f, manageSession };
  }

  it("nudges a stalled worker once per stall", async () => {
    const { f, manageSession } = await stalledJob("jobs");
    await f.service.tick();
    await f.service.tick();
    await f.service.tick();
    expect(manageSession).toHaveBeenCalledTimes(1);
    expect(manageSession.mock.calls[0][0]).toMatchObject({ sessionId: "s1", reason: "nudge" });
    const activity = (await f.service.request({ op: "snapshot" }, "owner")).snapshot!.activity;
    expect(activity.filter((entry) => entry.kind === "session.nudged")).toHaveLength(1);
  });

  it("does not nudge after a Host sleep alone, but still nudges real silence", async () => {
    let now = 10_000_000,
      mono = 5_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => mono);
    try {
      const activityAt = now - 5 * 60000;
      const manageSession = vi.fn(
        async (_input: { sessionId: string; reason: string }) => undefined,
      );
      const f = await setup({
        now: () => now,
        manageSession,
        createEpic: async () => ({ epicId: "goal" }),
        epicStatus: async () => ({
          status: "running",
          taskIds: [],
          sessionIds: ["s1"],
          progress: { done: 0, total: 1 },
          lastActivityAt: activityAt,
        }),
      });
      vi.spyOn(f.store, "session").mockResolvedValue({
        status: "running",
        runId: "run1",
        runActivity: { runId: "run1", lastActivityAt: activityAt },
      } as never);
      await f.service.request(
        {
          op: "jobs.create",
          title: "Job",
          request: "Do work",
          projectId: "project",
          idempotencyKey: "sleep",
        },
        "owner",
      );
      observeSupervisionClock(f.store, now);
      await f.service.tick();
      // The machine sleeps for an hour: wall time jumps, the monotonic clock does not.
      now += 60 * 60000;
      mono += 500;
      observeSupervisionClock(f.store, now);
      await f.service.tick();
      expect(manageSession).not.toHaveBeenCalled();
      const snapshot = (await f.service.request({ op: "snapshot" }, "owner")).snapshot!;
      expect(snapshot.jobs?.some((job) => job.status === "stalled")).toBe(false);
      // Silence the Host actually observed after the wake still stalls the job.
      for (let beat = 0; beat < 11; beat++) {
        now += 60000;
        mono += 60000;
        observeSupervisionClock(f.store, now);
        await f.service.tick();
      }
      expect(manageSession).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("leaves nudges to the Chief in Chief mode and to the owner in report mode", async () => {
    for (const autonomy of ["chief", "report"] as const) {
      const { f, manageSession } = await stalledJob(autonomy);
      await f.service.tick();
      expect(manageSession).not.toHaveBeenCalled();
    }
  });

  it("admits worker recovery in Jobs and Chief modes but keeps other supervision Chief-only", async () => {
    const jobs = await setup({}, "jobs");
    expect(await jobs.service.workerRecoveryAllowed()).toBe(true);
    expect(await jobs.service.supervisionAllowed()).toBe(false);
    expect(await jobs.service.supervisionAllowed(true)).toBe(true);
    const chief = await setup({}, "chief");
    expect(await chief.service.workerRecoveryAllowed()).toBe(true);
    expect(await chief.service.supervisionAllowed()).toBe(true);
    const report = await setup({}, "report");
    expect(await report.service.workerRecoveryAllowed()).toBe(false);
  });
});

describe("done notification verification", () => {
  it("says nothing was recorded when no verification fields exist", () => {
    expect(describeVerification(undefined, [])).toBe(NO_VERIFICATION);
    expect(describeVerification({}, [{}])).toBe(NO_VERIFICATION);
  });
  it("describes only recorded results", () => {
    expect(
      describeVerification({ finalAcceptance: { status: "failed" } as never }, [
        { verification: { command: { exitCode: 1, output: "", timedOut: false } } },
        { completedWithFindings: true },
      ]),
    ).toBe(
      "The verify command failed for 1 task. 1 task finished with open findings. Final review did not accept the integrated result.",
    );
  });
  it("appends the verification line to the job summary", () => {
    expect(assistantJobNotificationBody("done", "Shipped.", undefined, 15, "Review passed.")).toBe(
      "Shipped. Review passed.",
    );
    expect(assistantJobNotificationBody("done", "", undefined, 15)).toBe(
      `Job is done. ${NO_VERIFICATION}`,
    );
  });
  it("reaches the job's done notification from the epic status", async () => {
    const f = await setup({
      createEpic: async () => ({ epicId: "goal" }),
      epicStatus: async () => ({
        status: "done",
        taskIds: [],
        sessionIds: [],
        progress: { done: 1, total: 1 },
        summary: "All shipped.",
        verification: "Final review accepted the integrated result.",
      }),
    });
    await f.service.request(
      {
        op: "jobs.create",
        title: "Job",
        request: "Do work",
        projectId: "project",
        idempotencyKey: "done",
      },
      "owner",
    );
    await f.service.tick();
    expect((await f.notices()).map((n) => [n.kind, n.body])).toEqual([
      ["job.done", "All shipped. Final review accepted the integrated result."],
    ]);
  });
});

describe("tracked desktop sessions", () => {
  const sessionItem = (id = "s1") => ({
    kind: "session" as const,
    id,
    projectId: "project",
    title: `Session ${id}`,
    requestedBy: "assistant" as const,
    notify: "done-and-attention" as const,
  });
  async function followed(clock = { now: 20_000_000 }) {
    let summary: Record<string, unknown> | undefined = { id: "s1", status: "running" };
    const f = await setup({
      now: () => clock.now,
      readSessionSummaries: async () => (summary ? [summary] : []) as never,
    });
    return {
      ...f,
      clock,
      set: (value: Record<string, unknown> | undefined) => (summary = value),
    };
  }
  const kinds = async (f: Awaited<ReturnType<typeof followed>>) =>
    (await f.notices()).map((n) => n.kind);

  it("preserves a running turn across a long index outage and announces its finish only once", async () => {
    const f = await followed();
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    f.clock.now += 12 * 3600000;
    f.set(undefined);
    await f.service.tick();
    f.clock.now += 3600000;
    await f.service.tick();
    expect(await kinds(f)).toEqual([]);
    f.set({ id: "s1", status: "idle", updatedAt: f.clock.now });
    await f.service.tick();
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.done"]);
  });
  it("expires a missing session relative to its first missing read, not the age of its work", async () => {
    const f = await followed();
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    f.clock.now += TRACKED_TERMINAL_MS + 1000;
    f.set(undefined);
    await f.service.tick();
    expect(await trackedIds(f)).toHaveLength(1);
    f.clock.now += TRACKED_TERMINAL_MS + 1000;
    await f.service.tick();
    expect(await trackedIds(f)).toEqual([]);
    expect(await kinds(f)).toEqual([]);
  });

  it("does not mistake a missing summary for a running turn before the chat starts", async () => {
    const f = await followed();
    f.set(undefined);
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    f.set({ id: "s1", status: "idle", lastActivityAt: f.clock.now - 100 });
    await f.service.tick();
    expect(await kinds(f)).toEqual([]);
    f.set({ id: "s1", status: "running" });
    await f.service.tick();
    f.set({ id: "s1", status: "idle" });
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.done"]);
  });

  it("keeps the computer awake for confirmed direct work without a call, never an idle follow", async () => {
    const keepAwake = vi.fn(async (requested: boolean) => ({
      supported: true,
      requested,
      active: requested,
    }));
    let summary: Record<string, unknown> | undefined;
    const f = await setup({
      now: () => new Date(2026, 4, 1, 12).getTime(),
      keepAwake,
      readSessionSummaries: async () => (summary ? [summary] : []) as never,
    });
    const { profile } = await f.service.request({ op: "profile.get" }, "owner");
    await f.service.request(
      {
        op: "profile.update",
        expectedVersion: profile!.version,
        patch: { keepAwakeWhileWorking: true, keepAwakeWhileAway: false },
      },
      "owner",
    );
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    expect(keepAwake).toHaveBeenLastCalledWith(false);
    summary = { id: "s1", status: "running" };
    await f.service.tick();
    await f.service.tick();
    expect(keepAwake).toHaveBeenLastCalledWith(true);
    summary = { id: "s1", status: "idle" };
    await f.service.tick();
    expect(keepAwake).toHaveBeenLastCalledWith(false);
    await f.service.trackDirectWork(item("t1", "task"));
    await f.put("tasks", { id: "t1", status: "queued", projectId: "project" });
    await f.service.tick();
    expect(keepAwake).toHaveBeenLastCalledWith(false);
    await f.put("tasks", { id: "t1", status: "running", projectId: "project" });
    await f.service.tick();
    expect(keepAwake).toHaveBeenLastCalledWith(true);
    await f.put("tasks", { id: "t1", status: "done", projectId: "project" });
    await f.service.tick();
    expect(keepAwake).toHaveBeenLastCalledWith(false);
  });

  it("emits job.done once when a desktop-only session finishes its turn", async () => {
    const f = await followed();
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    expect(await kinds(f)).toEqual([]);
    f.set({ id: "s1", status: "idle" });
    await f.service.tick();
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.done"]);
    expect((await f.notices())[0].title).toBe("Session: Session s1");
  });

  it("emits job.waiting when the session needs input", async () => {
    const f = await followed();
    await f.service.trackDirectWork(sessionItem());
    f.set({ id: "s1", status: "running", needsInput: true });
    await f.service.tick();
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.waiting"]);
  });

  it("emits job.failed when the turn failed", async () => {
    const f = await followed();
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    f.set({
      id: "s1",
      status: "idle",
      issue: "failed",
      issueTurnId: "turn1",
      issueMessage: "Boom",
    });
    await f.service.tick();
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.failed"]);
  });

  it("emits job.stalled after a running session is silent for the stall window", async () => {
    const f = await followed();
    await f.service.trackDirectWork(sessionItem());
    f.set({ id: "s1", status: "running", lastActivityAt: f.clock.now - 5 * 60000 });
    await f.service.tick();
    expect(await kinds(f)).toEqual([]);
    f.set({ id: "s1", status: "running", lastActivityAt: f.clock.now - 25 * 60000 });
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.stalled"]);
  });

  it("does not report done for a session that has not started a turn yet", async () => {
    const f = await followed();
    f.set({ id: "s1", status: "idle" });
    await f.service.trackDirectWork(sessionItem());
    for (let i = 0; i < 3; i++) {
      await f.service.tick();
      expect(await kinds(f)).toEqual([]);
    }
  });

  it("follows a second turn after the first finished", async () => {
    const f = await followed();
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    f.set({ id: "s1", status: "idle", updatedAt: 1 });
    await f.service.tick();
    f.set({ id: "s1", status: "running" });
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    f.set({ id: "s1", status: "idle", updatedAt: 2 });
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.done", "job.done"]);
  });

  it("ends the follow after the first finished turn; waiting keeps it open", async () => {
    const f = await followed();
    await f.service.trackDirectWork(sessionItem());
    f.set({ id: "s1", status: "running", needsInput: true });
    await f.service.tick();
    f.set({ id: "s1", status: "idle", updatedAt: 1 });
    await f.service.tick();
    expect((await kinds(f)).sort()).toEqual(["job.done", "job.waiting"]);
    // A later turn nobody asked to follow is not reported.
    f.set({ id: "s1", status: "running" });
    await f.service.tick();
    f.set({ id: "s1", status: "idle", updatedAt: 2 });
    await f.service.tick();
    expect((await kinds(f)).sort()).toEqual(["job.done", "job.waiting"]);
  });

  it("reads a project's session list once per tick for all its followed sessions", async () => {
    const readSessionSummaries = vi.fn(async () => [
      { id: "s1", status: "running" },
      { id: "s2", status: "running" },
    ]);
    const f = await setup({ readSessionSummaries: readSessionSummaries as never });
    await f.service.trackDirectWork(sessionItem("s1"));
    await f.service.trackDirectWork(sessionItem("s2"));
    readSessionSummaries.mockClear();
    await f.service.tick();
    expect(readSessionSummaries).toHaveBeenCalledTimes(1);
  });

  it("names the follow after the session's current title", async () => {
    const f = await followed();
    await f.service.trackDirectWork({ ...sessionItem(), title: "Session" });
    f.set({ id: "s1", status: "running", title: "Snake game" });
    await f.service.tick();
    f.set({ id: "s1", status: "idle", title: "Snake game" });
    await f.service.tick();
    expect((await f.notices())[0].title).toBe("Session: Snake game");
  });

  it("keeps reporting while the Assistant is paused", async () => {
    const f = await followed();
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    await f.service.request({ op: "pauseAll" }, "owner");
    f.set({ id: "s1", status: "idle" });
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.done"]);
  });
});

describe("tracked desktop sessions, more paths", () => {
  const sessionItem = (requestedBy: "assistant" | "owner" = "owner") => ({
    kind: "session" as const,
    id: "s1",
    projectId: "project",
    title: "Session s1",
    requestedBy,
    notify: "done-and-attention" as const,
  });
  async function followed(initial: Record<string, unknown>) {
    let summary: Record<string, unknown> | undefined = initial;
    const f = await setup({
      readSessionSummaries: async () => (summary ? [summary] : []) as never,
    });
    return { ...f, set: (value: Record<string, unknown>) => (summary = value) };
  }
  const kinds = async (f: Awaited<ReturnType<typeof followed>>) =>
    (await f.notices()).map((n) => n.kind);

  it("retains the running observation when a short turn ends before the first timer poll", async () => {
    const f = await followed({ id: "s1", status: "running" });
    // A previous admission can register a chat before its first worker starts.
    await f.service.trackDirectWork(sessionItem("assistant"));
    await f.service.followSession("project", "s1", { requestedBy: "assistant" });
    f.set({ id: "s1", status: "idle" });
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.done"]);
  });

  it("retains an accepted follow across a failed initial session listing", async () => {
    const readSessionSummaries = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([{ id: "s1", status: "running" }])
      .mockResolvedValueOnce([{ id: "s1", status: "idle" }]);
    const f = await setup({ readSessionSummaries });
    await f.service.followSession("project", "s1", { requestedBy: "assistant" });
    await f.service.tick();
    await f.service.tick();
    expect((await f.notices()).map((n) => n.kind)).toEqual(["job.done"]);
  });

  it("persists who asked for the follow", async () => {
    const f = await followed({ id: "s1", status: "running" });
    await f.service.trackDirectWork(sessionItem("assistant"));
    const row = await f.store.db
      .prepare("SELECT value FROM assistant_runtime WHERE id='tracked:session:s1'")
      .get();
    expect(JSON.parse(String(row!.value)).value).toMatchObject({
      requestedBy: "assistant",
      notify: "done-and-attention",
    });
  });

  it("reports a failed turn with its message", async () => {
    const f = await followed({ id: "s1", status: "running" });
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    f.set({ id: "s1", status: "idle", issue: "failed", issueTurnId: "t1", issueMessage: "Boom" });
    await f.service.tick();
    expect((await f.notices()).map((n) => [n.kind, n.body])).toEqual([["job.failed", "Boom"]]);
  });

  it("notifies again for a new failed turn id after re-following", async () => {
    const f = await followed({ id: "s1", status: "running" });
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    f.set({ id: "s1", status: "idle", issue: "failed", issueTurnId: "t1" });
    await f.service.tick();
    f.set({ id: "s1", status: "running" });
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    f.set({ id: "s1", status: "idle", issue: "failed", issueTurnId: "t2" });
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.failed", "job.failed"]);
  });

  it("recognizes a completed turn after a delayed follow without rearming a duplicate receipt", async () => {
    const f = await followed({ id: "s1", status: "idle", lastActivityAt: Date.now() - 1000 });
    const projectPath = (await f.service.request({ op: "projects.list" }, "owner")).projects![0]
      .path;
    const request = {
      op: "tracked.follow" as const,
      sessionId: "s1",
      projectPath,
      requestId: "voice1",
      elapsedMs: 60000,
    };
    await f.service.request(request, "owner");
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.done"]);
    f.set({ id: "s1", status: "running" });
    await f.service.request(request, "owner");
    f.set({ id: "s1", status: "idle" });
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.done"]);
    await f.service.request({ ...request, requestId: "voice2" }, "owner");
    expect(await f.service.unfollowSession("project", "s1")).toBe(true);
    await f.service.request({ ...request, requestId: "voice2" }, "owner");
    expect(await f.service.unfollowSession("project", "s1")).toBe(false);
    await expect(f.service.request({ ...request, sessionId: "other" }, "owner")).rejects.toThrow(
      /different session/,
    );
  });

  it("follows a desktop-created session by path through tracked.follow and drops it on tracked.unfollow", async () => {
    const f = await followed({ id: "s1", status: "running" });
    const projectPath = (await f.service.request({ op: "projects.list" }, "owner")).projects![0]
      .path;
    await f.service.request(
      { op: "tracked.follow", sessionId: "s1", projectPath, title: "Built by voice" },
      "owner",
    );
    await f.service.tick();
    f.set({ id: "s1", status: "idle" });
    await f.service.tick();
    expect((await f.notices()).map((n) => [n.kind, n.title])).toEqual([
      ["job.done", "Session: Built by voice"],
    ]);
    await f.service.request({ op: "tracked.follow", sessionId: "s2", projectPath }, "owner");
    await f.service.request({ op: "tracked.unfollow", sessionId: "s2", projectPath }, "owner");
    await f.service.tick();
    expect(await kinds(f)).toEqual(["job.done"]);
    await expect(
      f.service.request({ op: "tracked.follow", sessionId: "s1", projectPath: "/nope" }, "owner"),
    ).rejects.toThrow("project");
    await expect(
      f.service.request({ op: "tracked.follow", sessionId: "s1", projectPath }, "assistant"),
    ).rejects.toThrow("owner");
  });

  it("an explicit Room follow needs a live session in the project; unfollow reports what it removed", async () => {
    let summary: Record<string, unknown> | undefined;
    const f = await setup({
      readSessionSummaries: async () => (summary ? [summary] : []) as never,
    });
    await expect(f.service.followSession("project", "s1")).rejects.toThrow("not found");
    summary = { id: "s1", title: "Spoken", status: "running" };
    await f.service.followSession("project", "s1");
    expect(await f.service.unfollowSession("project", "s1")).toBe(true);
    expect(await f.service.unfollowSession("project", "s1")).toBe(false);
  });

  it("does not follow delegated, draft or archived sessions", async () => {
    const f = await followed({ id: "s1", status: "running", archived: true });
    await f.service.trackDirectWork(sessionItem());
    await f.service.tick();
    f.set({ id: "s1", status: "idle", archived: true });
    await f.service.tick();
    expect(await kinds(f)).toEqual([]);
  });
});
