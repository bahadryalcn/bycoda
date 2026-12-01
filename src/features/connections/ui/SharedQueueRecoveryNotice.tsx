import type { ComponentProps } from "react";
import { InlineError } from "../../../shared/ui/InlineError";
import { useState, useSyncExternalStore } from "react";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { errorText } from "../../../shared/lib/errors";
import { DeliveryReviewChoice } from "../../sessions/public/DeliveryReviewChoice";
import { resumeSharedLocalQueue, useLocalSharedQueueClient } from "../model/useSharedLocalQueues";
import { t, useLocale } from "../../../shared/i18n";
import {
  useDeliveryReviewRequest,
  useLateSettlementPossible,
} from "../../sessions/public/deliveryReview";
import {
  readDeliveryProgress,
  updateDeliveryProgress,
} from "../../sessions/public/deliveryProgress";

const empty = { recovery: undefined as string | undefined, error: undefined as string | undefined };
const subscribe = () => () => {};

/** Recovery is a decision about prior delivery, never permission to replay a request. */
export function SharedQueueRecoveryNotice({ sessionId }: { sessionId: string }) {
  useLocale();
  const client = useLocalSharedQueueClient(sessionId);
  const state = useSyncExternalStore<{
    recovery?: string;
    recoveryAuthor?: ComponentProps<typeof DeliveryReviewChoice>["author"];
    error?: string;
  }>(client?.subscribe ?? subscribe, client?.snapshot ?? (() => empty));
  const focusRequest = useDeliveryReviewRequest(sessionId);
  const lateSettlement = useLateSettlementPossible(sessionId);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState<{ message: string; details?: string }>();
  if (!client || !state.recovery) return null;
  const choose = async (outcome: "delivered" | "retry" | "keep" | "discard") => {
    if (working) return;
    setWorking(true);
    setFailed(undefined);
    const recoveryId = client.snapshot().queue.claim?.id;
    try {
      // Delivered and discarded both take the row out; neither sends it again.
      await client.resolveRecovery(outcome === "delivered" || outcome === "discard");
      // "Send again" is the owner saying it never arrived: keep the row and let the queue drain.
      if (outcome === "retry" && (await resumeSharedLocalQueue(sessionId)) === "late") {
        setFailed({
          message: t(
            "The provider has not answered yet and may still deliver this message. Wait for the answer, or stop the turn.",
          ),
        });
        return;
      }
      const progress = recoveryId ? readDeliveryProgress(sessionId, recoveryId) : undefined;
      if (progress && outcome !== "retry")
        updateDeliveryProgress(
          sessionId,
          progress,
          outcome === "keep" ? "rejected" : "accepted",
          outcome === "delivered"
            ? t("Marked as delivered. The message was not sent again.")
            : outcome === "discard"
              ? t("Discarded. The message was not sent.")
              : t("The queue is paused. Resume it only after checking the conversation."),
        );
    } catch (reason) {
      setFailed({ message: t("Could not record this choice."), details: errorText(reason) });
    } finally {
      setWorking(false);
    }
  };
  return (
    <Disclosure
      key={focusRequest}
      defaultOpen={focusRequest > 0}
      variant="plain"
      size="sm"
      className="shrink-0"
      summary={t("Delivery unconfirmed · Review")}
    >
      <DeliveryReviewChoice
        text={state.recovery}
        working={working}
        lateSettlement={lateSettlement}
        author={state.recoveryAuthor}
        focusRequest={focusRequest}
        onChoose={(outcome) => void choose(outcome)}
      />
      {failed ? (
        <InlineError className="mt-1" details={failed.details}>
          {failed.message}
        </InlineError>
      ) : null}
    </Disclosure>
  );
}
