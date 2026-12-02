import { frameMetrics } from "../../../shared/lib/performanceLongTasks";
import { elapsedSince, isoTimestamp, monotonicNow } from "../../../shared/lib/time/timestamps";
import { recordUiLog } from "./uiLogBuffer";

const MIN_STALL_MS = 500;
const LOG_INTERVAL_MS = 5_000;
const SCRIPT_KINDS = new Set([
  "classic-script",
  "module-script",
  "event-listener",
  "user-callback",
  "resolve-promise",
  "reject-promise",
]);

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
