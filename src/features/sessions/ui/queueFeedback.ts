import type { DeliveryProgress } from "../model/deliveryProgress";
import type { MessageQueueStatus, QueuedMessage } from "../model/session";

export type QueueFeedback = { error: boolean; text: string; actionId: string };

export function activeQueueFeedback(
  feedback: QueueFeedback | undefined,
  status: MessageQueueStatus | undefined,
  heldByOtherWindow: boolean,
  messages: QueuedMessage[],
  removalIds: readonly string[] = [],
) {
  if (!feedback?.error || feedback.actionId === "admission") return feedback;
  const resolved =
    feedback.actionId === "resume"
      ? status === "active"
      : feedback.actionId === "send-next"
        ? status === "active" || messages.length === 0
        : feedback.actionId === "takeover"
          ? !heldByOtherWindow
          : feedback.actionId.startsWith("undo:")
            ? !removalIds.includes(feedback.actionId.slice("undo:".length))
            : feedback.actionId.startsWith("remove:")
              ? !messages.some(
                  (message) => message.id === feedback.actionId.slice("remove:".length),
                )
              : !messages.some((message) => message.id === feedback.actionId);
  return resolved ? undefined : feedback;
}

/**
 * Suppresses an inline queue action error only when a visible delivery notice already reports the
 * same send failure text for the same send action and queued row. Different errors on the same row
 * (e.g. an old waiting notice while `Send next` is refused for another reason), unrelated
 * deliveries, or non-send actions never hide active action errors.
 */
export function isDuplicateDeliveryFeedback(
  feedback: QueueFeedback | undefined,
  delivery: Pick<DeliveryProgress, "messageId" | "stage" | "detail" | "queueOnly"> | undefined,
  messages: readonly Pick<QueuedMessage, "id">[],
  deliveryNoticeVisible = true,
  visibleDeliveryText?: string,
): boolean {
  if (!feedback?.error || !delivery) return false;
  if (delivery.stage !== "rejected" && delivery.stage !== "unknown" && delivery.stage !== "waiting")
    return false;
  if (delivery.queueOnly ? !delivery.detail : !deliveryNoticeVisible) return false;
  const sameRow =
    feedback.actionId === delivery.messageId ||
    (feedback.actionId === "send-next" && messages[0]?.id === delivery.messageId);
  if (!sameRow) return false;
  if (!messages.some((row) => row.id === delivery.messageId)) return false;
  const feedbackText = feedback.text.trim();
  if (!feedbackText) return false;
  const visibleText = visibleDeliveryText?.trim();
  const detailText = delivery.detail?.trim();
  return (
    (!!visibleText && visibleText === feedbackText) || (!!detailText && detailText === feedbackText)
  );
}
