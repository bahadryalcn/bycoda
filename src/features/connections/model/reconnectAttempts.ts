import { withTimeout } from "../../../shared/lib/withTimeout";
import { MACHINE_CONNECTING, NO_ACTIVE_TUNNEL } from "./remoteFailure";
import type { ReconnectOutcome } from "./remoteConnection";
import { isCurrentConnectionAttempt } from "./remoteLifecycle";

/** The reconnect attempts under way, kept apart from `remoteReconnect` so the request path can
 * join one: `remoteReconnect` sends its describe through `connections`, which cannot import it back. */
export type ReconnectAttempt = {
  promise: Promise<ReconnectOutcome>;
  token: { generation: number; attempt: number };
};
export const reconnectAttempts = new Map<string, ReconnectAttempt>();

/** Whether automatic recovery runs in this window. Only then may reads and pollers leave a down
 * machine to it: without it, their own requests are how the machine is found again. */
let recoveryRunning = false;
export const isRecoveryRunning = () => recoveryRunning;
export function setRecoveryRunning(value: boolean): void {
  recoveryRunning = value;
}

/** Resolves once the machine's running reconnect connected it. Rejects without any native work
 * when none runs, it fails, or the read's own deadline passes first; both refusals prove the
 * read was never sent. */
export async function joinReconnect(environmentId: string, deadlineMs: number): Promise<void> {
  const running = reconnectAttempts.get(environmentId);
  if (!running || !isCurrentConnectionAttempt(environmentId, running.token))
    throw new Error(NO_ACTIVE_TUNNEL);
  const outcome = await withTimeout(running.promise, deadlineMs, "Machine reconnect").catch(() => {
    throw new Error(MACHINE_CONNECTING);
  });
  if (!outcome.ok) throw new Error(NO_ACTIVE_TUNNEL);
}
