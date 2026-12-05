import type { Block, Session } from "./session";
import { isProviderFailureText } from "./plan";
import { sessionErrorPresentation } from "./sessionErrorPresentation";
import { isOwnerStopNotice } from "./turnInterruption";

export const REMOVED_WORKTREE_ERROR = "Worktree unavailable";

export function isMissingPathError(text: string): boolean {
  return /\(os error [23]\)\s*$|\bENOENT\b|\bno such file or directory\b/i.test(text);
}

/** The recovery card takes the place of the latest checkout failure while a target is required. */
export function worktreeRecoveryErrorId(blocks: readonly Block[]): string | undefined {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block.role === "user" && !block.draft && !block.internal) break;
    if (isSessionErrorBlock(block)) {
      if (block.text === REMOVED_WORKTREE_ERROR || isMissingPathError(block.text)) return block.id;
      break;
    }
  }
  return undefined;
}

export function normalizeWorktreeRecoveryError(blocks: Block[]): Block[] {
  const errorId = worktreeRecoveryErrorId(blocks);
  if (!errorId || blocks.find((block) => block.id === errorId)?.text === REMOVED_WORKTREE_ERROR)
    return blocks;
  return blocks.map((block) =>
    block.id === errorId ? { ...block, text: REMOVED_WORKTREE_ERROR } : block,
  );
}

/** Normalize only plain retry counters; preserve provider-specific error details. */
export function sessionRetryNotice(message: string | undefined): {
  reconnecting: boolean;
  detail: string | undefined;
} {
  const reconnect = message?.trim().match(/^Reconnecting(?:\.{3}|…)?\s*(\d+\/\d+)?\s*$/i);
  if (reconnect) return { reconnecting: true, detail: reconnect[1] };
  const retry = message?.trim().match(/^Retrying\s*\((\d+\/\d+)\)(?:\.{3}|…)?$/i);
  return { reconnecting: false, detail: retry?.[1] ?? message };
}

/** Older hosts saved writer rejection as untagged system text. Keep those
 * persisted failures visible and retryable without rewriting user history. */
export function isSessionErrorBlock(block: Block): boolean {
  return (
    block.role === "system" &&
    !isOwnerStopNotice(block) &&
    (block.notice === "error" ||
      (!block.notice &&
        !block.interjection &&
        !block.shell &&
        /^thread \S+ already has an active writer\s*$/i.test(block.text.trim())))
  );
}

// The block-derived part of `sessionIssue` rides on the immutable block array's
// identity, so tool events that leave the blocks alone do not rescan the turn.
// The text checks are cached with it: a long final reply is classified once, not per render.
type TurnScan = {
  error?: string;
  reply?: string;
  stopped: boolean;
  errorUsageLimit?: boolean;
  replyUsageLimit?: boolean;
  replyProviderFailure?: boolean;
};
const latestTurnScans = new WeakMap<Block[], TurnScan>();

function scanLatestTurn(blocks: Block[]): TurnScan {
  const cached = latestTurnScans.get(blocks);
  if (cached) return cached;
  const scan: TurnScan = { stopped: false };
  let seenLaterUser = false;
  let stopBeforeLaterUser = false;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.role === "user" && !block.draft && !block.continuationOf) {
      if (!stopBeforeLaterUser) scan.stopped ||= block.turnOutcome === "stopped";
      break;
    }
    if (block.role === "user" && !block.draft) {
      seenLaterUser = true;
      continue;
    }
    if (isOwnerStopNotice(block)) {
      if (seenLaterUser) stopBeforeLaterUser = true;
      else scan.stopped = true;
    }
    if (scan.error === undefined && isSessionErrorBlock(block)) scan.error = block.text;
    if (scan.reply === undefined && block.role === "assistant" && block.text.trim())
      scan.reply = block.text;
  }
  latestTurnScans.set(blocks, scan);
  return scan;
}

export type SessionTurnStatus = "retrying" | "failed" | "stopped" | "usage-limited";
export const sessionTurnStatusLabels = {
  retrying: "Retrying",
  failed: "Failed",
  stopped: "Stopped",
  "usage-limited": "Usage limit reached",
} as const satisfies Record<SessionTurnStatus, string>;

/** Only the latest submitted turn can require attention. */
export function sessionTurnStatus(session: Session): SessionTurnStatus | undefined {
  const running = session.busy || session.continuingElsewhere;
  if (running && session.retryMessage) return "retrying";
  const scan = scanLatestTurn(session.blocks);
  if (!running && scan.stopped) return "stopped";
  if (session.usageLimit) return "usage-limited";
  if (scan.error !== undefined) {
    scan.errorUsageLimit ??= Boolean(sessionErrorPresentation(scan.error).usageLimit);
    return scan.errorUsageLimit ? "usage-limited" : "failed";
  }
  if (running) return undefined;
  scan.replyUsageLimit ??= Boolean(sessionErrorPresentation(scan.reply ?? "").usageLimit);
  if (scan.replyUsageLimit) return "usage-limited";
  scan.replyProviderFailure ??= isProviderFailureText(scan.reply ?? "");
  return scan.replyProviderFailure ? "failed" : undefined;
}

export function sessionIssue(session: Session): "retrying" | "failed" | undefined {
  const status = sessionTurnStatus(session);
  return status === "retrying" || status === "failed" ? status : undefined;
}

/**
 * Only inherit a stored summary issue while the transcript has not yet loaded the
 * latest turn's root prompt (or is still loading). An active turn or a loaded tail
 * that already includes the latest root prompt is authoritative and must not resurrect
 * a stale `stopped` / `failed` badge from an earlier turn.
 */
export function shouldInheritStoredIssue(session: Session): boolean {
  if (session.busy || session.continuingElsewhere) return false;
  if (session.historyLoading) return true;
  if (!session.historyPartial) return false;
  return !session.blocks.some(
    (block) => block.role === "user" && !block.draft && !block.continuationOf,
  );
}

/** Lists can be older than either the desktop or its execution Host. */
export function listedSessionTurnStatus(session: {
  status: string;
  issue?: "retrying" | "failed";
  issueMessage?: string;
  widgetContext?: { failureCategory?: string };
}): SessionTurnStatus | undefined {
  if (session.issue === "retrying") return "retrying";
  if (session.widgetContext?.failureCategory === "rate_limited") return "usage-limited";
  if (session.status === "idle" && session.widgetContext?.failureCategory === "stopped")
    return "stopped";
  if (!session.issueMessage) return session.issue;
  if (isOwnerStopNotice({ role: "system", text: session.issueMessage }))
    return session.status === "idle" ? "stopped" : undefined;
  return sessionErrorPresentation(session.issueMessage).usageLimit
    ? "usage-limited"
    : session.issue;
}
