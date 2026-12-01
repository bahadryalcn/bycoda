import type { HostSession } from "../../../features/connections/model/protocol";

type SeenState = Pick<HostSession, "status" | "runId" | "updatedAt">;

const seen = new Map<string, SeenState>();

/**
 * Remembers the run that the app shows for a chat, from its Host's list or its pane's snapshot.
 * The newer state counts. The id is the chat's id on its Host.
 */
export function noteShownRun(hostSessionId: string, state: SeenState): void {
  const known = seen.get(hostSessionId);
  if (known && known.updatedAt > state.updatedAt) return;
  const { status, runId, updatedAt } = state;
  seen.set(hostSessionId, { status, runId, updatedAt });
}

/** The run the app shows as running for this chat: the one an owner who presses Stop means. */
export function shownRun(hostSessionId: string): string | undefined {
  const known = seen.get(hostSessionId);
  return known?.status === "running" ? known.runId : undefined;
}

export function resetShownRunsForTests(): void {
  seen.clear();
}
