import { expect, it, vi } from "vitest";
import { sessionExecutionClient } from "./sessionExecutionClient";
import type { SessionAccess } from "./sessionAccess";

it("dispatches ordinary and Stop commands straight to the Host access", async () => {
  const dispatch = vi.fn(async (command: { commandId: string }) => ({
    commandId: command.commandId,
  }));
  const client = sessionExecutionClient("env", { dispatch } as unknown as SessionAccess);
  await client.dispatchCommand({
    type: "send",
    commandId: "send",
    sessionId: "s",
    text: "hello",
  });
  await client.dispatchCommand({ type: "cancel", commandId: "stop", sessionId: "s", runId: "r" });
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls.map(([command]) => command.commandId)).toEqual(["send", "stop"]);
});
