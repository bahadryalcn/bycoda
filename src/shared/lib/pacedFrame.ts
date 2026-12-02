/**
 * How long before its due time a paced frame is requested. The request has to be made before
 * the display frame that paints on time begins; a timer that wakes at the due time itself
 * misses that frame and the paint slips to the next one.
 */
const WAKE_EARLY_MS = 4;

/**
 * Requests the animation frame for a paint that is due at `dueAt` (a `performance.now()`
 * time) and returns its cancel function.
 *
 * A loop that paints less often than the display refreshes must not request every display
 * frame only to find nothing due: on a 240 Hz display those empty callbacks cost more than
 * the paints themselves. The wait sleeps on a timer and only the due paint requests a frame.
 * The callback still decides whether its paint is due, and asks again when the frame came
 * early. A paint due within a few milliseconds requests its frame directly.
 */
export function requestPacedFrame(callback: FrameRequestCallback, dueAt: number): () => void {
  const wait = dueAt - performance.now() - WAKE_EARLY_MS;
  let frame: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (wait >= 1)
    timer = setTimeout(() => {
      timer = undefined;
      frame = requestAnimationFrame(callback);
    }, wait);
  else frame = requestAnimationFrame(callback);
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
}
