import { z } from "zod";
import { monotonicNow } from "../../../src/shared/lib/time/timestamps";
import {
  createOwnerInputDetector,
  type OwnerInputDetectorOptions,
  type OwnerInputEvent,
} from "./detector";
import { spawnMacosOwnerInputWatcher } from "./macos-watcher";
import {
  spawnWindowsOwnerInputWatcher,
  type OwnerInputChild,
  type OwnerInputWatcherSpawn,
} from "./windows-watcher";

export type OwnerInputMonitorState = "idle" | "starting" | "active" | "unavailable" | "closed";

export type OwnerInputUnavailableReason =
  | "unsupported_platform"
  | "permission_denied"
  | "hook_install_failed"
  | "compile_failed"
  | "event_monitor_failed"
  | "startup_timeout"
  | "oversized_output"
  | "watcher_exited"
  | "spawn_failed";

export interface OwnerInputMonitorOptions {
  /** Target OS platform. Defaults to `process.platform`. Linux reports `unavailable`. */
  platform?: NodeJS.Platform;
  /** Called for `stop`, `takeover`, and `rested` while the monitor is active. */
  onEvent: (event: OwnerInputEvent) => void;
  /** Hardware activity only. No key, button or pointer coordinates leave the monitor. */
  onActivity?: () => void;
  ignoringMovement?: () => boolean;
  /** Optional observer invoked whenever `state` transitions. */
  onStateChange?: (state: OwnerInputMonitorState, reason?: OwnerInputUnavailableReason) => void;
  /** How long to keep the watcher alive after `stop()` before ending it. Default: 15_000 ms. */
  lingerMs?: number;
  /** Maximum time to wait for the native watcher to report ready. Default: 15_000 ms. */
  startupTimeoutMs?: number;
  /** Grace period after sending `{"op":"stop"}` before force-killing the child. Default: 500 ms. */
  stopGraceMs?: number;
  /** Pure gesture detector overrides. */
  detector?: OwnerInputDetectorOptions;
  /** Injectable monotonic clock in ms (defaults to `monotonicNow`). */
  now?: () => number;
  /** Test seam replacing native Windows/macOS watcher spawning. */
  spawnWatcher?: OwnerInputWatcherSpawn;
  /** Host PID passed to the native watcher for orphan protection. Defaults to `process.pid`. */
  parentPid?: number;
}

export interface OwnerInputMonitor {
  /** Idempotent and cheap to repeat; starts or immediately resumes monitoring. */
  start(): void;
  /** Pauses monitoring and begins the 15 s linger countdown before ending the watcher. */
  stop(): void;
  /** Immediately stops monitoring and ends the native watcher. Terminal. */
  close(): void;
  /** Current lifecycle state of the monitor. */
  readonly state: OwnerInputMonitorState;
  /** Reason code when `state === "unavailable"`. */
  readonly unavailableReason: OwnerInputUnavailableReason | undefined;
  /** Resolves once the monitor leaves `starting` (or immediately if not `starting`). */
  whenSettled(): Promise<OwnerInputMonitorState>;
}

export const DEFAULT_OWNER_INPUT_LINGER_MS = 15_000;
export const DEFAULT_OWNER_INPUT_STARTUP_TIMEOUT_MS = 15_000;
export const DEFAULT_OWNER_INPUT_STOP_GRACE_MS = 500;
const MAX_LINE_BYTES = 64 * 1024;

const WatcherReasonSchema = z.enum([
  "unsupported_platform",
  "permission_denied",
  "hook_install_failed",
  "compile_failed",
  "event_monitor_failed",
  "startup_timeout",
  "oversized_output",
  "watcher_exited",
  "spawn_failed",
]);

const WatcherMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("activity") }),
  z.object({ type: z.literal("ready") }),
  z.object({ type: z.literal("esc"), at: z.number().finite().optional() }),
  z.object({
    type: z.literal("mouse"),
    dx: z.number().finite(),
    dy: z.number().finite(),
    at: z.number().finite().optional(),
  }),
  z.object({
    type: z.literal("unavailable"),
    reason: z.string().optional(),
  }),
]);

function defaultSpawnWatcher(platform: "win32" | "darwin", parentPid: number): OwnerInputChild {
  return platform === "win32"
    ? spawnWindowsOwnerInputWatcher(parentPid)
    : spawnMacosOwnerInputWatcher(parentPid);
}

function nonNegativeFinite(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number.`);
  }
  return value;
}

export function createOwnerInputMonitor(options: OwnerInputMonitorOptions): OwnerInputMonitor {
  const platform = options.platform ?? process.platform;
  const supported = platform === "win32" || platform === "darwin";
  const lingerMs = nonNegativeFinite(options.lingerMs, DEFAULT_OWNER_INPUT_LINGER_MS, "lingerMs");
  const startupTimeoutMs = nonNegativeFinite(
    options.startupTimeoutMs,
    DEFAULT_OWNER_INPUT_STARTUP_TIMEOUT_MS,
    "startupTimeoutMs",
  );
  const stopGraceMs = nonNegativeFinite(
    options.stopGraceMs,
    DEFAULT_OWNER_INPUT_STOP_GRACE_MS,
    "stopGraceMs",
  );
  const now = options.now ?? monotonicNow;
  const spawnWatcher = options.spawnWatcher ?? defaultSpawnWatcher;
  const parentPid = options.parentPid ?? process.pid;
  const detector = createOwnerInputDetector(options.detector);

  let currentState: OwnerInputMonitorState = supported ? "idle" : "unavailable";
  let currentReason: OwnerInputUnavailableReason | undefined = supported
    ? undefined
    : "unsupported_platform";
  let wanted = false;
  let child: OwnerInputChild | undefined;
  let childReady = false;
  let partial = "";
  let lingerTimer: ReturnType<typeof setTimeout> | undefined;
  let restTimer: ReturnType<typeof setTimeout> | undefined;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  const settledWaiters: Array<(state: OwnerInputMonitorState) => void> = [];

  const resolveSettled = () => {
    if (currentState === "starting" || settledWaiters.length === 0) return;
    const waiters = settledWaiters.splice(0, settledWaiters.length);
    for (const resolve of waiters) resolve(currentState);
  };

  const setState = (next: OwnerInputMonitorState, reason?: OwnerInputUnavailableReason) => {
    const nextReason = next === "unavailable" ? reason : undefined;
    if (currentState === next && currentReason === nextReason) return;
    currentState = next;
    currentReason = nextReason;
    resolveSettled();
    try {
      options.onStateChange?.(next, nextReason);
    } catch {
      /* never break monitor lifecycle on observer errors */
    }
  };

  const clearRestTimer = () => {
    if (restTimer !== undefined) {
      clearTimeout(restTimer);
      restTimer = undefined;
    }
  };

  const clearLingerTimer = () => {
    if (lingerTimer !== undefined) {
      clearTimeout(lingerTimer);
      lingerTimer = undefined;
    }
  };

  const clearStartupTimer = () => {
    if (startupTimer !== undefined) {
      clearTimeout(startupTimer);
      startupTimer = undefined;
    }
  };

  const isClosed = () => currentState === "closed";
  const isActive = () => currentState === "active";

  const emitEvent = (event: OwnerInputEvent) => {
    try {
      options.onEvent(event);
    } catch {
      /* never break hook message processing on caller callback errors */
    }
  };

  const scheduleRestCheck = () => {
    clearRestTimer();
    if (!wanted || currentState !== "active") return;

    const dueAt = detector.nextRestAt();
    if (dueAt === undefined) return;
    const delayMs = Math.max(1, Math.ceil(dueAt - now()));
    restTimer = setTimeout(() => {
      restTimer = undefined;
      if (!wanted || currentState !== "active") return;
      const event = detector.tick(now());
      if (event) {
        emitEvent(event);
      } else {
        scheduleRestCheck();
      }
    }, delayMs);
    restTimer.unref?.();
  };

  const retireChild = (forceKillImmediately = false) => {
    clearStartupTimer();
    clearLingerTimer();
    const target = child;
    child = undefined;
    childReady = false;
    partial = "";
    if (!target || target.exitCode !== null) return;

    try {
      target.stdin?.write('{"op":"stop"}\n');
    } catch {
      /* stdin may already be closed */
    }
    try {
      target.stdin?.end?.();
    } catch {
      /* ignore */
    }

    if (forceKillImmediately || stopGraceMs === 0) {
      try {
        target.kill();
      } catch {
        /* ignore */
      }
      return;
    }

    const grace = setTimeout(() => {
      if (target.exitCode === null) {
        try {
          target.kill();
        } catch {
          /* ignore */
        }
      }
    }, stopGraceMs);
    grace.unref?.();
    const clearGrace = () => clearTimeout(grace);
    target.on("exit", clearGrace);
    target.on("error", clearGrace);
  };

  const failUnavailable = (reason: OwnerInputUnavailableReason) => {
    wanted = false;
    clearRestTimer();
    detector.reset();
    retireChild(false);
    if (currentState !== "closed") {
      setState("unavailable", reason);
    }
  };

  const handleLine = (source: OwnerInputChild, rawLine: string) => {
    if (child !== source || currentState === "closed") return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawLine);
    } catch {
      return;
    }
    const parsed = WatcherMessageSchema.safeParse(parsedJson);
    if (!parsed.success) return;
    const message = parsed.data;

    if (message.type === "ready") {
      clearStartupTimer();
      childReady = true;
      if (wanted && currentState === "starting") {
        setState("active");
      }
      return;
    }

    if (message.type === "unavailable") {
      const reasonParsed = WatcherReasonSchema.safeParse(message.reason);
      failUnavailable(reasonParsed.success ? reasonParsed.data : "watcher_exited");
      return;
    }

    if (!wanted || currentState !== "active") return;

    if (message.type !== "mouse") options.onActivity?.();
    else if (options.ignoringMovement?.()) return;
    if (message.type === "esc") {
      // Two presses can arrive in one chunk. Only the watcher knows how far apart they were.
      const event = detector.onEscPress(message.at ?? now());
      if (event) emitEvent(event);
      return;
    }

    if (message.type === "mouse") {
      const event = detector.onMouseMove(message.dx, message.dy, now());
      if (event) emitEvent(event);
      // Re-check active state: onEvent may have synchronously called stop() or close().
      if (wanted && isActive()) {
        scheduleRestCheck();
      }
    }
  };

  const ensureWatcher = () => {
    if (child) {
      if (childReady) setState("active");
      else setState("starting");
      return;
    }
    if (!supported) {
      setState("unavailable", "unsupported_platform");
      return;
    }

    setState("starting");
    let spawned: OwnerInputChild;
    try {
      spawned = spawnWatcher(platform, parentPid);
    } catch {
      failUnavailable("spawn_failed");
      return;
    }

    child = spawned;
    childReady = false;
    partial = "";

    const decoder = new TextDecoder("utf-8", { fatal: false });
    spawned.stdout?.on("data", (chunk: Uint8Array) => {
      if (child !== spawned || isClosed()) return;
      partial += decoder.decode(chunk, { stream: true });
      for (let idx = partial.indexOf("\n"); idx >= 0; idx = partial.indexOf("\n")) {
        const line = partial.slice(0, idx).trim();
        partial = partial.slice(idx + 1);
        if (line) handleLine(spawned, line);
        if (child !== spawned || isClosed()) return;
      }
      if (partial.length > MAX_LINE_BYTES) {
        failUnavailable("oversized_output");
      }
    });

    const handleChildGone = () => {
      if (child !== spawned) return;
      if (currentState === "closed") {
        child = undefined;
        childReady = false;
        return;
      }
      // If the watcher died while active or starting, report unavailable so the
      // caller knows monitoring is no longer active; if it died while lingering
      // idle, clear it so a later start() spawns a fresh watcher.
      const wasWanted = wanted;
      clearStartupTimer();
      clearLingerTimer();
      clearRestTimer();
      child = undefined;
      childReady = false;
      partial = "";
      detector.reset();
      if (wasWanted) {
        wanted = false;
        setState("unavailable", "watcher_exited");
      }
    };

    spawned.on("exit", handleChildGone);
    spawned.on("error", handleChildGone);
    spawned.stdin?.on("error", handleChildGone);

    if (startupTimeoutMs > 0) {
      startupTimer = setTimeout(() => {
        startupTimer = undefined;
        if (child === spawned && !childReady && currentState !== "closed") {
          failUnavailable("startup_timeout");
        }
      }, startupTimeoutMs);
      startupTimer.unref?.();
    }
  };

  return {
    start(): void {
      if (currentState === "closed" || currentState === "unavailable") return;
      clearLingerTimer();
      if (wanted) return;
      wanted = true;
      detector.reset();
      ensureWatcher();
    },

    stop(): void {
      if (currentState === "closed" || currentState === "unavailable") return;
      wanted = false;
      clearRestTimer();
      detector.reset();
      if (currentState === "active" || currentState === "starting") {
        setState("idle");
      }
      if (child && lingerTimer === undefined) {
        if (lingerMs === 0) {
          retireChild(false);
        } else {
          lingerTimer = setTimeout(() => {
            lingerTimer = undefined;
            if (!wanted) retireChild(false);
          }, lingerMs);
          lingerTimer.unref?.();
        }
      }
    },

    close(): void {
      if (currentState === "closed") return;
      wanted = false;
      clearRestTimer();
      clearLingerTimer();
      clearStartupTimer();
      detector.reset();
      setState("closed");
      retireChild(false);
    },

    get state(): OwnerInputMonitorState {
      return currentState;
    },

    get unavailableReason(): OwnerInputUnavailableReason | undefined {
      return currentReason;
    },

    whenSettled(): Promise<OwnerInputMonitorState> {
      if (currentState !== "starting") return Promise.resolve(currentState);
      return new Promise<OwnerInputMonitorState>((resolve) => {
        settledWaiters.push(resolve);
      });
    },
  };
}
