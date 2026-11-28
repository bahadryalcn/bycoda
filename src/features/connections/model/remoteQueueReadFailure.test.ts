import { expect, it } from "vitest";
import { isQueueRecordPending } from "./remoteQueueReadFailure";

it("retries quietly only while the host has no record of the conversation yet", () => {
  expect(isQueueRecordPending("Session not found on this machine")).toBe(true);
  expect(isQueueRecordPending("COMMAND_INVALID: Session not found on this machine.")).toBe(true);
  for (const error of [
    undefined,
    "",
    "RPC_WS_BLOCKED: Native Host connection requires updated authentication, identity or protocol",
    "queue storage unavailable",
    "Request timed out",
  ])
    expect(isQueueRecordPending(error)).toBe(false);
});
