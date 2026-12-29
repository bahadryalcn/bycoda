import { createHostModelRoutingService, hostModelRoutingService } from "../model-routing/runtime";
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostProvider } from "../providers/providers";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { HostAutomations } from "./automations";
import { HostTasks } from "../tasks/service";

if (process.platform === "win32") vi.setConfig({ testTimeout: 60000 });
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const DAY = 86_400_000;

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-automations-once-"));
  const store = new HostStore(join(directory, "host.db"));
  const project = await store.addProject(directory, "Test");
  createHostModelRoutingService({
    store,
    catalog: async () => ({ models: {} }),
    readLimits: async () => {
      throw new Error("Unexpected quota read");
    },
    command: async () => "unused",
  });
  const sent: unknown[] = [];
  /** Set before a run to keep its turn going until it is stopped. */
  const turn: { held: boolean; end?: () => void } = { held: false };
  const provider: HostProvider = {
    send: vi.fn(
      (input) =>
        new Promise<void>((resolve) => {
          sent.push(input);
          if (turn.held) turn.end = resolve;
          else resolve();
        }),
    ),
    cancel: vi.fn(async () => turn.end?.()),
    stop: vi.fn(async () => turn.end?.()),
    bind: vi.fn(),
    approve: vi.fn(),
    answer: vi.fn(),
  };
  const engine = new HostEngine(store, { claude: provider });
  vi.spyOn(engine.checkpoints, "begin").mockResolvedValue(undefined);
  vi.spyOn(engine.checkpoints, "finish").mockResolvedValue();
  const clock = { now: new Date("2026-10-05T08:00:00").getTime() };
  const automations = new HostAutomations(store, engine, () => clock.now);
  // Automation runs execute as canonical Tasks, so a tick also has to admit them.
  const tasks = new HostTasks(store, engine, () => clock.now);
  automations.bindTasks(tasks);
  const tickAutomations = automations.tick.bind(automations);
  automations.tick = async () => {
    await tickAutomations();
    for (const run of await automations.runs("once")) {
      if (!run.taskId || run.status !== "pending") continue;
      const task = await tasks.get(run.taskId);
      if (task?.status === "todo") await tasks.startTask(task.id);
    }
    await tasks.tick();
    await tasks.idle();
    await tickAutomations();
  };
  cleanups.push(async () => {
    await automations.close();
    await tasks.close();
    await engine.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const input = (overrides: Record<string, unknown> = {}) => ({
    id: "once",
    name: "One time",
    prompt: "Do it",
    projectId: project.id,
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    isolate: false,
    // Reviewed by default; its reviewer turn would race the counts of sent worker turns below.
    review: false,
    scheduleKind: "once",
    runAt: RUN_AT,
    minute: 0,
    time: "09:00",
    dayOfWeek: 4,
    maxRunMinutes: 0,
    maxRunsPerDay: 0,
    enabled: true,
    ...overrides,
  });
  return { automations, clock, input, sent, store, tasks, turn };
}
/** Three days after the fixture's clock starts. */
const RUN_AT = new Date("2026-10-08T09:00:00").getTime();

it("runs a one-time automation once at its time and then turns itself off", async () => {
  const f = await setup();
  await f.automations.save(f.input());
  expect((await f.automations.list())[0].nextRunAt).toBe(RUN_AT);
  // A day later, at its daily time, it must not fire early.
  f.clock.now += DAY + 3_600_000;
  await f.automations.tick();
  expect(f.sent).toHaveLength(0);
  f.clock.now = RUN_AT + 1000;
  await f.automations.tick();
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect((await f.automations.list())[0]).toMatchObject({ enabled: false, scheduleKind: "once" });
  f.clock.now += 2 * DAY;
  await f.automations.tick();
  await f.automations.tick();
  expect(f.sent).toHaveLength(1);
  expect(await f.automations.runs("once")).toHaveLength(1);
});

it("rejects a past, too-distant or missing run time", async () => {
  const f = await setup();
  await expect(f.automations.save(f.input({ runAt: f.clock.now - 1 }))).rejects.toThrow("future");
  await expect(f.automations.save(f.input({ runAt: f.clock.now + 400 * DAY }))).rejects.toThrow(
    "one year",
  );
  await expect(f.automations.save(f.input({ runAt: undefined }))).rejects.toThrow("run time");
  await expect(f.automations.save(f.input({ scheduleKind: "daily" }))).rejects.toThrow("run time");
});

it("runs a one-time occurrence a tick late when missed runs are not caught up", async () => {
  const f = await setup();
  await f.automations.save(f.input({ missedRunGraceMinutes: 0 }));
  f.clock.now = RUN_AT + 12_000;
  await f.automations.tick();
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect((await f.automations.runs("once"))[0].status).not.toBe("skipped");
});

it("keeps an overdue one-time occurrence exact and closes it as missed", async () => {
  const f = await setup();
  await f.automations.save(f.input({ missedRunGraceMinutes: 10 }));
  f.clock.now = RUN_AT + 2 * DAY;
  await f.automations.tick();
  expect(await f.automations.runs("once")).toMatchObject([
    {
      scheduledFor: RUN_AT,
      status: "skipped",
      error: "Skipped: missed while this machine was off.",
    },
  ]);
  expect((await f.automations.list())[0]).toMatchObject({ enabled: false, scheduleKind: "once" });
  await f.automations.tick();
  expect(await f.automations.runs("once")).toHaveLength(1);
  expect(f.sent).toHaveLength(0);
});

it("keeps its time through a pause edit and never turns into a recurring schedule", async () => {
  const f = await setup();
  await f.automations.save(f.input());
  await f.automations.save(f.input({ enabled: false }));
  await f.automations.save(f.input({ enabled: true }));
  expect((await f.automations.list())[0].nextRunAt).toBe(RUN_AT);
  await f.automations.save(f.input({ runAt: RUN_AT + DAY }));
  expect((await f.automations.list())[0].nextRunAt).toBe(RUN_AT + DAY);
  f.clock.now = RUN_AT + DAY + 1000;
  await f.automations.tick();
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  // Turning a finished one-time automation on again needs a new time; it stays one-time.
  await expect(f.automations.save(f.input({ runAt: RUN_AT + DAY }))).rejects.toThrow("future");
  await f.automations.save(f.input({ runAt: RUN_AT + DAY, enabled: false }));
  expect((await f.automations.list())[0]).toMatchObject({ enabled: false, scheduleKind: "once" });
});

it("keeps the arming while the previous run is going, without a skipped row per tick", async () => {
  const f = await setup();
  await f.automations.save(f.input());
  f.turn.held = true;
  const manual = await f.automations.runNow("once");
  f.clock.now = RUN_AT + 1000;
  await f.automations.tick();
  await f.automations.tick();
  expect((await f.automations.runs("once")).map((run) => run.id)).toEqual([manual.id]);
  expect((await f.automations.list())[0].enabled).toBe(true);
  // A Stop that lands while the run's turn changes is refused; the owner presses it again.
  f.turn.held = false;
  await vi.waitFor(() => f.automations.stopRun("once", manual.id), { timeout: 10_000 });
  // The stopped run settles over the next ticks; then the one-time occurrence starts.
  await vi.waitFor(
    async () => {
      await f.automations.tick();
      expect((await f.automations.runs("once"))[0]).toMatchObject({
        trigger: "scheduled",
        scheduledFor: RUN_AT,
        taskId: expect.any(String),
      });
    },
    { timeout: 20_000 },
  );
  expect(await f.automations.runs("once")).toHaveLength(2);
  expect((await f.automations.list())[0].enabled).toBe(false);
});

it("does not leave a one-time occurrence pending when its task cannot be created", async () => {
  const f = await setup();
  await f.automations.save(f.input());
  const save = f.tasks.save.bind(f.tasks);
  const failing = vi.spyOn(f.tasks, "save").mockImplementation(async (input) => {
    if (String((input as { id?: unknown }).id).startsWith("automation-"))
      throw new Error("Injected task failure");
    return await save(input);
  });
  f.clock.now = RUN_AT + 1000;
  await f.automations.tick();
  failing.mockRestore();
  await f.automations.tick();
  const runs = await f.automations.runs("once");
  const started = runs.some((run) => run.taskId);
  const failed = runs.some((run) => run.status === "failed" && run.error?.includes("Injected"));
  expect(started || failed).toBe(true);
  expect(runs.some((run) => run.status === "pending" && !run.taskId)).toBe(false);
});

it("closes a one-time occurrence skipped at the daily run limit", async () => {
  const f = await setup();
  await f.automations.save(f.input({ maxRunsPerDay: 1 }));
  f.clock.now = RUN_AT - 3_600_000;
  const manual = await f.automations.runNow("once");
  await f.automations.stopRun("once", manual.id);
  f.clock.now = RUN_AT + 1000;
  await vi.waitFor(async () => {
    await f.automations.tick();
    expect((await f.automations.runs("once"))[0]).toMatchObject({
      trigger: "scheduled",
      status: "skipped",
      error: expect.stringContaining("limit"),
    });
  });
  expect((await f.automations.list())[0]).toMatchObject({ enabled: false, scheduleKind: "once" });
});

it("keeps the arming when the host is stopping and runs on the next tick", async () => {
  const f = await setup();
  await f.automations.save(f.input());
  f.clock.now = RUN_AT + 1000;
  const service = f.automations as unknown as { closing: boolean };
  const dailyLimit = vi
    .spyOn(f.automations as unknown as { dailyLimitSkip(): Promise<null> }, "dailyLimitSkip")
    .mockImplementationOnce(async () => {
      service.closing = true;
      return null;
    });
  await f.automations.tick();
  service.closing = false;
  dailyLimit.mockRestore();
  expect((await f.automations.runs("once"))[0]).toMatchObject({
    status: "skipped",
    error: "Skipped: the host is stopping.",
  });
  expect((await f.automations.list())[0]).toMatchObject({ enabled: true, nextRunAt: RUN_AT });
  await f.automations.tick();
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect((await f.automations.list())[0].enabled).toBe(false);
});

it("records an exhausted one-time run as skipped and rearms it at the quota reset", async () => {
  const f = await setup();
  const resolve = vi.spyOn(hostModelRoutingService(f.store), "resolve").mockResolvedValue({
    ok: false,
    reason: "noEligibleEntry",
    skipped: [{ entryId: "entry", reason: "belowLimit" }],
    nextResetAt: f.clock.now + 120_000,
  });
  await f.automations.save(
    f.input({ modelChoice: { kind: "default" }, runAt: f.clock.now + 1000 }),
  );
  f.clock.now += 1000;
  await f.automations.tick();
  expect((await f.automations.runs("once"))[0]).toMatchObject({
    status: "skipped",
    reason: "no_eligible_model",
    error: expect.stringContaining("belowLimit"),
  });
  expect((await f.automations.list())[0]).toMatchObject({
    enabled: true,
    nextRunAt: f.clock.now + 119_000,
  });
  expect(f.sent).toHaveLength(0);
  resolve.mockResolvedValue({ ok: false, reason: "notConfigured", skipped: [] });
  f.clock.now += 119_000;
  await f.automations.tick();
  await vi.waitFor(() => expect(f.sent).toHaveLength(1));
  expect((await f.automations.list())[0].enabled).toBe(false);
});
