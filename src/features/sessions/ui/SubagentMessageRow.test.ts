// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { subagentRelayPrompt, type SubagentMessageAuthor } from "../model/subagentRelay";
import { QueuedSubagentMessageRow, SubagentMessageRow } from "./SubagentMessageRow";

const author: SubagentMessageAuthor = {
  kind: "subagent",
  name: "Reviewer",
  blockId: "row",
  address: { harness: "codex", providerSessionId: "thread", id: "child" },
  reason: "message",
};
const text = subagentRelayPrompt(author, "Check $shop");
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows the owner's text in the queue, which can only be removed", () => {
  const onRemove = vi.fn();
  act(() =>
    root.render(
      createElement(QueuedSubagentMessageRow, {
        message: { id: "queued", text, attachments: [], author },
        itemRef: () => {},
        disabled: false,
        onRemove,
      }),
    ),
  );
  expect(container.textContent).toContain("Message for Reviewer · Check $shop");
  expect(container.textContent).not.toContain("Pass the user's message");
  const buttons = container.querySelectorAll("button");
  expect(buttons).toHaveLength(1);
  act(() => buttons[0].click());
  expect(onRemove).toHaveBeenCalledOnce();
});

it("names the subagent in the transcript without the request's instructions", () => {
  act(() =>
    root.render(
      createElement(SubagentMessageRow, { block: { id: "sent", role: "user", text, author } }),
    ),
  );
  expect(container.textContent).toContain("Message for Reviewer");
  expect(container.textContent).not.toContain("Pass the user's message");
});
