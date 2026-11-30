import { isSettledSession, type SessionLifecycleView } from "./sessionLifecycle";

/** Settled marks are the owner Host's. `unknown` means the owner's list has not been read yet. */
export type SettledState = "settled" | "active" | "unknown";

export type OwnerLifecycle = {
  /** The owner's last read; undefined until its Host has answered. */
  views: ReadonlyMap<string, SessionLifecycleView> | undefined;
  /** Whether the owner's Host is asked at all (no Host, no settle state to wait for). */
  expected: boolean;
};

export function settledStateOf(
  owner: OwnerLifecycle,
  sessionId: string,
  lastActivityAt: number | undefined,
): SettledState {
  if (!owner.views) return owner.expected ? "unknown" : "active";
  return isSettledSession(owner.views.get(sessionId), lastActivityAt) ? "settled" : "active";
}
