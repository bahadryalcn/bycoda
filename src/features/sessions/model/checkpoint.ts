import { invokeWorkspace } from "../../../platform/tauri/fs";
import { remoteSessionFor } from "../../connections/public/connections";
import { localHostRequest } from "../../connections/public/localHost";
import { t } from "../../../shared/i18n/core";
import { CHECKPOINT_UNTRUSTED_CODE } from "./checkpointRecording";

/** Review commands run on the Host that owns the project: a connected machine, or this computer's. */
function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (typeof args?.cwd === "string" && args.cwd.startsWith("remote://")) {
    if (typeof args.sessionId === "string")
      args = { ...args, sessionId: remoteSessionFor(args.sessionId) ?? args.sessionId };
    return invokeWorkspace<T>(command, args);
  }
  return localHostRequest<T>("workspace.run", { command, args: args ?? {} });
}
import {
  startPerformanceSpan,
  sessionPerformanceTrace,
} from "../../../shared/lib/performanceTrace";

import type { CheckpointStatus, CheckpointFileDiff } from "./checkpoint-types";
export type { CheckpointFile, CheckpointStatus, CheckpointFileDiff } from "./checkpoint-types";

const REVIEW_CHANGED = "bycoda-review-changed";
const checkpointQueues = new Map<string, Promise<void>>();
const inFlightStatus = new Map<string, Promise<CheckpointStatus>>();

function invalidateStatus(sessionId?: string) {
  if (!sessionId) {
    inFlightStatus.clear();
    return;
  }
  for (const key of inFlightStatus.keys()) {
    if (key.startsWith(`${sessionId}\0`)) inFlightStatus.delete(key);
  }
}

function enqueueCheckpoint<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
  const previous = checkpointQueues.get(sessionId) ?? Promise.resolve();
  const traceId = sessionPerformanceTrace(sessionId);
  const finishWait = startPerformanceSpan("checkpoint", { phase: 1 }, traceId);
  const run = () => {
    finishWait();
    const finishOperation = startPerformanceSpan("checkpoint", { phase: 2 }, traceId);
    return operation().finally(finishOperation);
  };
  const result = previous.then(run, run);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  checkpointQueues.set(sessionId, tail);
  void tail.then(() => {
    if (checkpointQueues.get(sessionId) === tail) {
      checkpointQueues.delete(sessionId);
    }
  });
  return result;
}

/** Wait until every queued checkpoint write for this session is durable. */
export function flushSessionCheckpoint(sessionId: string): Promise<void> {
  return checkpointQueues.get(sessionId) ?? Promise.resolve();
}

export function notifyReviewChanged(sessionId?: string) {
  invalidateStatus(sessionId);
  window.dispatchEvent(new CustomEvent(REVIEW_CHANGED, { detail: sessionId ?? "" }));
}

export function subscribeReviewChanged(listener: (sessionId: string) => void): () => void {
  const handler = (event: Event) => {
    listener((event as CustomEvent<string>).detail ?? "");
  };
  window.addEventListener(REVIEW_CHANGED, handler);
  return () => window.removeEventListener(REVIEW_CHANGED, handler);
}

export function sessionCheckpointStatus(sessionId: string, cwd: string): Promise<CheckpointStatus> {
  const key = `${sessionId}\0${cwd}`;
  const existing = inFlightStatus.get(key);
  if (existing) return existing;
  const promise = enqueueCheckpoint(sessionId, () =>
    invoke<CheckpointStatus>("session_checkpoint_status", {
      sessionId,
      cwd,
    }).then((status) => {
      // The Host answers this one without an error, so reading it again logs no failure there.
      if (status.failure === "untrusted")
        throw Object.assign(
          new Error(
            t(
              "Git doesn't trust this folder because another user owns it, so changes in this chat can't be recorded.",
            ),
          ),
          { code: CHECKPOINT_UNTRUSTED_CODE },
        );
      return status;
    }),
  );
  inFlightStatus.set(key, promise);
  void promise
    .finally(() => {
      if (inFlightStatus.get(key) === promise) inFlightStatus.delete(key);
    })
    .catch(() => undefined);
  return promise;
}

/** The exact before/after contents captured for one session-owned file. */
export function sessionCheckpointFileDiff(
  sessionId: string,
  cwd: string,
  relative: string,
): Promise<CheckpointFileDiff> {
  return enqueueCheckpoint(sessionId, () =>
    invoke<CheckpointFileDiff>("session_checkpoint_file_diff", {
      sessionId,
      cwd,
      relative,
    }),
  );
}

/** True only when the checkout still matches its seeded, pre-worker state. */
export function sessionCheckpointCleanupSafe(sessionId: string, cwd: string): Promise<boolean> {
  return enqueueCheckpoint(sessionId, () =>
    invoke<boolean>("session_checkpoint_cleanup_safe", { sessionId, cwd }),
  );
}

export function undoSessionChanges(
  sessionId: string,
  cwd: string,
  relative?: string,
): Promise<CheckpointStatus> {
  invalidateStatus(sessionId);
  return enqueueCheckpoint(sessionId, () =>
    invoke<CheckpointStatus>("session_checkpoint_undo", {
      sessionId,
      cwd,
      relative: relative ?? null,
    }),
  );
}

export function keepSessionChanges(
  sessionId: string,
  cwd: string,
  relative?: string,
): Promise<CheckpointStatus> {
  invalidateStatus(sessionId);
  return enqueueCheckpoint(sessionId, () =>
    invoke<CheckpointStatus>("session_checkpoint_keep", {
      sessionId,
      cwd,
      relative: relative ?? null,
    }),
  );
}
