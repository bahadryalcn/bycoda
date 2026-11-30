import { monitorEventLoopDelay } from "node:perf_hooks";
import { statSync } from "node:fs";
import { openH1Host } from "./h1-host";
import {
  baselineOf,
  checkIntegrity,
  connectClient,
  converge,
  measureWindow,
  startTurns,
  subscribeStandard,
} from "./h1-common";
import { sqlOf } from "./h1-s-stream";
import { Streamer, driveTurn, type DrivenTurn } from "./h1-stream";
import type { Ctx, Integrity, RepeatResult, ScenarioDef } from "./h1-types";
import { nowMs, putValue, slope, sleep, type MetricBag } from "./h1-util";

const sizeOf = (path: string): number | null => {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
};

type Sample = {
  atSec: number;
  rssMB: number;
  heapUsedMB: number;
  externalMB: number;
  arrayBuffersMB: number;
  handles: number;
  eldP99Ms: number | null;
  eldMaxMs: number | null;
  cpuPct: number;
  walBytes: number | null;
  dbBytes: number | null;
  delegationBytes: number | null;
};

/**
 * S14: steady streaming for a long time. Turns are finished and restarted every `turnSeconds`
 * so transcripts, WAL and the files keep growing like a real day of use; a sample is taken every
 * `sampleSeconds`. Slopes use the samples after the first 20% (warm-up).
 */
export const s14: ScenarioDef = {
  id: "s14",
  defaultRepeats: 1,
  variants: (ctx) => {
    const sessions = ctx.param("sessions", 5);
    const seconds = ctx.seconds(1200);
    const sampleSeconds = ctx.param("sampleSeconds", ctx.options.smoke ? 1 : 30);
    const turnSeconds = ctx.param("turnSeconds", ctx.options.smoke ? 2 : 60);
    const rate = ctx.param("rate", 40);
    const toolEvery = ctx.param("toolEvery", 150);
    const templateSessions = ctx.param("templateSessions", 600);
    return [
      {
        name: `soak-${sessions}-sessions`,
        params: {
          sessions,
          seconds,
          sampleSeconds,
          turnSeconds,
          rate,
          toolEvery,
          templateSessions,
        },
        primary: [
          "slope.rssMBPerHour",
          "slope.heapUsedMBPerHour",
          "slope.handlesPerHour",
          "eld.p99Ms",
          "eld.maxMs",
          "cpu.processPct",
        ],
        run: async (c: Ctx, repeat: number): Promise<RepeatResult> => {
          const template = await c.template(templateSessions);
          const host = await openH1Host({
            root: c.root,
            label: `s14-${repeat}`,
            template,
            productionTimers: true,
          });
          const client = await connectClient(host, "soak");
          const bag: MetricBag & { info?: Record<string, unknown> } = {
            metrics: {},
            nullReasons: {},
          };
          const ids = template.sessionIds.slice(0, sessions);
          const samples: Sample[] = [];
          const integrity: Integrity = {
            ok: true,
            problems: [],
            checked: { rounds: 0, sessions: 0, deltas: 0, toolBlocks: 0 },
          };
          const delegationPath = `${host.dir}/delegation/messages.json`;
          let eld = monitorEventLoopDelay({ resolution: 10 });
          let cpu0 = process.cpuUsage();
          let sampleAt = nowMs();
          try {
            await subscribeStandard(client, host, ids);
            const startedAt = nowMs();
            eld.enable();
            const timer = setInterval(() => {
              const now = nowMs();
              const used = process.cpuUsage(cpu0);
              const memory = process.memoryUsage();
              samples.push({
                atSec: (now - startedAt) / 1000,
                rssMB: memory.rss / 1048576,
                heapUsedMB: memory.heapUsed / 1048576,
                externalMB: memory.external / 1048576,
                arrayBuffersMB: memory.arrayBuffers / 1048576,
                handles: process.getActiveResourcesInfo().length,
                eldP99Ms: eld.count ? eld.percentile(99) / 1e6 : null,
                eldMaxMs: eld.count ? eld.max / 1e6 : null,
                cpuPct: ((used.user + used.system) / 1000 / (now - sampleAt)) * 100,
                walBytes: sizeOf(`${host.dbPath}-wal`),
                dbBytes: sizeOf(host.dbPath),
                delegationBytes: sizeOf(delegationPath),
              });
              eld.reset();
              cpu0 = process.cpuUsage();
              sampleAt = now;
            }, sampleSeconds * 1000);
            const { bag: window } = await measureWindow(c, host, `s14-r${repeat}`, async () => {
              const end = nowMs() + seconds * 1000;
              let round = 0;
              while (nowMs() < end) {
                round++;
                const roundSeconds = Math.min(turnSeconds, (end - nowMs()) / 1000);
                const base = await baselineOf(host, ids);
                const runIds = await startTurns(host, ids, `s14-${repeat}-${round}`);
                const plan = { rate, toolEvery, seed: c.seed + round };
                const streamer = new Streamer(plan);
                const driven: DrivenTurn[] = ids.map((id, index) => {
                  const d = driveTurn(
                    id,
                    host.provider.latest(id)!,
                    c.seed * 1000 + round * 100 + index,
                  );
                  streamer.add(d);
                  return d;
                });
                streamer.start();
                await sleep(roundSeconds * 1000);
                streamer.stop();
                await converge([client], [], 1000);
                for (const d of driven) d.turn.finish();
                await Promise.all(ids.map((id) => host.engine.waitForRun(id, runIds.get(id))));
                const result = await checkIntegrity(host, driven, base, []);
                integrity.checked.rounds = round;
                integrity.checked.sessions! += result.checked.sessions!;
                integrity.checked.deltas! += result.checked.deltas!;
                integrity.checked.toolBlocks! += result.checked.toolBlocks!;
                if (!result.ok) {
                  integrity.ok = false;
                  integrity.problems.push(...result.problems.map((p) => `round ${round}: ${p}`));
                }
              }
              putValue(bag, "rounds", round, "");
            });
            clearInterval(timer);
            eld.disable();
            Object.assign(bag.metrics, window.metrics);
            Object.assign(bag.nullReasons, window.nullReasons);
            bag.info = { ...bag.info, ...window.info };
            const warm = samples.slice(Math.ceil(samples.length * 0.2));
            const perHour = (pick: (s: Sample) => number | null, name: string, reason: string) => {
              const points = warm.flatMap((s) => {
                const y = pick(s);
                return y === null ? [] : [{ x: s.atSec / 3600, y }];
              });
              putValue(bag, name, points.length >= 3 ? slope(points) : null, reason);
            };
            const few = "fewer than 3 samples after warm-up; run longer or lower sampleSeconds";
            perHour((s) => s.rssMB, "slope.rssMBPerHour", few);
            perHour((s) => s.heapUsedMB, "slope.heapUsedMBPerHour", few);
            perHour((s) => s.externalMB, "slope.externalMBPerHour", few);
            perHour((s) => s.handles, "slope.handlesPerHour", few);
            perHour((s) => s.walBytes, "slope.walBytesPerHour", few);
            perHour((s) => s.dbBytes, "slope.dbBytesPerHour", few);
            perHour(
              (s) => s.delegationBytes,
              "slope.delegationBytesPerHour",
              "no delegation file in this scenario",
            );
            putValue(bag, "samples.count", samples.length, "");
            bag.info = {
              ...bag.info,
              hostOpenMs: host.openMs,
              samples,
              note: "One client in the Host process holds the streamed views, so its growth is part of RSS and heap. Slopes are least-squares over samples after the first 20%; a short run cannot separate a leak from allocator and cache growth. Handles count is process.getActiveResourcesInfo() length.",
            };
            sqlOf(c).merge(host.tap.sql);
            return { ...bag, integrity };
          } finally {
            client.close();
            await host.close();
          }
        },
      },
    ];
  },
};
