import { openH1Host } from "./h1-host";
import { DelayProxy } from "./h1-proxy";
import { sqlOf, streamOnHost, STREAM_PRIMARY } from "./h1-s-stream";
import type { Ctx, RepeatResult, ScenarioDef } from "./h1-types";
import {
  createRng,
  distribution,
  nowMs,
  putDist,
  putValue,
  sleep,
  type MetricBag,
} from "./h1-util";

/** S10: a remote client through a test-only proxy: 150 ms round trip, 1 Mbit/s each way. */
export const s10: ScenarioDef = {
  id: "s10",
  defaultRepeats: 5,
  variants: (ctx) => {
    const rttMs = ctx.param("rttMs", 150);
    const kbit = ctx.param("kbitPerSecond", 1000);
    const sessions = ctx.param("sessions", 5);
    return [
      {
        name: `remote-${sessions}-sessions-${rttMs}ms-${kbit}kbit`,
        params: { rttMs, kbitPerSecond: kbit, sessions, seconds: ctx.seconds(60) },
        primary: [
          "delivery.p95",
          "delivery.max",
          "open.subscribeAllMs",
          "link.downstreamUtilizationPct",
          "drain.convergeMs",
        ],
        run: async (c: Ctx, repeat: number): Promise<RepeatResult> => {
          const template = await c.template(ctx.param("templateSessions", 600));
          const host = await openH1Host({ root: c.root, label: `s10-${repeat}`, template });
          const proxy = new DelayProxy(host.port, {
            oneWayDelayMs: rttMs / 2,
            bytesPerSecond: (kbit * 1000) / 8,
          });
          await proxy.start();
          const bag: MetricBag & { info?: Record<string, unknown> } = {
            metrics: {},
            nullReasons: {},
          };
          try {
            const seconds = c.seconds(60);
            const { integrity } = await streamOnHost(
              c,
              host,
              template,
              {
                sessions,
                seconds,
                rate: c.param("rate", 40),
                toolEvery: c.param("toolEvery", 150),
                clients: 1,
                label: `s10-${repeat}`,
                via: {
                  wsBase: `ws://127.0.0.1:${proxy.port}`,
                  httpBase: `http://127.0.0.1:${proxy.port}`,
                },
              },
              bag,
            );
            const cap = (kbit * 1000) / 8;
            putValue(bag, "link.downstreamBytes", proxy.stats.bytesFromHost, "");
            putValue(bag, "link.upstreamBytes", proxy.stats.bytesToHost, "");
            putValue(
              bag,
              "link.downstreamUtilizationPct",
              (proxy.stats.bytesFromHost / (seconds + 2) / cap) * 100,
              "whole run including opening and drain",
            );
            putValue(bag, "link.maxBacklogMs", proxy.stats.maxBacklogMs, "");
            bag.info = {
              ...bag.info,
              hostOpenMs: host.openMs,
              proxy: proxy.stats,
              note: "delivery latency includes half the round trip, serialization at the cap and any backlog",
            };
            sqlOf(c).merge(host.tap.sql);
            return { ...bag, integrity };
          } finally {
            await proxy.close();
            await host.close();
          }
        },
      },
    ];
  },
};

/** S11: every client loses its connection at once, five times, and must end with exact content. */
export const s11: ScenarioDef = {
  id: "s11",
  defaultRepeats: 3,
  variants: (ctx) => {
    const drops = ctx.param("drops", 5);
    const every = ctx.param("dropEverySeconds", ctx.options.smoke ? 3 : 20);
    const clients = ctx.param("clients", 8);
    const sessions = ctx.param("sessions", 6);
    return [
      {
        name: `${clients}-clients-${sessions}-sessions-${drops}-drops`,
        params: { drops, dropEverySeconds: every, clients, sessions },
        primary: [
          "reconnect.liveMs.max",
          "reconnect.liveMs.p50",
          "eld.maxMs",
          "bytes.perClientPerSec",
        ],
        run: async (c: Ctx, repeat: number): Promise<RepeatResult> => {
          const template = await c.template(ctx.param("templateSessions", 600));
          const host = await openH1Host({ root: c.root, label: `s11-${repeat}`, template });
          const bag: MetricBag & { info?: Record<string, unknown> } = {
            metrics: {},
            nullReasons: {},
          };
          try {
            const live: number[] = [];
            const attempts: number[] = [];
            const waited: number[] = [];
            let answers429 = 0;
            // Overall limit for every client to be connected again after a drop; a miss fails the scenario.
            const reconnectDeadlineMs = ctx.param("reconnectDeadlineSeconds", 60) * 1000;
            const retrySeed = ctx.param("retrySeed", 11);
            const { integrity } = await streamOnHost(
              c,
              host,
              template,
              {
                sessions,
                seconds: drops * every + 2,
                rate: c.param("rate", 40),
                toolEvery: c.param("toolEvery", 150),
                clients,
                label: `s11-${repeat}`,
                during: async (_host, stopped, all) => {
                  for (let n = 0; n < drops && !stopped(); n++) {
                    await sleep(every * 1000);
                    if (stopped()) break;
                    const start = nowMs();
                    for (const client of all) client.drop();
                    await sleep(50);
                    // Every client retries like the desktop client; the Host answers 429 past its per-source limit.
                    const deadlineAt = start + reconnectDeadlineMs;
                    const reports = await Promise.all(
                      all.map((client, index) =>
                        client.reconnect({
                          deadlineAt,
                          random: createRng(retrySeed + n * 1000 + index),
                        }),
                      ),
                    );
                    for (const report of reports) {
                      attempts.push(report.attempts);
                      answers429 += report.answers429;
                      waited.push(report.waitedMs);
                    }
                    // Live again: every stream of every client holds a fresh snapshot.
                    await Promise.all(
                      all.flatMap((client) =>
                        [...client.subs.values()].map((sub) =>
                          client.whenApplied(sub, (s) => s.snapshots > 0, 60_000),
                        ),
                      ),
                    );
                    live.push(nowMs() - start);
                  }
                  return {};
                },
              },
              bag,
            );
            putDist(bag, "reconnect.liveMs", distribution(live), "no drop completed");
            putValue(bag, "reconnect.answers429", answers429, "");
            putDist(bag, "reconnect.attempts", distribution(attempts), "no drop completed");
            putDist(bag, "reconnect.backoffWaitMs", distribution(waited), "no drop completed");
            putValue(bag, "reconnect.streamsPerClient", 2 + sessions, "");
            putValue(bag, "reconnect.totalStreams", clients * (2 + sessions), "");
            bag.info = {
              ...bag.info,
              hostOpenMs: host.openMs,
              liveMsEach: live,
              retry:
                "full jitter over min(250 ms * 2^attempt, 5 s), at least 250 ms (saved loopback route of the desktop client), seeded",
              note: "Live again = from dropping every socket until every client holds a new snapshot for every stream, including the fixed 50 ms pause before reconnecting and any backoff wait after a 429.",
            };
            sqlOf(c).merge(host.tap.sql);
            return { ...bag, integrity };
          } finally {
            await host.close();
          }
        },
      },
    ];
  },
};

export { STREAM_PRIMARY };
