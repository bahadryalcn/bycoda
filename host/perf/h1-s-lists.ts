import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { copyDatabase, openH1Host, type H1Host } from "./h1-host";
import {
  baselineOf,
  checkIntegrity,
  connectClient,
  converge,
  measureWindow,
  startTurns,
  subscribeStandard,
} from "./h1-common";
import { addRawSessions, type Template } from "./h1-seed";
import { STREAM_PRIMARY, sqlOf, streamOnHost, streamingRepeat } from "./h1-s-stream";
import { Streamer, driveTurn } from "./h1-stream";
import type { Ctx, RepeatResult, ScenarioDef } from "./h1-types";
import {
  createRng,
  distribution,
  nowMs,
  putDist,
  putValue,
  sleep,
  wordAt,
  type MetricBag,
} from "./h1-util";

async function timed(
  host: H1Host,
  method: string,
  params: unknown,
): Promise<{ ms: number; bytes: number; value: any }> {
  const start = nowMs();
  const response = await host.call(method, params);
  const ms = nowMs() - start;
  if (response.status !== 200 || response.value.error)
    throw new Error(
      `${method} failed: ${JSON.stringify(response.value.error ?? response.status).slice(0, 200)}`,
    );
  return { ms, bytes: response.bytes, value: response.value.result };
}

const window = (bag: MetricBag, prefix: string, source: MetricBag, names: string[]) => {
  for (const name of names) {
    bag.metrics[`${prefix}${name}`] = source.metrics[name] ?? null;
    if (source.nullReasons[name]) bag.nullReasons[`${prefix}${name}`] = source.nullReasons[name]!;
  }
};

/** S5: a 2,000 or 10,000 block transcript is opened, streamed into, and settled. */
export const s5: ScenarioDef = {
  id: "s5",
  defaultRepeats: 5,
  variants: (ctx) =>
    [ctx.param("blocksA", 2000), ctx.param("blocksB", 10000)].map((blocks) => ({
      name: `${blocks}-blocks`,
      params: { blocks, seconds: ctx.seconds(20) },
      primary: [
        "open.firstSnapshotMs",
        "delivery.p95",
        "eld.maxMs",
        "settle.ms",
        "settle.eld.maxMs",
        "bytes.perDelta",
        "db.commitsPerSec",
      ],
      run: async (c: Ctx, repeat: number): Promise<RepeatResult> => {
        const template = await c.template(ctx.param("templateSessions", 20), [blocks]);
        const id = template.largeIds[0]!;
        c.log("opening host on a copy of the template");
        const host = await openH1Host({ root: c.root, label: `s5-${blocks}-${repeat}`, template });
        c.log("host open");
        const bag: MetricBag & { info?: Record<string, unknown> } = {
          metrics: {},
          nullReasons: {},
        };
        try {
          // Opening the large session: the snapshot a client needs before it can show anything.
          const probe = await measureWindow(c, host, `s5-open-${blocks}-${repeat}`, async () => {
            const client = await connectClient(host, "open");
            const start = nowMs();
            const sub = await client.subscribe({ kind: "session", sessionId: id, tail: true });
            await client.whenApplied(sub, (s) => s.snapshots > 0, 120_000);
            bag.metrics["open.firstSnapshotMs"] = nowMs() - start;
            bag.metrics["open.snapshotBytes"] = client.stats.bytesIn;
            bag.metrics["open.blocksInView"] = (
              sub.known as { session: { blocks: unknown[] } }
            ).session.blocks.length;
            client.close();
          });
          window(bag, "open.", probe.bag, ["eld.maxMs", "cpu.processPct"]);
          const settle: { done: boolean } = { done: false };
          const { integrity } = await streamOnHost(
            c,
            host,
            template,
            {
              sessions: 1,
              sessionIds: [id],
              seconds: c.seconds(20),
              rate: c.param("rate", 40),
              toolEvery: c.param("toolEvery", 150),
              clients: 1,
              label: `s5-${blocks}`,
            },
            bag,
          );
          void settle;
          bag.info = { ...bag.info, hostOpenMs: host.openMs, blocks };
          sqlOf(c).merge(host.tap.sql);
          return { ...bag, integrity };
        } finally {
          await host.close();
        }
      },
    })),
};

const rawTemplates = new Map<number, Template>();

/** A closed database with `total` sessions: the 600 from the seeded template plus raw rows. */
async function largeListTemplate(ctx: Ctx, total: number, base: Template): Promise<Template> {
  if (total <= base.sessionIds.length) return base;
  const hit = rawTemplates.get(total);
  if (hit) return hit;
  const label = `rawlist-${total}`;
  const host = await openH1Host({ root: ctx.root, label, template: base });
  try {
    await addRawSessions(host, total - base.sessionIds.length);
  } finally {
    await host.close();
  }
  const template: Template = {
    ...base,
    name: label,
    dbPath: join(ctx.root, label, "host.db"),
    rawCount: total - base.sessionIds.length,
  };
  rawTemplates.set(total, template);
  return template;
}

/** S6: the same project list, sized 600 and 10,000 sessions. */
export const s6: ScenarioDef = {
  id: "s6",
  defaultRepeats: 5,
  variants: (ctx) =>
    [ctx.param("sizeA", 600), ctx.param("sizeB", 10000)].map((total) => ({
      name: `${total}-sessions`,
      params: { total, seconds: ctx.seconds(20) },
      primary: [
        "list.cold.p50",
        "list.known.p95",
        "stream.project.firstSnapshotMs",
        "bytes.perDelta",
        "delivery.p95",
        "eld.maxMs",
      ],
      run: async (c: Ctx, repeat: number): Promise<RepeatResult> => {
        const base = await c.template(ctx.param("templateSessions", 600));
        const template = await largeListTemplate(c, total, base);
        const host = await openH1Host({ root: c.root, label: `s6-${total}-${repeat}`, template });
        const bag: MetricBag & { info?: Record<string, unknown> } = {
          metrics: {},
          nullReasons: {},
        };
        try {
          const cold: number[] = [];
          const known: number[] = [];
          let bytes = 0;
          let etag = "";
          const probe = await measureWindow(c, host, `s6-list-${total}-${repeat}`, async () => {
            for (let i = 0; i < 3; i++) {
              const r = await timed(host, "sessions.list", {
                projectId: host.projectId,
                known: "",
              });
              cold.push(r.ms);
              bytes = r.bytes;
              etag = r.value.etag;
            }
            for (let i = 0; i < 30; i++)
              known.push(
                (await timed(host, "sessions.list", { projectId: host.projectId, known: etag })).ms,
              );
          });
          putDist(bag, "list.cold", distribution(cold), "");
          putDist(bag, "list.known", distribution(known), "");
          putValue(bag, "list.cold.bytes", bytes, "");
          window(bag, "list.", probe.bag, ["eld.maxMs", "cpu.processPct"]);
          // Stream opening of the project list and the environment.
          const client = await connectClient(host, "open");
          const t0 = nowMs();
          const environment = await client.subscribe({ kind: "environment" });
          await client.whenApplied(environment, (s) => s.snapshots > 0, 120_000);
          const t1 = nowMs();
          const project = await client.subscribe({
            kind: "project",
            projectId: host.projectId,
            delta: true,
          });
          await client.whenApplied(project, (s) => s.snapshots > 0, 120_000);
          putValue(bag, "stream.environment.firstSnapshotMs", t1 - t0, "");
          putValue(bag, "stream.environment.bytes", environment.bytes, "");
          putValue(bag, "stream.project.firstSnapshotMs", nowMs() - t1, "");
          putValue(bag, "stream.project.bytes", project.bytes, "");
          client.close();
          // One live session while the list streams are open.
          const streamBag: MetricBag & { info?: Record<string, unknown> } = {
            metrics: {},
            nullReasons: {},
          };
          const { integrity } = await streamOnHost(
            c,
            host,
            template,
            {
              sessions: 1,
              seconds: c.seconds(20),
              rate: 40,
              toolEvery: 150,
              clients: 1,
              label: `s6-${total}`,
            },
            streamBag,
          );
          Object.assign(bag.metrics, streamBag.metrics);
          Object.assign(bag.nullReasons, streamBag.nullReasons);
          bag.info = { ...streamBag.info, hostOpenMs: host.openMs, total };
          sqlOf(c).merge(host.tap.sql);
          return { ...bag, integrity };
        } finally {
          await host.close();
        }
      },
    })),
};

/** S7: Host cold start on the seeded 600-session database, then opening large sessions. */
export const s7: ScenarioDef = {
  id: "s7",
  defaultRepeats: 5,
  variants: (ctx) => {
    const large = [ctx.param("blocksA", 2000), ctx.param("blocksB", 10000)];
    return [
      {
        name: `600-sessions-open-${large.join("+")}`,
        params: { sessions: 600, large },
        primary: [
          "cold.totalMs",
          "cold.firstProjectSnapshotMs",
          "open.large0Ms",
          "open.large1Ms",
          "eld.maxMs",
        ],
        run: async (c, repeat): Promise<RepeatResult> => {
          const template = await c.template(ctx.param("templateSessions", 600), large);
          const bag: MetricBag & { info?: Record<string, unknown> } = {
            metrics: {},
            nullReasons: {},
          };
          // The measured window covers the whole start, so the host cannot exist yet: no host-level taps.
          const label = `s7-${repeat}`;
          const start = nowMs();
          let host!: H1Host;
          const measured = await measureWindow(c, null, label, async () => {
            host = await openH1Host({ root: c.root, label, template });
            bag.metrics["cold.storeMs"] = host.openMs.store;
            bag.metrics["cold.engineMs"] = host.openMs.engine;
            bag.metrics["cold.listenMs"] = host.openMs.listen;
            const client = await connectClient(host, "cold");
            const t = nowMs();
            const env = await client.subscribe({ kind: "environment" });
            const project = await client.subscribe({
              kind: "project",
              projectId: host.projectId,
              delta: true,
            });
            await client.whenApplied(env, (s) => s.snapshots > 0, 120_000);
            bag.metrics["cold.firstEnvironmentSnapshotMs"] = nowMs() - t;
            await client.whenApplied(project, (s) => s.snapshots > 0, 120_000);
            bag.metrics["cold.firstProjectSnapshotMs"] = nowMs() - t;
            bag.metrics["cold.totalMs"] = nowMs() - start;
            for (const [index, id] of template.largeIds.entries()) {
              const t2 = nowMs();
              const sub = await client.subscribe({ kind: "session", sessionId: id, tail: true });
              await client.whenApplied(sub, (s) => s.snapshots > 0, 120_000);
              bag.metrics[`open.large${index}Ms`] = nowMs() - t2;
              bag.metrics[`open.large${index}Bytes`] = sub.bytes;
            }
            client.close();
          });
          Object.assign(bag.metrics, { ...measured.bag.metrics, ...bag.metrics });
          Object.assign(bag.nullReasons, measured.bag.nullReasons);
          bag.info = {
            ...measured.bag.info,
            note: "Cold start is a new HostStore, HostEngine and server in a warm process: modules, JIT and the file cache are warm, so a real process start is slower.",
          };
          try {
            sqlOf(c).merge(host.tap.sql);
          } finally {
            await host.close();
          }
          return bag;
        },
      },
    ];
  },
};

/** S9: content search, idle and while sessions stream. */
export const s9: ScenarioDef = {
  id: "s9",
  defaultRepeats: 5,
  variants: (ctx) => [
    {
      name: "search-idle-and-streaming",
      params: { queries: ctx.param("queries", 30), streamSessions: ctx.param("streamSessions", 5) },
      primary: [
        "search.idle.p95",
        "search.streaming.p95",
        "search.first.ms",
        "search.afterCatchUp.ms",
        "delivery.p95",
        "eld.maxMs",
      ],
      run: async (c, repeat): Promise<RepeatResult> => {
        const template = await c.template(ctx.param("templateSessions", 600));
        const host = await openH1Host({ root: c.root, label: `s9-${repeat}`, template });
        const bag: MetricBag & { info?: Record<string, unknown> } = {
          metrics: {},
          nullReasons: {},
        };
        const rng = createRng(c.seed + repeat);
        const queries = ctx.param("queries", 30);
        const search = async () => {
          const start = nowMs();
          const result = await timed(host, "sessions.searchContent", {
            query: `${wordAt(rng)} ${wordAt(rng)}`,
          });
          return { ms: nowMs() - start, pending: Number(result.value?.pending ?? 0) };
        };
        try {
          // The real Host (host/cli.ts) starts the background index right after it listens.
          host.server.sessionSearch.start();
          const startedAt = nowMs();
          const first = await search();
          putValue(
            bag,
            "search.first.ms",
            first.ms,
            "first search right after the index started; waits up to its 1,500 ms catch-up limit",
          );
          putValue(bag, "search.first.pending", first.pending, "");
          // Let the background index catch up before measuring steady-state searches.
          let caughtUp = first.pending === 0;
          for (let i = 0; i < 30 && !caughtUp; i++) {
            caughtUp = (await search()).pending === 0;
            if (!caughtUp) await sleep(500);
          }
          putValue(bag, "search.catchUp.reached", caughtUp ? 1 : 0, "");
          putValue(
            bag,
            "search.catchUp.observedMs",
            caughtUp ? nowMs() - startedAt : null,
            "the index did not report zero pending conversations within the wait",
          );
          // A fresh search once the index reported it had caught up: no catch-up wait left in it.
          if (caughtUp) putValue(bag, "search.afterCatchUp.ms", (await search()).ms, "");
          else
            putValue(
              bag,
              "search.afterCatchUp.ms",
              null,
              "the index did not catch up, so no search after catch-up exists",
            );
          const idle: number[] = [];
          const idleWindow = await measureWindow(c, host, `s9-idle-${repeat}`, async () => {
            for (let i = 0; i < queries; i++) idle.push((await search()).ms);
          });
          putDist(bag, "search.idle", distribution(idle), "");
          window(bag, "search.idle.", idleWindow.bag, [
            "eld.maxMs",
            "cpu.processPct",
            "worker.writerBusyPct",
          ]);
          const during: number[] = [];
          const { integrity } = await streamOnHost(
            c,
            host,
            template,
            {
              sessions: ctx.param("streamSessions", 5),
              seconds: c.seconds(20),
              rate: 40,
              toolEvery: 150,
              clients: 1,
              label: `s9-${repeat}`,
              during: async (_h, stopped) => {
                while (!stopped()) {
                  during.push((await search()).ms);
                  await sleep(250);
                }
                return {};
              },
            },
            bag,
          );
          putDist(
            bag,
            "search.streaming",
            distribution(during),
            "no search finished while streaming",
          );
          bag.info = { ...bag.info, hostOpenMs: host.openMs };
          sqlOf(c).merge(host.tap.sql);
          return { ...bag, integrity };
        } finally {
          await host.close();
        }
      },
    },
  ],
};

export {
  Streamer,
  driveTurn,
  baselineOf,
  checkIntegrity,
  converge,
  startTurns,
  subscribeStandard,
  copyDatabase,
  mkdirSync,
  streamingRepeat,
  STREAM_PRIMARY,
};
