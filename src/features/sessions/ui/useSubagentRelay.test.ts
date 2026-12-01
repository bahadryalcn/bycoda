// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import type { SubagentMessageOutcome, SubagentMessageRequest } from "../model/subagentRelay";
import type { RelayStorage } from "../model/subagentRelayStore";
import { useSubagentRelay } from "./useSubagentRelay";

vi.mock("../model/subagentRelayStore", () => ({ savedRelays: undefined }));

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
/** What the Host has saved. It outlives the pane, so a new root is a reload. */
let saved: { sessionId: string; request: SubagentMessageRequest }[] = [];
const storage = {
  find: vi.fn<RelayStorage["find"]>(),
  save: vi.fn<RelayStorage["save"]>(),
  remove: vi.fn<RelayStorage["remove"]>(),
};
function Harness(props: Parameters<typeof useSubagentRelay>[0]) {
  const current = useSubagentRelay({ ...props, storage });
  useLayoutEffect(() => {
    relay = current;
  });
  return null;
}
beforeEach(() => {
  saved = [];
  storage.find
    .mockReset()
    .mockImplementation(
      async (sessionId, blockId) =>
        saved.find((row) => row.sessionId === sessionId && row.request.blockId === blockId)
          ?.request,
    );
  storage.save.mockReset().mockImplementation(async (sessionId, request) => {
    saved.push({ sessionId, request });
  });
  storage.remove.mockReset().mockImplementation((_sessionId, messageId) => {
    saved = saved.filter((row) => row.request.messageId !== messageId);
  });
});
afterEach(() => {
  act(() => root.unmount());
  root = createRoot(container);
  vi.unstubAllGlobals();
});

function reload() {
  act(() => root.unmount());
  root = createRoot(container);
}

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
  await act(async () => {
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
  expect(saved.map((row) => row.request)).toEqual([deliver.mock.calls[0][0]]);
  write("Changed while sending");
  expect(relay.draft).toBe("  Progress?  ");
  await answer({ state: "held" });
  expect(relay).toMatchObject({ draft: "", status: "held" });
  expect(saved).toEqual([]);
});

it("keeps a refused message with its reason and sends it again under a new id", async () => {
  const { deliver, answer } = delivery();
  render(deliver);
  write("Hello");
  await act(async () => relay.send());
  await answer({ state: "refused", reason: "This subagent changed." });
  expect(relay).toMatchObject({
    draft: "Hello",
    status: "refused",
    reason: "This subagent changed.",
  });
  await act(async () => relay.send());
  const [first, second] = deliver.mock.calls.map(([message]) => message);
  expect(second.messageId).not.toBe(first.messageId);
  await answer({ state: "queued" });
});

it("repeats a message that may have arrived only under its own id", async () => {
  const { deliver, answer } = delivery();
  render(deliver);
  write("Hello");
  await act(async () => relay.send());
  await answer({ state: "unknown", reason: "Connection lost" });
  write("Something else");
  await act(async () => relay.send());
  expect(deliver).toHaveBeenCalledOnce();
  expect(relay).toMatchObject({ draft: "Hello", status: "unknown", reason: "Connection lost" });

  await act(async () => relay.check());
  // A refused check says nothing about the first request.
  await answer({ state: "refused", reason: "No connection" });
  expect(relay).toMatchObject({ draft: "Hello", status: "unknown", reason: "No connection" });

  await act(async () => relay.check());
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
  await act(async () => relay.send());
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

it("sends nothing while blocked, without text or without an address", async () => {
  const { deliver } = delivery();
  render(deliver, agent, true);
  write("Hello");
  await act(async () => relay.send());
  render(deliver, other);
  write("   ");
  await act(async () => relay.send());
  render(deliver, { ...agent, agentRun: { name: "Reviewer", steps: [] } });
  await act(async () => relay.send());
  expect(deliver).not.toHaveBeenCalled();
});

it("repeats a request with its own id after a reload, and then brings back newer text", async () => {
  const { deliver, answer } = delivery();
  render(deliver);
  write("Hello");
  await act(async () => relay.send());
  // The answer to the first request never arrives.
  reload();
  let load!: () => void;
  const listed = new Promise<void>((resolve) => (load = resolve));
  storage.find.mockImplementationOnce(async () => {
    await listed;
    return saved[0].request;
  });
  render(deliver);
  write("Newer text");
  await act(async () => load());
  expect(relay).toMatchObject({ draft: "Hello", status: "unknown" });
  await act(async () => relay.send());
  expect(deliver).toHaveBeenCalledOnce();

  await act(async () => relay.check());
  expect(deliver.mock.calls[1]).toEqual(deliver.mock.calls[0]);
  // The first answer belongs to the closed pane.
  await answer({ state: "unknown", reason: "Connection lost" });
  await answer({ state: "queued" });
  expect(relay).toMatchObject({ draft: "Newer text", status: "queued" });
  expect(saved).toEqual([]);
});

it("sends nothing new while a saved request is not settled, also from another window", async () => {
  const { deliver } = delivery();
  render(deliver);
  await act(async () => {});
  const request = { blockId: "agent-1", agentId: "agent-7", messageId: "first", text: "Hello" };
  saved.push({ sessionId: "parent", request });
  write("Second message");
  await act(async () => relay.send());
  expect(deliver).not.toHaveBeenCalled();
  expect(relay).toMatchObject({ draft: "Hello", status: "unknown" });
  act(() => relay.discard());
  expect(relay.draft).toBe("Second message");
  expect(saved).toEqual([]);
});

it.each(["find", "save"] as const)(
  "sends nothing and keeps the text when %s fails",
  async (step) => {
    const { deliver } = delivery();
    render(deliver);
    await act(async () => {});
    storage[step].mockRejectedValueOnce(new Error("The Host is unavailable."));
    write("Hello");
    await act(async () => relay.send());
    expect(deliver).not.toHaveBeenCalled();
    expect(relay).toMatchObject({
      draft: "Hello",
      status: "refused",
      reason: "The Host is unavailable.",
    });
  },
);

it("removes a definitely refused request, so a reload does not offer it", async () => {
  const { deliver, answer } = delivery();
  render(deliver);
  write("Hello");
  await act(async () => relay.send());
  await answer({ state: "refused", reason: "This subagent changed." });
  expect(saved).toEqual([]);
});
