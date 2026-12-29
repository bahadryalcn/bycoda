import { expect, it } from "vitest";
import { activeQueueFeedback, isDuplicateDeliveryFeedback } from "./queueFeedback";

it("keeps undo and remove errors visible until the removal notice or row leaves", () => {
  const undoError = {
    error: true,
    actionId: "undo:rem-1",
    text: "The queue is being sent elsewhere. Wait and try again.",
  };
  expect(activeQueueFeedback(undoError, "active", false, [], ["rem-1"])).toEqual(undoError);
  expect(activeQueueFeedback(undoError, "active", false, [], [])).toBeUndefined();

  const removeError = {
    error: true,
    actionId: "remove:row-1",
    text: "Could not remove queued message.",
  };
  const row = { id: "row-1" } as any;
  expect(activeQueueFeedback(removeError, "active", false, [row], [])).toEqual(removeError);
  expect(activeQueueFeedback(removeError, "active", false, [], [])).toBeUndefined();

  const sendNextError = {
    error: true,
    actionId: "send-next",
    text: "Could not resume.",
  };
  expect(activeQueueFeedback(sendNextError, "restored", false, [row], [])).toEqual(sendNextError);
  expect(activeQueueFeedback(sendNextError, "active", false, [row], [])).toBeUndefined();
  expect(activeQueueFeedback(sendNextError, "restored", false, [], [])).toBeUndefined();
});

it("deduplicates only a visible delivery error for the matching send action and row", () => {
  const rows = [{ id: "row-a" }, { id: "row-b" }];
  const waitingA = { messageId: "row-a", stage: "waiting" as const, detail: "Host busy" };
  const acceptedA = { messageId: "row-a", stage: "accepted" as const };
  expect(
    isDuplicateDeliveryFeedback(
      { error: true, actionId: "row-a", text: "Host busy" },
      waitingA,
      rows,
    ),
  ).toBe(true);
  expect(
    isDuplicateDeliveryFeedback(
      { error: true, actionId: "send-next", text: "Host busy" },
      waitingA,
      rows,
    ),
  ).toBe(true);
  // A different error on the same row (e.g. restored row with an old waiting notice, then Send
  // next refused because of an open edit) must never be hidden.
  expect(
    isDuplicateDeliveryFeedback(
      { error: true, actionId: "send-next", text: "Finish editing the queued message first." },
      waitingA,
      rows,
    ),
  ).toBe(false);
  expect(
    isDuplicateDeliveryFeedback(
      { error: true, actionId: "row-a", text: "Finish editing the queued message first." },
      waitingA,
      rows,
    ),
  ).toBe(false);
  expect(
    isDuplicateDeliveryFeedback(
      { error: true, actionId: "send-next", text: "Host busy" },
      { messageId: "row-a", stage: "waiting" as const },
      rows,
    ),
  ).toBe(false);
  expect(
    isDuplicateDeliveryFeedback(
      { error: true, actionId: "row-a", text: "Host busy" },
      waitingA,
      rows,
      false,
    ),
  ).toBe(false);
  expect(
    isDuplicateDeliveryFeedback(
      { error: true, actionId: "remove:row-b", text: "Remove failed" },
      waitingA,
      rows,
    ),
  ).toBe(false);
  expect(
    isDuplicateDeliveryFeedback(
      { error: true, actionId: "remove:row-a", text: "Remove failed" },
      waitingA,
      rows,
    ),
  ).toBe(false);
  expect(
    isDuplicateDeliveryFeedback(
      { error: true, actionId: "undo:rem-1", text: "Undo failed" },
      acceptedA,
      rows,
    ),
  ).toBe(false);
  expect(
    isDuplicateDeliveryFeedback(
      { error: true, actionId: "row-a", text: "Steer failed" },
      acceptedA,
      rows,
    ),
  ).toBe(false);
});
