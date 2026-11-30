import { openH1Host, type FakeTurn } from "./h1-host";
import { measureWindow, waitFor } from "./h1-common";
import { fakeProviderFacts } from "./h1-s-agents";
import { WINDOW_NAMES, mergeWindow } from "./h1-s-comm";
import { sqlOf } from "./h1-s-stream";
import type { Ctx, Integrity, RepeatResult, ScenarioDef } from "./h1-types";
import { distribution, nowMs, putDist, putValue, sleep, type MetricBag } from "./h1-util";

type Bag = MetricBag & { info?: Record<string, unknown> };

/** Fields a Work task needs to run in the project folder with the fake provider and no review or merge. */
export const workTask = (
  projectId: string,
  id: string,
  marker: string,
  dependsOn: string[] = [],
) => ({
  id,
  projectId,
  title: `h1 work ${marker}`,
  prompt: `h1 work task ${marker}. Reply done.`,
  harness: "codex",
  model: "codex:test",
  modelSettings: {},
  runtimeMode: "supervised",
  maxRunMinutes: 5,
  isolate: false,
  review: false,
  autoMerge: false,
  continueUntilDone: false,
  status: "queued",
  dependsOn,
});

/** S12 Work: tasks in the isolated Host store, run by the fake provider in the project folder. */
export const s12work: ScenarioDef = {
  id: "s12work",
  defaultRepeats: 3,
  variants: (ctx) => {
    const chain = ctx.param("chain", ctx.options.smoke ? 3 : 8);
    const idleSeconds = ctx.param("idleSeconds", ctx.options.smoke ? 3 : 30);
    return [
      {
        name: `work-chain-${chain}`,
        params: {
          chain,
          idleSeconds,
          templateSessions: ctx.param("templateSessions", 600),
          thinkMs: ctx.param("thinkMs", 100),
        },
        primary: [
          "ready.toStartMs.p95",
          "next.startMs.p95",
          "idle.cpu.processPct",
          "idle.db.statementsPerSec",
          "idle.eld.maxMs",
        ],
        run: async (c: Ctx, repeat: number) => workRepeat(c, repeat, chain, idleSeconds),
      },
    ];
  },
};

async function workRepeat(
  c: Ctx,
  repeat: number,
  chain: number,
  idleSeconds: number,
): Promise<RepeatResult> {
  fakeProviderFacts();
  const template = await c.template(c.param("templateSessions", 600));
  const label = `s12work-${repeat}`;
  const host = await openH1Host({ root: c.root, label, template, productionTimers: true });
  const bag: Bag = { metrics: {}, nullReasons: {} };
  const problems: string[] = [];
  let driver: ReturnType<typeof setInterval> | undefined;
  try {
    const tasks = (
      host.server as unknown as {
        tasks: {
          save(task: unknown): Promise<{ id: string; status: string }>;
          get(id: string): Promise<
            | {
                id: string;
                status: string;
                startedAt?: number;
                completedAt?: number;
                stop?: unknown;
                wait?: unknown;
              }
            | undefined
          >;
          tick(): Promise<void>;
        };
      }
    ).tasks;
    const thinkMs = c.param("thinkMs", 100);
    const tickAfterSave = c.param("tickAfterSave", 1) === 1;
    // 0 = only the Host's own timers drive the scheduler; N = the harness also calls tick() every N ms (an extra driver such as a UI poll).
    const tickEveryMs = c.param("tickEveryMs", 0);
    const waitCapMs = c.param("waitCapSeconds", 100) * 1000;
    driver =
      tickEveryMs > 0
        ? setInterval(() => void tasks.tick().catch(() => undefined), tickEveryMs)
        : undefined;
    // Turn starts by marker, so a started task is recognised without trusting the Host's own timestamps.
    const starts = new Map<string, { at: number; turn: FakeTurn }>();
    const finishes = new Map<string, number>();
    host.provider.onTurn = (turn) => {
      const marker = /h1 work task (\S+?)\./.exec(turn.input.text)?.[1];
      if (!marker) return;
      starts.set(marker, { at: nowMs(), turn });
      c.log(`turn started ${marker}`);
      setTimeout(() => {
        turn.input.onEvent({ type: "message.delta", text: `done ${marker}` });
        finishes.set(marker, nowMs());
        turn.finish();
      }, thinkMs);
    };

    // Idle first: the Work and crew polls run with nothing to do.
    const idle = await measureWindow(c, host, `${label}-idle`, () => sleep(idleSeconds * 1000));
    mergeWindow(bag, idle.bag, "idle", WINDOW_NAMES);
    c.log("idle window done");

    // Independent task on an idle queue: ready -> started.
    const readyDelays: number[] = [];
    for (let i = 0; i < Math.max(3, Math.ceil(chain / 2)); i++) {
      const marker = `solo${i}`;
      const id = `h1-work-${label}-${marker}`;
      const savedAt = nowMs();
      await tasks.save(workTask(host.projectId, id, marker));
      // The product's own producers (crew assign) call tick() right after save; the scheduler's own timer is 30 s.
      if (tickAfterSave)
        void tasks.tick().catch((error) => problems.push(`tick: ${String(error).slice(0, 100)}`));
      const saved = nowMs();
      c.log(`${marker} saved in ${(saved - savedAt).toFixed(0)} ms`);
      await waitFor(`task ${marker} start`, () => starts.get(marker), 30_000).catch(
        () => undefined,
      );
      const started = starts.get(marker);
      if (!started) {
        const row = await tasks.get(id);
        c.log(`${marker} did not start: ${JSON.stringify(row)?.slice(0, 600)}`);
        problems.push(
          `${marker}: never started; status ${row?.status}, wait ${JSON.stringify(row?.wait)?.slice(0, 120)}, stop ${JSON.stringify(row?.stop)?.slice(0, 120)}`,
        );
        continue;
      }
      readyDelays.push(started.at - savedAt);
      void saved;
      await waitFor(`task ${marker} finish`, () => finishes.get(marker), 15_000).catch(
        () => undefined,
      );
      await sleep(200);
    }
    putDist(bag, "ready.toStartMs", distribution(readyDelays), "no task started");

    // A dependency chain: each task becomes ready when the one before it finishes.
    const ids: string[] = [];
    const nextDelays: number[] = [];
    const window = await measureWindow(c, host, `${label}-chain`, async () => {
      for (let i = 0; i < chain; i++) {
        const id = `h1-work-${label}-chain${i}`;
        await tasks.save(workTask(host.projectId, id, `chain${i}`, i === 0 ? [] : [ids[i - 1]!]));
        if (tickAfterSave)
          void tasks.tick().catch((error) => problems.push(`tick: ${String(error).slice(0, 100)}`));
        ids.push(id);
      }
      for (let i = 0; i < chain; i++) {
        await waitFor(`chain ${i} finish`, () => finishes.get(`chain${i}`), waitCapMs).catch(() =>
          c.log(`chain${i} did not finish within ${waitCapMs / 1000} s`),
        );
      }
      await sleep(300);
    });
    for (let i = 1; i < chain; i++) {
      const finished = finishes.get(`chain${i - 1}`);
      const started = starts.get(`chain${i}`);
      if (finished === undefined || !started)
        problems.push(`chain${i}: ${started ? "predecessor never finished" : "never started"}`);
      else nextDelays.push(started.at - finished);
    }
    putDist(bag, "next.startMs", distribution(nextDelays), "no chained task started");
    mergeWindow(bag, window.bag, "chain", WINDOW_NAMES);
    const rows = await Promise.all(ids.map((id) => tasks.get(id)));
    putValue(bag, "tasks.doneCount", rows.filter((row) => row?.status === "done").length, "");
    bag.info = {
      hostOpenMs: host.openMs,
      finalStatuses: rows.map((row) => row?.status),
      firstRow: JSON.stringify(rows[0], (key, value) =>
        key === "prompt" || key === "blocks" ? undefined : value,
      )?.slice(0, 2500),
      note: "Tasks are saved through the real HostTasks (isolate:false, no review or merge) and run by the fake provider in the project folder. Ready = save() called; started = the fake provider receives the turn; finished = the harness ends that turn. 'ready.toStartMs' includes save()'s own time. The poll intervals are the Host's (tasks 30 s tick plus event-driven ticks, Work queue 1 s); idle.* shows the cost of those polls with no tasks.",
    };
    sqlOf(c).merge(host.tap.sql);
    const integrity: Integrity = {
      ok: problems.length === 0,
      problems: problems.slice(0, 20),
      checked: { tasks: chain + readyDelays.length },
    };
    return { ...bag, integrity };
  } finally {
    clearInterval(driver);
    await host.close();
  }
}
