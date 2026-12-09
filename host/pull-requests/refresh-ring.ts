import { randomUUID } from "node:crypto";
import {
  PULL_REQUEST_LIMITS,
  type PullRequestRef,
  type PullRequestRefreshSnapshot,
  type PullRequestWakeNotification,
} from "../../src/shared/model/host-contracts/pull-requests";
import { pullRequestKey } from "./pull-request-ref";

type Change = PullRequestRefreshSnapshot["changes"][number];
type Notice = PullRequestRefreshSnapshot["notices"][number];
export type RefreshReason = Change["reason"];
export type RefreshPart = Change["parts"][number];

type Ring = { seq: number; changes: Change[]; notices: Notice[] };

/**
 * The `{kind: "pullRequests", projectId}` stream: per project, the last 64 changes and the
 * last 20 wake notices, numbered by one sequence. A client invalidates its reads for every
 * change past the last sequence it saw; a new `streamId` (a Host restart) or a gap means
 * every read is old.
 */
export class PullRequestRefreshRings {
  readonly streamId: string;
  /** Called after every change or notice; the subscription hub reloads that project's stream. */
  onRefresh?: (projectId: string) => void;
  private readonly rings = new Map<string, Ring>();
  private readonly now: () => number;

  constructor(options: { streamId?: string; now?: () => number } = {}) {
    this.streamId = options.streamId ?? randomUUID();
    // oxlint-disable-next-line no-restricted-properties -- timestamp: notice time shown to clients
    this.now = options.now ?? (() => Date.now());
  }

  change(
    projectId: string,
    ref: PullRequestRef,
    reason: RefreshReason,
    parts: readonly RefreshPart[],
  ): void {
    if (!parts.length) return;
    const ring = this.ring(projectId);
    ring.seq += 1;
    ring.changes.push({
      seq: ring.seq,
      key: pullRequestKey(ref),
      ref,
      reason,
      parts: [...new Set(parts)],
    });
    if (ring.changes.length > PULL_REQUEST_LIMITS.refreshChanges) ring.changes.shift();
    this.onRefresh?.(projectId);
  }

  notice(projectId: string, notification: PullRequestWakeNotification, sessionId?: string): void {
    const ring = this.ring(projectId);
    ring.seq += 1;
    ring.notices.push({
      seq: ring.seq,
      at: this.now(),
      ...(sessionId ? { sessionId } : {}),
      notification,
    });
    if (ring.notices.length > PULL_REQUEST_LIMITS.refreshNotices) ring.notices.shift();
    this.onRefresh?.(projectId);
  }

  snapshot(projectId: string): PullRequestRefreshSnapshot {
    const ring = this.rings.get(projectId);
    return {
      streamId: this.streamId,
      revision: ring?.seq ?? 0,
      changes: ring ? [...ring.changes] : [],
      notices: ring ? [...ring.notices] : [],
    };
  }

  private ring(projectId: string): Ring {
    let ring = this.rings.get(projectId);
    if (!ring) {
      ring = { seq: 0, changes: [], notices: [] };
      this.rings.set(projectId, ring);
    }
    return ring;
  }
}
