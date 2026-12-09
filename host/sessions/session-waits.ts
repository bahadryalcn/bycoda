import type {
  HostSession,
  HostSessionSummary,
} from "../../src/features/connections/model/protocol";
import { sessionNeedsInput } from "../../src/features/sessions/model/session";
import {
  backgroundWait,
  delegatedWait,
  type SessionWakeSource,
} from "../../src/features/sessions/model/sessionWaitRules";
import type { SessionPullRequestSummary } from "../../src/shared/model/host-contracts/pull-requests";

/** Summary field for a Host-run turn the agent yielded while background work still runs. */
export function hostTurnWait(
  value: Pick<HostSession, "status" | "session">,
): Pick<HostSessionSummary, "waiting"> {
  if (
    value.status !== "running" ||
    value.session.worktreeRemoved ||
    sessionNeedsInput(value.session)
  )
    return {};
  const waiting = backgroundWait(value.session);
  return waiting ? { waiting } : {};
}

/** What a session's linked pull requests add to its list row. */
export type SessionPullRequestDecoration = {
  /** Watches that hold the session, newest first. */
  wakeSources: readonly SessionWakeSource[];
  /** Linked pull requests, newest first. */
  pullRequests: readonly SessionPullRequestSummary[];
};

/** The newest linked pull request, for a session that names no work item of its own. */
function linkedPullRequest(summary: SessionPullRequestSummary | undefined) {
  return summary
    ? { kind: "pr" as const, repo: summary.repo, number: summary.number, url: summary.url }
    : undefined;
}

/**
 * Stamps a project's list rows with their pending wake sources, linked pull requests and,
 * for an idle parent, its running delegated children. Rows without any keep their identity.
 */
export function withSessionWaits(
  rows: readonly HostSessionSummary[],
  decorations: ReadonlyMap<string, SessionPullRequestDecoration>,
): HostSessionSummary[] {
  const children = new Map<string, HostSessionSummary[]>();
  for (const row of rows) {
    const parentId = row.delegationParent?.parentSessionId;
    if (!parentId) continue;
    const list = children.get(parentId);
    if (list) list.push(row);
    else children.set(parentId, [row]);
  }
  return rows.map((row) => {
    const decoration = decorations.get(row.id);
    const sources = decoration?.wakeSources.slice(0, 10);
    const pullRequests = decoration?.pullRequests.slice(0, 10);
    const linked = row.linkedWorkItem ? undefined : linkedPullRequest(pullRequests?.[0]);
    const delegated =
      row.status === "running" || row.needsInput
        ? null
        : delegatedWait(
            (children.get(row.id) ?? []).map((child) => ({
              running: child.status === "running",
              startedAt: child.delegationParent?.startedAt,
            })),
          );
    if (!sources?.length && !pullRequests?.length && !delegated) return row;
    return {
      ...row,
      ...(delegated ? { waiting: delegated } : {}),
      ...(sources?.length ? { wakeSources: [...sources] } : {}),
      ...(pullRequests?.length ? { pullRequests: [...pullRequests] } : {}),
      ...(linked ? { linkedWorkItem: linked } : {}),
    };
  });
}
