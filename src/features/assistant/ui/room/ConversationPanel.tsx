import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { t } from "../../../../shared/i18n";
import { CollectionFooter } from "../../../../shared/ui/ContinuousList";
import { ConfirmDialog } from "../../../../shared/ui/ConfirmDialog";
import { Skeleton, SkeletonBar } from "../../../../shared/ui/Skeleton";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { InlineError } from "../../../../shared/ui/InlineError";
import { LiveText } from "../../../../shared/ui/LiveText";
import { MessageTimeline } from "../../../../shared/ui/MessageTimeline";
import styles from "./Conversation.module.css";
import { ConversationComposer } from "./ConversationComposer";
import { ConversationDraftRecovery } from "./ConversationDraftRecovery";
import { ConversationHeader } from "./ConversationHeader";
import { conversationTranscriptState } from "./ConversationTranscriptState";
import { ConversationThreadList } from "./ConversationThreadList";
import type { ConversationContext } from "./ConversationTypes";
import type { ConversationPanelProps } from "./useConversationPanelState";
import { useConversationPanelState } from "./useConversationPanelState";
import { useConversationPanelMessages } from "./useConversationPanelMessages";
import { useConversationPanelSend } from "./useConversationPanelSend";
import { useConversationDraftRecovery } from "./useConversationDraftRecovery";
import { useConversationPanelView } from "./useConversationPanelView";
import { useAssistantRoom } from "./assistantRoomContext";

export function ConversationPanel(props: ConversationPanelProps) {
  const { setQuery } = useAssistantRoom();
  const [showTranscript, setShowTranscript] = useState(false);
  const panelState = useConversationPanelState(props);
  const panelRecovery = useConversationDraftRecovery({ ...props, ...panelState });
  const panelMessages = useConversationPanelMessages({
    ...props,
    ...panelState,
  });
  const panelSend = useConversationPanelSend({
    ...props,
    ...panelState,
    ...panelMessages,
  });
  const panelView = useConversationPanelView({
    ...props,
    ...panelState,
    ...panelMessages,
    ...panelSend,
  });
  const all = {
    ...props,
    ...panelState,
    ...panelMessages,
    ...panelSend,
    ...panelView,
    ...panelRecovery,
  };
  const c: ConversationContext = all;
  const {
    threadId,
    messages,
    draftSaveError,
    pending,
    clearing,
    notice,
    confirm,
    confirmScope,
    setConfirm,
    setError,
    hasMore,
    flushDrafts,
    privacy,
    load,
    checkConversation,
    searching,
    searchError,
    retrySearch,
    visible,
    supported,
    summaryRefreshing,
    summaryLabel,
    history,
    onHistoryScroll,
    messageElements,
    keepEnd,
    query,
    loadedThreads,
    openDraftRecovery,
  } = c;
  const transcript = conversationTranscriptState({
    threadId,
    query,
    searching,
    searchFailed: searchError !== undefined,
    loaded: Boolean(loadedThreads[threadId]),
    visibleCount: visible.length,
  });
  const reportFailure = (cause: unknown) => setError(presentRemoteError(cause, { explicit: true }));
  return (
    <div className={styles.layout} data-show-transcript={showTranscript || undefined}>
      <ConversationThreadList
        c={c}
        onFailure={reportFailure}
        onShowTranscript={() => setShowTranscript(true)}
      />
      <div {...surfaceAttributes({ variant: "canvas-chat" }, styles.transcript)}>
        <ConversationHeader
          c={c}
          onFailure={reportFailure}
          onBack={() => setShowTranscript(false)}
        />
        <div
          className={styles.messages}
          ref={history}
          onScroll={(event) => onHistoryScroll(event.currentTarget)}
        >
          {!query.trim() && hasMore[threadId] && (
            <CollectionFooter
              standalone
              hasMore
              loadMoreButtonProps={{
                variant: "secondary",
                disabled: pending || clearing,
              }}
              loadMoreLabel={t("Load earlier messages")}
              onLoadMore={() => void load(threadId, messages[threadId]?.[0]).catch(reportFailure)}
            />
          )}
          {transcript === "search-failed" && (
            <InlineError details={searchError} retry={{ onRetry: retrySearch }}>
              {t("Could not search conversations.")}
            </InlineError>
          )}
          {transcript === "loading" && (
            <Skeleton
              label={t("Loading…")}
              placeholder={
                <div className="flex w-full flex-col gap-5">
                  {[0, 1].map((turn) => (
                    <div key={turn} className="flex flex-col gap-4">
                      <div className="flex justify-end">
                        <SkeletonBar width={turn ? "34%" : "44%"} height="2.25rem" />
                      </div>
                      <div className="flex flex-col gap-2">
                        <SkeletonBar width="94%" />
                        <SkeletonBar width={turn ? "70%" : "86%"} />
                        <SkeletonBar width={turn ? "48%" : "62%"} />
                      </div>
                    </div>
                  ))}
                </div>
              }
            />
          )}
          {(transcript === "empty" || transcript === "filtered" || transcript === "closed") && (
            <EmptyState
              size="inline"
              kind={transcript === "filtered" ? "filtered" : "empty"}
              onReset={transcript === "filtered" ? () => setQuery("") : undefined}
              description={
                transcript === "filtered"
                  ? t("No results")
                  : transcript === "empty"
                    ? t("No messages yet")
                    : t("Open a conversation to begin")
              }
            />
          )}
          {messageElements.length > 0 && (
            <MessageTimeline
              windowed
              label={t("Messages")}
              items={messageElements}
              onSizeChange={keepEnd}
            />
          )}
        </div>
        <LiveText className="sr-only" mode="assertive" text={notice} />
        <LiveText
          className="sr-only"
          text={
            searching
              ? t("Loading…")
              : summaryRefreshing
                ? t("Updating conversation summary")
                : summaryLabel || ""
          }
        />
        {notice && (
          <div className={styles.feedback}>
            <InlineError
              live="off"
              retry={{
                onRetry: () => void checkConversation().catch(reportFailure),
                disabled: pending || clearing,
              }}
            >
              {notice}
            </InlineError>
          </div>
        )}
        {draftSaveError && (
          <div className={styles.draftError}>
            <InlineError
              retry={{
                label: t("Retry saving"),
                onRetry: () => flushDrafts(),
              }}
              secondaryAction={
                isTauri() ? { label: t("Recover draft"), onClick: openDraftRecovery } : undefined
              }
            >
              {t("Could not save this draft. It is kept in this window.")}
            </InlineError>
          </div>
        )}
        <ConversationComposer c={c} onFailure={reportFailure} />
        {!supported && (
          <div className={styles.composerNote}>
            <Text as="p" size="caption" tone="secondary" leading="inherit">
              {t("Conversation replies are unavailable. Configure a model on this Host.")}
            </Text>
          </div>
        )}
        {confirm && confirmScope.current === privacy.key && (
          <ConfirmDialog request={confirm} onSettle={() => setConfirm(null)} />
        )}
        <ConversationDraftRecovery c={c} />
      </div>
    </div>
  );
}
