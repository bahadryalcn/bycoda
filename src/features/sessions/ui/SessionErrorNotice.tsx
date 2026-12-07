import { createContext, useContext, type ComponentProps } from "react";
import { useT } from "../../../shared/i18n";
import {
  ERROR_HEADLINE_CHARS,
  ErrorDetails,
  errorHeadline,
  fitsOneLine,
} from "../../../shared/ui/ErrorDetails";
import type { Block } from "../model/session";
import { sessionErrorPresentation } from "../model/sessionErrorPresentation";
import {
  isMissingPathError,
  isSessionErrorBlock,
  REMOVED_WORKTREE_ERROR,
} from "../model/sessionIssue";
import { useFailedTurnRecovery } from "./RetryFailedTurn";
import { NoticeActionButton, TranscriptNotice } from "./TranscriptNotice";
import { UsageLimitNotice } from "./UsageLimitNotice";

export type UsageLimitRecovery = {
  errorId: string;
  notice: ComponentProps<typeof UsageLimitNotice>;
};
export const UsageLimitRecoveryContext = createContext<UsageLimitRecovery | undefined>(undefined);

/** An active limit belongs to the last failed turn, never an older quota error. */
export function usageLimitFailureId(blocks: readonly Block[]): string | undefined {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block.role === "user" && !block.draft && !block.internal) return undefined;
    if (isSessionErrorBlock(block)) {
      return sessionErrorPresentation(block.text).usageLimit ? block.id : undefined;
    }
  }
  return undefined;
}

/** A saved credit refusal can predate the structured usage-limit event. */
export function modelCreditFailureId(blocks: readonly Block[]): string | undefined {
  const id = usageLimitFailureId(blocks);
  const block = id && blocks.find((entry) => entry.id === id);
  return block && sessionErrorPresentation(block.text).modelCredits ? block.id : undefined;
}

const INLINE_PLAIN_MAX_CHARS = 360;
const INLINE_PLAIN_MAX_LINES = 4;
const STACK_FRAME_LINE = /^\s*at\s+/;

/** Short plain multi-line errors (e.g. an exit header plus one readable sentence) read directly under the title. */
function inlinePlainError(text: string): { headline: string; body: string } | undefined {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > INLINE_PLAIN_MAX_CHARS || fitsOneLine(trimmed)) return undefined;
  const lines = trimmed
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2 || lines.length > INLINE_PLAIN_MAX_LINES) return undefined;
  if (lines[0].length > ERROR_HEADLINE_CHARS) return undefined;
  if (lines.some((line) => STACK_FRAME_LINE.test(line))) return undefined;
  return {
    headline: lines[0].replace(/:\s*$/, ""),
    body: lines.slice(1).join(" "),
  };
}

/**
 * The one transcript failure notice: the reason once, with Retry beside it when the turn can be
 * resent. Short plain multi-line messages show their continuation directly under the title;
 * longer or protocol diagnostics expand inline under Details; a usage limit says everything in
 * its title and reset line, so it has no Details.
 */
export function SessionErrorNotice({ text, errorId }: { text: string; errorId?: string }) {
  const t = useT();
  const recovery = useFailedTurnRecovery(errorId);
  const usageLimitRecovery = useContext(UsageLimitRecoveryContext);
  if (text === REMOVED_WORKTREE_ERROR) text = t("Worktree unavailable");
  const message = sessionErrorPresentation(text);
  const missingPath = isMissingPathError(text);
  const inlinePlain = !missingPath && !message.detail ? inlinePlainError(text) : undefined;
  const detail =
    message.detail ?? (!inlinePlain && (missingPath || !fitsOneLine(text)) ? text : undefined);
  const summary = inlinePlain
    ? inlinePlain.headline
    : errorHeadline(!missingPath && message.summary ? message.summary : t("The last turn failed"));
  if (message.usageLimit) {
    const title = message.modelCredits
      ? t("Usage credits required")
      : message.weekly
        ? t("Weekly limit reached")
        : t("Usage limit reached");
    if (usageLimitRecovery && usageLimitRecovery.errorId === errorId) {
      return (
        <UsageLimitNotice
          {...usageLimitRecovery.notice}
          limit={
            message.modelCredits
              ? { ...usageLimitRecovery.notice.limit, reason: "model-credits" }
              : usageLimitRecovery.notice.limit
          }
          title={title}
          providerSummary={message.summary ? errorHeadline(message.summary) : undefined}
        />
      );
    }
    return (
      <TranscriptNotice
        kind="warning"
        title={title}
        detail={message.summary ? errorHeadline(message.summary) : undefined}
      />
    );
  }
  const details = detail ? <ErrorDetails title={summary} detail={detail} /> : undefined;
  const recoveryNote =
    recovery && !recovery.retry
      ? t("You did not write all of this turn’s text, so it can’t be retried as yours.")
      : undefined;
  const noticeDetail =
    inlinePlain && recoveryNote ? (
      <>
        <div>{inlinePlain.body}</div>
        <div>{recoveryNote}</div>
      </>
    ) : (
      (inlinePlain?.body ?? recoveryNote)
    );
  return (
    <TranscriptNotice
      kind="error"
      title={summary}
      detail={noticeDetail}
      actions={
        details || recovery?.retry ? (
          <>
            {details}
            {recovery?.retry ? (
              <NoticeActionButton
                action={{ label: t("Retry"), onClick: recovery.retry, pending: recovery.pending }}
              />
            ) : null}
          </>
        ) : undefined
      }
      data-retry-failed-turn={recovery?.retry ? "" : undefined}
    />
  );
}
