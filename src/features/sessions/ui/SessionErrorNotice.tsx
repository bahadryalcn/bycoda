import { createContext, useContext, type ComponentProps } from "react";
import { useT } from "../../../shared/i18n";
import { ErrorDetails, errorHeadline, fitsOneLine } from "../../../shared/ui/ErrorDetails";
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

/**
 * The one transcript failure notice: the reason once, with Retry beside it when the turn can be
 * resent. Protocol diagnostics stay behind Details; a usage limit says everything in its title
 * and reset line, so it has no Details.
 */
export function SessionErrorNotice({ text, errorId }: { text: string; errorId?: string }) {
  const t = useT();
  const recovery = useFailedTurnRecovery(errorId);
  const usageLimitRecovery = useContext(UsageLimitRecoveryContext);
  if (text === REMOVED_WORKTREE_ERROR) text = t("Worktree unavailable");
  const message = sessionErrorPresentation(text);
  const missingPath = isMissingPathError(text);
  const detail = message.detail ?? (missingPath || !fitsOneLine(text) ? text : undefined);
  const summary = errorHeadline(
    !missingPath && message.summary ? message.summary : t("The last turn failed"),
  );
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
  return (
    <TranscriptNotice
      kind="error"
      title={summary}
      detail={
        recovery && !recovery.retry
          ? t("You did not write all of this turn’s text, so it can’t be retried as yours.")
          : undefined
      }
      extra={details}
      actions={
        recovery?.retry ? (
          <NoticeActionButton
            action={{ label: t("Retry"), onClick: recovery.retry, pending: recovery.pending }}
          />
        ) : undefined
      }
      data-retry-failed-turn={recovery?.retry ? "" : undefined}
    />
  );
}
