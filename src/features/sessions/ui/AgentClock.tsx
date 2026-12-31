import { useSyncExternalStore } from "react";
import { useFormat } from "../../../shared/i18n";
import { usePresentationVisible } from "./presentationVisibility";

/**
 * One interval for every running agent clock on screen. Each row subscribing
 * to its own timer would start one per subagent; they all read the same tick.
 */
const listeners = new Set<() => void>();
let tickId: ReturnType<typeof setInterval> | undefined;
let now = Date.now();

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    now = Date.now();
    tickId = setInterval(() => {
      now = Date.now();
      listeners.forEach((notify) => notify());
    }, 1000);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(tickId);
      tickId = undefined;
    }
  };
}

const noSubscription = () => () => {};

/** The shared once-a-second clock reading; idle (and free) unless `enabled`. */
function useSharedNow(enabled: boolean): number {
  return useSyncExternalStore(
    enabled ? subscribe : noSubscription,
    () => (enabled ? now : 0),
    () => 0,
  );
}

/**
 * Wall-clock now for a presentation timer: the shared once-a-second tick while `ticking` and the
 * pane and document are visible, otherwise a render-time read so hidden surfaces schedule no
 * renders. Display only; expiry and authority checks read their own clocks.
 */
export function usePresentationNow(ticking: boolean): number {
  const visible = usePresentationVisible();
  const shared = useSharedNow(ticking && visible);
  return ticking && visible ? shared : Date.now();
}

/**
 * What a run's clock reads, or null when there is nothing honest to show:
 * - finished (`endedAt` set): the final duration;
 * - running and `live`: time since it started;
 * - otherwise (no start recorded, or a run restored without an end while the
 *   session is idle): nothing, so a clock never counts forever.
 */
export function agentClockLabel(
  format: (elapsedMs: number | null) => string | null,
  startedAt: number | undefined,
  endedAt: number | undefined,
  live: boolean,
  at: number,
): string | null {
  if (startedAt === undefined) return null;
  if (endedAt !== undefined) return format(endedAt - startedAt);
  if (!live) return null;
  return format(at - startedAt);
}

export function AgentClock({
  startedAt,
  endedAt,
  live,
  className = "",
}: {
  startedAt?: number;
  endedAt?: number;
  /** The run is in flight and the session is busy. */
  live: boolean;
  className?: string;
}) {
  const { formatElapsed: formatElapsedLocalized } = useFormat();
  const ticking = live && startedAt !== undefined && endedAt === undefined;
  // Hidden panes keep their rows mounted; they need no once-a-second render.
  const at = usePresentationNow(ticking);
  const label = agentClockLabel(formatElapsedLocalized, startedAt, endedAt, live, at);
  if (!label) return null;
  return (
    <span data-live-clock="" className={`shrink-0 whitespace-nowrap tabular-nums ${className}`}>
      {label}
    </span>
  );
}
