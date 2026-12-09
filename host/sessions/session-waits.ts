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

/**
 * What a session's linked pull requests add to its list row. Only released row fields: clients
 * read the pull request summaries from `pullRequests.links`, because installed clients refuse a
 * row with any key they do not know.
 */
export type SessionPullRequestDecoration = {
  /** Watches that hold the session, newest first. */
  wakeSources: readonly SessionWakeSource[];
  /** The newest linked pull request. */
  linked?: { repo: string; number: number; url: string };
};

/** The newest linked pull request, for a session that names no work item of its own. */
function linkedPullRequest(linked: SessionPullRequestDecoration["linked"]) {
  return linked
    ? { kind: "pr" as const, repo: linked.repo, number: linked.number, url: linked.url }
    : undefined;
}

/**
 * Stamps a project's list rows with their pending wake sources, the newest linked pull request
 * as the work item and, for an idle parent, its running delegated children. Rows without any
 * keep their identity.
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
    const linked = row.linkedWorkItem ? undefined : linkedPullRequest(decoration?.linked);
    const delegated =
      row.status === "running" || row.needsInput
        ? null
        : delegatedWait(
            (children.get(row.id) ?? []).map((child) => ({
              running: child.status === "running",
              startedAt: child.delegationParent?.startedAt,
            })),
          );
    if (!sources?.length && !linked && !delegated) return row;
    return {
      ...row,
      ...(delegated ? { waiting: delegated } : {}),
      ...(sources?.length ? { wakeSources: [...sources] } : {}),
      ...(linked ? { linkedWorkItem: linked } : {}),
    };
  });
}
