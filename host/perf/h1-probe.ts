import {
  monitorEventLoopDelay,
  PerformanceObserver,
  performance,
  constants,
} from "node:perf_hooks";
import { statSync } from "node:fs";
import { perfMetrics } from "../diagnostics/perf-metrics";
import { globalTap, type H1Host } from "./h1-host";
import { distribution, emptyBag, putDist, putValue, type MetricBag } from "./h1-util";

type WorkerLike = {
  performance: {
    eventLoopUtilization: (
      a?: unknown,
      b?: unknown,
    ) => { utilization: number; active: number; idle: number };
  };
};

const size = (path: string): number | null => {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
};

/** Clears the cumulative RPC histograms so a window reads only its own calls. */
function resetPerfMetrics(): void {
  const series = (
    perfMetrics as unknown as {
      series: Map<string, { buckets: Float64Array; count: number; max: number }>;
    }
  ).series;
  for (const entry of series.values()) {
    entry.buckets.fill(0);
    entry.count = 0;
    entry.max = 0;
  }
}

/**
 * Measures one window. Overhead: one 10 ms event-loop-delay histogram, one GC observer, a 1 s
 * timer that stats two files, and a few array pushes per database call (about a microsecond
 * each). Nothing is serialized or logged while the window runs.
 */
export class Probe {
  private eld = monitorEventLoopDelay({ resolution: 10 });
  private gcMs: number[] = [];
  private gcObserver?: PerformanceObserver;
  private cpu0 = process.cpuUsage();
  private thread0?: NodeJS.CpuUsage;
  private elu0 = performance.eventLoopUtilization();
  private workers0: Array<{ name: string; worker: WorkerLike; at: unknown }> = [];
  private t0 = 0;
  private walMax = 0;
  private walTimer?: ReturnType<typeof setInterval>;
  private tapMark = { commits: 0, commitMs: 0, wait: 0, hold: 0, statements: 0 };
  private fs0 = { ...globalTap.fs };
  private loads0 = new Map<string, { loads: number; unchanged: number; ms: number }>();

  constructor(private readonly host: H1Host | null) {}

  private workers(): Array<{ name: string; worker: WorkerLike }> {
    const found: Array<{ name: string; worker: WorkerLike }> = [];
    const db = this.host?.store.db as unknown as
      | { worker?: WorkerLike; readPool?: { slots: Array<{ worker: WorkerLike }> } }
      | undefined;
    if (db?.worker) found.push({ name: "writer", worker: db.worker });
    db?.readPool?.slots.forEach((slot, index) =>
      found.push({ name: `reader${index}`, worker: slot.worker }),
    );
    return found;
  }

  start(): void {
    resetPerfMetrics();
    const host = this.host;
    if (host) {
      const tap = host.tap;
      this.tapMark = {
        commits: tap.commits,
        commitMs: tap.commitMs.length,
        wait: tap.queueWaitMs.length,
        hold: tap.holdMs.length,
        statements: tap.statements,
      };
      this.workers0 = this.workers().map((entry) => ({
        ...entry,
        at: entry.worker.performance.eventLoopUtilization(),
      }));
      this.walTimer = setInterval(() => {
        const wal = size(`${host.dbPath}-wal`);
        if (wal !== null) this.walMax = Math.max(this.walMax, wal);
      }, 1000);
      this.walTimer.unref();
    }
    this.fs0 = { ...globalTap.fs };
    this.loads0.clear();
    for (const [kind, entry] of globalTap.loads)
      this.loads0.set(kind, {
        loads: entry.loads,
        unchanged: entry.unchanged,
        ms: entry.ms.length,
      });
    this.gcObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) this.gcMs.push(entry.duration);
    });
    this.gcObserver.observe({ entryTypes: ["gc"] });
    this.eld.enable();
    this.thread0 = (
      process as unknown as { threadCpuUsage?: () => NodeJS.CpuUsage }
    ).threadCpuUsage?.();
    this.elu0 = performance.eventLoopUtilization();
    this.cpu0 = process.cpuUsage();
    this.t0 = performance.now();
  }

  stop(): MetricBag & { info: Record<string, unknown> } {
    const wallMs = performance.now() - this.t0;
    const cpu = process.cpuUsage(this.cpu0);
    const thread = (
      process as unknown as { threadCpuUsage?: (p?: NodeJS.CpuUsage) => NodeJS.CpuUsage }
    ).threadCpuUsage;
    const threadUse = thread && this.thread0 ? thread(this.thread0) : undefined;
    const elu = performance.eventLoopUtilization(this.elu0);
    this.eld.disable();
    this.gcObserver?.disconnect();
    if (this.walTimer) clearInterval(this.walTimer);
    const seconds = wallMs / 1000;
    const bag = emptyBag();
    const info: Record<string, unknown> = {};
    putValue(bag, "wallSeconds", seconds, "");
    putValue(bag, "cpu.processPct", ((cpu.user + cpu.system) / 1000 / wallMs) * 100, "");
    putValue(
      bag,
      "cpu.mainThreadPct",
      threadUse ? ((threadUse.user + threadUse.system) / 1000 / wallMs) * 100 : null,
      "process.threadCpuUsage is not available on this Node",
    );
    putValue(bag, "eventLoop.utilizationPct", elu.utilization * 100, "");
    const count = this.eld.count;
    putValue(bag, "eld.meanMs", count ? this.eld.mean / 1e6 : null, "no samples");
    putValue(bag, "eld.p99Ms", count ? this.eld.percentile(99) / 1e6 : null, "no samples");
    putValue(bag, "eld.maxMs", count ? this.eld.max / 1e6 : null, "no samples");
    this.eld.reset();
    putValue(bag, "gc.count", this.gcMs.length, "");
    putValue(
      bag,
      "gc.totalMs",
      this.gcMs.reduce((a, b) => a + b, 0),
      "",
    );
    putValue(bag, "gc.maxMs", this.gcMs.length ? Math.max(...this.gcMs) : 0, "");
    void constants;
    const memory = process.memoryUsage();
    putValue(bag, "memory.rssMB", memory.rss / 1048576, "");
    putValue(bag, "memory.heapUsedMB", memory.heapUsed / 1048576, "");

    const host = this.host;
    if (host) {
      const tap = host.tap;
      const commitMs = tap.commitMs.slice(this.tapMark.commitMs);
      const waits = tap.queueWaitMs.slice(this.tapMark.wait);
      const holds = tap.holdMs.slice(this.tapMark.hold);
      putValue(bag, "db.commitsPerSec", (tap.commits - this.tapMark.commits) / seconds, "");
      putValue(
        bag,
        "db.statementsPerSec",
        (tap.statements - this.tapMark.statements) / seconds,
        "",
      );
      putDist(bag, "db.commitMs", distribution(commitMs), "no commits in the window");
      putDist(
        bag,
        "db.queueWaitMs",
        distribution(waits),
        "no top-level database scopes in the window",
      );
      putDist(bag, "db.holdMs", distribution(holds), "no top-level database scopes in the window");
      const wal = size(`${host.dbPath}-wal`);
      putValue(
        bag,
        "wal.maxBytes",
        wal === null ? null : Math.max(this.walMax, wal),
        "no WAL file",
      );
      putValue(bag, "wal.endBytes", wal, "no WAL file");
      putValue(bag, "db.fileBytes", size(host.dbPath), "no database file");
      const workerNow = this.workers();
      let readerMax: number | null = null;
      for (const before of this.workers0) {
        const now = workerNow.find((entry) => entry.worker === before.worker);
        if (!now) continue;
        const use = now.worker.performance.eventLoopUtilization(before.at as never);
        if (before.name === "writer")
          putValue(bag, "worker.writerBusyPct", use.utilization * 100, "");
        else readerMax = Math.max(readerMax ?? 0, use.utilization * 100);
      }
      if (!("worker.writerBusyPct" in bag.metrics))
        putValue(bag, "worker.writerBusyPct", null, "the database worker object was not reachable");
      putValue(
        bag,
        "worker.readerMaxBusyPct",
        readerMax,
        "no reader worker was alive (pool off or not started)",
      );
      info.workerBusyNote =
        "Worker busy % is the worker event-loop utilization (time not idle), not OS thread CPU; the main thread also reports process.threadCpuUsage when the runtime has it.";
    }

    let total = 0;
    let unchanged = 0;
    const perKind: Record<string, number> = {};
    for (const [kind, entry] of globalTap.loads) {
      const before = this.loads0.get(kind) ?? { loads: 0, unchanged: 0, ms: 0 };
      const loads = entry.loads - before.loads;
      total += loads;
      unchanged += entry.unchanged - before.unchanged;
      perKind[kind] = loads;
      putDist(
        bag,
        `streamLoad.${kind}Ms`,
        distribution(entry.ms.slice(before.ms)),
        `no ${kind} stream loads`,
      );
    }
    putValue(bag, "streamLoad.perSec", total / seconds, "");
    putValue(
      bag,
      "streamLoad.unchangedPct",
      total ? (unchanged / total) * 100 : null,
      "no stream loads",
    );
    for (const [kind, loads] of Object.entries(perKind))
      putValue(bag, `streamLoad.${kind}PerSec`, loads / seconds, "");

    const fs = globalTap.fs;
    putValue(bag, "fs.writesPerSec", (fs.writes - this.fs0.writes) / seconds, "");
    putValue(bag, "fs.fsyncsPerSec", (fs.fsyncs - this.fs0.fsyncs) / seconds, "");
    putValue(bag, "fs.fsyncMs", fs.fsyncMs - this.fs0.fsyncMs, "");
    putValue(bag, "fs.delegationWrites", fs.delegationWrites - this.fs0.delegationWrites, "");
    putValue(bag, "fs.delegationFsyncs", fs.delegationFsyncs - this.fs0.delegationFsyncs, "");
    putValue(bag, "fs.delegationBytes", fs.delegationBytes - this.fs0.delegationBytes, "");
    info.fsNote =
      "Counts fs/promises handle writes and fsyncs (Host state files). SQLite writes and fsyncs happen inside the database workers and are not counted.";

    const snapshot = perfMetrics.snapshot();
    info.hostRpc = snapshot.metrics
      .filter((m) => m.name !== "other")
      .sort((a, b) => b.p95 - a.p95)
      .slice(0, 12);
    return Object.assign(bag, { info });
  }
}
