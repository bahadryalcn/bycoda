import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SendTurnInput } from "../../src/integrations/harness/core/types";
import type { HostProvider } from "../providers/providers";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { HostTasks } from "./service";
import type { TaskContext } from "./context";

if (process.platform === "win32") vi.setConfig({ testTimeout: 60000 });
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  } finally {
    vi.restoreAllMocks();
  }
});

async function setup() {
  const fixture = realpathSync.native(mkdtempSync(join(tmpdir(), "bycoda-wakeups-")));
  const directory = join(fixture, "workspace");
  mkdirSync(directory);
  const store = new HostStore(join(fixture, "host.db"));
  const project = await store.addProject(directory, "Wake-up fixture");
  const turns: Array<{ input: SendTurnInput; finish: () => void }> = [];
  /** Runs inside a turn's own async context, before the provider holds the turn open. */
  const hooks: { beforeSend?: (input: SendTurnInput) => Promise<void> } = {};
  const provider: HostProvider = {
    send: vi.fn(async (input) => {
      await hooks.beforeSend?.(input);
      return new Promise<void>((finish) => {
        turns.push({ input, finish });
      });
    }),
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
  // No start(): the 30 s timer never runs, so only an explicit or event-driven tick can wake the board.
  const tasks = new HostTasks(store, engine);
  const input = (overrides: Record<string, unknown> = {}) => ({
    id: "wake-task",
    title: "Wake-up task",
    prompt: "Do the work",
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
  const task = async (id = "wake-task") => (await tasks.get(id))!;
  cleanups.push(async () => {
    for (const turn of turns) turn.finish();
    await engine.close();
    await tasks.close();
    await store.close();
    rmSync(fixture, { recursive: true, force: true, maxRetries: 5 });
  });
  return { store, project, turns, hooks, engine, tasks, input, task };
}

const gate = () => Promise.withResolvers<void>();

describe("task scheduler wake-ups", () => {
  it.each(["pause", "delete", "edit"])(
    "does not undo a concurrent %s during a capacity check",
    async (action) => {
      const s = await setup();
      const task = await s.tasks.save(s.input());
      s.tasks.crewCanStart = async () => {
        if (action === "pause") await s.tasks.move(task.id, "todo");
        if (action === "delete") await s.tasks.delete(task.id);
        if (action === "edit") await s.tasks.save(s.input({ title: "Revised" }));
        return false;
      };
      await s.tasks.tick();
      s.tasks.crewCanStart = async () => true;
      await s.tasks.tick();
      const latest = await s.task();
      if (action === "delete") expect(latest).toBeUndefined();
      else if (action === "pause") expect(latest.status).toBe("todo");
      else expect(latest).toMatchObject({ status: "running", title: "Revised" });
      if (action !== "edit") expect(s.turns).toHaveLength(0);
    },
  );

  it("clears the old daily wait at midnight even when another run fills the last slot", async () => {
    let now = new Date("2026-12-31T23:59:45").getTime();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const s = await setup();
    await s.tasks.save(s.input());
    const other = await s.tasks.save(s.input({ id: "other" }));
    const context = s.tasks as unknown as TaskContext;
    const wait = {
      code: "model_quota" as const,
      retryAt: now + 3600000,
      message: "No model available",
    };
    await context.write({ ...other, wait });
    vi.spyOn(s.tasks.limits, "reached").mockResolvedValueOnce(true).mockResolvedValue(false);
    await s.tasks.tick();
    expect((await s.task()).wait?.code).toBe("daily_limit");
    expect((await s.task("other")).wait).toEqual(wait);
    now += 30000;
    s.tasks.trackExternalRuns(() => 100);
    await s.tasks.tick();
    expect((await s.task()).wait).toBeUndefined();
    expect((await s.task("other")).wait).toEqual(wait);
    expect(s.turns).toHaveLength(0);
  });

  it("waits for a forward reference, then starts after the prerequisite finishes", async () => {
    const s = await setup();
    await s.tasks.save(s.input({ dependsOn: ["future"] }));
    await s.tasks.tick();
    expect(await s.task()).toMatchObject({
      status: "queued",
      wait: { code: "dependency", waitsOn: { taskId: "future" } },
    });
    expect(s.turns).toHaveLength(0);
    await s.tasks.save(s.input({ id: "future", status: "todo" }));
    await s.tasks.move("future", "done");
    await s.tasks.tick();
    expect((await s.task()).status).toBe("running");
  });

  it.each(["reopen", "redeliver", "unmerged"])(
    "defers a worker if its prerequisite changes during preparation (%s)",
    async (change) => {
      const s = await setup();
      await s.tasks.save(s.input({ id: "parent", status: "todo" }));
      const parent = await s.tasks.move("parent", "done");
      await s.tasks.save(s.input({ dependsOn: ["parent"] }));
      const context = s.tasks as unknown as TaskContext;
      const prepare = context.workingCopy.bind(context);
      vi.spyOn(context, "workingCopy").mockImplementationOnce(async (task) => {
        const ready = await prepare(task);
        if (change === "reopen") await s.tasks.move("parent", "todo");
        else if (change === "redeliver")
          await context.write({ ...parent, deliveredCommit: "new-head" });
        else await context.write({ ...parent, branch: "pending", merged: false });
        return ready;
      });
      await s.tasks.tick();
      expect((await s.task()).status).toBe("queued");
      expect(s.turns).toHaveLength(0);
    },
  );

  it("rechecks a reopened prerequisite at provider dispatch and retries after completion", async () => {
    const s = await setup();
    await s.tasks.save(s.input({ id: "parent", status: "todo" }));
    await s.tasks.move("parent", "done");
    await s.tasks.save(s.input({ dependsOn: ["parent"] }));
    const context = s.tasks as unknown as TaskContext;
    const admit = context.admitCommand!;
    let reopened = false;
    context.admitCommand = (admission, work) =>
      admit(
        {
          ...admission,
          check: async (stage) => {
            if (!reopened && stage.phase === "provider") {
              reopened = true;
              await s.tasks.move("parent", "todo");
            }
            await admission.check(stage);
          },
        },
        work,
      );
    await s.tasks.tick();
    await vi.waitFor(
      async () => {
        expect(reopened).toBe(true);
        expect(await s.task()).toMatchObject({ status: "queued", wait: { code: "dependency" } });
      },
      { timeout: 10000 },
    );
    expect(s.turns).toHaveLength(0);
    await s.tasks.move("parent", "done");
    await s.tasks.tick();
    await vi.waitFor(() => expect(s.turns).toHaveLength(1), { timeout: 10000 });
  });

  it("runs exactly one more pass for ticks requested while a pass is running", async () => {
    const s = await setup();
    await s.tasks.ready;
    const release = gate();
    const entered = gate();
    let passes = 0;
    vi.spyOn(s.tasks as unknown as { work(): Promise<void> }, "work").mockImplementation(
      async () => {
        passes++;
        if (passes === 1) {
          entered.resolve();
          await release.promise;
        }
      },
    );
    const first = s.tasks.tick();
    await entered.promise;
    // A task saved after this pass took its snapshot asks for a tick; three requests make one rerun.
    const joined = [s.tasks.tick(), s.tasks.tick(), s.tasks.tick()];
    expect(passes).toBe(1);
    release.resolve();
    await Promise.all([first, ...joined]);
    expect(passes).toBe(2);
    await s.tasks.idle();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(passes).toBe(2);
  });

  it("starts a task saved during a pass without waiting for the next timer tick", async () => {
    const s = await setup();
    await s.tasks.ready;
    const release = gate();
    const entered = gate();
    const original = (s.tasks as unknown as { work(): Promise<void> }).work.bind(s.tasks);
    let passes = 0;
    vi.spyOn(s.tasks as unknown as { work(): Promise<void> }, "work").mockImplementation(
      async () => {
        passes++;
        // The first pass reads its snapshot, then stalls; the new task is not in it.
        if (passes === 1) {
          await original();
          entered.resolve();
          await release.promise;
          return;
        }
        await original();
      },
    );
    const first = s.tasks.tick();
    await entered.promise;
    await s.tasks.save(s.input({ status: "queued" }));
    const second = s.tasks.tick();
    release.resolve();
    await Promise.all([first, second]);
    await vi.waitFor(() => expect(s.turns).toHaveLength(1), { timeout: 10000 });
    expect(passes).toBe(2);
    expect(await s.task()).toMatchObject({ status: "running" });
  });

  it("settles a task when its run ends, without any tick or timer", async () => {
    const s = await setup();
    await s.tasks.save(s.input({ status: "queued" }));
    await s.tasks.tick();
    await vi.waitFor(() => expect(s.turns).toHaveLength(1), { timeout: 10000 });
    expect(await s.task()).toMatchObject({ status: "running" });
    s.turns[0].finish();
    // It passes through `verifying` first.
    await vi.waitFor(async () => expect((await s.task()).status).toBe("done"), { timeout: 10000 });
    expect((await s.task()).stop).toBeUndefined();
  });

  it("starts the dependent task as soon as its dependency's run ends", async () => {
    const s = await setup();
    await s.tasks.save(s.input({ id: "first", title: "First", status: "queued" }));
    await s.tasks.save(
      s.input({ id: "second", title: "Second", status: "queued", dependsOn: ["first"] }),
    );
    await s.tasks.tick();
    await vi.waitFor(() => expect(s.turns).toHaveLength(1), { timeout: 10000 });
    expect(await s.task("second")).toMatchObject({ status: "queued" });
    s.turns[0].finish();
    await vi.waitFor(() => expect(s.turns).toHaveLength(2), { timeout: 10000 });
    expect(await s.task("first")).toMatchObject({ status: "done" });
  });

  it("does not loop: an idle board runs no further passes after the run settled", async () => {
    const s = await setup();
    await s.tasks.save(s.input({ status: "queued" }));
    await s.tasks.tick();
    await vi.waitFor(() => expect(s.turns).toHaveLength(1), { timeout: 10000 });
    const work = vi.spyOn(s.tasks as unknown as { work(): Promise<void> }, "work");
    s.turns[0].finish();
    await vi.waitFor(async () => expect((await s.task()).status).toBe("done"), { timeout: 10000 });
    await s.tasks.idle();
    const settled = work.mock.calls.length;
    expect(settled).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(work.mock.calls.length).toBe(settled);
    expect(s.turns).toHaveLength(1);
  });
});

describe("a task whose run is accepted outside its own launch call", () => {
  it("starts although the launch records the run before the provider-phase check reads the row", async () => {
    const s = await setup();
    // Shared Work may dispatch a task from its own timer, outside this launch's admission:
    // no receipt callback of the launch runs, and the launch records the run itself.
    (s.tasks as unknown as { admitCommand: unknown }).admitCommand = (
      _admission: unknown,
      work: () => Promise<unknown>,
    ) => work();
    const release = gate();
    // The last Host check before the provider runs after the launch has saved the task as running.
    vi.spyOn(s.engine.checkpoints, "beginFilesTurn").mockImplementation(async () => {
      await release.promise;
    });
    await s.tasks.save(s.input({ status: "queued" }));
    await s.tasks.tick();
    expect(await s.task()).toMatchObject({ status: "running" });
    release.resolve();
    await vi.waitFor(() => expect(s.turns).toHaveLength(1), { timeout: 10000 });
    expect(await s.task()).toMatchObject({ status: "running" });
    expect((await s.task()).stop).toBeUndefined();
  });
});

describe("a launch inside another task's async context", () => {
  it("is not refused because the other task's row changed after its run was accepted", async () => {
    const s = await setup();
    await s.tasks.save(s.input({ id: "first", title: "First", status: "queued" }));
    let started: Promise<void> | undefined;
    s.hooks.beforeSend = async () => {
      s.hooks.beforeSend = undefined;
      // This runs inside the first task's launch context, as any callback of its turn does.
      // The first task was accepted and is `running`; the pass that launched it is over.
      await s.tasks.idle();
      await s.tasks.save(s.input({ id: "second", title: "Second", status: "queued" }));
      started = s.tasks.tick();
      // The first task's row changes before the second launch reaches its admission checks.
      const row = await s.task("first");
      await (s.tasks as unknown as { write(task: unknown): Promise<unknown> }).write({
        ...row,
        title: "First, renamed",
      });
      await started;
    };
    await s.tasks.tick();
    await vi.waitFor(() => expect(started).toBeDefined(), { timeout: 10000 });
    await started;
    // The second task ran on its own admission: the first one's change is not its to refuse.
    const second = await s.task("second");
    expect(second.status).toBe("running");
    expect(second.stop).toBeUndefined();
    await vi.waitFor(() => expect(s.turns).toHaveLength(2), { timeout: 10000 });
  });
});
