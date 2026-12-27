import type { Session } from "./session";
import { getSessions } from "./sessionsStore";

/** A turn that shows nothing for this long is stuck or thinking, not starting. */
const START_LIMIT_MS = 60_000;

/** Whether an open session waits for the first output of the turn it just sent. */
export function agentStarting(
  sessions: readonly Session[] = getSessions(),
  now = Date.now(),
): boolean {
  return sessions.some(({ blocks }) => {
    // Status rows such as "Starting…" are not output yet.
    let index = blocks.length - 1;
    while (blocks[index]?.role === "system") index--;
    const last = blocks[index];
    return (
      last?.role === "user" &&
      !last.draft &&
      last.startedAt !== undefined &&
      last.durationMs === undefined &&
      Math.abs(now - last.startedAt) < START_LIMIT_MS
    );
  });
}
