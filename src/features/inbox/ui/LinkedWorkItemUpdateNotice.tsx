import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { ClampText } from "../../../shared/ui/ClampText";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { t, useLocale } from "../../../shared/i18n";
import { openUrlSafely } from "../../../shared/lib/openUrlSafely";
import { useEffect, useState } from "react";
import {
  linkedWorkItemActivity,
  linkedWorkItemTerminalState,
  type LinkedWorkItemActivity,
  type LinkedWorkItemActivityEntry,
  type LinkedWorkItemUpdateCard,
} from "../model/linkedWorkItemActivity";
import { InboxRelativeTime } from "./InboxRelativeTime";
import { announceLinkedActivity } from "../../settings/model/sounds";
import { Toast } from "../../../shared/ui/ToastRegion";
import {
  Archive,
  Check,
  CircleDot,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  MessageSquare,
  Trash2,
} from "../../../shared/ui/icons";

type Props = {
  sessionId: string;
  card?: LinkedWorkItemUpdateCard;
  onAcknowledge: () => void;
  onDismiss: () => void;
  onOpenDiscussion: () => void;
  /** Returns whether the activity is attached; otherwise the update stays unread. */
  onAddToChat: (activity: LinkedWorkItemActivity) => boolean;
  onArchiveSession?: () => Promise<boolean>;
  onDeleteSession?: () => Promise<boolean>;
};

function entryKindLabel(entry: LinkedWorkItemActivityEntry): string {
  switch (entry.kind) {
    case "commit":
      return t("Commit {p0}", { p0: entry.id.slice(0, 7) });
    case "review":
      return t("Review");
    case "review_comment":
      return t("Review comment");
    default:
      return t("Comment");
  }
}

function ActivityIcon({ entry }: { entry: LinkedWorkItemActivityEntry }) {
  useLocale();
  if (entry.kind === "commit") {
    return <GitBranch className="icon-sm shrink-0" strokeWidth={1.5} />;
  }
  if (entry.kind === "review") {
    return <Check className="icon-sm shrink-0" strokeWidth={1.5} />;
  }
  return <MessageSquare className="icon-sm shrink-0" strokeWidth={1.5} />;
}

export function LinkedWorkItemUpdateNotice({
  sessionId,
  card,
  onAcknowledge,
  onDismiss,
  onOpenDiscussion,
  onAddToChat,
  onArchiveSession,
  onDeleteSession,
}: Props) {
  useLocale();
  const [cleanupAction, setCleanupAction] = useState<"archive" | "delete" | undefined>();
  useEffect(() => {
    announceLinkedActivity(sessionId, card);
  }, [sessionId, card]);
  if (!card || card.status === "loading") return null;

  const KindIcon = card.kind === "pr" ? GitPullRequest : CircleDot;
  const kindLabel = card.kind === "pr" ? t("Pull request") : t("Issue");
  const latest = card.entries[0];
  const discussion =
    latest?.kind === "comment" || latest?.kind === "review" || latest?.kind === "review_comment";
  const openLabel =
    latest?.kind === "commit"
      ? t("Open commit")
      : card.kind === "pr"
        ? t("Open PR")
        : t("Open issue");
  const agentLabel = discussion
    ? t("Address with agent")
    : latest?.kind === "commit"
      ? t("Review with agent")
      : t("Continue with agent");
  const terminalState = linkedWorkItemTerminalState(card);
  const terminalLabel =
    terminalState === "pr_merged"
      ? t("Pull request merged")
      : terminalState === "pr_closed"
        ? t("Pull request closed")
        : terminalState === "issue_closed"
          ? t("Issue closed")
          : "";
  const TerminalIcon =
    terminalState === "pr_merged"
      ? GitMerge
      : terminalState === "pr_closed"
        ? GitPullRequestClosed
        : Check;

  const openActivity = () => {
    onAcknowledge();
    if (discussion) {
      onOpenDiscussion();
      return;
    }
    openUrlSafely(latest?.url || card.url);
  };
  const dismiss = () => {
    onAcknowledge();
    onDismiss();
  };
  const runCleanup = async (
    action: "archive" | "delete",
    handler: (() => Promise<boolean>) | undefined,
  ) => {
    if (!handler || cleanupAction) return;
    setCleanupAction(action);
    try {
      if (await handler()) onAcknowledge();
    } finally {
      setCleanupAction(undefined);
    }
  };

  return (
    <Toast
      tone="info"
      width="lg"
      durationMs={null}
      aria-label={t("New activity on {p0} {p1}", { p0: kindLabel, p1: card.number })}
      title={`${kindLabel} #${card.number} · ${card.repo}`}
      onDismiss={dismiss}
      icon={<KindIcon className="icon-md shrink-0" strokeWidth={1.5} aria-hidden />}
      message={
        <Button
          variant="link"
          layout="text"
          type="button"
          className="text-start"
          onClick={() => {
            onAcknowledge();
            openUrlSafely(card.url);
          }}
        >
          {card.title}
        </Button>
      }
      rows={
        <div {...surfaceAttributes({ dividers: "pane" }, "linked-activity-notice min-w-0")}>
          {card.entries.length === 0 ? (
            <Text as="p" size="caption" tone="secondary" className="px-3 py-2">
              {card.status === "error"
                ? t("Updated on GitHub · details unavailable")
                : t("Metadata or status changed")}
            </Text>
          ) : null}

          {card.entries.length > 0 ? (
            <div className="flex max-h-52 flex-col gap-1 overflow-y-auto px-1 py-1">
              {card.entries.slice(0, 3).map((entry) => (
                <Button
                  variant="item"
                  key={`${entry.kind}:${entry.id}`}
                  type="button"
                  disabled={!entry.url}
                  disabledReason={t("This item has no link.")}
                  onClick={() => {
                    if (entry.url) {
                      onAcknowledge();
                      openUrlSafely(entry.url);
                    }
                  }}
                  padding={{ inline: "sm", block: "xs" }}
                  className="w-full shrink-0 text-start"
                >
                  <span className="flex min-w-0 flex-1 items-start gap-2">
                    {/* One caption line tall: the icon sits on the row's first line. */}
                    <Text
                      size="inherit"
                      tone="secondary"
                      className="flex h-(--ui-leading-caption) shrink-0 items-center"
                    >
                      <ActivityIcon entry={entry} />
                    </Text>
                    <span className="min-w-0 flex-1">
                      <Text
                        size="caption"
                        tone="inherit"
                        className="flex min-w-0 items-center gap-1.5"
                      >
                        <Text size="inherit" tone="secondary" weight="medium">
                          {entryKindLabel(entry)}
                        </Text>
                        {entry.author ? (
                          <Text size="inherit" tone="secondary" truncate className="min-w-0">
                            @{entry.author}
                          </Text>
                        ) : null}
                        <Text size="inherit" tone="secondary" className="ms-auto shrink-0">
                          <InboxRelativeTime at={entry.createdAt} />
                        </Text>
                      </Text>
                      <ClampText
                        as="span"
                        lines={2}
                        expandable={false}
                        size="caption"
                        tone="secondary"
                        className="mt-0.5"
                      >
                        {entry.text || t("No message")}
                      </ClampText>
                    </span>
                  </span>
                </Button>
              ))}
            </div>
          ) : null}

          {terminalState ? (
            <div className="px-1 py-2">
              <Text as="div" size="caption" tone="inherit" className="flex items-center gap-2 px-2">
                <Badge
                  tone={terminalState === "pr_merged" ? "accent" : "success"}
                  size="xs"
                  appearance="subtle"
                  icon={<TerminalIcon strokeWidth={1.5} />}
                >
                  {terminalLabel}
                </Badge>
              </Text>
              <div className="mt-2 flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  type="button"
                  disabled={Boolean(cleanupAction) || !onArchiveSession}
                  disabledReason={
                    cleanupAction
                      ? t("Finishing the current cleanup…")
                      : t("This session cannot be archived here.")
                  }
                  loading={cleanupAction === "archive"}
                  startIcon={<Archive className="icon-sm shrink-0" strokeWidth={1.5} />}
                  onClick={() => void runCleanup("archive", onArchiveSession)}
                  padding={{ inline: "sm" }}
                  className="min-w-0"
                >
                  <Text
                    size="inherit"
                    tone="inherit"
                    truncate
                    className="min-w-0 whitespace-nowrap"
                  >
                    {t("Archive session")}
                  </Text>
                </Button>
                <Button
                  variant="ghost"
                  tone="danger"
                  type="button"
                  disabled={Boolean(cleanupAction) || !onDeleteSession}
                  disabledReason={
                    cleanupAction
                      ? t("Finishing the current cleanup…")
                      : t("This session cannot be deleted here.")
                  }
                  loading={cleanupAction === "delete"}
                  startIcon={<Trash2 className="icon-sm shrink-0" strokeWidth={1.5} />}
                  onClick={() => void runCleanup("delete", onDeleteSession)}
                  padding={{ inline: "sm" }}
                  className="ms-auto min-w-0"
                >
                  <Text
                    size="inherit"
                    tone="inherit"
                    truncate
                    className="min-w-0 whitespace-nowrap"
                  >
                    {t("Delete…")}
                  </Text>
                </Button>
              </div>
            </div>
          ) : null}

          <Text
            as="div"
            size="caption"
            tone="inherit"
            className="flex min-w-0 items-center justify-between gap-1.5 px-1 py-1"
          >
            <Button
              variant="ghost"
              type="button"
              tooltip={agentLabel}
              tooltipWhen="overflow"
              truncate
              padding={{ inline: "sm" }}
              className="min-w-0"
              onClick={() => {
                if (onAddToChat(linkedWorkItemActivity(card))) onAcknowledge();
              }}
            >
              {agentLabel}
            </Button>
            <Button
              variant="ghost"
              type="button"
              tooltip={openLabel}
              tooltipWhen="overflow"
              truncate
              padding={{ inline: "sm" }}
              className="min-w-0"
              onClick={openActivity}
            >
              {openLabel}
            </Button>
          </Text>
        </div>
      }
    />
  );
}
