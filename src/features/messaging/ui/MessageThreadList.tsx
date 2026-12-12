import { Text } from "../../../shared/ui/Text";
import { ClampText } from "../../../shared/ui/ClampText";
import { memo } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { formatRelativeTime } from "../../../shared/i18n/format";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { useMinuteNow } from "../../../shared/hooks/useMinuteNow";
import { ActionHost } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { ContinuousList } from "../../../shared/ui/ContinuousList";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { Timestamp } from "../../../shared/ui/Timestamp";
import {
  messagingProviderLabel,
  threadKey,
  threadPreview,
  threadUnread,
} from "../model/messageThreads";
import type { MessageThread } from "../model/messagingTypes";
import { MessagingProviderMark } from "./MessagingProviderMark";

const PREVIEW_GRAPHEMES = 160;
const MAIL_PREVIEW_GRAPHEMES = 96;
const PARTICIPANTS_GRAPHEMES = 80;

const MessageThreadRow = memo(function MessageThreadRow({
  thread,
  active,
  accountLabel,
  now,
  onSelect,
}: {
  thread: MessageThread;
  active: boolean;
  accountLabel: string | null;
  now: number;
  onSelect: (thread: MessageThread) => void;
}) {
  const locale = useLocale();
  const unread = threadUnread(thread);
  const mail = thread.provider === "email";
  const time =
    thread.updatedAt > 0 && now > 0
      ? formatRelativeTime(thread.updatedAt, { locale, style: "short", now })
      : "";
  const title = thread.title || t("(No subject)");
  const normalizedPreview = threadPreview(thread);
  const preview =
    mail && normalizedPreview === title.trim()
      ? ""
      : truncateGraphemes(normalizedPreview, mail ? MAIL_PREVIEW_GRAPHEMES : PREVIEW_GRAPHEMES);
  const participants = truncateGraphemes(thread.participants.join(", "), PARTICIPANTS_GRAPHEMES);
  const source = mail ? accountLabel : [participants, accountLabel].filter(Boolean).join(" · ");
  const heading = mail ? participants || t("Unknown") : title;
  const provider = messagingProviderLabel(thread.provider);
  return (
    <ActionHost selected={active} className="w-full min-w-0">
      <Button
        variant="item"
        layout="stacked"
        className="w-full min-w-0"
        type="button"
        tooltip={mail ? undefined : thread.title}
        tooltipWhen="overflow"
        aria-current={active ? "true" : undefined}
        selected={active}
        aria-label={[
          provider,
          mail ? heading : "",
          title,
          source,
          preview,
          time,
          unread ? t("Unread") : "",
        ]
          .filter(Boolean)
          .join(", ")}
        onClick={() => onSelect(thread)}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {mail ? (
            <span className="flex w-2 shrink-0 justify-center">
              {unread ? <StatusDot tone="accent" label={t("Unread")} /> : null}
            </span>
          ) : (
            <MessagingProviderMark
              provider={thread.provider}
              tone="secondary"
              className="block icon-sm shrink-0"
            />
          )}
          <Text
            dir="auto"
            size="secondary"
            tone="neutral"
            leading="snug"
            weight={unread || mail ? "medium" : "regular"}
            truncate
            className="min-w-0 flex-1"
          >
            {heading}
          </Text>
          {time ? (
            <Timestamp
              value={thread.updatedAt}
              format="relative"
              relativeStyle="short"
              size="caption"
              tone="secondary"
              tooltip={false}
              className="shrink-0"
            />
          ) : null}
          {!mail && unread ? <StatusDot tone="accent" label={t("Unread")} /> : null}
        </span>
        {mail ? (
          <Text
            dir="auto"
            size="secondary"
            tone={unread ? "neutral" : "secondary"}
            weight={unread ? "medium" : "regular"}
            truncate
            className="min-w-0 ps-3.5"
          >
            {title}
          </Text>
        ) : null}
        {preview ? (
          <ClampText
            as="span"
            lines={mail ? 1 : 2}
            expandable={false}
            size="caption"
            tone="secondary"
            dir="auto"
            className={mail ? "min-w-0 wrap-anywhere ps-3.5" : "min-w-0 wrap-anywhere"}
          >
            {preview}
          </ClampText>
        ) : null}
        {source ? (
          <Text
            size="caption"
            tone="muted"
            truncate
            className={mail ? "min-w-0 ps-3.5" : "min-w-0"}
          >
            {source}
          </Text>
        ) : null}
      </Button>
    </ActionHost>
  );
});

export function MessageThreadList({
  threads,
  selectedKey,
  stateKey,
  accountLabels,
  onSelect,
}: {
  threads: readonly MessageThread[];
  selectedKey: string | null;
  stateKey: string;
  /** Account names to show per row when the toolbar does not identify the mailbox. */
  accountLabels: ReadonlyMap<string, string> | null;
  onSelect: (thread: MessageThread) => void;
}) {
  useLocale();
  // Reads 0 before it subscribes (server render); rows then omit the time.
  const now = useMinuteNow();
  return (
    <ContinuousList
      fill
      className="p-1.5 overscroll-none"
      label={t("Conversations")}
      items={threads}
      stateKey={stateKey}
      itemKey={threadKey}
      requiredKey={selectedKey}
      estimateSize={72}
      renderItem={(thread) => (
        <div role="listitem">
          <MessageThreadRow
            thread={thread}
            active={threadKey(thread) === selectedKey}
            accountLabel={accountLabels?.get(thread.accountId) ?? null}
            now={now}
            onSelect={onSelect}
          />
        </div>
      )}
    />
  );
}
