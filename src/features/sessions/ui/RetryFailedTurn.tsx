import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { writtenByAgent } from "../model/agentText";
import { joinMessages } from "../model/composerReturn";
import { lastUserTurnStartIndex, userBlockRecall } from "../model/editLastTurn";
import type { InboxComposerCard } from "../../inbox/public/inboxCard";
import { executionUserIndex } from "../model/executionTurn";
import { inboxCardOf } from "../model/sentInboxCard";
import { lastHandoffBlock } from "../model/handoff";
import { isSessionErrorBlock } from "../model/sessionIssue";
import { sessionErrorPresentation } from "../model/sessionErrorPresentation";
import { rowsBesideReports } from "../model/subagentReports";
import { turnHasUnsafeReplayTools } from "../model/turnRetrySafety";
import type { Attachment, ComposerTurnOptions, Session } from "../model/session";

type RetryBlock = "not-sent" | "unsupported" | "attachments-missing" | "has-writes";

/** `agentText` marks the retry of a turn in which the owner did not write all of the text. */
type RetryOptions = ComposerTurnOptions & { agentText?: true };

function evaluateFailedTurn(session: Session):
  | {
      retry: {
        text: string;
        attachments: Attachment[];
        errorId: string;
        intent?: ComposerTurnOptions["intent"];
        agentText?: true;
      };
    }
  | { blocked: RetryBlock; errorId: string }
  | null {
  const handoff = lastHandoffBlock(session.blocks)?.handoff;
  const retryingSwitch = handoff?.status === "failed" || handoff?.status === "cancelled";
  if (
    session.busy ||
    session.usageLimit ||
    session.pendingQuestion ||
    (session.pendingSwitch && !retryingSwitch) ||
    session.historyLoading ||
    session.historyLoadError ||
    session.continuingElsewhere ||
    session.worktreeRemoved ||
    session.inboxAsk ||
    session.editingQueuedMessageId ||
    rowsBesideReports(session.queuedMessages ?? []).length ||
    session.blocks.some((block) => block.draft && block.followUpDelivery)
  )
    return null;
  const last = lastUserTurnStartIndex(session.blocks);
  if (last < 0) return null;
  // A steer continues its prompt's turn: retry the prompt with everything sent during it.
  const start = session.blocks[last].continuationOf
    ? executionUserIndex(session.blocks.slice(0, last + 1))
    : last;
  if (start < 0) return null;
  const user = session.blocks[start];
  const sent = session.blocks
    .slice(start, last + 1)
    .filter(
      (block) =>
        block.role === "user" && !block.draft && !block.internal && !block.questionAnswers?.length,
    );
  const output = session.blocks.slice(start + 1);
  const error = [...output].reverse().find(isSessionErrorBlock);
  if (!error) return null;
  // Admission failed before the new user block existed. Its input belongs to
  // the composer/queue; retrying the last transcript user would replay an older request.
  if (/^Message not sent:/i.test(error.text.trim()))
    return { blocked: "not-sent", errorId: error.id };
  if (
    sessionErrorPresentation(error.text).usageLimit ||
    output.some(
      (block) => block.streaming || block.internal || (block.approval && !block.approval.decided),
    )
  )
    return null;
  // A completed answer after an error means this turn already recovered.
  const errorIndex = output.indexOf(error);
  if (
    output.slice(errorIndex + 1).some((block) => block.role === "assistant" && block.text.trim())
  ) {
    return null;
  }
  // Never replay a turn that already ran writes, commands, subagents or unclassified MCP calls.
  if (turnHasUnsafeReplayTools(output)) {
    return { blocked: "has-writes", errorId: error.id };
  }
  if (
    sent[0] !== user ||
    sent.some(
      (block) =>
        // Only for the session that started the subagent. Marked text has no such check.
        block.author?.kind === "subagent" ||
        block.remoteContent ||
        block.secondOpinion ||
        block.noteCard ||
        block.ciContext ||
        // A steer cannot take the item, so it is sent again only with its own prompt.
        (sent.length > 1 && inboxCardOf(block)),
    )
  )
    return { blocked: "unsupported", errorId: error.id };
  const inboxCard = inboxCardOf(user);
  const recalls = sent.flatMap((block) => userBlockRecall(block) ?? []);
  const { text, attachments } = joinMessages(recalls);
  if (!recalls.length && !inboxCard) return { blocked: "unsupported", errorId: error.id };
  if (attachments.some((attachment) => attachment.missing)) {
    return { blocked: "attachments-missing", errorId: error.id };
  }
  return {
    retry: {
      text,
      attachments,
      errorId: error.id,
      intent: user.intent,
      // Without the mark it would count as the owner's, so commands and references would act.
      ...(sent.some(writtenByAgent) ? { agentText: true as const } : {}),
      ...(inboxCard ? { inboxCard } : {}),
    },
  };
}

/** Retry only the latest submitted user turn with a provider error. */
export function failedTurnRetry(session: Session) {
  const result = evaluateFailedTurn(session);
  return result && "retry" in result ? result.retry : null;
}

type RetrySubmit = (
  text: string,
  attachments: Attachment[],
  options?: RetryOptions,
) => boolean | void;

/** Sends the retry; a rejection or a throw releases the button before it propagates. */
function submitRetry(
  onSubmit: RetrySubmit,
  retry: {
    text: string;
    attachments: Attachment[];
    intent?: ComposerTurnOptions["intent"];
    agentText?: true;
    inboxCard?: InboxComposerCard;
  },
  release: () => boolean,
) {
  try {
    if (
      onSubmit(retry.text, retry.attachments, {
        ...(retry.intent ? { intent: retry.intent } : {}),
        ...(retry.agentText ? { agentText: true as const } : {}),
        ...(retry.inboxCard ? { inboxCard: retry.inboxCard } : {}),
        onSendRejected: release,
      }) === false
    )
      release();
  } catch (error) {
    release();
    throw error;
  }
}

/**
 * What a failure notice shows beside its reason. Without `retry` it says that the owner did not
 * write all of the text: the Host cannot keep the mark. Absent when the turn cannot be resent for
 * another reason, or while the Host has not said what it supports.
 */
export type FailedTurnRecovery = {
  errorId: string;
  pending: boolean;
  retry?: () => void;
};

const recoveries = new Map<string, FailedTurnRecovery>();
const recoveryListeners = new Set<() => void>();

function publishRecovery(errorId: string, next: FailedTurnRecovery | null) {
  const current = recoveries.get(errorId);
  if (current && next && current.pending === next.pending && current.retry === next.retry) return;
  if (next) recoveries.set(errorId, next);
  else if (!recoveries.delete(errorId)) return;
  for (const listener of recoveryListeners) listener();
}

function subscribeRecovery(listener: () => void) {
  recoveryListeners.add(listener);
  return () => {
    recoveryListeners.delete(listener);
  };
}

/** The recovery bound to one error block, so its notice can show Retry beside the reason. */
export function useFailedTurnRecovery(errorId: string | undefined): FailedTurnRecovery | undefined {
  return useSyncExternalStore(
    subscribeRecovery,
    () => (errorId ? recoveries.get(errorId) : undefined),
    () => undefined,
  );
}

/**
 * Owns the retry safeguards (latest turn, attachments, held queue, one send in flight) and hands
 * the result to that turn's failure notice. It renders nothing itself: the notice shows the reason
 * and Retry in one place.
 */
export function RetryFailedTurn({
  session,
  blocked,
  agentTextSupported,
  onSubmit,
}: {
  session: Session;
  blocked?: boolean;
  /** Whether the Host keeps the mark of text the owner did not write; undefined until it says so. */
  agentTextSupported?: boolean;
  onSubmit: RetrySubmit;
}) {
  const [submitted, setSubmitted] = useState<string | null>(null);
  const submitting = useRef<string | null>(null);
  const evaluated = evaluateFailedTurn(session);
  const result = blocked || !evaluated || !("retry" in evaluated) ? null : evaluated;
  const needsMark = !!result?.retry.agentText;
  const canRetry = !needsMark || agentTextSupported === true;
  const errorId = needsMark && agentTextSupported === undefined ? undefined : result?.retry.errorId;
  const key = errorId ? `${session.id}:${errorId}` : undefined;
  const pending = !!key && submitted === key;
  const retry = useStableCallback(() => {
    if (!result || !key || !canRetry) return;
    if (submitting.current === key) return;
    const release = () => {
      if (submitting.current === key) submitting.current = null;
      setSubmitted((current) => (current === key ? null : current));
      return false;
    };
    submitting.current = key;
    setSubmitted(key);
    submitRetry(onSubmit, result.retry, release);
  });
  // Publishes the recovery to the notice of the error it belongs to: the notice and this
  // owner sit in different parts of the transcript tree, so a keyed store links them.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- registers the current retry action in the recovery store while mounted
  useEffect(() => {
    if (!errorId) return;
    publishRecovery(errorId, { errorId, pending, ...(canRetry ? { retry } : {}) });
    return () => publishRecovery(errorId, null);
  }, [errorId, canRetry, pending, retry]);
  return null;
}
