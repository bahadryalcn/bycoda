import { afterEach, expect, it, vi } from "vitest";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { HostTasks } from "../tasks/service";
import { HostAutomations } from "./automations";
import type { HostAutomation } from "../../src/features/automations/model/hostAutomations";
import { registerRoomAutomationExecutor } from "../work/projectless";
import { GithubAutomationEvents } from "./github-events";

type LaunchHooks = {
  dueCandidates(now: number): Promise<HostAutomation[]>;
  eventContext(id: string, runId: string): Promise<string>;
  dispatch(): Promise<void> | undefined;
  newRun(): Promise<never>;
  dailyLimitSkip(automation: HostAutomation, runId: string, now: number): Promise<string | null>;
};

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const at = (s: string) => new Date(s).getTime();
const schedule = { scheduleKind: "daily" as const, time: "09:00", minute: 30, dayOfWeek: 1 };
const work = { id: "build", kind: "task", title: "Build", request: "Implement step two" };
const trigger = { kind: "event", event: "social.message_received" };
async function fixture() {
  const f = await setup("claude");
  const clock = { now: at("2026-10-05T08:00:00") };
  const now = () => clock.now;
  const tasks = new HostTasks(f.store, f.engine, now);
  function boot() {
    const a = new HostAutomations(f.store, f.engine, now);
    a.bindTasks(tasks);
    cleanups.push(() => a.close());
    return a;
  }
  const a = boot();
  const input = {
    id: "a",
    projectId: f.project.id,
    name: "Check",
    prompt: "Do the check",
    enabled: true,
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    isolate: false,
    review: false,
    ...schedule,
  };
  const event = {
    kind: "social.message_received" as const,
    id: "m",
    projectId: f.project.id,
    data: { title: "Old event body" },
  };
  const runs = () => a.runs("a");
  cleanups.push(async () => {
    for (const turn of f.turns) turn.finish();
    await tasks.close();
  });
  return { ...f, a, tasks, clock, now, boot, input, event, runs };
}

it.each(["disable", "delete", "reschedule"])("due snapshot does not undo owner %s", async (op) => {
  const { a, input, clock, tasks } = await fixture();
  clock.now = (await a.save(input)).nextRunAt;
  const original = (a as unknown as LaunchHooks).dueCandidates.bind(a);
  vi.spyOn(a as unknown as LaunchHooks, "dueCandidates").mockImplementationOnce(async (now) => {
    const snapshot = await original(now);
    expect(snapshot).toHaveLength(1);
    if (op === "delete") await a.delete("a");
    else
      await a.save({
        ...input,
        time: "11:00",
        enabled: op === "reschedule",
        prompt: "New instructions",
      });
    return snapshot;
  });
  await a.tick();
  expect
    .soft((await a.list()).map((x) => [x.enabled, x.prompt]))
    .toEqual(op === "delete" ? [] : [[op === "reschedule", "New instructions"]]);
  expect((await tasks.list()).map((t) => t.title)).toEqual([]);
});

it.each(["daily", "once", "continuous"])(
  "two schedulers seeing the same due %s job admit one task",
  async (kind) => {
    const { a, boot, input, clock, tasks, runs } = await fixture();
    const b = boot();
    clock.now = (
      await a.save({
        ...input,
        ...(kind === "once"
          ? { scheduleKind: "once", runAt: clock.now + 60000 }
          : kind === "continuous"
            ? { trigger: { kind: "continuous", minimumGapMinutes: 2 } }
            : {}),
      })
    ).nextRunAt;
    const both = Promise.withResolvers<void>();
    let reads = 0;
    for (const scheduler of [a, b]) {
      const hooks = scheduler as unknown as LaunchHooks;
      const read = hooks.dueCandidates.bind(scheduler);
      vi.spyOn(hooks, "dueCandidates").mockImplementationOnce(async (now) => {
        const snapshot = await read(now);
        if (++reads === 2) both.resolve();
        await both.promise;
        return snapshot;
      });
    }
    await Promise.all([a.tick(), b.tick()]);
    expect(await runs()).toHaveLength(1);
    expect(await tasks.list()).toHaveLength(1);
  },
);

it("retry after interrupted claim does not lose the occurrence", async () => {
  const { a, input, clock, boot } = await fixture();
  const due = (await a.save(input)).nextRunAt;
  clock.now = due;
  vi.spyOn(a as unknown as LaunchHooks, "newRun").mockRejectedValueOnce(
    new Error("simulated write interruption"),
  );
  await a.tick();
  await a.close();
  const b = boot();
  clock.now += 30000;
  await b.tick();
  expect((await b.runs("a")).map((r) => r.scheduledFor)).toEqual([due]);
});

it.each(["daily", "once"])(
  "restart %s after pending insert settles the unlinked occurrence",
  async (scheduleKind) => {
    const { a, input, clock, boot, runs } = await fixture();
    clock.now = (
      await a.save({
        ...input,
        scheduleKind,
        ...(scheduleKind === "once" ? { runAt: clock.now + 60000 } : {}),
      })
    ).nextRunAt;
    vi.spyOn(a as unknown as LaunchHooks, "dispatch").mockImplementationOnce(() => undefined);
    await a.tick();
    const [pending] = await runs();
    expect(pending.status).toBe("pending");
    await a.close();
    const b = boot();
    clock.now += 30000;
    await b.tick();
    const [after] = await b.runs("a");
    expect(after.id).toBe(pending.id);
    expect(after.taskId).toBeTruthy();
    await b.tick();
    expect(await b.runs("a")).toHaveLength(1);
  },
);

it("event cannot become a different project's task after editing", async () => {
  const { a, input, store, event, tasks, directory } = await fixture();
  const { mkdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const path = join(directory, "second");
  mkdirSync(path);
  const second = await store.addProject(path, "Second");
  await a.save({ ...input, trigger });
  await a.recordEvent(event);
  await expect(a.save({ ...input, projectId: second.id, prompt: "Other project" })).rejects.toThrow(
    "original project",
  );
  await a.tick();
  const created = await tasks.list();
  expect(
    created.filter((t) => t.projectId === second.id && t.prompt.includes("Old event body")),
  ).toHaveLength(0);
});

it("a late event from a disabled interval is ignored after re-enabling", async () => {
  const { a, input, clock, event, runs } = await fixture();
  expect((await a.save({ ...input, trigger, enabled: false })).nextRunAt).toBe(0);
  const happened = clock.now + 10000;
  clock.now += 60000;
  await a.save({ ...input, trigger });
  await a.recordEvent({ ...event, at: happened });
  expect(await runs()).toHaveLength(0);
  const fresh = { ...event, at: clock.now };
  clock.now += 5000;
  await a.save({ ...input, trigger, prompt: "Edited" });
  await a.recordEvent(fresh);
  await a.recordEvent(fresh);
  expect(await runs()).toHaveLength(1);
});

it("editing the prompt before the first catch-up tick preserves the missed occurrence", async () => {
  const { a, input, clock, runs } = await fixture();
  const due = (await a.save(input)).nextRunAt;
  clock.now = due + 20000;
  await a.save({ ...input, prompt: "New prompt" });
  await a.tick();
  expect((await runs()).map((r) => r.scheduledFor)).toEqual([due]);
});

it("the outbox sequence separates tasks created before and after subscribing at the same time", async () => {
  const { a, input, clock, tasks, runs, store } = await fixture();
  await a.tick();
  await tasks.save({
    id: "existing",
    title: "Prior work",
    prompt: "Do the thing",
    projectId: input.projectId,
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    maxRunMinutes: 0,
    status: "todo",
  });
  await a.save({ ...input, trigger: { kind: "event", event: "task.created" } });
  await tasks.save({
    id: "after",
    title: "New work",
    prompt: "Check",
    projectId: input.projectId,
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    maxRunMinutes: 0,
    status: "todo",
  });
  // Equal source times still have a durable transaction order.
  await a.ready;
  await store.db.prepare("UPDATE automation_event_outbox SET at=?").run(clock.now);
  await a.tick();
  const history = await runs();
  expect(history).toHaveLength(1);
  expect((await tasks.get(history[0].taskId!))?.prompt).toContain('"taskId":"after"');
});

it("a stop in the event launch window remains terminal", async () => {
  const { a, input, event, runs, tasks } = await fixture();
  await a.save({ ...input, trigger });
  await a.recordEvent(event);
  const [pending] = await runs();
  const read = (a as unknown as LaunchHooks).eventContext.bind(a);
  let status: string | undefined;
  vi.spyOn(a as unknown as LaunchHooks, "eventContext").mockImplementationOnce(async (...args) => {
    const result = await read(...args);
    status = (await a.stopRun("a", pending.id)).run.status;
    return result;
  });
  await a.tick();
  expect(status).toBe("cancelled");
  expect([(await runs())[0].status, (await tasks.list()).length]).toEqual(["cancelled", 0]);
});

it("active task cannot be orphaned by deletion between guard and commit", async () => {
  const { a, input, store, tasks } = await fixture();
  await a.save(input);
  const tx = store.transaction.bind(store);
  let taskId: string | undefined;
  vi.spyOn(store, "transaction").mockImplementationOnce(async (op) => {
    taskId = (await a.runNow("a")).taskId;
    return tx(op);
  });
  await expect(a.delete("a")).rejects.toMatchObject({ code: "automation_run_active" });
  expect(taskId).toBeTruthy();
  const task = await tasks.get(taskId!);
  expect([task?.status, (await a.list()).length]).toEqual(["queued", 1]);
});

it("a replayed GitHub item stays deduplicated after same-day pruning", async () => {
  const { a, input, clock, runs, store } = await fixture();
  const kind = "github.issue_opened" as const;
  await a.save({ ...input, trigger: { kind: "event", event: kind } });
  const event = { id: "issue-1", kind, projectId: input.projectId, at: clock.now };
  await a.recordEvent(event);
  const [first] = await runs();
  await a.stopRun("a", first.id);
  clock.now += 60000;
  await store.db
    .prepare(`WITH RECURSIVE history(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM history WHERE n < 100)
    INSERT INTO automation_runs (id, automation_id, created_at,value)
    SELECT 'newer-' || n, 'a', ?, json_object('status', 'skipped') FROM history`)
    .run(clock.now);
  await a.recordEvent({ ...event, id: "issue-2" });
  await a.stopRun("a", (await runs())[0].id);
  await a.recordEvent(event);
  expect((await runs()).filter((r) => r.status === "pending").length).toBe(0);
});

it.each(["fixed", "default"])(
  "a General job with %s choice starts without an account override",
  async (kind) => {
    const { a, input, store } = await fixture();
    const execute = vi.fn(async () => ({ text: "OK" }));
    const runtime = registerRoomAutomationExecutor(store, {
      globalRoomBinding: async () => ({ id: "room" }),
      execute,
      stop: async () => {},
      deliver: async () => {},
    });
    await a.save({
      ...input,
      projectId: "",
      isolate: undefined,
      modelChoice: { kind },
      runtimeMode: "supervised",
    });
    const run = await a.runNow("a");
    expect(run.status, run.error).toBe("running");
    await vi.waitFor(async () =>
      expect(
        (await runtime.findBySource({ kind: "automation", id: "a", occurrence: run.id }))?.state,
      ).toBe("completed"),
    );
    expect(execute).toHaveBeenCalledOnce();
  },
);

it("a General job honors a 15-minute limit over consecutive observed intervals", async () => {
  let observed = at("2026-10-05T08:00:00");
  const wall = vi.spyOn(Date, "now").mockImplementation(() => observed);
  const mono = vi.spyOn(performance, "now").mockImplementation(() => observed);
  const { a, input, store, clock, runs } = await fixture();
  const release = Promise.withResolvers<{ text: string }>();
  const execute = vi.fn(() => release.promise);
  const stop = vi.fn(async () => {});
  const runtime = registerRoomAutomationExecutor(store, {
    globalRoomBinding: async () => ({ id: "room" }),
    execute,
    stop,
    deliver: async () => {},
  });
  await a.save({
    ...input,
    projectId: "",
    isolate: undefined,
    providerAccountId: "test-account",
    maxRunMinutes: 15,
    runtimeMode: "supervised",
  });
  const run = await a.runNow("a");
  try {
    expect(run.status, run.error).toBe("running");
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    await a.tick();
    clock.now += 20 * 60000;
    observed = clock.now;
    await a.tick();
    expect(stop).not.toHaveBeenCalled();
    for (let i = 0; i < 34; i++) {
      if (i === 29) expect(stop).not.toHaveBeenCalled();
      await a.tick();
      await runtime.reconcile();
      clock.now += 30000;
      observed = clock.now;
    }
    expect((await runs())[0].maxRunMinutes).toBe(15);
    expect(stop).toHaveBeenCalledOnce();
    expect((await runs())[0].status).toBe("running");
  } finally {
    wall.mockRestore();
    mono.mockRestore();
    release.resolve({ text: "done" });
    if (execute.mock.calls.length)
      await vi.waitFor(
        async () =>
          expect(
            (await runtime.findBySource({ kind: "automation", id: "a", occurrence: run.id }))
              ?.state,
          ).toBe("completed"),
        { timeout: 3000 },
      );
  }
  await a.tick();
  expect((await runs())[0]).toMatchObject({
    status: "failed",
    error: expect.stringContaining("time limit"),
  });
});

it("repairs an older pending occurrence from its exact task receipt without running twice", async () => {
  const { a, input, boot, store, tasks } = await fixture();
  await a.save(input);
  const initial = await a.runNow("a");
  await a.close();
  await store.db
    .prepare("UPDATE automation_runs SET value=json_remove(value,'$.taskId') WHERE id=?")
    .run(initial.id);
  const b = boot();
  await b.tick();
  expect(await b.runs("a")).toMatchObject([
    { id: initial.id, taskId: initial.taskId, status: "pending" },
  ]);
  expect((await tasks.list()).map((task) => task.id)).toEqual([initial.taskId]);
});

it("upgrades pending history without replaying unproven work or losing event data", async () => {
  const { a, boot, input, store, tasks, clock } = await fixture();
  await a.save(input);
  await a.close();
  await store.db.exec(`
    DROP TRIGGER automation_dispatch_done;
    DROP TABLE automation_dispatches;
    DROP TABLE automation_subscriptions;
    ALTER TABLE automation_events DROP COLUMN recorded_at;
    INSERT INTO automation_events VALUES ('a','old','github.issue_opened',NULL,'legacy','{}');
  `);
  await store.db.prepare("INSERT INTO automation_runs VALUES ('legacy','a',?,?)").run(
    clock.now,
    JSON.stringify({
      id: "legacy",
      automationId: "a",
      status: "pending",
      trigger: "manual",
      createdAt: clock.now,
      scheduledFor: clock.now,
    }),
  );
  const b = boot();
  const peer = boot();
  await Promise.all([b.ready, peer.ready]);
  await peer.close();
  await b.tick();
  expect(await b.runs("a")).toMatchObject([
    { id: "legacy", status: "failed", error: expect.stringContaining("cannot be resumed") },
  ]);
  expect(await tasks.list()).toEqual([]);
  expect(
    await store.db
      .prepare("SELECT data,recorded_at FROM automation_events WHERE event_id='old'")
      .get(),
  ).toMatchObject({ data: "{}", recorded_at: null });
  await b.close();
  const c = boot();
  await c.tick();
  expect(await c.runs("a")).toHaveLength(1);
  expect((await c.runNow("a")).taskId).toBeTruthy();
});

it("an accepted event must not execute an unrelated new recipe", async () => {
  const { a, input, event, tasks, runs, boot } = await fixture();
  await a.save({ ...input, trigger });
  await a.recordEvent(event);
  await a.save({ ...input, recipe: { version: 1, steps: [work] } });
  await a.close();
  await boot().tick();
  const fromEvent = (await runs()).find((r) => r.trigger === "event");
  expect(fromEvent?.recipe?.steps.map((s) => s.title) ?? []).not.toContain("Build");
  expect((await tasks.list()).map((t) => t.title)).toEqual(["Check"]);
});

it("enabling a second watcher does not replay issues opened during its pause", async () => {
  const { a, input, clock, store, now, runs } = await fixture();
  const spec = { ...input, trigger: { kind: "event", event: "github.issue_opened" } };
  await a.save({ ...spec, id: "sibling" });
  await a.save({ ...spec, enabled: false });
  const item = {
    number: 5,
    title: "Old",
    url: "https://github.com/example/project/issues/5",
    createdAt: new Date(clock.now + 30000).toISOString(),
  };
  const watcher = new GithubAutomationEvents(
    store,
    async () => JSON.stringify([item]),
    (e, ids) => a.recordEvent(e, ids),
    now,
  );
  await watcher.poll(await a.list());
  clock.now += 60000;
  await watcher.poll(await a.list());
  expect((await a.runs("sibling")).length).toBe(1);
  expect(await runs()).toHaveLength(0);
  await a.save(spec);
  clock.now += 60000;
  await watcher.poll(await a.list());
  expect((await runs()).length).toBe(0);
});

it("same-day budget survives pruning after a cancelled queued run", async () => {
  const { a, input, clock, runs, store } = await fixture();
  const saved = await a.save({ ...input, maxRunsPerDay: 1 });
  const initial = await a.runNow("a");
  await a.stopRun("a", initial.id);
  const row = (await runs())[0];
  expect(row.status).toBe("cancelled");
  const count = () => (a as unknown as LaunchHooks).dailyLimitSkip(saved, "new", clock.now);
  const before = await count();
  expect(before).toContain("limit of 1");
  clock.now += 60000;
  await store.db
    .prepare(`WITH RECURSIVE history(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM history WHERE n < 100)
    INSERT INTO automation_runs (id, automation_id, created_at,value)
    SELECT 'newer-' || n, 'a', ?, json_object('status', 'skipped') FROM history`)
    .run(clock.now);
  clock.now = at("2026-10-05T09:00:10");
  await a.tick();
  expect((await runs())[0].status).toBe("skipped");
  expect(await count()).toBe(before);
  clock.now += 86400000;
  expect(await count()).toBeNull();
});
