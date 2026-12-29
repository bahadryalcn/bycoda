import { createStore } from "../../../shared/lib/store";

export type SessionDeletionStage =
  | "preparing"
  | "stopping"
  | "provider"
  | "checkpoint"
  | "deleting"
  | "worktree";
export type SessionDeletionWarningKind =
  | "provider-cleanup"
  | "worktree-skipped"
  | "worktree-failed";
export type SessionDeletionStatus = {
  sessionId: string;
  cwd: string;
  title: string;
  stage: SessionDeletionStage;
  startedAt: number;
  outcome?: "deleted" | "failed";
  warning?: SessionDeletionWarningKind;
  error?: string;
};

let snapshot: readonly SessionDeletionStatus[] = [];
const store = createStore();
export const getSessionDeletionStatus = () => snapshot;
export const subscribeSessionDeletionStatus = store.subscribe;

export function setSessionDeletionStatus(status: SessionDeletionStatus) {
  // Successful removal is already visible in the list. Keep only progress and
  // outcomes that need attention, without requiring a second dismissal. Other
  // conversations' entries, including their failures, stay until their own retry
  // replaces them or the owner dismisses them.
  snapshot = [
    ...snapshot.filter((entry) => entry.sessionId !== status.sessionId),
    ...(status.outcome === "deleted" && !status.warning && !status.error ? [] : [status]),
  ];
  store.notify();
}

export function dismissSessionDeletionStatus(sessionId: string) {
  snapshot = snapshot.filter((entry) => entry.sessionId !== sessionId);
  store.notify();
}
