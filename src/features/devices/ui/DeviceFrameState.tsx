import { TriangleAlert } from "../../../shared/ui/icons";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { LiveText } from "../../../shared/ui/LiveText";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import * as technicalI18n from "../../../shared/i18n/technical";
import { useVisibleNow } from "../hooks/useVisibleNow";
import type { DeviceFrame } from "../types";

const { dateTimeFormat, getLocale, relativeTimeFormat, t, useLocale } = technicalI18n;

/** How long a live view may go without a new still before it reads as refreshing; one can take 6 s. */
const LIVE_FRAME_DELAY_MS = 10_000;
/** How long a live view may reconnect before its retained picture reads as not live. */
const LIVE_RECONNECT_GRACE_MS = 3000;

/** Readable capture time and age for a retained frame; undefined when the Host sent no real timestamp. */
export function capturedLabel(capturedAt: string, now: number): string | undefined {
  const at = Date.parse(capturedAt);
  if (!Number.isFinite(at)) return undefined;
  let locale: string | undefined;
  try {
    locale = getLocale();
    dateTimeFormat(locale);
  } catch {
    locale = undefined;
  }
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  const relative = relativeTimeFormat(locale, {
    numeric: "auto",
    style: "short",
  });
  const age =
    seconds < 2
      ? relative.format(0, "second")
      : seconds < 60
        ? relative.format(-seconds, "second")
        : seconds < 3600
          ? relative.format(-Math.round(seconds / 60), "minute")
          : relative.format(-Math.round(seconds / 3600), "hour");
  const time = dateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(at);
  return t("Captured {p0} · {p1}", { p0: time, p1: age });
}

type DeviceFrameStateProps = {
  /** The retained live frame; its capture time decides whether the picture is late. */
  frame: DeviceFrame | undefined;
  live: boolean;
  streaming: boolean;
  /** Whether the panel is on screen; a hidden panel keeps no timer. */
  visible: boolean;
  annotating: boolean;
  frameStale: boolean;
  captureFailed: boolean;
  /** Why the device cannot be controlled or reached; it explains more than the picture's age. */
  reason?: string;
};

/**
 * A corner mark that appears only for a problem: the picture is out of date, or the device cannot
 * be controlled. The words live in its tooltip and for assistive tech, never over the screen; a
 * paused or marked picture is the user's own choice and shows nothing. It owns the clock that ages
 * the tooltip, so the per-second tick re-renders only this leaf and never the device panel.
 */
export function DeviceFrameState({
  frame,
  live,
  streaming,
  visible,
  annotating,
  frameStale,
  captureFailed,
  reason,
}: DeviceFrameStateProps) {
  useLocale();
  const now = useVisibleNow(visible && !streaming && !!frame, live ? 1000 : 5000);
  const age = frame ? now - Date.parse(frame.capturedAt) : NaN;
  // A Host without a real timestamp cannot show how short the gap is, so it is reported at once.
  const stale = frameStale && !(live && age < LIVE_RECONNECT_GRACE_MS);
  const picture =
    !frame || annotating
      ? undefined
      : captureFailed || stale
        ? t("Last frame · Not live")
        : live && !streaming && age >= LIVE_FRAME_DELAY_MS
          ? t("Last frame · Refreshing")
          : undefined;
  const problem = reason ?? picture;
  if (!problem) return null;
  const captured = picture && frame ? capturedLabel(frame.capturedAt, now) : undefined;
  return (
    <div
      {...surfaceAttributes(
        { variant: "floating", frame: "pane", radius: "pill", elevation: "floating" },
        "device-panel-frame-state",
      )}
    >
      <InfoTooltip
        label={problem}
        icon={<TriangleAlert className="icon-sm" tone="warning" strokeWidth={1.5} aria-hidden />}
      >
        {captured ? `${problem} · ${captured}` : problem}
      </InfoTooltip>
      <LiveText className="sr-only" text={problem} />
    </div>
  );
}
