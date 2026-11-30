#!/usr/bin/env node
// H1 Host benchmark launcher: machine checks, one vitest fork per scenario, JSON results.
// Usage: node host/perf/run.mjs --scenario s1,s2 --out C:/abs/dir [--repeats 5] [--seconds 60]
//   [--seed 1] [--profile] [--check-seconds 15] [--smoke] [--param key=value]... [--label name]
// The same options exist as environment variables: H1_SCENARIO, H1_REPEATS, H1_SECONDS,
// H1_SEED, H1_OUT, H1_PROFILE, H1_CHECK_SECONDS, H1_SMOKE, H1_PARAMS (k=v,k=v), H1_LABEL.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
// oxlint-disable-next-line no-restricted-imports -- benchmark result files are written once and never read back by the Host
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HARNESS_VERSION = "h1-1";
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCENARIOS = {
  s0: "idle, 600-session project, subscribed client",
  s1: "streaming, 1 session",
  s2: "streaming, 5 sessions",
  s3: "streaming, 10 sessions",
  s4: "streaming, 20 sessions",
  s5: "long transcripts (2,000 and 10,000 blocks), turn settle",
  s6: "large lists (600 and 10,000 sessions)",
  s7: "Host cold start on 600 sessions, opening large sessions",
  s9: "search, idle and during streaming",
  s10: "remote client through a delayed, rate-limited proxy",
  s11: "reconnect storm",
  s12: "agent communication (delegation, crew, Work)",
  s13: "bursts",
  s14: "soak",
  s12tools: "conversation tools: list, read, send, wait; wake-up delay",
  s12work: "Work scheduling: ready to started, finished to next started, idle poll",
  s12crew: "crew of 4: assignment routing to member turn start, idle poll",
};

function usage(code) {
  console.log(
    "node host/perf/run.mjs --scenario <id[,id]|all> --out <absolute dir> [--repeats N] [--seconds N]\n" +
      "  [--seed N] [--profile] [--check-seconds N] [--smoke] [--param key=value] [--label name]\n" +
      "  [--no-explain] [--list]\nScenarios:\n" +
      Object.entries(SCENARIOS)
        .map(([id, title]) => `  ${id.padEnd(10)}${title}`)
        .join("\n"),
  );
  process.exit(code);
}

function parseArgs(argv) {
  const env = process.env;
  const options = {
    scenario: env.H1_SCENARIO,
    repeats: env.H1_REPEATS ? Number(env.H1_REPEATS) : undefined,
    seconds: env.H1_SECONDS ? Number(env.H1_SECONDS) : undefined,
    seed: env.H1_SEED ? Number(env.H1_SEED) : 1,
    out: env.H1_OUT,
    profile: env.H1_PROFILE === "1",
    checkSeconds: env.H1_CHECK_SECONDS ? Number(env.H1_CHECK_SECONDS) : 15,
    smoke: env.H1_SMOKE === "1",
    explain: true,
    label: env.H1_LABEL ?? "run",
    params: {},
  };
  for (const pair of (env.H1_PARAMS ?? "").split(",").filter(Boolean)) {
    const [key, ...rest] = pair.split("=");
    options.params[key] = rest.join("=");
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) usage(2);
      return argv[++i];
    };
    if (arg === "--scenario") options.scenario = value();
    else if (arg === "--repeats") options.repeats = Number(value());
    else if (arg === "--seconds") options.seconds = Number(value());
    else if (arg === "--seed") options.seed = Number(value());
    else if (arg === "--out") options.out = value();
    else if (arg === "--profile") options.profile = true;
    else if (arg === "--check-seconds") options.checkSeconds = Number(value());
    else if (arg === "--smoke") options.smoke = true;
    else if (arg === "--no-explain") options.explain = false;
    else if (arg === "--label") options.label = value();
    else if (arg === "--param") {
      const [key, ...rest] = value().split("=");
      options.params[key] = rest.join("=");
    } else if (arg === "--list" || arg === "--help") usage(0);
    else {
      console.error(`Unknown option ${arg}`);
      usage(2);
    }
  }
  if (!options.scenario || !options.out) usage(2);
  if (!isAbsolute(options.out)) {
    console.error("--out must be an absolute directory");
    process.exit(2);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(options.label)) {
    console.error("--label may only contain letters, digits, dot, dash and underscore");
    process.exit(2);
  }
  options.scenarios =
    options.scenario === "all" ? Object.keys(SCENARIOS) : options.scenario.split(",");
  for (const id of options.scenarios)
    if (!(id in SCENARIOS)) {
      console.error(`Unknown scenario ${id}`);
      usage(2);
    }
  for (const [name, value] of [
    ["repeats", options.repeats],
    ["seconds", options.seconds],
    ["seed", options.seed],
    ["check-seconds", options.checkSeconds],
  ])
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
      console.error(`--${name} must be a non-negative number`);
      process.exit(2);
    }
  return options;
}

// ---------------------------------------------------------------------------------------------
// Git identity

function git(args) {
  try {
    return execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true }).trim();
  } catch {
    return null;
  }
}
function gitState() {
  const head = git(["rev-parse", "HEAD"]);
  const porcelain = git(["status", "--porcelain"]) ?? "";
  const lines = porcelain.split("\n").filter(Boolean);
  // The harness folder itself is untracked until it is committed; it does not make the tree dirty.
  const outside = lines.filter((line) => !line.startsWith("?? host/perf/"));
  return {
    head,
    branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
    dirty: outside.length > 0,
    dirtyFiles: outside.slice(0, 30),
    harnessFilesUntracked: lines.some((line) => line.startsWith("?? host/perf/")),
  };
}

// ---------------------------------------------------------------------------------------------
// Machine check: other CPU use for N seconds (harness processes left out) and a fixed CPU loop.

function processTable() {
  if (process.platform === "win32") {
    const script =
      "Get-CimInstance Win32_Process | ForEach-Object { '{0},{1},{2}' -f $_.ProcessId,$_.ParentProcessId,($_.UserModeTime+$_.KernelModeTime) }";
    const out = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script],
      { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
    ).stdout;
    const table = new Map();
    for (const line of out.split(/\r?\n/)) {
      const [pid, ppid, time] = line.split(",").map(Number);
      if (Number.isFinite(pid) && pid !== 0) table.set(pid, { ppid, cpuSeconds: time / 1e7 });
    }
    return table;
  }
  const out = spawnSync("ps", ["-A", "-o", "pid=,ppid=,time="], { encoding: "utf8" }).stdout;
  const table = new Map();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)/.exec(line);
    if (!m) continue;
    const [, pid, ppid, d = 0, h = 0, mi, s] = m;
    table.set(Number(pid), {
      ppid: Number(ppid),
      cpuSeconds: ((Number(d) * 24 + Number(h)) * 60 + Number(mi)) * 60 + Number(s),
    });
  }
  return table;
}

function cpuLoopMs() {
  const chunk = Buffer.alloc(1024 * 1024, 7);
  const run = () => {
    const start = process.hrtime.bigint();
    const hash = createHash("sha256");
    for (let i = 0; i < 200; i++) hash.update(chunk);
    hash.digest();
    return Number(process.hrtime.bigint() - start) / 1e6;
  };
  const runs = [run(), run(), run()].sort((a, b) => a - b);
  return { runsMs: runs, medianMs: runs[1] };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function machineCheck(seconds) {
  const cores = cpus().length;
  const startedAt = new Date().toISOString();
  const first = processTable();
  const firstAt = process.hrtime.bigint();
  const loop = seconds > 0 ? undefined : cpuLoopMs();
  // The loop runs in the second half so sampling and loop do not overlap each other.
  await sleep(Math.max(0, seconds * 1000 - 3000));
  const loopResult = loop ?? cpuLoopMs();
  await sleep(500);
  const second = processTable();
  const window = Number(process.hrtime.bigint() - firstAt) / 1e9;
  // Harness processes: this launcher and everything below it (vitest, its fork, samplers).
  const own = new Set([process.pid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, entry] of second)
      if (!own.has(pid) && own.has(entry.ppid)) {
        own.add(pid);
        grew = true;
      }
  }
  let other = 0;
  let ownCpu = 0;
  for (const [pid, entry] of second) {
    const before = first.get(pid);
    const delta = before ? Math.max(0, entry.cpuSeconds - before.cpuSeconds) : 0;
    if (own.has(pid)) ownCpu += delta;
    else other += delta;
  }
  return {
    startedAt,
    windowSeconds: window,
    cores,
    otherCpuPctOfMachine: (other / (window * cores)) * 100,
    harnessCpuPctOfMachine: (ownCpu / (window * cores)) * 100,
    loop: loopResult,
    method:
      "CPU-time deltas of every process alive at both snapshots, minus this launcher's process tree; processes that start and end inside the window are missed",
  };
}

function judge(before, after, requested) {
  const reasons = [];
  if (before.otherCpuPctOfMachine > 10)
    reasons.push(`other CPU before ${before.otherCpuPctOfMachine.toFixed(1)}% > 10%`);
  if (after.otherCpuPctOfMachine > 10)
    reasons.push(`other CPU after ${after.otherCpuPctOfMachine.toFixed(1)}% > 10%`);
  const move = Math.abs(after.otherCpuPctOfMachine - before.otherCpuPctOfMachine);
  if (move > 5) reasons.push(`other CPU moved ${move.toFixed(1)} points (> 5)`);
  const loopMove =
    (Math.abs(after.loop.medianMs - before.loop.medianMs) / before.loop.medianMs) * 100;
  if (loopMove > 7) reasons.push(`CPU loop moved ${loopMove.toFixed(1)}% (> 7%)`);
  return {
    reasons,
    loopMovePct: loopMove,
    otherCpuMovePoints: move,
    valid: reasons.length === 0,
    requestedSeconds: requested,
  };
}

// ---------------------------------------------------------------------------------------------
// Summaries

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

function summarize(repeats, primary) {
  const kept = repeats.length > 1 ? repeats.slice(1) : repeats;
  const names = new Set(kept.flatMap((r) => Object.keys(r.metrics)));
  const summary = {};
  for (const name of names) {
    const values = kept
      .map((r) => r.metrics[name])
      .filter((v) => typeof v === "number" && Number.isFinite(v));
    if (!values.length) {
      summary[name] = {
        n: 0,
        median: null,
        min: null,
        max: null,
        rangePctOfMedian: null,
        noisy: false,
      };
      continue;
    }
    const m = median(values);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const rangePct = m === 0 ? (max === min ? 0 : null) : ((max - min) / Math.abs(m)) * 100;
    summary[name] = {
      n: values.length,
      median: m,
      min,
      max,
      rangePctOfMedian: rangePct,
      noisy: kept.length > 1 && rangePct !== null && rangePct > 15,
    };
  }
  return {
    warmupDropped: repeats.length > 1,
    keptRepeats: kept.length,
    summary,
    noisyPrimary: kept.length > 1 ? primary.filter((name) => summary[name]?.noisy) : [],
    noiseEstimate:
      kept.length > 1
        ? "range over median of the kept repeats"
        : "single repeat: no noise estimate",
  };
}

const fmt = (v) =>
  v === null || v === undefined
    ? "-"
    : Math.abs(v) >= 100
      ? v.toFixed(0)
      : Math.abs(v) >= 10
        ? v.toFixed(1)
        : v.toFixed(2);

function printTable(result) {
  const flags = [
    result.smoke ? "SMOKE" : "",
    result.profiled ? "PROFILED" : "",
    result.machine.valid ? "" : "INVALID-MACHINE",
    result.status !== "ok" ? result.status.toUpperCase() : "",
  ].filter(Boolean);
  console.log(
    `\n${result.scenario.toUpperCase()}  ${SCENARIOS[result.scenario]}${flags.length ? "  [" + flags.join(" ") + "]" : ""}`,
  );
  for (const variant of result.variants ?? []) {
    console.log(
      `  variant ${variant.name}  (${variant.repeatsKept} kept of ${variant.repeatsRun})`,
    );
    for (const name of variant.primary) {
      const s = variant.summary[name];
      if (!s) continue;
      const noise = s.noisy ? "  NOISY" : "";
      console.log(
        `    ${name.padEnd(34)} median ${fmt(s.median).padStart(9)}  range ${fmt(s.min)}..${fmt(s.max)}  (${s.rangePctOfMedian === null ? "-" : s.rangePctOfMedian.toFixed(0) + "%"})${noise}`,
      );
    }
    if (variant.integrity && variant.integrity.ok === false)
      console.log(`    INTEGRITY FAILED: ${variant.integrity.problems.slice(0, 3).join("; ")}`);
    if (variant.noisyPrimary.length)
      console.log(`    TOO NOISY: ${variant.noisyPrimary.join(", ")}`);
  }
  if (result.failures?.length)
    for (const f of result.failures.slice(0, 5)) console.log(`  FAILURE: ${f}`);
  if (!result.machine.valid)
    console.log(`  machine check invalid: ${result.machine.reasons.join("; ")}`);
}

// ---------------------------------------------------------------------------------------------

function killTree(child) {
  if (!child?.pid) return;
  try {
    if (process.platform === "win32")
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
    else process.kill(-child.pid, "SIGKILL");
  } catch {}
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const smoke = options.smoke || options.checkSeconds < 15;
  const tempBase = resolve(tmpdir());
  const root = mkdtempSync(join(tempBase, "bycoda-h1-"));
  let current;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    killTree(current);
    // Only the folder this launcher created: a direct child of the temp folder with our prefix.
    if (dirname(resolve(root)) === tempBase && basename(root).startsWith("bycoda-h1-"))
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"])
    process.on(signal, () => (cleanup(), process.exit(130)));
  process.on("exit", cleanup);
  mkdirSync(options.out, { recursive: true });
  const git0 = gitState();
  const results = [];
  try {
    for (const scenario of options.scenarios) {
      const base = `${options.label}-${scenario}${options.profile ? ".PROFILED" : ""}`;
      const file = join(options.out, `${base}.json`);
      if (existsSync(file))
        throw new Error(`${file} exists; use another --label (results are never overwritten)`);
      const profileDir = join(options.out, `${base}-cpuprofiles`);
      const rawOut = join(root, `${scenario}.raw.json`);
      const startedAt = new Date().toISOString();
      console.error(`[h1] ${scenario}: machine check before (${options.checkSeconds}s)`);
      const before = await machineCheck(options.checkSeconds);
      const fork = {
        scenario,
        repeats: options.repeats,
        seconds: options.seconds,
        seed: options.seed,
        profile: options.profile,
        smoke,
        explain: options.explain,
        root: join(root, scenario),
        rawOut,
        profileDir,
        params: options.params,
      };
      mkdirSync(fork.root, { recursive: true });
      if (options.profile) mkdirSync(profileDir, { recursive: true });
      console.error(`[h1] ${scenario}: running`);
      const logChunks = [];
      const code = await new Promise((done) => {
        const vitest = join(repo, "node_modules", "vitest", "vitest.mjs");
        current = spawn(
          process.execPath,
          [vitest, "run", "--config", "host/perf/vitest.config.ts"],
          {
            cwd: repo,
            env: {
              ...process.env,
              BYCODA_H1_OPTIONS: JSON.stringify(fork),
              BYCODA_DESKTOP_IMPORT: "0",
              CI: "1",
              FORCE_COLOR: "0",
            },
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
          },
        );
        const keep = (d) => {
          const text = String(d);
          logChunks.push(text);
          // Progress lines of the benchmark itself are shown live; everything else only on failure.
          for (const line of text.split(/\r?\n/))
            if (line.startsWith("[h1:") || (process.env.H1_DEBUG && line)) console.error(line);
        };
        current.stdout.on("data", keep);
        current.stderr.on("data", keep);
        current.on("exit", (c) => done(c));
        current.on("error", () => done(-1));
      });
      current = undefined;
      console.error(`[h1] ${scenario}: machine check after`);
      const after = await machineCheck(options.checkSeconds);
      const verdict = judge(before, after, options.checkSeconds);
      let raw;
      try {
        raw = JSON.parse(readFileSync(rawOut, "utf8"));
      } catch {
        raw = undefined;
      }
      const failures = [...(raw?.failures ?? [])];
      if (!raw)
        failures.push(
          `the benchmark process left no result (exit code ${code}); output tail: ${logChunks.join("").slice(-1500)}`,
        );
      const variants = (raw?.variants ?? []).map((variant) => {
        const s = summarize(variant.repeats, variant.primary);
        return {
          name: variant.name,
          params: variant.params,
          primary: variant.primary,
          repeatsRun: variant.repeats.length,
          repeatsKept: s.keptRepeats,
          warmupDropped: s.warmupDropped,
          noiseEstimate: s.noiseEstimate,
          summary: s.summary,
          noisyPrimary: s.noisyPrimary,
          integrity: variant.integrity,
          info: variant.info,
          repeats: variant.repeats.map((r, index) => ({
            index,
            warmup: variant.repeats.length > 1 && index === 0,
            ...r,
          })),
        };
      });
      const result = {
        harnessVersion: HARNESS_VERSION,
        scenario,
        title: SCENARIOS[scenario],
        status: failures.length || code !== 0 ? "failed" : "ok",
        failures,
        smoke,
        profiled: options.profile,
        startedAt,
        finishedAt: new Date().toISOString(),
        git: git0,
        gitAfter: { head: gitState().head },
        environment: {
          node: process.version,
          platform: process.platform,
          cpus: cpus().length,
          cpuModel: cpus()[0]?.model,
        },
        parameters: {
          cli: { ...options, scenario: undefined, scenarios: undefined, out: options.out },
          resolved: raw?.parameters ?? null,
        },
        machine: {
          checkSeconds: options.checkSeconds,
          valid: verdict.valid,
          reasons: verdict.reasons,
          ...verdict,
          before,
          after,
        },
        guard: raw?.guard ?? null,
        overhead: raw?.overhead ?? null,
        sqlPlan: raw?.sqlPlan ?? null,
        profiles: raw?.profiles ?? null,
        variants,
      };
      writeFileSync(file, JSON.stringify(result, null, 2), { flag: "wx" });
      results.push(result);
      printTable(result);
      console.log(`  -> ${file}`);
    }
  } finally {
    cleanup();
  }
  if (results.some((r) => r.status !== "ok")) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
