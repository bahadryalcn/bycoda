import { hostCompactWindow } from "../../src/features/sessions/model/autoCompact";
import type { Session } from "../../src/features/sessions/model/session";

/** A conversation compacted at this size is not compacted again until it grows by this much. */
const REGROWTH_TOKENS = 50_000;

const lastAttempt = new Map<string, number>();

/**
 * Whether the Host must compact this conversation before its next message. Only for providers
 * that cannot apply the owner's window themselves (`hostCompactWindow`). A conversation that
 * stays above the window after an attempt waits until it has grown, so it is not compacted, or
 * refused, again on every message.
 */
export function takeHostCompaction(
  session: Pick<Session, "id" | "harness" | "modelSettings" | "context" | "providerSessionId">,
): boolean {
  const window = hostCompactWindow(session);
  const used = session.context?.used;
  if (window === undefined || used === undefined || !session.providerSessionId) return false;
  if (used < window) {
    lastAttempt.delete(session.id);
    return false;
  }
  const previous = lastAttempt.get(session.id);
  if (previous !== undefined && used < previous + REGROWTH_TOKENS) return false;
  lastAttempt.set(session.id, used);
  return true;
}
