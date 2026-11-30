import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SendTurnInput } from "../../src/integrations/harness/core/types";
import type { HostProvider } from "../providers/providers";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { HostTasks } from "./service";
import { HostAutomations } from "../automations/automations";
import { HostStewards } from "../stewards/stewards";
if (process.platform === "win32") vi.setConfig({ testTimeout: 60000 });
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  } finally {
    vi.restoreAllMocks();
  }
});
async function started(host: ReturnType<typeof boot>) {
  await host.engine.ready;
  await host.tasks.ready;
  await host.automations.ready;
  await host.stewards.bindAutomations(host.automations);
}
/** A Host process: its own store handle, engine, scheduler and fake provider on one data file. */
function boot(root: string, directory: string, clock: { now: number }) {
  const store = new HostStore(join(root, "host.db"));
  const turns: Array<{ input: SendTurnInput; finish: () => void }> = [];
  const provider: HostProvider = {
    send: vi.fn(
      (input) =>
        new Promise<void>((finish) => {
          turns.push({ input, finish });
        }),
    ),
    cancel: vi.fn(async (sessionId) => {
      turns.findLast((turn) => turn.input.sessionId === sessionId)?.finish();
    }),
    stop: vi.fn(async (sessionId) => {
      turns.findLast((turn) => turn.input.sessionId === sessionId)?.finish();
    }),
    bind: vi.fn(),
    approve: vi.fn(),
    answer: vi.fn(),
  };
  const engine = new HostEngine(store, { claude: provider });
  const tasks = new HostTasks(store, engine, () => clock.now);
  const automations = new HostAutomations(store, engine, () => clock.now);
  automations.bindTasks(tasks);
  const stewards = new HostStewards(store, engine, tasks, () => clock.now);
  let open = true;
  const stop = async () => {
    if (!open) return;
    open = false;
    await stewards.close();
    await automations.close();
    await tasks.close();
    await engine.close();
    await store.close();
  };
  cleanups.push(async () => {
    for (const turn of turns) turn.finish();
    await stop();
  });
  return { store, engine, tasks, automations, stewards, provider, turns, directory, stop };
}
async function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "bycoda-restart-")));
  const directory = join(root, "workspace");
  mkdirSync(directory);
  cleanups.push(async () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const clock = { now: new Date("2026-11-30T12:00:00").getTime() };
  vi.spyOn(Date, "now").mockImplementation(() => clock.now);
  const first = boot(root, directory, clock);
  const project = await first.store.addProject(directory, "Restart fixture");
  const input = (overrides: Record<string, unknown> = {}) => ({
    id: "work",
    title: "Prepare the report",
    prompt: "Prepare the requested report",
    projectId: project.id,
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    maxRunMinutes: 0,
    isolate: false,
    review: false,
    ...overrides,
  });
  /** The normal startup of a Host on the same data, then one scheduler pass. */
  const restart = async (previous: ReturnType<typeof boot>) => {
    await previous.stop();
    clock.now += 60_000;
    const next = boot(root, directory, clock);
    await started(next);
    return next;
  };
  /** One scheduler pass of every service, as the Host's timers run them. */
  const pass = async (host: ReturnType<typeof boot>) => {
    await host.automations.tick();
    await host.tasks.tick();
    await host.tasks.idle();
    await host.automations.tick();
  };
  await started(first);
  const automationInput = (overrides: Record<string, unknown> = {}) => ({
    id: "nightly",
    name: "Nightly audit",
    prompt: "Review the repository",
    projectId: project.id,
    harness: "claude",
    model: "claude:test",
    modelSettings: {},
    runtimeMode: "auto",
    isolate: false,
    scheduleKind: "daily",
    minute: 0,
    time: "09:00",
    dayOfWeek: 1,
    maxRunMinutes: 0,
    maxRunsPerDay: 0,
    enabled: true,
    review: false,
    ...overrides,
  });
  return { first, project, input, automationInput, restart, pass, clock };
}
describe("a Host restart and running work", () => {
  it("keeps a task the owner stopped stopped: no provider call, nothing started twice", async () => {
    const f = await fixture();
    await f.first.tasks.save(f.input());
    await f.pass(f.first);
    await vi.waitFor(() => expect(f.first.turns).toHaveLength(1), { timeout: 10000 });
    await f.first.tasks.move("work", "blocked");
    await vi.waitFor(
      async () => {
        const stopped = await f.first.tasks.get("work");
        expect((await f.first.store.session(stopped!.sessionId!)).status).toBe("idle");
      },
      { timeout: 10000 },
    );
    expect(await f.first.tasks.get("work")).toMatchObject({
      status: "blocked",
      stop: { code: "owner_stopped" },
    });
    const second = await f.restart(f.first);
    await f.pass(second);
    f.clock.now += 60_000;
    await f.pass(second);
    expect(second.provider.send).not.toHaveBeenCalled();
    expect(second.turns).toHaveLength(0);
    expect(await second.tasks.get("work")).toMatchObject({
      status: "blocked",
      stop: { code: "owner_stopped" },
    });
  });
  it("continues a task the Host stopped on its own session, exactly once", async () => {
    const f = await fixture();
    await f.first.tasks.save(f.input());
    await f.pass(f.first);
    await vi.waitFor(() => expect(f.first.turns).toHaveLength(1), { timeout: 10000 });
    const sessionId = (await f.first.tasks.get("work"))!.sessionId!;
    const second = await f.restart(f.first);
    expect((await second.store.session(sessionId)).status).toBe("interrupted");
    for (let index = 0; index < 3; index += 1) {
      f.clock.now += 60_000;
      await f.pass(second);
    }
    await vi.waitFor(() => expect(second.turns).toHaveLength(1), { timeout: 10000 });
    expect(second.turns[0]!.input.sessionId).toBe(sessionId);
    expect(second.provider.send).toHaveBeenCalledTimes(1);
    expect(await second.tasks.get("work")).toMatchObject({ status: "running", sessionId });
  });
});
describe("a Host restart and running automations and stewards", () => {
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  /** Starts a run of the automation and waits for its worker turn to reach the provider. */
  const startAutomationRun = async (f: Fixture) => {
    await f.first.automations.save(f.automationInput());
    const pending = await f.first.automations.runNow("nightly");
    if (pending.taskId) await f.first.tasks.startTask(pending.taskId);
    await f.pass(f.first);
    await vi.waitFor(() => expect(f.first.turns).toHaveLength(1), { timeout: 10000 });
    return pending;
  };
  const sessionSettled = async (host: Fixture["first"], sessionId: string) =>
    await vi.waitFor(
      async () => expect((await host.store.session(sessionId)).status).toBe("idle"),
      { timeout: 10000 },
    );
  it("keeps an automation run the owner stopped stopped: no provider call, no second run", async () => {
    const f = await fixture();
    const pending = await startAutomationRun(f);
    const sessionId = f.first.turns[0]!.input.sessionId;
    await f.first.automations.stopRun("nightly", pending.id);
    await sessionSettled(f.first, sessionId);
    await f.pass(f.first);
    const before = (await f.first.automations.runs("nightly")).map((run) => run.status);
    expect(before).toHaveLength(1);
    const second = await f.restart(f.first);
    for (let index = 0; index < 2; index += 1) {
      f.clock.now += 60_000;
      await f.pass(second);
    }
    expect(second.provider.send).not.toHaveBeenCalled();
    expect((await second.automations.runs("nightly")).map((run) => run.status)).toEqual(before);
  });
  it("continues the same automation run's task once after a Host stop, and starts no second run", async () => {
    const f = await fixture();
    const pending = await startAutomationRun(f);
    const sessionId = f.first.turns[0]!.input.sessionId;
    const second = await f.restart(f.first);
    for (let index = 0; index < 3; index += 1) {
      f.clock.now += 60_000;
      await f.pass(second);
    }
    await vi.waitFor(() => expect(second.turns).toHaveLength(1), { timeout: 10000 });
    expect(second.turns[0]!.input.sessionId).toBe(sessionId);
    expect(second.provider.send).toHaveBeenCalledTimes(1);
    const runs = await second.automations.runs("nightly");
    expect(runs.map((run) => run.id)).toEqual([pending.id]);
  });
  it("keeps a steward scan the owner stopped stopped, with no new scan after a restart", async () => {
    const f = await fixture();
    await f.first.stewards.save({
      id: "steward",
      projectId: f.project.id,
      enabled: true,
      harness: "claude",
      model: "claude:test",
      modelSettings: {},
      runtimeMode: "auto",
      isolate: false,
      scheduleKind: "daily",
      minute: 0,
      time: "09:00",
      dayOfWeek: 1,
      focus: "follow docs/ROADMAP.md",
    });
    await f.first.stewards.runNow("steward");
    await f.pass(f.first);
    await vi.waitFor(() => expect(f.first.turns).toHaveLength(1), { timeout: 10000 });
    const sessionId = f.first.turns[0]!.input.sessionId;
    await f.first.stewards.stopRun("steward");
    await sessionSettled(f.first, sessionId);
    await f.pass(f.first);
    const automationId = (await f.first.automations.list()).find(
      (item) => item.template?.sourceStewardId === "steward",
    )!.id;
    const before = (await f.first.automations.runs(automationId)).map((run) => run.status);
    expect(before).toHaveLength(1);
    const second = await f.restart(f.first);
    for (let index = 0; index < 2; index += 1) {
      f.clock.now += 60_000;
      await f.pass(second);
    }
    expect(second.provider.send).not.toHaveBeenCalled();
    expect((await second.automations.runs(automationId)).map((run) => run.status)).toEqual(before);
  });
});
