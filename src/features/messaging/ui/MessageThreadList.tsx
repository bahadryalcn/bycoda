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
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { Timestamp } from "../../../shared/ui/Timestamp";
import { MessageSquare, UserRound, UsersRound } from "../../../shared/ui/icons";
import {
  messagingProviderLabel,
  threadKey,
  threadPreview,
  threadUnread,
  useThreadSeenRevision,
} from "../model/messageThreads";
import type { MessageThread } from "../model/messagingTypes";
import { MessagingProviderMark } from "./MessagingProviderMark";
import {
  classifySlackConversation,
  groupSlackThreads,
  slackConversationKindLabel,
  slackDisplayParticipants,
  slackPreviewText,
  type SlackConversationKind,
  type SlackListEntry,
  type SlackScopeFilter,
} from "./slackPresentation";

const PREVIEW_GRAPHEMES = 160;
const MAIL_PREVIEW_GRAPHEMES = 96;
const PARTICIPANTS_GRAPHEMES = 80;

function SlackKindIcon({ kind }: { kind: SlackConversationKind }) {
  if (kind === "dm")
    return (
      <UserRound
        className="icon-sm shrink-0"
        strokeWidth={1.5}
        tone="secondary"
        aria-hidden="true"
      />
    );
  if (kind === "group_dm")
    return (
      <UsersRound
        className="icon-sm shrink-0"
        strokeWidth={1.5}
        tone="secondary"
        aria-hidden="true"
      />
    );
  return (
    <MessageSquare
      className="icon-sm shrink-0"
      strokeWidth={1.5}
      tone="secondary"
      aria-hidden="true"
    />
  );
}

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
  useThreadSeenRevision();
  const unread = threadUnread(thread);
  const mail = thread.provider === "email";
  const slack = thread.provider === "slack";
  const slackKind = slack ? classifySlackConversation(thread) : null;
  const time =
    thread.updatedAt > 0 && now > 0
      ? formatRelativeTime(thread.updatedAt, { locale, style: "short", now })
      : "";
  const title = thread.title || t("(No subject)");
  const normalizedPreview = slack ? slackPreviewText(thread) : threadPreview(thread);
  const preview =
    mail && normalizedPreview === title.trim()
      ? ""
      : truncateGraphemes(normalizedPreview, mail ? MAIL_PREVIEW_GRAPHEMES : PREVIEW_GRAPHEMES);
  const fallbackPreview =
    slack && !preview ? (thread.updatedAt > 0 ? t("No preview") : t("No messages yet")) : "";
  const participants = truncateGraphemes(
    (slack ? slackDisplayParticipants(thread) : thread.participants).join(", "),
    PARTICIPANTS_GRAPHEMES,
  );
  const source = mail ? accountLabel : [participants, accountLabel].filter(Boolean).join(" · ");
  const heading = mail ? participants || t("Unknown") : title;
  const provider = slackKind
    ? slackConversationKindLabel(slackKind)
    : messagingProviderLabel(thread.provider);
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
          preview || fallbackPreview,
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
          ) : slackKind ? (
            <SlackKindIcon kind={slackKind} />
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
        ) : fallbackPreview ? (
          <Text size="caption" tone="muted" truncate className="min-w-0">
            {fallbackPreview}
          </Text>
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
  slackScope = "all",
  onSelect,
}: {
  threads: readonly MessageThread[];
  selectedKey: string | null;
  stateKey: string;
  /** Account names to show per row when the toolbar does not identify the mailbox. */
  accountLabels: ReadonlyMap<string, string> | null;
  /** Active Slack conversation-kind filter; `all` groups channels above direct messages. */
  slackScope?: SlackScopeFilter;
  onSelect: (thread: MessageThread) => void;
}) {
  useLocale();
  // Reads 0 before it subscribes (server render); rows then omit the time.
  const now = useMinuteNow();
  const isSlack = threads[0]?.provider === "slack";
  if (isSlack) {
    const entries = groupSlackThreads(threads, slackScope);
    return (
      <ContinuousList<SlackListEntry>
        fill
        className="p-1.5 overscroll-none"
        label={t("Conversations")}
        items={entries}
        stateKey={stateKey}
        itemKey={(entry) =>
          entry.kind === "section" ? `section:${entry.id}` : threadKey(entry.thread)
        }
        requiredKey={selectedKey}
        estimateSize={72}
        renderItem={(entry) =>
          entry.kind === "section" ? (
            <div className={entry.id === "dms" ? "px-2 pt-2 pb-1" : "px-2 pt-0.5 pb-1"}>
              <SectionLabel variant="inline" size="caption" as="div" count={entry.count}>
                {entry.id === "channels" ? t("Channels") : t("Direct messages")}
              </SectionLabel>
            </div>
          ) : (
            <MessageThreadRow
              thread={entry.thread}
              active={threadKey(entry.thread) === selectedKey}
              accountLabel={accountLabels?.get(entry.thread.accountId) ?? null}
              now={now}
              onSelect={onSelect}
            />
          )
        }
      />
    );
  }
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
