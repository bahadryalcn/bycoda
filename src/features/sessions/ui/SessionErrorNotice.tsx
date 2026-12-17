import { createContext, useContext, type ComponentProps } from "react";
import { useT } from "../../../shared/i18n";
import { errorHeadline } from "../../../shared/ui/ErrorDetails";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { Text } from "../../../shared/ui/Text";
import type { Block, HarnessId } from "../model/session";
import { sessionErrorPresentation } from "../model/sessionErrorPresentation";
import {
  isMissingPathError,
  isSessionErrorBlock,
  REMOVED_WORKTREE_ERROR,
} from "../model/sessionIssue";
import { useFailedTurnRecovery } from "./RetryFailedTurn";
import { TranscriptNotice } from "./TranscriptNotice";
import { UsageLimitNotice } from "./UsageLimitNotice";
import {
  buildErrorAssistDraft,
  DecisionAssistTrigger,
  useDecisionAssistAvailable,
} from "../../decision-assist/public/decisionAssist";

export type ErrorAssistContextValue = {
  sessionId?: string;
  cwd?: string;
  harness?: HarnessId;
  model?: string;
  onOpenModelPicker?: () => void;
  onCompactContext?: () => void;
  onNewSession?: () => void;
};

export const ErrorAssistContext = createContext<ErrorAssistContextValue | undefined>(undefined);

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
 * resent. Readable plain text that fits shows as written (a long one-line reason is a sentence,
 * not a Details drawer); stack traces, protocol output and very long text show a clean headline
 * with Details; a usage limit says everything in its title and reset line, so it has no Details.
 */
export function SessionErrorNotice({ text, errorId }: { text: string; errorId?: string }) {
  const t = useT();
  const recovery = useFailedTurnRecovery(errorId);
  const usageLimitRecovery = useContext(UsageLimitRecoveryContext);
  const errorAssist = useContext(ErrorAssistContext);
  const assistAvailable = useDecisionAssistAvailable({ cwd: errorAssist?.cwd });
  const showErrorAssist = Boolean(errorAssist) && assistAvailable;
  if (text === REMOVED_WORKTREE_ERROR) text = t("Worktree unavailable");
  const message = sessionErrorPresentation(text);
  const missingPath = isMissingPathError(text);
  // A provider payload or a missing path has no readable text of its own: it gets a clean sentence and Details.
  const reason =
    missingPath || message.detail
      ? errorHeadline(!missingPath && message.summary ? message.summary : t("The last turn failed"))
      : undefined;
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
  const recoveryNote =
    recovery && !recovery.retry
      ? t("You did not write all of this turn’s text, so it can’t be retried as yours.")
      : undefined;
  return (
    <ErrorNotice
      variant="card"
      tone={message.advisorCredits ? "warning" : "danger"}
      title={message.advisorCredits ? `${message.advisorCredits} · ${t("Advisor")}` : undefined}
      message={
        message.advisorCredits
          ? t(
              "Fable requires usage credits on this account. Turn off the advisor, choose another model or review /model fable in Claude Code.",
            )
          : reason
      }
      detail={text}
      retry={
        recovery?.retry
          ? { onRetry: recovery.retry, label: t("Retry"), pending: recovery.pending }
          : undefined
      }
      extra={
        recoveryNote || showErrorAssist ? (
          <div className="flex flex-wrap items-center gap-2">
            {recoveryNote ? (
              <Text as="div" size="caption" tone="secondary">
                {recoveryNote}
              </Text>
            ) : null}
            {showErrorAssist && errorAssist ? (
              <SessionErrorAssistButton
                assist={errorAssist}
                errorId={errorId}
                errorText={text}
                onRetry={recovery?.retry}
              />
            ) : null}
          </div>
        ) : undefined
      }
      data-retry-failed-turn={recovery?.retry ? "" : undefined}
    />
  );
}

function SessionErrorAssistButton({
  assist,
  errorId,
  errorText,
  onRetry,
}: {
  assist: ErrorAssistContextValue;
  errorId?: string;
  errorText: string;
  onRetry?: () => void;
}) {
  const t = useT();
  return (
    <DecisionAssistTrigger
      kind="error"
      size="xs"
      variant="ghost"
      label={t("Classify error")}
      cwd={assist.cwd}
      scopeKey={`${assist.sessionId ?? ""}:${errorId ?? ""}:${errorText}`}
      buildDraft={() =>
        buildErrorAssistDraft({
          errorText,
          harness: assist.harness,
          model: assist.model,
          canRetry: Boolean(onRetry),
          labels: {
            transientRetry: t("Retry failed turn"),
            authOrQuota: t("Switch model or account"),
            contextOverflow: t("Compact or start new session"),
            toolOrWorkspace: t("Inspect workspace and retry"),
            promptOrModel: t("Switch model or edit prompt"),
          },
        })
      }
      canApply={(choiceId) => {
        if (choiceId === "transient_retry" || choiceId === "tool_or_workspace") {
          return Boolean(onRetry);
        }
        if (choiceId === "auth_or_quota" || choiceId === "prompt_or_model") {
          return Boolean(assist.onOpenModelPicker);
        }
        if (choiceId === "context_overflow") {
          return Boolean(assist.onCompactContext || assist.onNewSession);
        }
        return false;
      }}
      onApply={(choiceId) => {
        if (choiceId === "transient_retry" || choiceId === "tool_or_workspace") {
          onRetry?.();
        } else if (choiceId === "auth_or_quota" || choiceId === "prompt_or_model") {
          assist.onOpenModelPicker?.();
        } else if (choiceId === "context_overflow") {
          if (assist.onCompactContext) assist.onCompactContext();
          else assist.onNewSession?.();
        }
      }}
    />
  );
}
