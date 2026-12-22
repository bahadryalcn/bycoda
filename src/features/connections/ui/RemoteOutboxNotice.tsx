import { Alert } from "../../../shared/ui/Alert";
import { ConfirmMorph } from "../../../shared/ui/ConfirmMorph";
import { ClampText } from "../../../shared/ui/ClampText";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { useDelayedVisible } from "../../../shared/hooks/useDelayedVisible";
import { t, useLocale } from "../../../shared/i18n";
import { formatChatDate } from "../../../shared/i18n/format";
import { LoadingText } from "../../../shared/ui/LoadingText";
import {
  archiveDurableRemoteOutboxIssue,
  useDurableRemoteOutboxIssues,
  type OutboxChat,
} from "../model/remoteOutbox";

export function RemoteOutboxNotice({
  project,
  environment,
  chat,
  onArchived,
}: {
  project?: string;
  environment?: string;
  /** Show only the requests that hold this chat. */
  chat?: OutboxChat;
  onArchived?: () => void;
}) {
  useLocale();
  const issues = useDurableRemoteOutboxIssues(project, environment, chat);
  const checking = issues[0]?.loading === true;
  const checkingShown = useDelayedVisible(checking);
  if (!issues.length) return null;
  const issue = issues[0];
  // Checking is not a warning: say nothing unless it takes long, then say it quietly.
  if (checking)
    return checkingShown ? (
      <LoadingText delay={false}>{t("Checking saved requests…")}</LoadingText>
    ) : null;
  if (issue.unavailable) {
    return (
      <Alert tone="warning">
        {issue.oversized
          ? t(
              "A saved request is too large to read safely. Its original bytes are preserved and sending is held.",
            )
          : t("Saved requests cannot be read. Sending is held until storage is available.")}
      </Alert>
    );
  }
  return (
    <Alert
      tone="warning"
      title={t("An unfinished request needs recovery")}
      extra={
        <>
          {issue.text ? (
            <CopyButton
              label={t("Copy message")}
              text={issue.text}
              resetKeys={[issue.key]}
              iconOnly
            />
          ) : null}
          <ConfirmMorph
            key={issue.key}
            label={t("Archive reviewed request")}
            confirmLabel={t("Archive")}
            pendingLabel={t("Archiving…")}
            doneLabel={t("Archived")}
            errorLabel={t("Could not archive the request.")}
            onConfirm={async () => {
              await archiveDurableRemoteOutboxIssue(issue.key);
              onArchived?.();
            }}
          />
        </>
      }
    >
      {issue.text || issue.savedAt ? (
        <ClampText key={issue.key} lines={3} className="mb-1 whitespace-pre-wrap break-words">
          {[issue.savedAt && formatChatDate(issue.savedAt), issue.text].filter(Boolean).join(" · ")}
        </ClampText>
      ) : null}
      {issues.length === 1
        ? t(
            "1 saved request could not be safely reconciled. Check the conversations on the host before sending again; a request may already have run.",
          )
        : t(
            "{p0} saved requests could not be safely reconciled. Check the conversations on the host before sending again; a request may already have run.",
            { p0: issues.length },
          )}
    </Alert>
  );
}
