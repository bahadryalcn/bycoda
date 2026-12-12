import { Tooltip } from "../../../shared/ui/Tooltip";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { FailureState } from "../../../shared/ui/FailureState";
import { Text } from "../../../shared/ui/Text";
import { useLayoutEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { openExternal } from "../../../platform/tauri/openExternal";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { observeResize } from "../../../shared/lib/observeResize";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { buildMessageLink } from "../../../shared/model/integrationLinks";
import { CollectionFooter } from "../../../shared/ui/ContinuousList";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Heading } from "../../../shared/ui/Heading";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { MessageTimeline } from "../../../shared/ui/MessageTimeline";
import {
  ChevronDown,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  UserRound,
  UsersRound,
} from "../../../shared/ui/icons";
import { useThreadMessages } from "../hooks/useThreadMessages";
import { messagingProviderLabel } from "../model/messageThreads";
import { openMessagingSettings } from "../model/messagingSettings";
import type { MessageThread, MessagingAccount, ThreadMessage } from "../model/messagingTypes";
import { replyDraftKey } from "../model/replyDrafts";
import { isAtThreadEnd } from "../model/threadMessages";
import { ThreadMessagesSkeleton } from "./MessagingSkeletons";
import { MailComposer } from "./MailComposer";
import { MessageReplyComposer } from "./MessageReplyComposer";
import { MessagingProviderMark } from "./MessagingProviderMark";
import {
  classifySlackConversation,
  isSlackSetupError,
  slackActiveParticipants,
  slackConversationKindLabel,
} from "./slackPresentation";
import { createThreadMessageProjection, MailReader } from "./threadMessageItems";

/**
 * One conversation: header, the newest messages (earlier ones on request) oldest to newest and
 * the reply composer. Email reads as a document (subject, sender cards, files); chat as bubbles. A long conversation mounts only the rows near the viewport.
 */
export function MessageThreadView({
  thread,
  account,
  onSent,
  accountRevision,
}: {
  thread: MessageThread;
  account: MessagingAccount | undefined;
  onSent?: (thread: MessageThread, message: ThreadMessage) => void;
  accountRevision?: number;
}) {
  const locale = useLocale();
  const {
    messages,
    error,
    loading,
    reload,
    append,
    hasEarlier,
    loadingEarlier,
    earlierError,
    loadEarlier,
  } = useThreadMessages(thread, accountRevision);
  const [linkFailed, setLinkFailed] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  // The reader follows the newest message until they scroll up, so a refresh or an opened
  // earlier page never drags them away from what they are reading.
  const followEnd = useRef(true);
  // Distance from the end of the scroller when earlier messages were requested, to keep the
  // same messages in view once they are added above.
  const earlierAnchor = useRef<number | null>(null);
  // The button that opened an earlier page unmounts with the last one; focus then moves to the list.
  const refocus = useRef(false);
  // A message arrived while the reader was away from the end; the jump button brings them back.
  const [unseen, setUnseen] = useState(false);
  const loaded = messages !== null;
  const firstId = messages?.[0]?.id;
  const lastId = messages?.[messages.length - 1]?.id;
  const previousLastId = useRef(lastId);
  const openedMail = useRef(false);
  const isEmail = thread.provider === "email";
  const isSlack = thread.provider === "slack";
  const singleEmail = isEmail && messages?.length === 1;

  const scrollToEnd = () => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Follow new messages in the DOM scroller or show the jump control when the reader has scrolled away.
  useLayoutEffect(() => {
    if (!loaded) return;
    const arrived = lastId !== undefined && previousLastId.current !== lastId;
    previousLastId.current = lastId;
    if (followEnd.current || (singleEmail && !openedMail.current)) {
      // A single email starts at the top. Inline images may grow after first layout.
      const scroller = scrollRef.current;
      if (singleEmail && scroller && !openedMail.current) {
        scroller.scrollTop = 0;
        followEnd.current = false;
      } else scrollToEnd();
      if (lastId) openedMail.current = true;
      setUnseen(false);
    } else if (arrived) setUnseen(true);
  }, [loaded, firstId, lastId, singleEmail]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep the last message in view when the mailbox pane or composer changes the available height.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const timeline = timelineRef.current;
    if (!scroller || !timeline || singleEmail) return;
    const followViewport = () => {
      if (followEnd.current) scroller.scrollTop = scroller.scrollHeight;
    };
    const stopViewport = observeResize(scroller, followViewport);
    const stopTimeline = observeResize(timeline, followViewport);
    return () => {
      stopViewport();
      stopTimeline();
    };
  }, [loaded, singleEmail]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Restore the scroller's anchor after inserting earlier messages above the reader.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    const distance = earlierAnchor.current;
    if (!element || distance === null) return;
    earlierAnchor.current = null;
    element.scrollTop = element.scrollHeight - distance;
  }, [firstId]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clear the pending DOM scroll anchor when the earlier page request fails.
  useLayoutEffect(() => {
    if (earlierError) earlierAnchor.current = null;
  }, [earlierError]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Restore DOM focus to the conversation when the last page removes its load button.
  useLayoutEffect(() => {
    if (hasEarlier || !refocus.current) return;
    refocus.current = false;
    if (document.activeElement === document.body) scrollRef.current?.focus({ preventScroll: true });
  }, [hasEarlier]);

  const onScroll = (element: HTMLDivElement) => {
    const atEnd = isAtThreadEnd(element);
    followEnd.current = atEnd;
    if (atEnd) setUnseen(false);
  };
  const jumpToLatest = () => {
    followEnd.current = true;
    setUnseen(false);
    scrollToEnd();
    // The button unmounts on this click; keyboard focus moves to the conversation, not the page.
    scrollRef.current?.focus({ preventScroll: true });
  };
  const onLoadEarlier = () => {
    const element = scrollRef.current;
    if (element) {
      earlierAnchor.current = element.scrollHeight - element.scrollTop;
      refocus.current = element.contains(document.activeElement);
    }
    followEnd.current = false;
    loadEarlier();
  };
  // Keeps the reader at the end while measured rows replace estimates in the windowed list.
  const keepEnd = () => {
    if (!singleEmail && followEnd.current) scrollToEnd();
  };

  const openLink = useStableCallback((url: string) => {
    setLinkFailed(false);
    openExternal(url).catch(() => setLinkFailed(true));
  });
  const [project] = useState(createThreadMessageProjection);
  const items = messages
    ? project(messages, openLink, locale, isEmail ? "document" : "timeline")
    : [];
  const providerLabel = messagingProviderLabel(thread.provider);
  const accountLine = account
    ? [...new Set([account.label || providerLabel, account.identity].filter(Boolean))].join(" · ")
    : providerLabel;
  const participantLine = thread.participants.join(", ");
  const slackKind = isSlack ? classifySlackConversation(thread) : null;
  const slackParticipants = isSlack ? slackActiveParticipants(thread, messages).join(", ") : "";
  const countLine =
    (isEmail || isSlack) && !hasEarlier && messages && messages.length > 0
      ? messages.length === 1
        ? t("1 message")
        : t("{p0} messages", { p0: messages.length })
      : null;
  const metaLine = isSlack
    ? [
        slackKind ? slackConversationKindLabel(slackKind) : null,
        slackParticipants,
        accountLine,
        countLine,
      ]
        .filter(Boolean)
        .join(" · ")
    : participantLine
      ? t("{p0} · {p1}", { p0: participantLine, p1: accountLine })
      : accountLine;
  // An email reads as a document: the subject wraps at page size, people and account on their own lines.
  const accountMeta = countLine
    ? t("{p0} · {p1}", { p0: accountLine, p1: countLine })
    : accountLine;
  const openSlackSettings = () => openMessagingSettings("slack");
  const slackDisconnected = isSlack && account !== undefined && !account.connected;
  const draftKey = replyDraftKey(thread.accountId, thread.id);
  const sent = (message: ThreadMessage) => {
    // The reader's own reply is always shown, wherever they had scrolled.
    followEnd.current = true;
    append(message);
    onSent?.(thread, message);
  };

  return (
    <section
      aria-label={thread.title || t("Conversation")}
      aria-busy={loading}
      className="flex h-full min-h-0 min-w-0 flex-col"
    >
      <header
        {...surfaceAttributes(
          { frame: "pane", edge: "bottom" },
          isEmail
            ? "flex shrink-0 items-start gap-3 px-5 pt-4 pb-3"
            : "flex shrink-0 items-start gap-2 px-4 py-2",
        )}
      >
        {isEmail ? (
          <div className="min-w-0 flex-1">
            <Tooltip label={thread.title} when="overflow" asChild>
              <Heading size="page" level={2} dir="auto" truncate>
                {thread.title || t("(No subject)")}
              </Heading>
            </Tooltip>
            {participantLine && thread.participants.length > 1 ? (
              <Tooltip label={participantLine} when="overflow" asChild>
                <Text as="p" size="secondary" tone="primary" truncate className="mt-1">
                  {participantLine}
                </Text>
              </Tooltip>
            ) : null}
            <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
              <MessagingProviderMark
                provider={thread.provider}
                tone="secondary"
                className="block icon-xs shrink-0"
              />
              <Tooltip label={accountMeta} when="overflow" asChild>
                <Text as="p" size="caption" tone="secondary" truncate>
                  {accountMeta}
                </Text>
              </Tooltip>
            </div>
          </div>
        ) : (
          <>
            {slackKind === "dm" ? (
              <UserRound
                tone="secondary"
                className="mt-0.5 block icon-sm shrink-0"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            ) : slackKind === "group_dm" ? (
              <UsersRound
                tone="secondary"
                className="mt-0.5 block icon-sm shrink-0"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            ) : slackKind === "channel" ? (
              <MessageSquare
                tone="secondary"
                className="mt-0.5 block icon-sm shrink-0"
                strokeWidth={1.5}
                aria-hidden="true"
              />
            ) : (
              <MessagingProviderMark
                provider={thread.provider}
                tone="secondary"
                className="mt-0.5 block icon-sm shrink-0"
              />
            )}
            <div className="min-w-0 flex-1">
              <Tooltip label={thread.title} when="overflow" asChild>
                <Heading size="section" level={2} truncate dir="auto">
                  {thread.title || t("(No subject)")}
                </Heading>
              </Tooltip>
              <Tooltip label={metaLine} when="overflow" asChild>
                <Text as="p" size="caption" tone="secondary" truncate>
                  {metaLine}
                </Text>
              </Tooltip>
            </div>
          </>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <Button
            iconOnly
            variant="ghost"
            size="sm"
            label={t("Reload conversation")}
            disabled={loading}
            loading={loading && messages != null && !error}
            onClick={reload}
          >
            <RefreshCw className="icon-sm" strokeWidth={1.5} />
          </Button>
          {account?.connected &&
          account.id === thread.accountId &&
          account.provider === thread.provider ? (
            <CopyButton
              iconOnly
              size="sm"
              label={t("Copy link")}
              text={buildMessageLink({
                source: "message",
                provider: thread.provider,
                accountId: account.id,
                revision: account.updatedAt,
                threadId: thread.id,
              })}
              resetKeys={[account.id, account.updatedAt, thread.id]}
            />
          ) : null}
          {thread.url ? (
            <Button
              iconOnly
              variant="ghost"
              size="sm"
              label={t("Open in {p0}", { p0: providerLabel })}
              onClick={() => openLink(thread.url as string)}
            >
              <ExternalLink className="icon-sm" strokeWidth={1.5} />
            </Button>
          ) : null}
        </div>
      </header>
      {slackDisconnected ? (
        <InlineMessage
          tone="warning"
          live="off"
          className="mx-4 mt-2"
          action={{ label: t("Open settings"), onClick: openSlackSettings }}
        >
          {t(
            "This Slack workspace is not connected. Reconnect it in Settings to refresh or reply.",
          )}
        </InlineMessage>
      ) : null}
      {linkFailed ? (
        <InlineError className="mx-4 mt-2">{t("Could not open the link. Try again.")}</InlineError>
      ) : null}
      <div
        ref={scrollRef}
        // Focusable only by script, as the landing place when the last "Load earlier" button unmounts.
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onScroll={(event) => onScroll(event.currentTarget)}
      >
        {messages == null ? (
          <div className="flex h-full min-h-0 flex-col">
            {error ? (
              <FailureState
                context="panel"
                illustration="load-failed"
                title={t("Could not load this conversation.")}
                error={error}
                action={
                  isSlack && isSlackSetupError(error)
                    ? { label: t("Open settings"), onClick: openSlackSettings }
                    : undefined
                }
                onRetry={reload}
                retrying={loading}
              />
            ) : (
              <ThreadMessagesSkeleton mail={isEmail} label={t("Loading conversation…")} />
            )}
          </div>
        ) : (
          <>
            {error ? (
              <InlineError
                className="mx-4 mt-2"
                retry={{ onRetry: reload, pending: loading }}
                action={
                  isSlack && isSlackSetupError(error)
                    ? { label: t("Open settings"), onClick: openSlackSettings }
                    : undefined
                }
              >
                {t("Could not refresh this conversation. {p0}", { p0: error })}
              </InlineError>
            ) : null}
            {hasEarlier ? (
              <div className="flex justify-center px-4 pt-2">
                <CollectionFooter
                  standalone
                  hasMore
                  loadMoreLabel={
                    loadingEarlier ? t("Loading earlier messages…") : t("Load earlier messages")
                  }
                  loadMoreButtonProps={{ loading: loadingEarlier }}
                  onLoadMore={onLoadEarlier}
                />
              </div>
            ) : null}
            {earlierError ? (
              <InlineError
                className="mx-4 mt-2"
                details={earlierError}
                retry={{
                  onRetry: onLoadEarlier,
                  label: t("Load earlier messages again"),
                  pending: loadingEarlier,
                }}
              >
                {t("Could not load earlier messages.")}
              </InlineError>
            ) : null}
            {messages.length === 0 ? (
              <div className="flex h-full min-h-0 flex-col">
                <EmptyState
                  kind="empty"
                  context="panel"
                  illustration="chat-empty"
                  title={t("No messages yet")}
                  description={
                    isSlack
                      ? slackKind === "channel"
                        ? t(
                            "No messages in this channel yet. Send a message below to start the conversation.",
                          )
                        : t("No messages yet. Send a message below to start the conversation.")
                      : t("Messages in this conversation appear here once someone writes.")
                  }
                />
              </div>
            ) : (
              // The lists' CSS modules reset their own padding, so the gutter lives on a wrapper.
              <div ref={timelineRef} className={isEmail ? "px-5 py-4" : "px-4 py-3"}>
                {isEmail ? (
                  <MailReader label={t("Messages")} items={items} onSizeChange={keepEnd} />
                ) : (
                  <MessageTimeline
                    windowed
                    label={t("Messages")}
                    items={items}
                    onSizeChange={keepEnd}
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>
      {unseen ? (
        <div className="flex shrink-0 justify-center pb-2">
          <Button
            variant="secondary"
            size="sm"
            shape="pill"
            type="button"
            startIcon={<ChevronDown className="icon-sm" strokeWidth={1.5} />}
            onClick={jumpToLatest}
          >
            {t("Jump to latest")}
          </Button>
        </div>
      ) : null}
      {onSent ? (
        isEmail ? (
          <MailComposer
            key={draftKey}
            draftKey={draftKey}
            route={{ type: "reply", thread, account }}
            onSent={sent}
          />
        ) : (
          <MessageReplyComposer
            key={draftKey}
            thread={thread}
            replyAddress={null}
            accountConnected={account ? account.connected : true}
            onOpenSettings={isSlack ? openSlackSettings : undefined}
            onSent={sent}
          />
        )
      ) : null}
    </section>
  );
}
