import { tracingChannel } from "node:diagnostics_channel";
import { readdir, rm } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { writeFileAtomic } from "../storage/atomic-write";
import type { Logger } from "./logger";

const TICK_MS = 200;
/** A tick this late means the event loop could not answer anything for that long. */
const STALL_MS = 500;
const WARN_EVERY_MS = 10_000;
/** Repeated stalls inside the window start one CPU profile, at most hourly. */
const PROFILE_AFTER_STALLS = 3;
const PROFILE_WINDOW_MS = 60_000;
const PROFILE_MS = 30_000;
const PROFILE_EVERY_MS = 60 * 60_000;
const PROFILES_KEPT = 3;
/** Require a continuous quiet interval after both stalls and ordinary Host work. */
const PROFILE_IDLE_MS = 10_000;
/** Wall-minus-monotonic drift this far above the tick means the machine was suspended. */
const SUSPEND_DRIFT_MS = 1_000;
/**
 * A gap this long with both clocks agreeing is a pause, not a stall: Windows' monotonic clock
 * keeps running through sleep, so only this threshold catches a sleep there. A real stall of
 * this length would have shown as many shorter ones first.
 */
const PAUSE_MS = 30_000;
const INFLIGHT_MAX = 2_000;
const INFLIGHT_REPORTED = 5;

// Method name and start time only, never payloads. Bounded so a leaked `done` cannot grow it.
const inflight = new Map<number, { method: string; startedAt: number }>();
let inflightId = 0;
let completedRpcs = 0;
/** Longest RPCs that settled since the last tick: a synchronous blocker ends before the tick. */
let finished: { method: string; ms: number }[] = [];
const FINISHED_REPORTED = 3;
/** A finished call shorter than this cannot explain a stall. */
const FINISHED_MIN_MS = 100;
const METHOD_NAME_MAX = 64;
/** A process start shorter than this cannot explain a stall, so its caller is not looked up. */
const SLOW_SPAWN_MS = 100;
const SPAWN_SITE_FRAMES = 25;

/** The functions that started a process: names only, never the program, its arguments or paths. */
function spawnSite(): string {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = SPAWN_SITE_FRAMES;
  const stack = new Error().stack ?? "";
  Error.stackTraceLimit = limit;
  return (
    stack
      .split("\n")
      .slice(1)
      .filter((line) => !/[( ]node:/.test(line))
      .map((line) => /^\s*at (?:async )?(?:new )?([\w$.<>]+) \(/.exec(line)?.[1])
      .filter((name): name is string => !!name && name !== "spawnSite" && name !== "onSpawnEnd")
      .slice(0, 4)
      .join(" < ") || "unknown"
  );
}

/**
 * Marks an RPC as in flight; call the returned function exactly once when it settles.
 * `held` calls (long polls open by design) are counted but never named as a stall suspect.
 * The caller passes only a registered method name; anything else is recorded as "unknown".
 */
export function trackRpc(
  method: string,
  now: () => number = monotonicNow,
  held = false,
): () => void {
  const id = held ? 0 : ++inflightId;
  const name = method.slice(0, METHOD_NAME_MAX);
  const startedAt = now();
  if (!held && inflight.size >= INFLIGHT_MAX) {
    const oldest = inflight.keys().next().value;
    if (oldest !== undefined) inflight.delete(oldest);
  }
  if (!held) inflight.set(id, { method: name, startedAt });
  let settled = false;
  return () => {
    if (settled) return;
    settled = true;
    completedRpcs++;
    if (held) return;
    inflight.delete(id);
    const ms = Math.round(elapsedSince(startedAt, now()));
    if (ms < FINISHED_MIN_MS) return;
    finished.push({ method: name, ms });
    if (finished.length > FINISHED_REPORTED * 4) {
      finished = finished.sort((a, b) => b.ms - a.ms).slice(0, FINISHED_REPORTED);
    }
  };
}
/** Held polls are excluded so an expected idle poll does not count as active work. */
export function hasActiveRpc(): boolean {
  return inflight.size > 0;
}

/** The oldest RPCs still in flight, as "method 1234ms" (names only), for a stuck shutdown. */
export function inflightRpcSummary(now: () => number = monotonicNow): string {
  const at = now();
  return [...inflight.values()]
    .map((entry) => ({
      method: entry.method,
      ageMs: Math.round(elapsedSince(entry.startedAt, at)),
    }))
    .sort((a, b) => b.ageMs - a.ageMs)
    .slice(0, INFLIGHT_REPORTED)
    .map((entry) => `${entry.method} ${entry.ageMs}ms`)
    .join(", ");
}
const takeFinished = () => {
  const longest = finished.sort((a, b) => b.ms - a.ms).slice(0, FINISHED_REPORTED);
  finished = [];
  return longest;
};
const PROFILE_FILE = /^stall-.+\.cpuprofile$/;

/** Records the main thread for `durationMs` and returns a `.cpuprofile` JSON document. */
export type StallProfiler = (durationMs: number) => Promise<string>;

// Opt-in only. Profiler.start synchronously pauses the target isolate (up to 31 s observed).
// Posting from another thread would still pause that isolate.
let stallProfilesEnabled = false;
/** The owner's Host setting, applied at start-up and on each save. */
export function setStallProfilesEnabled(enabled: boolean) {
  stallProfilesEnabled = enabled;
}

async function inspectorProfile(durationMs: number): Promise<string> {
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: 1000 });
    await session.post("Profiler.start");
    await new Promise((resolve) => setTimeout(resolve, durationMs).unref());
    const { profile } = await session.post("Profiler.stop");
    return JSON.stringify(profile);
  } finally {
    session.disconnect();
  }
}

/**
 * Reports event-loop stalls when they happen. The 15-minute health p99 hides
 * second-long freezes, and a stalled Host shows only as slow, unrelated requests.
 * With `profileDir` and profiles enabled, repeated stalls also save a short CPU profile
 * there, so the blocking code is named without attaching a debugger.
 */
export function watchLoopStalls(options: {
  log: Logger;
  profileDir?: string;
  profiler?: StallProfiler;
  profilesEnabled?: () => boolean;
  now?: () => number;
  /** Wall clock; the gap to `now` exposes machine suspension. */
  wall?: () => number;
}) {
  const now = options.now ?? monotonicNow;
  const wall = options.wall ?? Date.now;
  const profiler = options.profiler ?? inspectorProfile;
  const profilesEnabled = options.profilesEnabled ?? (() => stallProfilesEnabled);
  let last = now();
  let lastWall = wall();
  let completedAtTick = completedRpcs;
  let lastBusy = last;
  let idleSample: ReturnType<typeof performance.eventLoopUtilization> | undefined;
  let startsAtTick = inflightId;
  let profilePending = false;
  let lastWarn: number | undefined;
  let suppressed = 0;
  let maxLag = 0;
  let peakSpawnMs = 0;
  let spawnMs = 0;
  /** The slowest process start since the last tick. */
  let slowSpawn: { ms: number; site: string } | undefined;
  // Node brackets only the synchronous spawn call, not the child's lifetime.
  // Keep timings on this thread only. Never retain arguments, paths or environment.
  const spawns = tracingChannel("child_process.spawn");
  const starts = new WeakMap<object, number>();
  const onStart = (event: unknown) => {
    const child = (event as { process?: object })?.process;
    if (child && typeof child === "object") starts.set(child, now());
  };
  const onSpawnEnd = (event: unknown) => {
    const child = (event as { process?: object })?.process;
    if (!child) return;
    const start = starts.get(child);
    if (start === undefined) return;
    starts.delete(child);
    const ms = elapsedSince(start, now());
    spawnMs += ms;
    // Still inside the synchronous spawn call, so the stack shows who asked for it.
    if (ms >= SLOW_SPAWN_MS && ms > (slowSpawn?.ms ?? 0)) slowSpawn = { ms, site: spawnSite() };
  };
  spawns.start.subscribe(onStart);
  spawns.end.subscribe(onSpawnEnd);
  let recent: number[] = [];
  let lastProfile: number | undefined;
  let profiling = false;

  const saveProfile = async (dir: string) => {
    const document = await profiler(PROFILE_MS);
    const file = `stall-${new Date().toISOString().replace(/[:.]/g, "-")}.cpuprofile`;
    await writeFileAtomic(join(dir, file), document);
    const old = (await readdir(dir)).filter((name) => PROFILE_FILE.test(name)).sort();
    await Promise.all(
      old
        .slice(0, Math.max(0, old.length - PROFILES_KEPT))
        .map((name) => rm(join(dir, name), { force: true })),
    );
    return file;
  };

  const tick = () => {
    const at = now();
    const wallAt = wall();
    const elapsed = elapsedSince(last, at);
    const wallElapsed = wallAt - lastWall;
    const completedBefore = completedAtTick;
    completedAtTick = completedRpcs;
    last = at;
    lastWall = wallAt;
    const lag = elapsed - TICK_MS;
    const syncSpawnMs = Math.round(spawnMs);
    spawnMs = 0;
    const spawnedBy = slowSpawn?.site;
    slowSpawn = undefined;
    const settled = takeFinished();
    // A responsive loop may still be serving requests. Include short calls that started
    // and finished between ticks, but let idle long polls remain connected.
    if (lag >= STALL_MS || hasActiveRpc() || startsAtTick !== inflightId || syncSpawnMs) {
      lastBusy = at;
      idleSample = undefined;
    }
    startsAtTick = inflightId;
    // The monotonic clock stands still while the machine sleeps (macOS/Linux), the wall clock
    // does not. On Windows both advance, so a pause past PAUSE_MS is logged and kept in the
    // health maximum with an uncertain cause (it may be a real freeze), but it does not count
    // toward the profiling trigger: a sleep is not a wave worth profiling.
    if (wallElapsed - elapsed > SUSPEND_DRIFT_MS) {
      options.log.info("Host resumed after suspend", { wallGapMs: Math.round(wallElapsed) });
      return;
    }
    if (lag < STALL_MS) {
      if (profilePending) idleSample ??= performance.eventLoopUtilization();
      // Profiling starts only on a quiet tick: `Profiler.start` freezes the thread itself.
      if (profilePending && idleSample && elapsedSince(lastBusy, at) >= PROFILE_IDLE_MS) {
        // The wave may be long gone by now: profile only if it still counts, and only once.
        recent = recent.filter((time) => elapsedSince(time, at) < PROFILE_WINDOW_MS);
        profilePending = false;
        // Use the same idle budget as browser prewarming for work outside RPCs.
        if (
          recent.length >= PROFILE_AFTER_STALLS &&
          performance.eventLoopUtilization(idleSample).utilization <= 0.05
        )
          startProfile(at);
      }
      return;
    }
    const paused = lag >= PAUSE_MS;
    if (lag > maxLag) {
      maxLag = lag;
      peakSpawnMs = syncSpawnMs;
    }
    if (!paused) {
      recent = [...recent.filter((time) => elapsedSince(time, at) < PROFILE_WINDOW_MS), at];
    }
    if (!paused && lastWarn !== undefined && elapsedSince(lastWarn, at) < WARN_EVERY_MS)
      suppressed++;
    else {
      const slow = [...inflight.values()]
        .map((entry) => ({
          method: entry.method,
          ageMs: Math.round(elapsedSince(entry.startedAt, at)),
        }))
        .filter((entry) => lag >= PAUSE_MS || entry.ageMs > lag)
        .sort((a, b) => b.ageMs - a.ageMs)
        .slice(0, INFLIGHT_REPORTED);
      options.log.warn("event loop stalled", {
        lagMs: Math.round(lag),
        ...(syncSpawnMs ? { syncSpawnMs } : {}),
        ...(spawnedBy ? { spawnedBy } : {}),
        ...(lag >= PAUSE_MS ? { gapMs: Math.round(elapsed), cause: "uncertain" } : {}),
        recentStalls: recent.length,
        rpcCompleted: completedRpcs - completedBefore,
        ...(slow.length
          ? { inflight: slow.map((entry) => `${entry.method} ${entry.ageMs}ms`).join(", ") }
          : {}),
        ...(settled.length
          ? { finished: settled.map((entry) => `${entry.method} ${entry.ms}ms`).join(", ") }
          : {}),
        ...(suppressed ? { suppressed } : {}),
      });
      lastWarn = at;
      suppressed = 0;
    }
    if (recent.length >= PROFILE_AFTER_STALLS) profilePending = true;
  };
  const startProfile = (at: number) => {
    const dir = options.profileDir;
    if (
      !dir ||
      !profilesEnabled() ||
      profiling ||
      (lastProfile !== undefined && elapsedSince(lastProfile, at) < PROFILE_EVERY_MS)
    )
      return;
    profiling = true;
    lastProfile = at;
    void saveProfile(dir)
      .then((file) => options.log.warn("stall profile saved", { file }))
      .catch(() => options.log.warn("stall profile failed"))
      .finally(() => {
        profiling = false;
      });
  };
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  return {
    /** Include the worst tick even when its individual warning was suppressed. */
    takeStallPeak() {
      const value = {
        stallMaxMs: Math.round(maxLag),
        ...(peakSpawnMs ? { syncSpawnMs: peakSpawnMs } : {}),
      };
      maxLag = 0;
      peakSpawnMs = 0;
      return value;
    },
    stop() {
      clearInterval(timer);
      spawns.start.unsubscribe(onStart);
      spawns.end.unsubscribe(onSpawnEnd);
    },
  };
}
