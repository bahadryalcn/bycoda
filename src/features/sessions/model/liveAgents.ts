export { formatLiveElapsed, formatLiveMinutes } from "../../../shared/i18n/format";
import {
  DELEGATION_PARENT_KEY,
  decodeDelegationParent,
} from "../../../shared/model/host-contracts/delegation";
import { isHiddenDiscussion } from "./discussionVisibility";
import { sessionTurnStatus, sessionTurnStatusLabels, type SessionTurnStatus } from "./sessionIssue";
import type { SessionLifecycleView } from "./sessionLifecycle";
import { delegationParentOf, isDelegatedChildOf } from "./delegatedAgents";
import { sessionWait, waitStillWorking, type SessionWait } from "./sessionWait";
import { executionUserIndex } from "./executionTurn";
import { composeToolTitle } from "../../../integrations/harness/core/preview";
import { displayPath } from "../../../shared/lib/paths";
import {
  hasPendingApproval,
  questionAwaitsAnswer,
  sessionDisplayTitle,
  sessionNeedsInput,
  type Block,
  type HarnessId,
  type Session,
} from "./session";

export type LiveAgent = {
  /** Set only for a summary owned by another app window. */
  ownerWindowLabel?: string;
  /** The row uses the Host session id and its remote project as the open target. */
  listedRemote?: true;
  id: string;
  cwd: string;
  title: string;
  harness: HarnessId;
  activity: string;
  startedAt?: number;
  durationMs?: number;
  needsApproval: boolean;
  /** Distinguishes a clarifying question from permission to run an action. */
  inputKind?: "approval" | "question";
  done: boolean;
  issue?: SessionTurnStatus;
  /**
   * The turn ended and only delegated children or wake sources hold it; not counted as
   * working. The turn's own subagents and commands count as working.
   */
  waiting?: SessionWait;
};

/** Orchestration workers and delegated children have their own panels (or the parent's
 * activity dock) and never appear as live agents. An inbox discussion appears only while it
 * works, asks or waits. */
export function isLiveAgentSession(session: Session, wait: SessionWait | null = null): boolean {
  return (
    (wait !== null || !isHiddenDiscussion(session)) &&
    !session.orchestrationLeadId &&
    !decodeDelegationParent(session.modelSettings?.[DELEGATION_PARENT_KEY])
  );
}

/** `waits`, when given, is the precomputed waiting map (it also carries Host wake sources). */
export function liveAgentsFromSessions(
  sessions: Session[],
  unseenFinishedIds: ReadonlySet<string> = new Set(),
  waits?: ReadonlyMap<string, SessionWait>,
): LiveAgent[] {
  const byParent = new Map<string, Session[]>();
  for (const session of sessions) {
    const parentId = delegationParentOf(session)?.parentSessionId;
    if (parentId) byParent.set(parentId, [...(byParent.get(parentId) ?? []), session]);
  }
  const waitOf = (session: Session): SessionWait | null =>
    waits
      ? (waits.get(session.id) ?? null)
      : sessionWait(
          session,
          (byParent.get(session.id) ?? []).filter((child) => isDelegatedChildOf(child, session)),
        );
  return sessions
    .map((session) => ({ session, wait: waitOf(session), issue: sessionTurnStatus(session) }))
    .filter(
      ({ session, wait, issue }) =>
        isLiveAgentSession(session, wait) &&
        (isWorking(session) ||
          wait !== null ||
          issue === "failed" ||
          issue === "usage-limited" ||
          unseenFinishedIds.has(session.id)),
    )
    .map(({ session, wait, issue }) =>
      toLiveAgent(session, unseenFinishedIds.has(session.id), wait, issue),
    )
    .sort(compareLiveAgents);
}

/**
 * Settled sessions leave Activity whatever their last outcome (done, failed, waiting). A session
 * that is working or asking again stays: its new message re-activated it on the Host before the
 * renderer's lifecycle read caught up.
 */
export function withoutSettledAgents(
  agents: LiveAgent[],
  lifecycleOf: (agent: LiveAgent) => Pick<SessionLifecycleView, "state"> | undefined,
): LiveAgent[] {
  const kept = agents.filter(
    (agent) =>
      lifecycleOf(agent)?.state !== "settled" || (!agent.done && !agent.issue && !agent.waiting),
  );
  return kept.length === agents.length ? agents : kept;
}

/** Project activity includes host-owned turns, but excludes finished or waiting chats. */
export function workingProjectPaths(agents: readonly LiveAgent[]): string[] {
  return [
    ...new Set(
      agents
        .filter((agent) => !agent.done && !agent.needsApproval && !agent.waiting && agent.cwd)
        .map((agent) => agent.cwd),
    ),
  ];
}

/** Projects with a chat waiting on delegated tasks or a wake source. */
export function waitingProjectPaths(agents: readonly LiveAgent[]): string[] {
  return [
    ...new Set(
      agents
        .filter(
          (agent) =>
            agent.waiting && !agent.done && !agent.needsApproval && !agent.issue && agent.cwd,
        )
        .map((agent) => agent.cwd),
    ),
  ];
}

function toLiveAgent(
  session: Session,
  unseenFinished: boolean,
  wait: SessionWait | null,
  issue = sessionTurnStatus(session),
): LiveAgent {
  const pending = hasPendingApproval(session.blocks)
    ? session.blocks.find((block) => block.approval && !block.approval.decided)
    : undefined;
  // Same rule as the row's own status: a question whose answer is on its way asks for nothing.
  const pendingQuestion = questionAwaitsAnswer(session.pendingQuestion)
    ? session.pendingQuestion
    : undefined;
  const done = (unseenFinished || !!issue) && !isWorking(session) && !(wait && !issue);
  const activityBlock = pending ?? lastActivityBlock(session.blocks);
  return {
    id: session.id,
    cwd: session.cwd,
    title: sessionDisplayTitle(session.title, session.harness),
    harness: session.harness,
    issue,
    activity: issue
      ? sessionTurnStatusLabels[issue]
      : done
        ? "Done"
        : pendingQuestion
          ? pendingQuestion.title || pendingQuestion.questions[0]?.prompt || "Question"
          : session.pendingOwnerApproval
            ? "Need approval"
            : session.continuingElsewhere
              ? "Working on host"
              : activityLabel(activityBlock, session.cwd),
    startedAt: turnStartedAt(session.blocks),
    durationMs: done ? turnDurationMs(session.blocks) : undefined,
    needsApproval: Boolean(pending) || Boolean(pendingQuestion) || !!session.pendingOwnerApproval,
    inputKind: pendingQuestion
      ? "question"
      : pending || session.pendingOwnerApproval
        ? "approval"
        : undefined,
    done,
    waiting:
      wait && !waitStillWorking(wait) && !done && !issue && !pending && !pendingQuestion
        ? wait
        : undefined,
  };
}

/** Display activity for both local turns and turns owned by a host. */
function isWorking(session: Session): boolean {
  return (
    !session.worktreeRemoved &&
    (!!session.busy || !!session.continuingElsewhere || sessionNeedsInput(session))
  );
}

function compareLiveAgents(a: LiveAgent, b: LiveAgent): number {
  if (!!a.issue !== !!b.issue) return a.issue ? -1 : 1;
  if (a.needsApproval !== b.needsApproval) return a.needsApproval ? -1 : 1;
  if (!!a.waiting !== !!b.waiting && !a.done && !b.done) return a.waiting ? 1 : -1;
  if (a.done !== b.done) return a.done ? 1 : -1;
  return (a.startedAt ?? Number.MAX_SAFE_INTEGER) - (b.startedAt ?? Number.MAX_SAFE_INTEGER);
}

function lastActivityBlock(blocks: Block[]): Block | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.role === "tool" || block.role === "approval") return block;
    if (block.role === "handoff" && block.handoff?.status === "preparing") {
      return block;
    }
  }
  return undefined;
}

function turnStartedAt(blocks: Block[]): number | undefined {
  return blocks[executionUserIndex(blocks)]?.startedAt;
}

function turnDurationMs(blocks: Block[]): number | undefined {
  return blocks[executionUserIndex(blocks)]?.durationMs;
}

function activityLabel(block: Block | undefined, cwd: string): string {
  if (!block) return "Working";
  if (block.role === "handoff" && block.handoff?.status === "preparing") {
    return "Preparing a handoff";
  }
  const preview = block.tool?.preview;
  const path = preview?.path ? displayPath(preview.path, cwd) : preview?.fileName;
  return (
    composeToolTitle({
      kind: block.tool?.kind,
      title: block.text || block.tool?.title,
      path,
      query: preview?.query,
      previewKind: preview?.kind,
      cwd,
    }) || "Working"
  );
}
