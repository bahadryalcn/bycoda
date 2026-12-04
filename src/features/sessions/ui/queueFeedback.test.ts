import { expect, it } from "vitest";
import { activeQueueFeedback } from "./queueFeedback";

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
});
