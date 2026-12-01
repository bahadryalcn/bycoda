import type { QueuedMessage } from "./session";

/**
 * The rows the queue panel lists. A subagent result waiting for the parent is not the owner's
 * message, so it is never listed while it is simply waiting (any queue status). It is listed
 * when its own delivery needs the owner: unconfirmed or rejected. When the Host holds the queue
 * and owner messages wait behind a result at the head, that result is listed too, because it
 * may be the one a Resume is refused on. Then the owner can see and remove it. A hold with only
 * results says nothing about them (the turn failed or was cut short), so none is listed.
 */
export function queueProblemRows<
  T extends Pick<QueuedMessage, "id" | "author" | "deliveryUnknown">,
>(messages: T[], state: { deliveryProblem?: string; holdDetail?: string }): T[] {
  const held =
    !!state.holdDetail && messages.some((message) => message.author?.kind !== "delegation");
  const shown = messages.filter(
    (message, index) =>
      message.author?.kind !== "delegation" ||
      message.deliveryUnknown ||
      message.id === state.deliveryProblem ||
      (index === 0 && held),
  );
  return shown.length === messages.length ? messages : shown;
}
