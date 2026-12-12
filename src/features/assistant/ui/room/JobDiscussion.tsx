import { errorText } from "../../../../shared/lib/errors";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { t } from "../../../../shared/i18n";
import type { AssistantThread } from "../../../../shared/model/host-contracts/assistant";
import { Button } from "../../../../shared/ui/Button";
import { Text } from "../../../../shared/ui/Text";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Skeleton, SkeletonBar } from "../../../../shared/ui/Skeleton";
import { CheckList, RefreshCw } from "../../../../shared/ui/icons";
import { MessageTimeline } from "../../../../shared/ui/MessageTimeline";
import { AssistantChatComposer, assistantChatItem } from "./AssistantChat";
import { ConversationDraftRecovery } from "./ConversationDraftRecovery";
import { useAssistantRoom } from "./assistantRoomContext";
import {
  useConversationPanelState,
  type ConversationPanelProps,
} from "./useConversationPanelState";
import { useConversationPanelMessages } from "./useConversationPanelMessages";
import { useConversationPanelSend } from "./useConversationPanelSend";
import { useConversationPanelView } from "./useConversationPanelView";
import { useConversationDraftRecovery } from "./useConversationDraftRecovery";
import styles from "./Jobs.module.css";

/** A dedicated, durable planning thread; no worker starts from a discussion send. */
export function JobDiscussion() {
  const room = useAssistantRoom();
  return (
    <JobDiscussionSource
      key={JSON.stringify([room.environmentId, room.defaultProjectId, room.privacy.key])}
    />
  );
}

function JobDiscussionSource() {
  const room = useAssistantRoom();
  const [request] = useState(() => room.assistantRequest);
  const [thread, setThread] = useState<AssistantThread>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const environmentId = room.environmentId;
  const projectId = room.defaultProjectId;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads the dedicated planning thread for this exact Host and visible project; never sends a message or starts work.
  useEffect(() => {
    let active = true;
    if (!environmentId) return;
    setError("");
    void request(
      { op: "threads.open", purpose: "job-planning", ...(projectId ? { projectId } : {}) },
      environmentId,
    )
      .then((result) => {
        if (!active) return;
        if (
          result.thread?.purpose !== "job-planning" ||
          (result.thread.projectId ?? "") !== projectId
        )
          throw new Error(t("The job discussion could not be opened."));
        setThread(result.thread);
      })
      .catch((cause: unknown) => {
        if (active) setError(errorText(cause));
      });
    return () => {
      active = false;
    };
  }, [request, environmentId, projectId, attempt]);
  if (error)
    return (
      <InlineError details={error} retry={{ onRetry: () => setAttempt((value) => value + 1) }}>
        {t("The job discussion could not be opened.")}
      </InlineError>
    );
  if (!thread || !room.snapshot || !room.canonicalSnapshot)
    return (
      <Skeleton
        label={t("Opening job discussion…")}
        placeholder={
          <div className="flex w-full flex-col gap-4">
            <div className="flex justify-end">
              <SkeletonBar width="42%" height="2.25rem" />
            </div>
            <div className="flex flex-col gap-2">
              <SkeletonBar width="92%" />
              <SkeletonBar width="78%" />
              <SkeletonBar width="54%" />
            </div>
            <SkeletonBar width="100%" height="3.5rem" />
          </div>
        }
      />
    );
  return <JobDiscussionConversation thread={thread} />;
}

function JobDiscussionConversation({ thread }: { thread: AssistantThread }) {
  const room = useAssistantRoom();
  const props: ConversationPanelProps = {
    request: room.assistantRequest,
    environmentId: room.environmentId,
    snapshot: { ...room.snapshot!, threads: [thread] },
    source: {
      ...room.canonicalSnapshot!,
      threads: [...room.canonicalSnapshot!.threads.filter((item) => item.id !== thread.id), thread],
    },
    privacy: room.privacy,
    canSeeProject: room.canSeeProject,
    projectId: thread.projectId ?? "",
    projects: room.projects,
    query: "",
    onJob: room.setDetail,
    isAppQuitting: room.isAppQuitting,
  };
  const state = useConversationPanelState(props);
  const messages = useConversationPanelMessages({ ...props, ...state });
  const send = useConversationPanelSend({ ...props, ...state, ...messages });
  const view = useConversationPanelView({ ...props, ...state, ...messages, ...send });
  const recovery = useConversationDraftRecovery({ ...props, ...state });
  const c = { ...props, ...state, ...messages, ...send, ...view };
  const latest = c.visible[c.visible.length - 1];
  const draft = c.drafts[c.threadId] ?? "";
  const fail = (cause: unknown) => c.setError(presentRemoteError(cause, { explicit: true }));
  const canReview =
    latest?.role === "assistant" &&
    !c.pending &&
    !c.notice &&
    !draft.trim() &&
    !c.draftSaveError &&
    !c.requestKey.current[c.threadId];
  return (
    <section className={styles.discussion}>
      {!!c.visible.length && (
        <div
          className={styles.discussionTranscript}
          ref={c.history}
          onScroll={(event) => c.onHistoryScroll(event.currentTarget)}
        >
          {c.hasMore[c.threadId] && (
            <Button
              disabled={c.pending}
              onClick={() => void c.load(c.threadId, c.messages[c.threadId]?.[0]).catch(fail)}
            >
              {t("Load earlier messages")}
            </Button>
          )}
          <MessageTimeline
            label={t("Messages")}
            items={c.visible.map((message) =>
              assistantChatItem({
                id: message.id,
                role: message.role,
                text: message.text,
                time: message.createdAt,
                author: message.role === "assistant" ? room.identity.name : undefined,
              }),
            )}
          />
        </div>
      )}
      {c.notice ? (
        <InlineError
          retry={{ label: t("Check conversation"), onRetry: () => void c.checkConversation() }}
        >
          {c.notice}
        </InlineError>
      ) : (
        c.draftSaveError && (
          <InlineError
            retry={{ label: t("Retry saving"), onRetry: () => c.flushDrafts() }}
            secondaryAction={
              isTauri()
                ? { label: t("Recover draft"), onClick: recovery.openDraftRecovery }
                : undefined
            }
          >
            {t("The draft could not be saved.")}
          </InlineError>
        )
      )}
      {c.supported ? (
        <AssistantChatComposer
          label={t("Discuss a job")}
          placeholder={t("What should this job achieve?")}
          value={draft}
          pending={c.pending}
          disabled={!c.threadVisible(c.threadId)}
          sendDisabled={c.clearing || !!c.requestKey.current[c.threadId]}
          onValueChange={c.editDraft}
          onSend={() => void c.send().catch(fail)}
        />
      ) : (
        <Text size="caption" tone="secondary">
          {t("Conversation replies are unavailable on this Host.")}
        </Text>
      )}
      {!!c.visible.length && (
        <div className={styles.discussionActions}>
          <Button
            variant="ghost"
            iconOnly
            label={t("Check conversation")}
            disabled={c.pending}
            onClick={() => void c.checkConversation()}
          >
            <RefreshCw className="icon-sm" />
          </Button>
          {latest?.role === "assistant" && (
            <Button
              variant="primary"
              startIcon={<CheckList className="icon-sm" />}
              disabled={!canReview || !!room.pending}
              disabledReason={
                room.pending || c.pending
                  ? t("Wait for the current action to finish.")
                  : t("Review once the assistant has replied and nothing is left to send.")
              }
              onClick={() => {
                if (!canReview) return;
                try {
                  const prepared = room.prepareJobReview(latest.text, true);
                  room.openJobReview(prepared);
                } catch (cause) {
                  fail(cause);
                }
              }}
            >
              {t("Review brief")}
            </Button>
          )}
        </div>
      )}
      <ConversationDraftRecovery c={recovery} />
    </section>
  );
}
