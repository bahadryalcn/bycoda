import { openH1Host, type H1Host } from "./h1-host";
import {
  baselineOf,
  checkIntegrity,
  clientMetrics,
  connectClient,
  converge,
  measureWindow,
  startTurns,
  subscribeStandard,
} from "./h1-common";
import { SqlCollector } from "./h1-explain";
import type { H1Client } from "./h1-client";
import type { Template } from "./h1-seed";
import { Streamer, driveTurn, emitDelta } from "./h1-stream";
import type { Ctx, RepeatResult, ScenarioDef, Variant } from "./h1-types";
import { distribution, nowMs, putDist, putValue, sleep, type MetricBag } from "./h1-util";

export const STREAM_PRIMARY = [
  "delivery.p95",
  "delivery.max",
  "eld.p99Ms",
  "eld.maxMs",
  "cpu.processPct",
  "streamLoad.perSec",
  "bytes.perDelta",
  "db.commitsPerSec",
  "worker.writerBusyPct",
];

export const sqlOf = (ctx: Ctx): SqlCollector => (ctx as unknown as { sql: SqlCollector }).sql;

export type StreamOptions = {
  /** Sessions streamed (taken from the start of the template's session list). */
  sessions: number;
  seconds: number;
  rate: number;
  toolEvery: number;
  clients: number;
  /** Every delta of every session leaves at once instead of at `rate`. */
  burst?: { deltasPerSession: number };
  /** Sessions to stream into; default: the template's first `sessions`. */
  sessionIds?: string[];
  /** Work that runs concurrently with the streaming window; returns extra metrics. */
  during?: (
    host: H1Host,
    stopped: () => boolean,
    clients: H1Client[],
  ) => Promise<Record<string, number | null>>;
  /** Connect the clients through this address (a delaying proxy) instead of straight to the Host. */
  via?: { wsBase: string; httpBase: string };
  label: string;
  /** Called after clients subscribed and before turns start. */
  afterSubscribe?: (host: H1Host, clients: H1Client[]) => Promise<void>;
};

/** Streams into already-open `host` and checks every client's content against what was emitted. */
export async function streamOnHost(
  ctx: Ctx,
  host: H1Host,
  template: Template,
  o: StreamOptions,
  bag: MetricBag & { info?: Record<string, unknown> },
): Promise<{ integrity: Awaited<ReturnType<typeof checkIntegrity>>; clients: H1Client[] }> {
  const clients: H1Client[] = [];
  const ids = o.sessionIds ?? template.sessionIds.slice(0, o.sessions);
  const base = await baselineOf(host, ids);
  const live: Array<Awaited<ReturnType<typeof subscribeStandard>>> = [];
  const openStart = nowMs();
  try {
    for (let c = 0; c < o.clients; c++) {
      const client = await connectClient(host, `c${c}`, o.via?.wsBase, o.via?.httpBase);
      clients.push(client);
      live.push(await subscribeStandard(client, host, ids));
    }
    putValue(bag, "open.subscribeAllMs", nowMs() - openStart, "");
    await o.afterSubscribe?.(host, clients);
    const runIds = await startTurns(host, ids, o.label);
    const plan = { rate: o.rate, toolEvery: o.toolEvery, seed: ctx.seed };
    const streamer = new Streamer(plan);
    const driven = ids.map((id, index) => {
      const d = driveTurn(id, host.provider.latest(id)!, ctx.seed * 1000 + index);
      // Every client's view of this session measures delivery from the same emit times.
      for (const entry of live) {
        const sub = entry.sessions.find(
          (s) => s.target.kind === "session" && s.target.sessionId === id,
        )!;
        sub.expect = d.expect;
        sub.nextExpected = 0;
      }
      streamer.add(d);
      return d;
    });
    let stopped = false;
    let extra: Record<string, number | null> = {};
    const { bag: window } = await measureWindow(ctx, host, o.label, async () => {
      const side = o.during?.(host, () => stopped, clients);
      if (o.burst) {
        for (const d of driven)
          for (let i = 0; i < o.burst.deltasPerSession; i++) emitDelta(d, plan);
        await converge(clients, driven, o.seconds * 1000);
      } else {
        streamer.start();
        await sleep(o.seconds * 1000);
        streamer.stop();
      }
      stopped = true;
      if (side) extra = await side;
    });
    Object.assign(bag.metrics, window.metrics);
    Object.assign(bag.nullReasons, window.nullReasons);
    bag.info = { ...bag.info, ...window.info };
    for (const [name, value] of Object.entries(extra))
      putValue(bag, name, value, "not measured in this repeat");
    const seconds = window.metrics.wallSeconds ?? o.seconds;
    // After the window: drain the pipeline, then settle the turns like a provider ending them.
    const converged = await converge(clients, driven, 30_000);
    putValue(bag, "drain.convergeMs", converged, "");
    // Settling: the provider ends every turn; the Host writes its final state.
    const settleStart = nowMs();
    const settled = await measureWindow(ctx, host, `${o.label}-settle`, async () => {
      for (const d of driven) d.turn.finish();
      await Promise.all(ids.map((id) => host.engine.waitForRun(id, runIds.get(id))));
    });
    putValue(bag, "settle.ms", nowMs() - settleStart, "");
    for (const name of [
      "eld.maxMs",
      "eld.p99Ms",
      "cpu.processPct",
      "db.holdMs.max",
      "db.commitMs.max",
      "wal.maxBytes",
      "worker.writerBusyPct",
    ])
      putValue(
        bag,
        `settle.${name}`,
        settled.bag.metrics[name],
        settled.bag.nullReasons[name] ?? "",
      );
    const idleMs = await Promise.all(
      clients.flatMap((client) =>
        [...client.subs.values()]
          .filter((sub) => sub.target.kind === "session")
          .map((sub) =>
            client
              .whenApplied(
                sub,
                (s) => (s.known as { status?: string } | undefined)?.status === "idle",
                15_000,
              )
              .then(
                () => nowMs() - settleStart,
                () => null,
              ),
          ),
      ),
    );
    putValue(
      bag,
      "settle.clientIdleMs",
      idleMs.every((v) => v !== null) ? Math.max(...(idleMs as number[])) : null,
      "a client view did not show the session idle within 15 s",
    );
    await sleep(200);
    clientMetrics(bag, clients, driven, seconds);
    const sorted = [...streamer.tickLagMs].sort((a, b) => a - b);
    putValue(
      bag,
      "timer.lateTickP95Ms",
      sorted.length
        ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!
        : null,
      "burst scenario has no timer",
    );
    const integrity = await checkIntegrity(
      host,
      driven,
      base,
      clients.map((c, i) => ({ name: `client${i}`, subs: c.subs })),
    );
    return { integrity, clients };
  } finally {
    for (const client of clients) client.close();
  }
}

/** One repeat on a fresh copy of the seeded database. */
export async function streamingRepeat(
  ctx: Ctx,
  repeat: number,
  o: StreamOptions,
  template: Template,
): Promise<RepeatResult> {
  const host = await openH1Host({ root: ctx.root, label: `${o.label}-${repeat}`, template });
  try {
    const bag: MetricBag & { info?: Record<string, unknown> } = { metrics: {}, nullReasons: {} };
    const { integrity } = await streamOnHost(ctx, host, template, o, bag);
    bag.info = {
      ...bag.info,
      hostOpenMs: host.openMs,
      clients: o.clients,
      clientNote:
        "Clients run in the Host process; client.handlerCpuPctOfOneCore is the wall time inside their message handlers.",
    };
    sqlOf(ctx).merge(host.tap.sql);
    return { ...bag, integrity };
  } finally {
    await host.close();
  }
}

const streamScenario = (id: string, sessions: number): ScenarioDef => ({
  id,
  defaultRepeats: 5,
  variants: (ctx) => {
    const o: StreamOptions = {
      sessions: ctx.param("sessions", sessions),
      seconds: ctx.seconds(60),
      rate: ctx.param("rate", 40),
      toolEvery: ctx.param("toolEvery", 150),
      clients: ctx.param("clients", 1),
      label: id,
    };
    const templateSessions = ctx.param("templateSessions", 600);
    return [
      {
        name: `${o.sessions}-sessions`,
        params: { ...o, templateSessions },
        primary: STREAM_PRIMARY,
        run: async (c, repeat) => streamingRepeat(c, repeat, o, await c.template(templateSessions)),
      } satisfies Variant,
    ];
  },
});

export const s1 = streamScenario("s1", 1);
export const s2 = streamScenario("s2", 5);
export const s3 = streamScenario("s3", 10);
export const s4 = streamScenario("s4", 20);

/** S0: nothing streams; a subscribed client sits on a 600-session project. */
export const s0: ScenarioDef = {
  id: "s0",
  defaultRepeats: 5,
  variants: (ctx) => {
    const sessions = ctx.param("templateSessions", 600);
    const seconds = ctx.seconds(60);
    return [
      {
        name: `idle-${sessions}-sessions`,
        params: { sessions, seconds },
        primary: [
          "cpu.processPct",
          "eld.p99Ms",
          "eld.maxMs",
          "streamLoad.perSec",
          "db.commitsPerSec",
          "fs.writesPerSec",
        ],
        run: async (c, repeat): Promise<RepeatResult> => {
          const template = await c.template(sessions);
          const host = await openH1Host({
            root: c.root,
            label: `idle-${repeat}`,
            template,
            productionTimers: true,
          });
          const client = await connectClient(host, "idle");
          try {
            await subscribeStandard(client, host, template.sessionIds.slice(0, 2));
            await sleep(1000);
            const { bag } = await measureWindow(c, host, `s0-r${repeat}`, () =>
              sleep(seconds * 1000),
            );
            putValue(
              bag,
              "client.handlerCpuPctOfOneCore",
              (client.stats.handlerMs / (seconds * 1000)) * 100,
              "",
            );
            putValue(bag, "client.framesInWindow", client.stats.frames, "");
            sqlOf(c).merge(host.tap.sql);
            return { ...bag, info: { ...bag.info, hostOpenMs: host.openMs } };
          } finally {
            client.close();
            await host.close();
          }
        },
      },
    ];
  },
};

/** S13: every delta of every session leaves at once, with a flood of reads on top. */
export const s13: ScenarioDef = {
  id: "s13",
  defaultRepeats: 5,
  variants: (ctx) => {
    const sessions = ctx.param("sessions", 10);
    const deltas = ctx.param("deltasPerSession", 1000);
    const flood = ctx.param("rpcFlood", 200);
    const templateSessions = ctx.param("templateSessions", 600);
    return [
      {
        name: `burst-${sessions}x${deltas}`,
        params: { sessions, deltasPerSession: deltas, rpcFlood: flood, templateSessions },
        primary: ["eld.maxMs", "eld.p99Ms", "drain.convergeMs", "delivery.p95", "rpc.flood.p95"],
        run: async (c, repeat) =>
          streamingRepeat(
            c,
            repeat,
            {
              sessions,
              seconds: c.seconds(30),
              rate: 40,
              toolEvery: 150,
              clients: 1,
              label: "s13",
              burst: { deltasPerSession: deltas },
              during: async (host) => {
                // A flood of concurrent list reads lands while the burst is being written.
                const times: number[] = [];
                await Promise.all(
                  Array.from({ length: flood }, async () => {
                    const start = nowMs();
                    await host.call("sessions.list", { projectId: host.projectId });
                    times.push(nowMs() - start);
                  }),
                );
                const dist = distribution(times)!;
                return {
                  "rpc.flood.p50": dist.p50,
                  "rpc.flood.p95": dist.p95,
                  "rpc.flood.max": dist.max,
                };
              },
            },
            await c.template(templateSessions),
          ),
      },
    ];
  },
};

export { putDist };
