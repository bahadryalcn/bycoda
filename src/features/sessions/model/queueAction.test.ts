import { expect, it } from "vitest";
import { canSendQueueMessage } from "./queueAction";

const state = { blocked: false, busy: true, steerSupported: false, route: "join" as const };
it("waits for idle when mid-turn input is unsupported", () => {
  expect(canSendQueueMessage({}, state)).toBe(false);
  expect(canSendQueueMessage({}, { ...state, busy: false })).toBe(true);
});
it("keeps a waiting row's Steer pressable despite unavailable mid-turn input", () => {
  const route = "wait" as const;
  expect(canSendQueueMessage({}, { ...state, route })).toBe(true);
  expect(canSendQueueMessage({ deliveryUnknown: true }, { ...state, route })).toBe(false);
  expect(canSendQueueMessage({}, { ...state, route, blocked: true })).toBe(false);
  expect(canSendQueueMessage({ intent: "plan" }, { ...state, route })).toBe(false);
});
