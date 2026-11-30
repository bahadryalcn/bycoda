import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type CDPSession, type Page } from "@playwright/test";
import { HARNESS_VERSION, encodeConfig, type FixtureConfig } from "./config.ts";
import { judge, sampleMachine, type MachineVerdict } from "./machine.ts";
import { aggregate, printTable, type MetricValue, type Repeat } from "./report.ts";
import { MISSING, SCENARIOS, type ActContext, type Params, type Scenario } from "./scenarios.ts";
import { readBuildStamp, repository, serveProduction, serveScan, type Served } from "./serve.ts";
import { summarizeTrace } from "./trace.ts";
import type { ProbeResult } from "./probe.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const USAGE = `Renderer harness H2 (production build of the fixture, fake native boundary, real RemoteSession path)

  node ${path.relative(repository, path.join(here, "run-perf.ts")).split("\\").join("/")} --scenario <name[,name]|all> --out <absolute dir> [options]

  --scenario   ${SCENARIOS.map((scenario) => scenario.name).join(", ")}
  --repeats    repeats per scenario including the warm-up, which is dropped (default 6; smoke: 2)
  --seconds    length of the streamed/idle window in seconds (default 30; fixed-length scenarios ignore it)
  --seed       seed of every generated transcript and stream (default 1)
  --switches   chat switches in switch20 (default 20; use fewer only for smoke runs)
  --out        absolute output folder; one <scenario>.<effects>.json per scenario
  --effects    on | off | bg-only | both  (chat background + glass blur; default on; both = on and off)
  --trace      one traced repeat per scenario: Chromium trace + CPU profile + summary; written as
               <scenario>.<effects>.trace-run.json and never mixed with normal results
  --counts     adds a separate pass on the development build with react-scan (renders per delta, top components)
  --counts-only  only that pass
  --smoke      short machine check (1.5 s, 20 MB) and results marked smoke
  --headed     headed Chromium (GPU raster is possible; default is headless)
  --build-dir  absolute folder to build into and reuse when it was built from the same source
  --list       print scenarios and exit
`;

type Options = {
  scenarios: string[];
  repeats: number;
  seconds: number;
  seed: number;
  switches: number;
  out: string;
  effects: FixtureConfig["effects"][];
  trace: boolean;
  counts: boolean;
  countsOnly: boolean;
  smoke: boolean;
  headed: boolean;
  buildDir?: string;
};

function parse(argv: string[]): Options {
  const flags = new Map<string, string | true>();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument ${arg}`);
    const name = arg.slice(2);
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(name, next);
      index++;
    } else flags.set(name, true);
  }
  if (flags.has("help") || flags.has("h")) {
    console.log(USAGE);
    process.exit(0);
  }
  if (flags.has("list")) {
    for (const scenario of SCENARIOS)
      console.log(`${scenario.name.padEnd(16)} ${scenario.description}`);
    for (const [name, reason] of Object.entries(MISSING))
      console.log(`${name.padEnd(16)} MISSING: ${reason}`);
    process.exit(0);
  }
  const text = (name: string) => {
    const value = flags.get(name);
    return typeof value === "string" ? value : undefined;
  };
  const number = (name: string, fallback: number) => {
    const raw = text(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) throw new Error(`--${name} needs a positive number`);
    return value;
  };
  const smoke = flags.has("smoke");
  const out = text("out");
  if (!out || !path.isAbsolute(out)) throw new Error("--out must be an absolute folder\n" + USAGE);
  const wanted = text("scenario");
  if (!wanted) throw new Error("--scenario is required\n" + USAGE);
  const names = wanted === "all" ? SCENARIOS.map((scenario) => scenario.name) : wanted.split(",");
  for (const name of names)
    if (!SCENARIOS.some((scenario) => scenario.name === name))
      throw new Error(MISSING[name] ? `${name}: ${MISSING[name]}` : `Unknown scenario ${name}`);
  const effectsText = text("effects") ?? "on";
  const effects = (effectsText === "both" ? ["on", "off"] : [effectsText]) as Options["effects"];
  for (const value of effects)
    if (!["on", "off", "bg-only"].includes(value)) throw new Error(`Unknown --effects ${value}`);
  const buildDir = text("build-dir");
  if (buildDir && !path.isAbsolute(buildDir)) throw new Error("--build-dir must be absolute");
  return {
    scenarios: names,
    repeats: Math.floor(number("repeats", smoke ? 2 : 6)),
    seconds: number("seconds", smoke ? 5 : 30),
    seed: Math.floor(number("seed", 1)),
    switches: Math.floor(number("switches", 20)),
    out,
    effects,
    trace: flags.has("trace"),
    counts: flags.has("counts") || flags.has("counts-only"),
    countsOnly: flags.has("counts-only"),
    smoke,
    headed: flags.has("headed"),
    buildDir,
  };
}

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repository, encoding: "utf8", timeout: 30_000 }).trim();
}

function harnessHash(): string {
  const hash = createHash("sha256");
  for (const file of readdirSync(here).sort())
    hash.update(file).update(readFileSync(path.join(here, file)));
  return hash.digest("hex").slice(0, 16);
}

function sourceStamp() {
  const head = git("rev-parse", "HEAD");
  const porcelain = git("status", "--porcelain");
  // Source files that are part of the build: tracked changes and untracked files outside ignored folders.
  const changed = porcelain
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(3));
  const diff = git(
    "diff",
    "HEAD",
    "--stat",
    "--",
    "src",
    "host",
    "scripts/build",
    "tests/browser/render-budget",
  );
  return {
    head,
    dirty: changed.length > 0,
    dirtyFileCount: changed.length,
    dirtyFilesSha: createHash("sha256").update(porcelain).update(diff).digest("hex").slice(0, 16),
    harness: HARNESS_VERSION,
    harnessHash: harnessHash(),
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Cdp = {
  task: number;
  script: number;
  layout: number;
  style: number;
  layouts: number;
  recalcs: number;
  nodes: number;
  listeners: number;
  heap: number;
};

async function cdpMetrics(cdp: CDPSession): Promise<Cdp> {
  const { metrics } = (await cdp.send("Performance.getMetrics")) as {
    metrics: { name: string; value: number }[];
  };
  const get = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0;
  const counters = (await cdp.send("Memory.getDOMCounters")) as {
    nodes: number;
    jsEventListeners: number;
  };
  return {
    task: get("TaskDuration"),
    script: get("ScriptDuration"),
    layout: get("LayoutDuration"),
    style: get("RecalcStyleDuration"),
    layouts: get("LayoutCount"),
    recalcs: get("RecalcStyleCount"),
    nodes: counters.nodes,
    listeners: counters.jsEventListeners,
    heap: get("JSHeapUsedSize"),
  };
}

/** Heap after two forced collections: the retained size, not what the allocator happened to hold. */
async function collectedHeap(cdp: CDPSession): Promise<number> {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const usage = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number };
  return usage.usedSize;
}

type Setup = {
  options: Options;
  scenario: Scenario;
  params: Params;
  origin: string;
  path: string;
  mode: Served["mode"];
  scan: boolean;
};

async function runRepeat(
  browser: Browser,
  setup: Setup,
  index: number,
  traceDir?: string,
): Promise<Repeat> {
  const { scenario, params, origin, scan, options } = setup;
  const config = scenario.config(params);
  const reasons: string[] = [];
  const messages = new Set<string>();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  let crashed = false;
  page.on("crash", () => (crashed = true));
  page.on("pageerror", (error) => messages.add(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning")
      messages.add(`${message.type()}: ${message.text().slice(0, 300)}`);
  });
  const cdp = await context.newCDPSession(page);
  const nullReasons: Record<string, string> = {};
  const values: Record<string, MetricValue> = {};
  const raw: Record<string, unknown> = {};
  try {
    await cdp.send("Performance.enable");
    await cdp.send("HeapProfiler.enable");
    await page.goto(`${origin}${setup.path}?cfg=${encodeConfig(config)}`, {
      waitUntil: "load",
      timeout: 120_000,
    });
    await page.waitForFunction(
      () => {
        const fixture = window.__fixture;
        if (!fixture) return false;
        const status = fixture.status();
        const visible = fixture.config.visible.every((i) => status.snapshots[`perf-session-${i}`]);
        // The renderer is ready when the Host change feed holds its request (the app's normal path for a
        // chat that was read as a page) or, if it opened tail streams instead, when those streams are up.
        const foreground = fixture.config.stream?.foreground ?? [];
        const streams = foreground.every((i) => status.streams.includes(`perf-session-${i}`));
        const listening = status.polls > 0 || streams;
        return visible && (foreground.length === 0 || listening);
      },
      null,
      // The development server transforms about a thousand modules on the first load (about a minute).
      { timeout: scan ? 300_000 : 60_000, polling: 250 },
    );
    await sleep(1500);
    await page.evaluate(() => window.__fixture.prepare());
    const counters: Record<string, number> = {};
    const actContext: ActContext = { page, params, config, counters };
    await scenario.prepare?.(actContext);
    await sleep(1000);

    const heapBefore = await collectedHeap(cdp);
    const before = await cdpMetrics(cdp);
    await page.evaluate(() => window.__fixture.resetStats());
    if (scan) await page.evaluate(() => window.__renderMeter!.reset());
    let profile: unknown;
    if (traceDir) {
      await browser.startTracing(page, {
        categories: [
          "devtools.timeline",
          "disabled-by-default-devtools.timeline",
          "v8.execute",
          "blink.user_timing",
          "loading",
        ],
      });
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.setSamplingInterval", { interval: 1000 });
      await cdp.send("Profiler.start");
    }
    await page.evaluate(() => window.__fixture.probeBegin());
    const startedAt = performance.now();
    await scenario.act(actContext);
    const wallMs = performance.now() - startedAt;
    const probe = (await page.evaluate(() => window.__fixture.probeEnd())) as ProbeResult;
    const after = await cdpMetrics(cdp);
    let traceBuffer: Buffer | undefined;
    if (traceDir) {
      profile = ((await cdp.send("Profiler.stop")) as { profile: unknown }).profile;
      traceBuffer = await browser.stopTracing();
    }
    const status = (await page.evaluate(() => window.__fixture.status())) as {
      streamStats: Record<string, unknown> & {
        desyncs: number;
        hostSimMs: number;
        eventsDelivered: number;
        batchesDelivered: number;
        maxBatchEvents: number;
        bytesDelivered: number;
        ipc: Record<string, number>;
        rpc: Record<string, number>;
        unhandled: Record<string, number>;
      };
      hostCounts: Record<string, number>;
    };
    const marks = (await page.evaluate(() => window.__fixture.marks())) as Record<string, number>;
    let renders: unknown;
    if (scan) renders = await page.evaluate(() => window.__renderMeter!.snapshot());
    await page.evaluate(() => window.__fixture.stop());
    const heapAfter = await collectedHeap(cdp);
    const afterCounters = await cdpMetrics(cdp);

    // ---- validation: a run that did not render the stream is invalid, not fast ----
    const plan = config.stream;
    if (crashed) reasons.push("page crashed");
    if (plan) {
      const seen = probe.delta.liveness.finalSeen;
      const emitted = probe.delta.liveness.finalEmitted;
      for (const [session, token] of Object.entries(emitted))
        if (seen[session] !== token)
          reasons.push(
            `visible text did not follow the stream: ${session} showed token ${seen[session] ?? "none"} of ${token}`,
          );
      if (probe.delta.liveness.distinctValues < Math.min(10, plan.commits / 4))
        reasons.push(
          `transcript not live in the DOM: ${probe.delta.liveness.distinctValues} distinct values`,
        );
      // `monotonic` is kept in the raw probe only: a re-mounted older block legitimately shows an older token.
      if (status.streamStats.desyncs > 0)
        reasons.push(
          `replay desync: ${status.streamStats.desyncs} events were not the precomputed ones`,
        );
    }
    // "ResizeObserver loop completed with undelivered notifications" is a browser notice, not a failure;
    // it is counted in the result (it points at layout work in the app) but does not invalidate a run.
    const resizeNotices = probe.errors.filter((error) => /ResizeObserver loop/.test(error)).length;
    const realErrors = probe.errors.filter((error) => !/ResizeObserver loop/.test(error));
    values["errors.resizeObserverLoop"] = resizeNotices;
    if (realErrors.length) reasons.push(`page errors: ${realErrors.slice(0, 3).join(" | ")}`);
    for (const message of messages)
      if (/falling back to HTTP|crash/i.test(message))
        reasons.push(`transport problem: ${message}`);
    if (!probe.loaf.supported)
      nullReasons["loaf.count"] = "Chromium here has no long-animation-frame entries";

    const idleMs = probe.durationMs;
    const sec = (value: number) => value * 1000;
    const taskMs = sec(after.task - before.task);
    const scriptMs = sec(after.script - before.script);
    const layoutMs = sec(after.layout - before.layout);
    const styleMs = sec(after.style - before.style);
    Object.assign(values, {
      "window.wallMs": wallMs,
      "window.probeMs": idleMs,
      "loaf.count": probe.loaf.supported ? probe.loaf.count : null,
      "loaf.totalMs": probe.loaf.supported ? probe.loaf.totalMs : null,
      "loaf.maxMs": probe.loaf.supported ? probe.loaf.maxMs : null,
      "loaf.blockingMs": probe.loaf.supported ? probe.loaf.blockingMs : null,
      "longTask.count": probe.longTasks.count,
      "longTask.totalMs": probe.longTasks.totalMs,
      "longTask.maxMs": probe.longTasks.maxMs,
      "longTask.blockingMs": probe.longTasks.blockingMs,
      "frame.count": probe.frames.count,
      "frame.p50Ms": probe.frames.p50,
      "frame.p95Ms": probe.frames.p95,
      "frame.maxMs": probe.frames.max,
      "frame.dropped": probe.frames.dropped,
      "frame.over100Ms": probe.frames.over100,
      "frame.over200Ms": probe.frames.over200,
      "cpu.taskMs": taskMs,
      "cpu.scriptMs": scriptMs,
      "cpu.layoutMs": layoutMs,
      "cpu.styleMs": styleMs,
      "cpu.otherMs": Math.max(0, taskMs - scriptMs - layoutMs - styleMs),
      "cpu.busyPercent": idleMs > 0 ? (100 * taskMs) / idleMs : null,
      "cpu.layoutCount": after.layouts - before.layouts,
      "cpu.styleRecalcCount": after.recalcs - before.recalcs,
      "heap.beforeMB": heapBefore / 1048576,
      "heap.afterMB": heapAfter / 1048576,
      "heap.deltaMB": (heapAfter - heapBefore) / 1048576,
      "dom.nodesBefore": before.nodes,
      "dom.nodesAfter": afterCounters.nodes,
      "listeners.cdpDelta": afterCounters.listeners - before.listeners,
      "listeners.addedMinusRemoved": probe.listeners.added - probe.listeners.removed,
      "timers.liveIntervals": probe.timers.liveIntervals,
      "timers.liveTimeouts": probe.timers.liveTimeouts,
      "timers.created": probe.timers.created,
      "timers.cleared": probe.timers.cleared,
      "host.hostSimMs": status.streamStats.hostSimMs,
      "host.eventsDelivered": status.streamStats.eventsDelivered,
      "host.batchesDelivered": status.streamStats.batchesDelivered,
      "host.maxBatchEvents": status.streamStats.maxBatchEvents,
      "host.bytesDelivered": status.streamStats.bytesDelivered,
      "host.sessionsSyncCalls": status.streamStats.rpc["sessions.sync"] ?? 0,
      "host.sessionsPageCalls": status.streamStats.rpc["sessions.page"] ?? 0,
      "host.sessionsListCalls": status.streamStats.rpc["sessions.list"] ?? 0,
      "host.machineChangesCalls": status.streamStats.rpc["machine.changes"] ?? 0,
      "host.ackCalls": status.streamStats.rpc["subscriptions.ack"] ?? 0,
    });
    if (plan) {
      Object.assign(values, {
        "delta.emitted": probe.delta.emitted,
        "delta.notSeen": probe.delta.notSeen,
        "delta.toDomP50Ms": probe.delta.toDomMs.p50,
        "delta.toDomP95Ms": probe.delta.toDomMs.p95,
        "delta.toDomMaxMs": probe.delta.toDomMs.max,
        "delta.toFrameP50Ms": probe.delta.toFrameMs.p50,
        "delta.toFrameP95Ms": probe.delta.toFrameMs.p95,
        "delta.toFrameMaxMs": probe.delta.toFrameMs.max,
      });
    } else
      for (const name of ["delta.toDomP50Ms", "delta.toFrameP50Ms", "delta.toFrameP95Ms"])
        nullReasons[name] = "scenario streams nothing";
    if (counters.keystrokes || counters.switches) {
      Object.assign(values, {
        "input.keystrokeToFrameP50Ms": probe.interactions.keystrokeToFrameMs.p50,
        "input.keystrokeToFrameP95Ms": probe.interactions.keystrokeToFrameMs.p95,
        "input.keystrokeToFrameMaxMs": probe.interactions.keystrokeToFrameMs.max,
        "input.slowInteractions": probe.interactions.count,
        "input.slowInteractionMaxMs": probe.interactions.durationMs.max,
        "input.inputDelayMaxMs": probe.interactions.inputDelayMs.max,
        "switch.p50Ms": probe.switches.latencyMs.p50,
        "switch.p95Ms": probe.switches.latencyMs.p95,
        "switch.maxMs": probe.switches.latencyMs.max,
        "switch.count": probe.switches.count,
      });
    }
    if (config.search) {
      Object.assign(values, {
        "search.resultToPaintP50Ms": probe.search.resultToPaintMs.p50,
        "search.resultToPaintP95Ms": probe.search.resultToPaintMs.p95,
        "search.resultToPaintMaxMs": probe.search.resultToPaintMs.max,
        "search.replies": probe.search.resultToPaintMs.count + probe.search.repliesUnpainted,
        "host.searchCalls": status.streamStats.rpc["sessions.searchContent"] ?? 0,
      });
      // The reply time is taken where the Host model hands it over, so the figure is model-to-paint.
      if (!probe.search.resultToPaintMs.count) reasons.push("no search reply reached the page");
    }
    const firstSnapshot = Object.entries(marks).find(([name]) => name.startsWith("firstSnapshot:"));
    if (firstSnapshot && marks.scriptStart !== undefined)
      values["open.scriptStartToFirstSnapshotMs"] = firstSnapshot[1] - marks.scriptStart;
    nullReasons["cpu.paintMs"] =
      "paint time is only in a Chromium trace; rerun with --trace (never mixed with normal results)";
    values["cpu.paintMs"] = null;
    if (scan) {
      const meter = renders as { commits: number; renders: number; byName: Record<string, number> };
      const deltas = plan ? plan.commits * plan.deltasPerCommit * plan.foreground.length : 0;
      values["react.commits"] = meter.commits;
      values["react.renders"] = meter.renders;
      if (deltas > 0) {
        values["react.commitsPerDelta"] = meter.commits / deltas;
        values["react.rendersPerDelta"] = meter.renders / deltas;
      } else nullReasons["react.commitsPerDelta"] = "scenario streams nothing";
      raw.topComponents = Object.entries(meter.byName)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 15)
        .map(([name, count]) => ({
          name,
          renders: count,
          perDelta: deltas ? count / deltas : null,
        }));
    } else {
      for (const name of [
        "react.commits",
        "react.renders",
        "react.commitsPerDelta",
        "react.rendersPerDelta",
      ])
        nullReasons[name] =
          "needs react-scan on the development build: run with --counts (separate pass)";
    }
    raw.probe = probe;
    raw.counters = counters;
    raw.transport = {
      // What the app chose on its own: it opens tail streams only for a snapshot without a history window.
      usedPath:
        (status.streamStats.rpc["subscriptions.open"] ?? 0) > 0
          ? "tail stream (subscriptions.open)"
          : "change feed (machine.changes hint + sessions.sync)",
      ipc: status.streamStats.ipc,
      rpc: status.streamStats.rpc,
      unhandled: status.streamStats.unhandled,
      hostCounts: status.hostCounts,
    };
    raw.marks = marks;
    raw.consoleMessages = [...messages].slice(0, 40);
    raw.cdp = { before, after, afterCounters };
    if (traceDir && traceBuffer) {
      mkdirSync(traceDir, { recursive: true });
      const stem = path.join(traceDir, `trace-${scenario.name}.${params.effects}`);
      writeFileSync(`${stem}.json`, traceBuffer);
      writeFileSync(`${stem}.cpuprofile`, JSON.stringify(profile));
      raw.trace = await summarizeTrace(traceBuffer, profile, { origin });
      raw.traceFiles = [`${stem}.json`, `${stem}.cpuprofile`];
      const split = (raw.trace as { mainThreadMs?: Record<string, number> }).mainThreadMs;
      if (split) {
        values["cpu.paintMs"] = split.paint ?? null;
        delete nullReasons["cpu.paintMs"];
      }
    }
  } catch (error) {
    reasons.push(`run failed: ${error instanceof Error ? error.message : String(error)}`);
    raw.consoleMessages = [...messages].slice(0, 40);
  } finally {
    await context.close().catch(() => {});
  }
  void options;
  return {
    index,
    warmup: index === 0,
    valid: reasons.length === 0,
    invalidReasons: reasons,
    values,
    nullReasons,
    raw,
  };
}

async function describeBrowser(browser: Browser, headed: boolean) {
  const info: Record<string, unknown> = { name: "chromium", version: browser.version(), headed };
  try {
    const session = await browser.newBrowserCDPSession();
    const system = (await session.send("SystemInfo.getInfo")) as unknown as {
      gpu?: { devices?: Record<string, unknown>[]; featureStatus?: Record<string, string> };
    };
    const devices = system.gpu?.devices ?? [];
    const features = system.gpu?.featureStatus ?? {};
    const names = devices.map(
      (device) => `${String(device.vendorString ?? "")} ${String(device.deviceString ?? "")}`,
    );
    const compositing = features.gpu_compositing ?? "unknown";
    const software =
      names.some((name) => /swiftshader|basic render|llvmpipe|software/i.test(name)) ||
      /^disabled|software/i.test(compositing);
    info.gpu = {
      devices: names,
      featureStatus: features,
      rendering: software ? "software" : /^enabled/i.test(compositing) ? "hardware" : "unknown",
      basis: "SystemInfo.getInfo: device names and the gpu_compositing feature status",
    };
    await session.detach();
  } catch (error) {
    info.gpu = {
      rendering: "unknown",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  return info;
}

async function main() {
  const options = parse(process.argv.slice(2));
  mkdirSync(options.out, { recursive: true });
  const stamp = sourceStamp();
  console.log(
    `H2 ${HARNESS_VERSION} head ${stamp.head.slice(0, 9)} ${stamp.dirty ? `dirty(${stamp.dirtyFileCount})` : "clean"}` +
      `${options.smoke ? " SMOKE" : ""}${options.trace ? " TRACE" : ""} out ${options.out}`,
  );
  let production: Served | undefined;
  let scan: Served | undefined;
  let browser: Browser | undefined;
  let scanWarm = false;
  const summaries: Parameters<typeof printTable>[0] = [];
  const countSummaries: Parameters<typeof printTable>[0] = [];
  try {
    if (!options.countsOnly) {
      let rebuild = true;
      if (options.buildDir && existsSync(options.buildDir)) {
        const existing = readBuildStamp(options.buildDir);
        if (
          existing &&
          existing.head === stamp.head &&
          existing.dirtyFilesSha === stamp.dirtyFilesSha &&
          existing.harnessHash === stamp.harnessHash
        )
          rebuild = false;
        else if (!existing && readdirSync(options.buildDir).length)
          throw new Error(
            `--build-dir ${options.buildDir} is not empty and was not made by this harness; refusing to overwrite it`,
          );
      }
      console.log(
        rebuild
          ? "building the production fixture (minified, production React)..."
          : "reusing the production build in --build-dir",
      );
      production = await serveProduction(options.buildDir, rebuild, stamp);
      if (production.buildSeconds) console.log(`built in ${production.buildSeconds.toFixed(1)} s`);
    }
    if (options.counts) scan = await serveScan();
    browser = await chromium.launch({
      headless: !options.headed,
      args: [
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-backgrounding-occluded-windows",
      ],
    });
    const browserInfo = await describeBrowser(browser, options.headed);
    console.log(
      `browser ${String(browserInfo.version)} rendering ${(browserInfo.gpu as { rendering: string }).rendering}`,
    );

    for (const name of options.scenarios) {
      const scenario = SCENARIOS.find((entry) => entry.name === name)!;
      for (const effects of options.effects) {
        const params: Params = {
          seconds: options.seconds,
          seed: options.seed,
          effects,
          switches: options.switches,
        };
        const config = scenario.config(params);
        const tag = `${scenario.name}.${effects}`;
        const traceRun = options.trace;
        const repeatsWanted = traceRun ? 1 : options.repeats;
        const fileBase = path.join(options.out, `${tag}${traceRun ? ".trace-run" : ""}`);
        const result: Record<string, unknown> = {
          scenario: scenario.name,
          description: scenario.description,
          effects,
          harness: { version: HARNESS_VERSION, hash: stamp.harnessHash },
          smoke: options.smoke,
          traceRun,
          git: {
            head: stamp.head,
            dirty: stamp.dirty,
            dirtyFileCount: stamp.dirtyFileCount,
            dirtyFilesSha: stamp.dirtyFilesSha,
          },
          machineInfo: {
            cpus: os.cpus().length,
            model: os.cpus()[0]?.model,
            platform: os.platform(),
            totalMemoryGB: Math.round(os.totalmem() / 2 ** 30),
          },
          browser: browserInfo,
          viewport: { width: 1280, height: 900, deviceScaleFactor: 1 },
          parameters: {
            ...params,
            repeats: repeatsWanted,
            fixedWindow: scenario.fixedWindow === true,
            config,
          },
        };
        if (!options.countsOnly && production) {
          const before = await sampleMachine(options.smoke);
          const setup: Setup = {
            options,
            scenario,
            params,
            origin: production.origin,
            path: production.path,
            mode: production.mode,
            scan: false,
          };
          const repeats: Repeat[] = [];
          for (let index = 0; index < repeatsWanted; index++) {
            const repeat = await runRepeat(
              browser,
              setup,
              index,
              traceRun ? path.join(options.out, "trace") : undefined,
            );
            if (traceRun) repeat.warmup = false;
            repeats.push(repeat);
            console.log(
              `  ${tag} repeat ${index + 1}/${repeatsWanted}${repeat.warmup ? " (warm-up)" : ""} ${repeat.valid ? "ok" : `INVALID: ${repeat.invalidReasons[0]}`}`,
            );
          }
          const after = await sampleMachine(options.smoke);
          const machine: MachineVerdict = judge(before, after);
          const stats = aggregate(repeats);
          const anyValid = stats.countedRepeats > 0;
          result.build = {
            mode: production.mode,
            minified: true,
            productionReact: true,
            sourcemaps: true,
            buildSeconds: production.buildSeconds,
          };
          result.machineCheck = {
            ...machine,
            note: options.smoke
              ? "SMOKE: short form (1.5 s CPU sample, 20 MB loop); not comparable with full checks"
              : "full form (15 s CPU sample, 200 MB loop)",
          };
          result.repeats = repeats;
          result.summary = stats;
          const invalid = !machine.valid || !anyValid;
          result.status = traceRun
            ? "trace-run"
            : invalid
              ? "INVALID"
              : stats.countedRepeats < 3
                ? "few-repeats"
                : "ok";
          result.invalidReasons = [
            ...machine.reasons.map((reason) => `machine: ${reason}`),
            ...(anyValid ? [] : ["no valid counted repeat"]),
          ];
          summaries.push({
            scenario: `${tag}${options.smoke ? " (smoke)" : ""}`,
            status: String(result.status),
            countedRepeats: stats.countedRepeats,
            metrics: stats.metrics,
          });
        }
        if (options.counts && scan) {
          const setup: Setup = {
            options,
            scenario,
            params,
            origin: scan.origin,
            path: scan.path,
            mode: scan.mode,
            scan: true,
          };
          // The first load only warms the development server's transform cache; the second is counted.
          if (!scanWarm) {
            await runRepeat(browser, setup, 0);
            scanWarm = true;
          }
          const repeat = await runRepeat(browser, setup, 1);
          result.renderCountsPass = {
            build: {
              mode: scan.mode,
              note: "development React with react-scan: counts only, never timings",
            },
            repeat,
          };
          countSummaries.push({
            scenario: tag,
            status: repeat.valid ? "ok" : "INVALID",
            countedRepeats: repeat.valid ? 1 : 0,
            metrics: Object.fromEntries(
              Object.entries(repeat.values)
                .filter(([, value]) => typeof value === "number")
                .map(([name, value]) => [
                  name,
                  {
                    n: 1,
                    median: value as number,
                    min: value as number,
                    max: value as number,
                    range: 0,
                    rangePercentOfMedian: 0,
                    noisy: false,
                    values: [value as number],
                  },
                ]),
            ),
          });
        }
        writeFileSync(`${fileBase}.json`, JSON.stringify(result, null, 2));
        console.log(`  wrote ${fileBase}.json`);
      }
    }
    for (const [name, reason] of Object.entries(MISSING))
      if (options.scenarios.includes(name)) console.log(`${name}: MISSING (${reason})`);
  } finally {
    await browser?.close().catch(() => {});
    await production?.close().catch(() => {});
    await scan?.close().catch(() => {});
  }
  if (summaries.length)
    printTable(
      summaries,
      `H2 ${HARNESS_VERSION}${options.smoke ? " SMOKE" : ""}${options.trace ? " TRACE RUN" : ""}  production build, ${options.seconds}s windows`,
    );
  if (countSummaries.length) {
    // The count pass prints its own few rows: it must not be read as a timing.
    console.log("\nrender-count pass (development + react-scan; counts only)");
    for (const row of countSummaries)
      console.log(
        `${row.scenario.padEnd(24)} ${row.status}  commits/delta ${row.metrics["react.commitsPerDelta"]?.median?.toFixed(2) ?? "-"}  renders/delta ${row.metrics["react.rendersPerDelta"]?.median?.toFixed(2) ?? "-"}`,
      );
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});

export type { Page };
