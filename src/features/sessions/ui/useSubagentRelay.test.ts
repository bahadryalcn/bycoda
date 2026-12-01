// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import type { SubagentMessageOutcome, SubagentMessageRequest } from "../model/subagentRelay";
import { useSubagentRelay } from "./useSubagentRelay";

const agent: Block = {
  id: "agent-1",
  role: "tool",
  text: "Review",
  tool: { callId: "spawn-1", kind: "agent", status: "in_progress" },
  agentRun: {
    name: "Reviewer",
    steps: [],
    address: { harness: "claude", providerSessionId: "main-1", id: "agent-7" },
  },
};
const other: Block = { ...agent, id: "other" };
const container = document.createElement("div");
let root = createRoot(container);
let relay: ReturnType<typeof useSubagentRelay>;
function Harness(props: Parameters<typeof useSubagentRelay>[0]) {
  const current = useSubagentRelay(props);
  useLayoutEffect(() => {
    relay = current;
  });
  return null;
}
afterEach(() => {
  act(() => root.unmount());
  root = createRoot(container);
  vi.unstubAllGlobals();
});

/** Each request waits until the test answers it. */
function delivery() {
  const answers: Array<(outcome: SubagentMessageOutcome) => void> = [];
  const deliver = vi.fn(
    (_message: SubagentMessageRequest) =>
      new Promise<SubagentMessageOutcome>((resolve) => answers.push(resolve)),
  );
  return {
    deliver,
    answer: (outcome: SubagentMessageOutcome) => act(async () => answers.shift()!(outcome)),
  };
}
function render(
  deliver: Parameters<typeof useSubagentRelay>[0]["deliver"],
  block = agent,
  blocked = false,
  sessionId = "parent",
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  act(() => root.render(createElement(Harness, { sessionId, block, blocked, deliver })));
}
const write = (text: string) => act(() => relay.setDraft(text));

it("sends the exact text once and clears it when the request was added", async () => {
  const { deliver, answer } = delivery();
  render(deliver);
  write("  Progress?  ");
  act(() => {
    relay.send();
    relay.send();
  });
  expect(deliver).toHaveBeenCalledExactlyOnceWith({
    blockId: "agent-1",
    agentId: "agent-7",
    messageId: expect.any(String),
    text: "  Progress?  ",
  });
  expect(relay.status).toBe("sending");
  write("Changed while sending");
  expect(relay.draft).toBe("  Progress?  ");
  await answer({ state: "held" });
  expect(relay).toMatchObject({ draft: "", status: "held" });
});

it("keeps a refused message with its reason and sends it again under a new id", async () => {
  const { deliver, answer } = delivery();
  render(deliver);
  write("Hello");
  act(() => relay.send());
  await answer({ state: "refused", reason: "This subagent changed." });
  expect(relay).toMatchObject({
    draft: "Hello",
    status: "refused",
    reason: "This subagent changed.",
  });
  act(() => relay.send());
  const [first, second] = deliver.mock.calls.map(([message]) => message);
  expect(second.messageId).not.toBe(first.messageId);
  await answer({ state: "queued" });
});

it("repeats a message that may have arrived only under its own id", async () => {
  const { deliver, answer } = delivery();
  render(deliver);
  write("Hello");
  act(() => relay.send());
  await answer({ state: "unknown", reason: "Connection lost" });
  write("Something else");
  act(() => relay.send());
  expect(deliver).toHaveBeenCalledOnce();
  expect(relay).toMatchObject({ draft: "Hello", status: "unknown", reason: "Connection lost" });

  act(() => relay.check());
  // A refused check says nothing about the first request.
  await answer({ state: "refused", reason: "No connection" });
  expect(relay).toMatchObject({ draft: "Hello", status: "unknown", reason: "No connection" });

  act(() => relay.check());
  await answer({ state: "queued" });
  expect(relay).toMatchObject({ draft: "", status: "queued" });
  expect(deliver.mock.calls[1]).toEqual(deliver.mock.calls[0]);
  expect(deliver.mock.calls[2]).toEqual(deliver.mock.calls[0]);
});

it("treats a thrown send as unknown and can discard its text", async () => {
  const deliver = vi.fn(async () => {
    throw new Error("offline");
  });
  render(deliver);
  write("Hello");
  await act(async () => relay.send());
  expect(relay).toMatchObject({ draft: "Hello", status: "unknown", reason: "offline" });
  act(() => relay.discard());
  expect(relay.draft).toBe("");
  expect(relay.status).toBeUndefined();
});

it("keeps each agent's text and gives a late answer to the agent it was for", async () => {
  const { deliver, answer } = delivery();
  render(deliver);
  write("First");
  act(() => relay.send());
  render(deliver, other);
  write("Second");
  await answer({ state: "refused", reason: "Archived" });
  expect(relay).toMatchObject({ draft: "Second" });
  expect(relay.status).toBeUndefined();
  render(deliver);
  expect(relay).toMatchObject({ draft: "First", status: "refused" });
  render(deliver, agent, false, "another-session");
  expect(relay.draft).toBe("");
});

it("sends nothing while blocked, without text or without an address", () => {
  const { deliver } = delivery();
  render(deliver, agent, true);
  write("Hello");
  act(() => relay.send());
  render(deliver, other);
  write("   ");
  act(() => relay.send());
  render(deliver, { ...agent, agentRun: { name: "Reviewer", steps: [] } });
  act(() => relay.send());
  expect(deliver).not.toHaveBeenCalled();
});
