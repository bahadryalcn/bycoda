import { join } from "node:path";
import { HostCrews } from "../crews/crews";
import { TICK_MS as TASK_TICK_MS } from "../tasks/constants";
import { openH1Host, type FakeTurn } from "./h1-host";
import { measureWindow, waitFor } from "./h1-common";
import { fakeProviderFacts, seedStoredMessages } from "./h1-s-agents";
import { WINDOW_NAMES, mergeWindow } from "./h1-s-comm";
import { sqlOf } from "./h1-s-stream";
import type { Ctx, Integrity, RepeatResult, ScenarioDef } from "./h1-types";
import { distribution, nowMs, putDist, putValue, sleep, type MetricBag } from "./h1-util";

type Bag = MetricBag & { info?: Record<string, unknown> };
type Principal = { projectId: string; sessionId: string };
type CrewApi = {
  call(
    action: string,
    input: Record<string, unknown>,
    projectId: string,
    principal?: Principal,
  ): Promise<any>;
};

/** The Host builds its HostCrews inside createHostServer and does not expose it; its own start() hands it over. */
function captureCrews(): { get: () => CrewApi | undefined; restore: () => void } {
  const proto = HostCrews.prototype as unknown as { start: () => void };
  const original = proto.start;
  let captured: CrewApi | undefined;
  proto.start = function (this: CrewApi) {
    // oxlint-disable-next-line typescript/no-this-alias -- the Host never exposes its HostCrews; start() is the only hook that hands it over
    captured = this;
    return original.call(this);
  };
  return { get: () => captured, restore: () => void (proto.start = original) };
}

const candidate = { id: "c1", harness: "codex", model: "codex:test" };
const member = (id: string, role: string) => ({
  id,
  name: id,
  role,
  instructions: `${id} instructions`,
  selection: "fixed",
  candidates: [candidate],
});
const definition = (id: string, projectId: string) => ({
  id,
  name: "H1 crew of four",
  projectId,
  agents: [
    member("lead", "coordinator"),
    member("dev-a", "specialist"),
    member("dev-b", "specialist"),
    member("reviewer", "reviewer"),
  ],
  policy: { maxParallel: 4, maxAssignments: 20, maxRunMinutes: 30, allowSubagents: false },
  updatedAt: 0,
});

/** S12 crew: a real crew run of four members; assignments become Work tasks the fake provider runs. */
export const s12crew: ScenarioDef = {
  id: "s12crew",
  defaultRepeats: 3,
  variants: (ctx) =>
    (ctx.options.params.stored !== undefined
      ? [ctx.param("stored", 10)]
      : [ctx.param("storedA", 10), ctx.param("storedB", 1000)]
    ).map((stored) => ({
      name: `crew-4-${stored}-stored`,
      params: {
        stored,
        members: 4,
        messages: ctx.param("messages", ctx.options.smoke ? 4 : 16),
        idleSeconds: ctx.param("idleSeconds", ctx.options.smoke ? 4 : 30),
        messageGapMs: ctx.param("gapMs", 400),
      },
      primary: [
        "assign.callMs.p95",
        "msg.turnStartMs.p95",
        "msg.turnStartMs.max",
        "perMessage.fsFsyncs",
        "perMessage.dbCommits",
        "idle.activeRun.db.statementsPerSec",
        "send.eld.maxMs",
      ],
      run: async (c: Ctx, repeat: number) => crewRepeat(c, repeat, stored),
    })),
};

/**
 * Set by the first repeat that misses the assignment deadline. The driver stops a scenario after 60 minutes in
 * total (2 variants x 4 repeats); a Host that cannot start assignments would spend a full deadline on every
 * repeat, so every later repeat of either variant is refused.
 */
let deadlineMissed = false;

async function crewRepeat(c: Ctx, repeat: number, stored: number): Promise<RepeatResult> {
  if (deadlineMissed)
    throw new Error(
      "not run: an earlier repeat missed the assignment start deadline, so the scenario stops there",
    );
  fakeProviderFacts();
  const template = await c.template(c.param("templateSessions", 100));
  const label = `s12crew-${stored}-${repeat}`;
  seedStoredMessages(join(c.root, label), stored);
  const capture = captureCrews();
  const bag: Bag = { metrics: {}, nullReasons: {} };
  const problems: string[] = [];
  let host: Awaited<ReturnType<typeof openH1Host>> | undefined;
  try {
    host = await openH1Host({ root: c.root, label, template, productionTimers: true });
    const crews = await waitFor("the Host's HostCrews", () => capture.get(), 20_000);
    capture.restore();
    // The Host runs 2 tasks at once by default and the crew's own coordinator task holds one slot, so
    // assignments would queue behind each other's review. `slots` lifts that limit in this temp store only.
    const slots = c.param("slots", 8);
    if (slots > 0)
      await (
        host.server as unknown as {
          tasks: { limits: { save(settings: unknown): Promise<unknown> } };
        }
      ).tasks.limits.save({ maxRunningTasks: slots });
    const messages = c.param("messages", c.options.smoke ? 4 : 16);
    const idleSeconds = c.param("idleSeconds", c.options.smoke ? 4 : 30);
    const gapMs = c.param("gapMs", 400);

    // Idle first, with no crew run at all: the 1.5 s poll over an empty crew table.
    const noRun = await measureWindow(c, host, `${label}-idle-norun`, () =>
      sleep(idleSeconds * 1000),
    );
    mergeWindow(bag, noRun.bag, "idle.noRun", WINDOW_NAMES);

    const saved = await crews.call(
      "crews.save",
      { definition: definition("h1-crew", host.projectId) },
      host.projectId,
    );
    const startedRun = await crews.call(
      "crews.start",
      { definitionId: "h1-crew", prompt: "h1 crew coordination", requestId: `h1run${repeat}` },
      host.projectId,
    );
    const runId = String(startedRun.id);
    const coordinator = await waitFor(
      "coordinator session",
      async () => (await crews.call("crews.get", { runId }, host!.projectId))?.coordinatorSessionId,
      20_000,
    ).catch(() => undefined);
    c.log(
      `crew saved ${saved ? "ok" : "?"}, run ${runId}, coordinator ${String(startedRun.coordinatorSessionId ?? coordinator ?? "none")}`,
    );
    const coordinatorId = String(
      startedRun.coordinatorSessionId ??
        (await crews.call("crews.get", { runId }, host.projectId))?.coordinatorSessionId ??
        "",
    );
    if (!coordinatorId) throw new Error("the crew coordinator session was never created");

    const starts = new Map<number, number>();
    host.provider.onTurn = (turn: FakeTurn) => {
      const sessionId = turn.input.sessionId;
      const seq = /\[h1:(\d+)\]/.exec(turn.input.text)?.[1];
      if (seq !== undefined && !starts.has(Number(seq))) starts.set(Number(seq), nowMs());
      if (sessionId === coordinatorId) return;
      setTimeout(() => {
        turn.input.onEvent({ type: "message.delta", text: seq ? `done [h1:${seq}]` : "reviewed" });
        turn.finish();
      }, 50);
    };

    // Idle again with the run active and the coordinator turn open: the poll now has a run to look at.
    const active = await measureWindow(c, host, `${label}-idle-active`, () =>
      sleep(idleSeconds * 1000),
    );
    mergeWindow(bag, active.bag, "idle.activeRun", WINDOW_NAMES);

    const sentAt = new Map<number, number>();
    const callMs: number[] = [];
    // Worst case without a missed tick: assignments start in waves of maxParallel and a freed slot is refilled at
    // the next scheduler tick (production TICK_MS 30 s, plus event-driven ticks). Allow twice that per wave plus
    // 60 s: 16 assignments, maxParallel 4 give 4 * 30 s * 2 + 60 s = 300 s.
    const waves = Math.ceil(messages / definition("h1-crew", host.projectId).policy.maxParallel);
    const assignDeadlineMs =
      c.param("assignDeadlineSeconds", waves * (TASK_TICK_MS / 1000) * 2 + 60) * 1000;
    const deadlineAt = nowMs() + assignDeadlineMs;
    const window = await measureWindow(c, host, `${label}-send`, async () => {
      for (let seq = 0; seq < messages; seq++) {
        const memberId = seq % 2 === 0 ? "dev-a" : "dev-b";
        const t0 = nowMs();
        sentAt.set(seq, t0);
        try {
          await crews.call(
            "crews.assign",
            {
              runId,
              requestId: `h1-assign-${seq}`,
              memberId,
              title: `h1 assignment ${seq}`,
              prompt: `[h1:${seq}] do part ${seq}`,
              files: [`part-${seq}.txt`],
            },
            host!.projectId,
            { projectId: host!.projectId, sessionId: coordinatorId },
          );
          callMs.push(nowMs() - t0);
        } catch (error) {
          problems.push(`assign ${seq}: ${String((error as Error).message).slice(0, 160)}`);
        }
        await sleep(gapMs);
      }
      // The last assignments need time to start: parallel slots free up as earlier ones finish, and a slot is
      // refilled by the scheduler tick. One overall deadline from the first assignment, not one wait per assignment.
      while (starts.size < messages && nowMs() < deadlineAt) await sleep(100);
    });
    putDist(bag, "assign.callMs", distribution(callMs), "no assignment accepted");
    const startMs = [...sentAt].flatMap(([seq, at]) =>
      starts.has(seq) ? [starts.get(seq)! - at] : [],
    );
    putDist(bag, "msg.turnStartMs", distribution(startMs), "no assignment started a turn");
    const unstarted = Array.from({ length: messages }, (_, seq) => seq).filter(
      (seq) => !starts.has(seq),
    );
    if (unstarted.length) {
      deadlineMissed = true;
      const tasks = await (
        host.server as unknown as {
          tasks: {
            list(
              projectId: string,
            ): Promise<Array<{ title: string; status: string; wait?: unknown }>>;
          };
        }
      ).tasks.list(host.projectId);
      for (const seq of unstarted) {
        const task = tasks.find((row) => row.title.includes(`h1 assignment ${seq}`));
        problems.push(
          `assignment ${seq} never started a member turn within ${Math.round(assignDeadlineMs / 1000)} s: ${task ? `task status ${task.status}, wait ${JSON.stringify(task.wait ?? null)}` : "no task row found"}`,
        );
      }
    }
    mergeWindow(bag, window.bag, "send", WINDOW_NAMES);
    const seconds = window.bag.metrics.wallSeconds ?? 1;
    const perMessage = (name: string, perSec: string) =>
      putValue(
        bag,
        name,
        ((window.bag.metrics[perSec] ?? NaN) * seconds) / messages,
        "window metric unavailable",
      );
    perMessage("perMessage.fsWrites", "fs.writesPerSec");
    perMessage("perMessage.fsFsyncs", "fs.fsyncsPerSec");
    perMessage("perMessage.dbCommits", "db.commitsPerSec");
    perMessage("perMessage.dbStatements", "db.statementsPerSec");
    putValue(bag, "msg.sent", messages, "");
    putValue(bag, "msg.started", starts.size, "");
    bag.info = {
      hostOpenMs: host.openMs,
      stored,
      note: "A crew message is a coordinator crews.assign: the Host picks the member's model, saves a Work task and starts it; send-to-turn-start runs from the assign call to the fake provider receiving that member's turn. Crew state lives in SQLite, so 'stored' seeds the delegation message file (shared agent-communication store) and only tests whether a large message store slows the crew path. fs counters see only fs/promises file handles; writes inside the SQLite worker are invisible. Crew poll = 1.5 s; Work tick 30 s plus event-driven ticks. Per-message figures include whatever else the Host wrote in the window (reviewer turns, task bookkeeping).",
    };
    const rows = await (
      host.server as unknown as {
        tasks: {
          list(
            projectId: string,
          ): Promise<Array<{ title: string; status: string; wait?: unknown; stop?: unknown }>>;
        };
      }
    ).tasks.list(host.projectId);
    bag.info = {
      ...bag.info,
      taskStates: rows
        .map((row) => ({ title: row.title, status: row.status, wait: row.wait, stop: row.stop }))
        .slice(0, 12),
    };
    sqlOf(c).merge(host.tap.sql);
    const integrity: Integrity = {
      ok: problems.length === 0,
      problems: problems.slice(0, 20),
      checked: { assignments: messages, started: starts.size },
    };
    return { ...bag, integrity };
  } finally {
    capture.restore();
    await host?.close();
  }
}
