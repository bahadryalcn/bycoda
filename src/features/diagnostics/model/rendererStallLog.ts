import { frameMetrics } from "../../../shared/lib/performanceLongTasks";
import { elapsedSince, isoTimestamp, monotonicNow } from "../../../shared/lib/time/timestamps";
import { recordUiLog } from "./uiLogBuffer";

const MIN_STALL_MS = 500;
const SLOW_KEYBOARD_HANDLER_MS = 100;
const LOG_INTERVAL_MS = 5_000;
const RECENT_KEYBOARD_TIMING_LIMIT = 16;
const SAFE_KEYBOARD_ACTION = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const SCRIPT_KINDS = new Set([
  "classic-script",
  "module-script",
  "event-listener",
  "user-callback",
  "resolve-promise",
  "reject-promise",
]);

export interface WorkspaceKeyboardTiming {
  startedAt: number;
  endedAt: number;
  totalMs: number;
  settingsMs: number;
  resolveMs: number;
  actionMs: number;
  /** Fixed, content-free action slug (never raw key characters or user input). */
  action: string;
  matched: boolean;
  repeat: boolean;
}

const recentKeyboardTimings: WorkspaceKeyboardTiming[] = [];
let lastSlowKeyboardLogAt: number | undefined;

function safeKeyboardAction(action: string): string {
  return SAFE_KEYBOARD_ACTION.test(action) ? action : "unknown";
}

/** Clears cached keyboard timing state between isolated tests. */
export function resetWorkspaceKeyboardTimingForTests(): void {
  recentKeyboardTimings.length = 0;
  lastSlowKeyboardLogAt = undefined;
}

/**
 * Records timing for one workspace keyboard handler pass without raw key data.
 * Keeps a bounded ring of recent samples for stall correlation and logs a throttled warning
 * when the synchronous handler itself exceeds {@link SLOW_KEYBOARD_HANDLER_MS}.
 */
export function recordWorkspaceKeyboardTiming(
  timing: WorkspaceKeyboardTiming,
  log = recordUiLog,
): void {
  const stored: WorkspaceKeyboardTiming = {
    startedAt: timing.startedAt,
    endedAt: timing.endedAt,
    totalMs: Math.max(0, timing.totalMs),
    settingsMs: Math.max(0, timing.settingsMs),
    resolveMs: Math.max(0, timing.resolveMs),
    actionMs: Math.max(0, timing.actionMs),
    action: safeKeyboardAction(timing.action),
    matched: timing.matched,
    repeat: timing.repeat,
  };
  recentKeyboardTimings.push(stored);
  if (recentKeyboardTimings.length > RECENT_KEYBOARD_TIMING_LIMIT) {
    recentKeyboardTimings.shift();
  }
  if (stored.totalMs < SLOW_KEYBOARD_HANDLER_MS) return;
  if (
    lastSlowKeyboardLogAt !== undefined &&
    elapsedSince(lastSlowKeyboardLogAt, stored.endedAt) < LOG_INTERVAL_MS
  ) {
    return;
  }
  lastSlowKeyboardLogAt = stored.endedAt;
  log("warn", "ui.input", "slow keyboard handler", {
    action: stored.action,
    matched: stored.matched,
    repeat: stored.repeat,
    totalMs: Math.round(stored.totalMs),
    settingsMs: Math.round(stored.settingsMs),
    resolveMs: Math.round(stored.resolveMs),
    actionMs: Math.round(stored.actionMs),
  });
}

function recentKeyboardFields(entry: PerformanceEntry) {
  if (recentKeyboardTimings.length === 0) return {};
  const entryEnd = entry.startTime + entry.duration;
  let timing: WorkspaceKeyboardTiming | undefined;
  for (const candidate of recentKeyboardTimings) {
    if (candidate.endedAt < entry.startTime || candidate.startedAt > entryEnd) continue;
    if (
      !timing ||
      candidate.totalMs > timing.totalMs ||
      (candidate.totalMs === timing.totalMs && candidate.endedAt >= timing.endedAt)
    ) {
      timing = candidate;
    }
  }
  if (!timing) return {};
  return {
    keyboardAction: timing.action,
    keyboardMatched: timing.matched,
    keyboardRepeat: timing.repeat,
    keyboardTotalMs: Math.round(timing.totalMs),
    keyboardSettingsMs: Math.round(timing.settingsMs),
    keyboardResolveMs: Math.round(timing.resolveMs),
    keyboardActionMs: Math.round(timing.actionMs),
  };
}

function longestScriptFields(entry: PerformanceEntry) {
  const { scripts } = entry as PerformanceEntry & {
    scripts?: readonly {
      duration: number;
      invokerType?: string;
      sourceURL?: string;
      sourceCharPosition?: number;
    }[];
  };
  const longest = scripts?.reduce<NonNullable<typeof scripts>[number] | undefined>(
    (longest, script) => (!longest || script.duration > longest.duration ? script : longest),
    undefined,
  );
  const kind = longest?.invokerType;
  const source =
    longest?.sourceURL && URL.canParse(longest.sourceURL) ? new URL(longest.sourceURL) : undefined;
  // Generated, same-origin build assets can be symbolicated without logging a URL or path.
  const bundle =
    source && source.origin !== "null" && source.origin === location.origin
      ? /^\/assets\/([A-Za-z0-9_-]+-[A-Za-z0-9_-]{8}\.js)$/.exec(source.pathname)?.[1]
      : undefined;
  const offset = longest?.sourceCharPosition ?? -1;
  return {
    scriptKind: kind && SCRIPT_KINDS.has(kind) ? kind : undefined,
    scriptBundle: bundle,
    scriptOffset: bundle && Number.isSafeInteger(offset) && offset >= 0 ? offset : undefined,
  };
}

/** Logs completed stalls in the main desktop renderer, even with tracing off. */
export function startRendererStallLog(log = recordUiLog): (() => void) | undefined {
  if (typeof PerformanceObserver === "undefined") return undefined;
  const supported = PerformanceObserver.supportedEntryTypes ?? [];
  const frame = supported.includes("long-animation-frame");
  const type = frame ? "long-animation-frame" : "longtask";
  if (!supported.includes(type)) return undefined;
  let lastLogAt: number | undefined;
  const observer = new PerformanceObserver((list) => {
    const now = monotonicNow();
    if (lastLogAt !== undefined && elapsedSince(lastLogAt, now) < LOG_INTERVAL_MS) return;
    const entry = list
      .getEntries()
      .reduce<PerformanceEntry | undefined>(
        (longest, item) => (!longest || item.duration > longest.duration ? item : longest),
        undefined,
      );
    if (!entry || entry.duration < MIN_STALL_MS) return;
    lastLogAt = now;
    log("warn", "ui.renderer", "main-thread stall", {
      type,
      endedAt: isoTimestamp(performance.timeOrigin + entry.startTime + entry.duration),
      durationMs: Math.round(entry.duration),
      visible: document.visibilityState === "visible",
      focused: document.hasFocus(),
      ...(frame ? { ...frameMetrics(entry), ...longestScriptFields(entry) } : {}),
      ...recentKeyboardFields(entry),
    });
  });
  try {
    observer.observe({ type, buffered: false });
  } catch {
    observer.disconnect();
    return undefined;
  }
  return () => observer.disconnect();
}
