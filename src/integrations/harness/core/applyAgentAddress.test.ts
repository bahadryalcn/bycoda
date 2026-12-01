import { expect, it } from "vitest";
import { newSession } from "../../../features/sessions/model/session";
import { applyHarnessEvent } from "./apply";

const started = (providerSessionId?: string) =>
  applyHarnessEvent(
    { ...newSession("codex", "/shop"), providerSessionId },
    { type: "tool.started", callId: "spawn", kind: "agent", title: "Review" },
  );
const address = (agentId: string | null) =>
  ({ type: "agent.address", callId: "spawn", agentId }) as const;

it("keeps a subagent's address with its provider session through later updates", () => {
  let session = applyHarnessEvent(started("thread-1"), address("child-1"));
  session = applyHarnessEvent(session, {
    type: "agent.step",
    callId: "spawn",
    stepId: "step",
    kind: "message",
    text: "Reading",
  });
  session = applyHarnessEvent(session, {
    type: "tool.updated",
    callId: "spawn",
    status: "completed",
  });
  expect(session.blocks[0].agentRun?.address).toEqual({
    harness: "codex",
    providerSessionId: "thread-1",
    id: "child-1",
  });
  expect(applyHarnessEvent(session, address("child-1"))).toBe(session);
  // Previews of a long run are clipped in key order, so the address must come before the steps.
  const keys = Object.keys(session.blocks[0].agentRun!);
  expect(keys.indexOf("address")).toBeLessThan(keys.indexOf("steps"));
});

it("clears the address of a row that stands for several subagents", () => {
  const session = applyHarnessEvent(started("thread-1"), address("child-1"));
  expect(applyHarnessEvent(session, address(null)).blocks[0].agentRun?.address).toBeUndefined();
});

it("stores no address without a provider session", () => {
  const session = applyHarnessEvent(started(), address("child-1"));
  expect(session.blocks[0].agentRun?.address).toBeUndefined();
});
