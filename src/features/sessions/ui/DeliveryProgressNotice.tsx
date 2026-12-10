import { presentRemoteError } from "../../connections/public/remoteFailure";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { Spinner } from "../../../shared/ui/Spinner";
import { Text } from "../../../shared/ui/Text";
import { useEffect, useState, useSyncExternalStore } from "react";
import { TranscriptNotice, type TranscriptNoticeKind } from "./TranscriptNotice";
import { DeliveryReviewChoice, type DeliveryReviewOutcome } from "./DeliveryReviewChoice";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { Check, TriangleAlert } from "../../../shared/ui/icons";
import { LiveText } from "../../../shared/ui/LiveText";
import { nextQueueStatus } from "../../connections/public/queueState";
import {
  deliveryResolverFor,
  useDeliveryReviewRequest,
  useLateSettlementPossible,
  useQueueHoldReason,
} from "../model/deliveryReview";
import {
  deliveryNoticeKey,
  dismissDeliveryNotice,
  reasonToken,
  reopenDeliveryNotice,
  useDeliveryNoticeDismissed,
} from "../model/deliveryNoticeDismissal";
import { deliveryFailureSentence } from "../model/deliveryFailureText";
import { catalogText } from "../model/catalogText";
import { getSessions, setSessions } from "../model/sessionsStore";
import type { QueuedMessage } from "../model/session";
import {
  beginDeliveryProgress,
  clearDeliveryProgress,
  readDeliveryProgress,
  readWaitingDelivery,
  subscribeDeliveryProgress,
  updateDeliveryProgress,
  type DeliveryProgress,
  type DeliveryStage,
} from "../model/deliveryProgress";
import { useLocalSharedQueueClient } from "../../connections/public/useSharedLocalQueues";

const noSubscribe = () => () => {};
const noClientState = { queue: { claim: undefined as { id: string } | undefined } };

export function useDeliveryProgress(sessionId = "") {
  return useSyncExternalStore(subscribeDeliveryProgress, () => readDeliveryProgress(sessionId));
}

export function useQueueDeliveryMessage(sessionId = "", progress?: DeliveryProgress) {
  const waiting = useSyncExternalStore(subscribeDeliveryProgress, () =>
    readWaitingDelivery(sessionId),
  );
  return progress?.queueOnly
    ? progress
    : waiting?.queueOnly && waiting.messageId === progress?.messageId
      ? waiting
      : undefined;
}
const stageLabel = (stage: DeliveryStage, t: ReturnType<typeof useT>): string => {
  switch (stage) {
    case "syncing":
      return t("Synchronizing the message queue…");
    case "claiming":
      return t("Waiting for queue ownership…");
    case "preparing":
      return t("Preparing the message and attachments…");
    case "provider":
      return t("Waiting for the provider to be ready…");
    case "confirming":
      return t("Sending the message. Waiting for provider confirmation…");
    case "accepted":
      return t("Message accepted. Follow its progress in the conversation.");
    case "rejected":
      return t("Queue paused: the last message was not accepted");
    case "unknown":
      return t("Delivery is not confirmed. Automatic resend is held.");
    case "waiting":
      return t("Not sent yet. The message stays queued and is retried automatically.");
  }
};
export const deliveryIsPending = (stage?: DeliveryStage) =>
  !!stage && !["accepted", "rejected", "unknown", "waiting"].includes(stage);

/** A delivery stage, or a pause the host reported with no delivery operation. */
type NoticeStage = DeliveryStage | "paused";
const noticeKind = (stage: NoticeStage, noticeOnly?: boolean): TranscriptNoticeKind =>
  stage === "accepted" ? "success" : stage === "rejected" && !noticeOnly ? "error" : "warning";

/** Which notice (if any) the session shows now, and whether the owner closed it. */
function useDeliveryNoticeState(sessionId: string, messages: QueuedMessage[]) {
  const progress = useDeliveryProgress(sessionId);
  const holdReason = useQueueHoldReason(sessionId);
  const focusRequest = useDeliveryReviewRequest(sessionId);
  const unknownRow = messages.find((row) => row.deliveryUnknown);
  const holdDetail =
    holdReason && holdReason !== "stopped" && messages.length > 0 ? holdReason : undefined;
  const waiting = useSyncExternalStore(subscribeDeliveryProgress, () =>
    readWaitingDelivery(sessionId),
  );
  const pending = deliveryIsPending(progress?.stage);
  // An automatic retry of the same message is a new, pending operation: keep its waiting notice.
  const retrying = pending && !unknownRow && !!waiting && progress?.messageId === waiting.messageId;
  const queueOnly = progress?.queueOnly || (retrying && waiting?.queueOnly);
  const present =
    (!queueOnly || !!unknownRow) &&
    (retrying ||
      (!pending &&
        ((progress && (progress.stage !== "accepted" || progress.noticeOnly)) ||
          unknownRow ||
          (!progress && holdDetail))));
  const stage: NoticeStage = unknownRow
    ? "unknown"
    : retrying
      ? "waiting"
      : (progress?.stage ?? "paused");
  const identity = retrying
    ? `wait:${waiting.messageId}`
    : unknownRow
      ? `row${unknownRow.id}`
      : progress
        ? progress.stage === "waiting"
          ? `wait:${progress.messageId}`
          : `op${progress.operationId}`
        : `hold:${reasonToken(holdDetail ?? "")}`;
  const key = present ? deliveryNoticeKey(sessionId, identity) : undefined;
  const dismissed = useDeliveryNoticeDismissed(key, focusRequest);
  return {
    progress,
    unknownRow,
    holdDetail,
    waiting,
    retrying,
    stage,
    key,
    present: !!present,
    dismissed,
    focusRequest,
  };
}

/** Icon button in the queue header that brings back a closed delivery notice. */
export function DeliveryNoticeReopen({
  sessionId = "",
  messages,
}: {
  sessionId?: string;
  messages: QueuedMessage[];
}) {
  const t = useT();
  const state = useDeliveryNoticeState(sessionId, messages);
  if (!state.key || !state.dismissed || state.stage === "accepted") return null;
  const key = state.key;
  return (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      iconOnly
      label={t("Show delivery notice")}
      className="shrink-0"
      data-delivery-notice-reopen=""
      onClick={() => reopenDeliveryNotice(key)}
    >
      <TriangleAlert className="icon-sm" aria-hidden="true" />
    </Button>
  );
}

/** Compact, session-owned indication; acceptance is not turn completion. */
export function DeliveryProgressIndicator({ sessionId = "" }: { sessionId?: string }) {
  const t = useT();
  const progress = useDeliveryProgress(sessionId);
  if (
    !progress ||
    (!deliveryIsPending(progress.stage) && (progress.stage !== "accepted" || progress.noticeOnly))
  )
    return null;
  const pending = deliveryIsPending(progress.stage);
  const label = stageLabel(progress.stage, t);
  return (
    <Tooltip label={label} asChild>
      <Text
        size="inherit"
        tone={pending ? "muted" : "success"}
        data-delivery-accepted={pending ? undefined : ""}
        data-delivery-pending={pending ? "" : undefined}
        className={pending ? undefined : "delivery-accepted"}
      >
        {pending ? <Spinner size="sm" /> : <Check className="icon-sm" aria-hidden="true" />}
        <LiveText className="sr-only" text={label} />
      </Text>
    </Tooltip>
  );
}

/** Remains meaningful across composer remounts; unknown rows also survive restart. */
export function DeliveryProgressNotice({
  sessionId = "",
  messages,
  inlineRowId,
  retryDisabled = false,
  suppressPausedBanner = false,
}: {
  sessionId?: string;
  messages: QueuedMessage[];
  inlineRowId?: string;
  retryDisabled?: boolean;
  suppressPausedBanner?: boolean;
}) {
  const t = useT();
  const {
    progress,
    unknownRow,
    holdDetail,
    waiting,
    retrying,
    stage,
    key,
    present,
    dismissed,
    focusRequest,
  } = useDeliveryNoticeState(sessionId, messages);
  const client = useLocalSharedQueueClient(sessionId);
  const clientState = useSyncExternalStore<{ queue: { claim?: { id: string } } }>(
    client?.subscribe ?? noSubscribe,
    client?.snapshot ?? (() => noClientState),
  );
  const [working, setWorking] = useState(false);
  const [resolveError, setResolveError] = useState<string>();
  const lateSettlement = useLateSettlementPossible(sessionId);
  // Effect reason: an accepted notice is obsolete after a short moment; clear it from the store.
  useEffect(() => {
    if (!progress || progress.stage !== "accepted") return;
    const timer = window.setTimeout(() => clearDeliveryProgress(sessionId, progress), 1800);
    return () => window.clearTimeout(timer);
  }, [sessionId, progress]);
  // Effect reason: a rejected, unknown or waiting notice for a row that left the queue is obsolete; clear it.
  useEffect(() => {
    if (
      !progress ||
      !["rejected", "unknown", "waiting"].includes(progress.stage) ||
      messages.some((row) => row.id === progress.messageId) ||
      clientState.queue.claim?.id === progress.messageId
    )
      return;
    const timer = window.setTimeout(() => {
      // Read the store after batched parent updates before clearing an obsolete
      // warning. This must not erase a follow-up that is only now being held.
      if (
        getSessions()
          .find((session) => session.id === sessionId)
          ?.queuedMessages?.some((row) => row.id === progress.messageId) ||
        client?.snapshot().queue.claim?.id === progress.messageId
      )
        return;
      clearDeliveryProgress(sessionId, progress);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [sessionId, progress, messages, client, clientState]);
  if (
    !present ||
    !key ||
    (dismissed && !inlineRowId) ||
    (suppressPausedBanner && stage === "paused")
  )
    return null;
  const noticeOnly = !!progress?.noticeOnly;
  // A recorded outcome is already a plain sentence; a failure keeps its raw text behind details.
  const raw =
    noticeOnly || unknownRow
      ? undefined
      : retrying
        ? waiting?.detail
        : (progress?.detail ?? holdDetail);
  const title =
    noticeOnly && progress?.detail
      ? catalogText(t, progress.detail)
      : stage === "paused"
        ? t("Queue paused")
        : stageLabel(stage, t);
  const body = raw ? deliveryFailureSentence(raw, t) : undefined;
  const technical = raw && raw.trim() !== body ? raw : undefined;
  const outcomeText = (outcome: DeliveryReviewOutcome) =>
    outcome === "delivered"
      ? t("Marked as delivered. The message was not sent again.")
      : outcome === "discard"
        ? t("Discarded. The message was not sent.")
        : outcome === "retry"
          ? t("The message is queued to send again.")
          : t("The queue is paused. Resume it only after checking the conversation.");
  const choose = (outcome: DeliveryReviewOutcome) => {
    if (!unknownRow || working) return;
    // Shared claimed sends use the existing durable recovery notice instead.
    if (client?.snapshot().queue.claim) return;
    const removed = outcome === "delivered" || outcome === "discard";
    const finish = () => {
      const owner =
        readDeliveryProgress(sessionId, unknownRow.id) ??
        beginDeliveryProgress(sessionId, unknownRow.id, "unknown");
      updateDeliveryProgress(
        sessionId,
        owner,
        removed ? "accepted" : "rejected",
        outcomeText(outcome),
        true,
      );
    };
    // A pane showing another computer's queue decides through the shared queue.
    const resolver = deliveryResolverFor(sessionId);
    if (resolver) {
      setWorking(true);
      setResolveError(undefined);
      void resolver(unknownRow.id, outcome)
        .then(finish)
        .catch((reason) => setResolveError(presentRemoteError(reason, { explicit: true })))
        .finally(() => setWorking(false));
      return;
    }
    setSessions((sessions) =>
      sessions.map((session) =>
        session.id === sessionId
          ? {
              ...session,
              // Sending again is the owner's decision that it never arrived.
              queueStatus: outcome === "retry" ? "active" : nextQueueStatus(undefined, "unknown"),
              queuedMessages: removed
                ? session.queuedMessages?.filter((row) => row.id !== unknownRow.id)
                : session.queuedMessages?.map((row) =>
                    row.id === unknownRow.id ? { ...row, deliveryUnknown: undefined } : row,
                  ),
            }
          : session,
      ),
    );
    finish();
  };
  if (inlineRowId) {
    if (unknownRow?.id !== inlineRowId || clientState.queue.claim) return null;
    // Sending it again or keeping it edits the row, and the Host refuses that for these rows.
    if (unknownRow.author)
      return (
        <div data-delivery-progress="unknown" className="min-w-0">
          <Text as="p" size="caption" tone="warning" className="[overflow-wrap:anywhere]">
            {t("This message may have been delivered. Check the conversation.")}
          </Text>
          <DeliveryReviewChoice
            working={working || retryDisabled}
            focusRequest={focusRequest}
            author={unknownRow.author}
            onChoose={choose}
          />
          {resolveError ? (
            <ErrorNotice variant="inline" detail={resolveError}>
              {t("Could not record your choice. Try again.")}
            </ErrorNotice>
          ) : null}
        </div>
      );
    return (
      <div data-delivery-progress="unknown">
        <Button
          size="sm"
          variant="secondary"
          tone="warning"
          disabled={retryDisabled || working || lateSettlement}
          disabledReason={
            lateSettlement
              ? t(
                  "The provider has not answered yet and may still deliver this message. Wait for the answer, or stop the turn.",
                )
              : undefined
          }
          tooltip={t(
            "Check the conversation first. Sending again duplicates a message that was delivered. Keeping it queued pauses the queue and does not resend it.",
          )}
          onClick={() => choose("retry")}
        >
          <TriangleAlert className="icon-sm" aria-hidden="true" />
          {t("Send again")}
        </Button>
        {resolveError ? (
          <ErrorNotice variant="inline" detail={resolveError}>
            {t("Could not record your choice. Try again.")}
          </ErrorNotice>
        ) : null}
      </div>
    );
  }
  return (
    // In-flow banner at the top of the pane body: the transcript (and its Find bar) sits below it,
    // so the notice never covers the conversation it asks the owner to check.
    <div className="flex shrink-0 justify-center px-2 py-1" data-delivery-notice-slot>
      {/* An opaque ground under the tone: the transcript never shows through the text. */}
      <TranscriptNotice
        key={key}
        elevated
        className="w-full max-w-2xl"
        kind={noticeKind(stage, noticeOnly)}
        title={title}
        detail={body}
        data-delivery-progress={stage}
        onDismiss={() => dismissDeliveryNotice(key, focusRequest)}
        extra={technical ? <ErrorDetails detail={technical} title={title} /> : undefined}
      >
        {unknownRow && !clientState.queue.claim ? (
          <DeliveryReviewChoice
            text={unknownRow.text}
            working={working}
            lateSettlement={lateSettlement}
            focusRequest={focusRequest}
            author={unknownRow.author}
            onChoose={choose}
          />
        ) : null}
        {resolveError ? (
          <ErrorNotice variant="inline" className="mt-1" detail={resolveError}>
            {t("Could not record your choice. Try again.")}
          </ErrorNotice>
        ) : null}
      </TranscriptNotice>
    </div>
  );
}
