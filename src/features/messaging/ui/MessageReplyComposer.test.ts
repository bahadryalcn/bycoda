// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageThread, ThreadMessage } from "../model/messagingTypes";
import {
  readReplyDraft,
  replyDraftKey,
  resetReplyDraftsForTests,
  writeReplyDraftBody,
} from "../model/replyDrafts";
import { MessageReplyComposer } from "./MessageReplyComposer";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));

const thread: MessageThread = {
  id: "t1",
  accountId: "acc",
  provider: "slack",
  title: "#general",
  participants: [],
  preview: "",
  updatedAt: 1,
  unread: false,
};

const sent: ThreadMessage = {
  id: "m1",
  threadId: "t1",
  author: "me",
  body: "Hello",
  at: 2,
  outbound: true,
  attachments: [],
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  resetReplyDraftsForTests();
  vi.mocked(invoke).mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(onSent: (message: ThreadMessage) => void) {
  act(() =>
    root.render(createElement(MessageReplyComposer, { thread, replyAddress: null, onSent })),
  );
}

async function pressSend() {
  const field = container.querySelector("textarea");
  if (!field) throw new Error("no textarea");
  await act(async () => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
    );
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("MessageReplyComposer", () => {
  it("preserves a newer remounted draft when the earlier send succeeds", async () => {
    const key = replyDraftKey("acc", "t1");
    writeReplyDraftBody(key, "Submitted reply");
    let finish!: (message: ThreadMessage) => void;
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const onSent = vi.fn();
    render(onSent);
    await pressSend();
    act(() => root.render(null));
    render(onSent);
    const field = container.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field,
        "New unsent reply 👩🏽‍💻",
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => finish(sent));
    expect(readReplyDraft(key).body).toBe("New unsent reply 👩🏽‍💻");
    expect(field.value).toBe("New unsent reply 👩🏽‍💻");
    act(() => root.render(null));
    render(onSent);
    expect(container.querySelector("textarea")?.value).toBe("New unsent reply 👩🏽‍💻");
    expect(onSent).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledOnce();
  });
  it.each([
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 },
  ])("does not send while IME owns Enter: %j", async (ime) => {
    writeReplyDraftBody(replyDraftKey("acc", "t1"), "Unsent 日本語");
    render(vi.fn());
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      isComposing: ime.isComposing,
    });
    Object.defineProperty(event, "keyCode", { value: ime.keyCode });
    await act(async () => {
      container.querySelector("textarea")!.dispatchEvent(event);
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(container.querySelector("textarea")?.value).toBe("Unsent 日本語");
  });
  it("keeps the draft on failure and retries with the same request id", async () => {
    const key = replyDraftKey("acc", "t1");
    writeReplyDraftBody(key, "Hello");
    vi.mocked(invoke).mockRejectedValueOnce(new Error("network down")).mockResolvedValueOnce(sent);
    const onSent = vi.fn();
    render(onSent);

    await pressSend();
    expect(container.textContent).toContain("The reply was not sent.");
    // The raw failure sits behind the Details popover.
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label^="Details"]');
    await act(async () => trigger?.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("network down");
    expect(container.querySelector("textarea")?.value).toBe("Hello");
    expect(onSent).not.toHaveBeenCalled();

    await pressSend();
    expect(onSent).toHaveBeenCalledWith(sent);
    const calls = vi.mocked(invoke).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toBe("messaging_reply");
    const first = calls[0][1] as { requestId: string; body: string };
    const second = calls[1][1] as { requestId: string; body: string };
    expect(first.body).toBe("Hello");
    expect(second.requestId).toBe(first.requestId);
    expect(container.querySelector("textarea")?.value).toBe("");
    expect(readReplyDraft(key).body).toBe("");
  });

  it("surfaces uncertain delivery instead of claiming unsent on a timed-out send and keeps the draft on retry", async () => {
    const key = replyDraftKey("acc", "t1");
    writeReplyDraftBody(key, "Check before retry");
    const timeoutMessage =
      "Microsoft Teams did not answer in time. The message may already have been sent; check the conversation before sending it again.";
    vi.mocked(invoke).mockRejectedValueOnce(new Error(timeoutMessage)).mockResolvedValueOnce(sent);
    const onSent = vi.fn();
    act(() =>
      root.render(
        createElement(MessageReplyComposer, {
          thread: { ...thread, provider: "teams", title: "Design sync" },
          replyAddress: null,
          onSent,
        }),
      ),
    );

    await pressSend();
    expect(container.textContent).toContain(
      "The reply may already have been sent. Check the conversation before trying again.",
    );
    expect(container.textContent).not.toContain("The reply was not sent.");
    expect(container.querySelector("textarea")?.value).toBe("Check before retry");
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Try again",
    )!;
    expect(retry).toBeDefined();
    await act(async () => {
      retry.click();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(onSent).toHaveBeenCalledWith(sent);
    const calls = vi.mocked(invoke).mock.calls;
    expect(calls).toHaveLength(2);
    expect((calls[1][1] as { requestId: string }).requestId).toBe(
      (calls[0][1] as { requestId: string }).requestId,
    );
    expect(container.querySelector("textarea")?.value).toBe("");
    expect(readReplyDraft(key).body).toBe("");
  });

  it("shows no destination hint for chat providers, and an email address only when the header lacks it", () => {
    render(vi.fn());
    expect(container.textContent).not.toContain("#general");
    expect(container.textContent).not.toContain("Sends to");
    act(() =>
      root.render(
        createElement(MessageReplyComposer, {
          thread: { ...thread, provider: "teams", title: "Design sync" },
          replyAddress: null,
          onSent: vi.fn(),
        }),
      ),
    );
    expect(container.textContent).not.toContain("Sends to");
    expect(container.textContent).not.toContain("Design sync");
    act(() =>
      root.render(
        createElement(MessageReplyComposer, {
          thread: { ...thread, provider: "email", participants: ["Ada <ada@example.com>"] },
          replyAddress: "ada@example.com",
          onSent: vi.fn(),
        }),
      ),
    );
    expect(container.textContent).not.toContain("Reply to ada@example.com");
    act(() =>
      root.render(
        createElement(MessageReplyComposer, {
          thread: { ...thread, provider: "email", participants: ["Ada"] },
          replyAddress: "ada@example.com",
          onSent: vi.fn(),
        }),
      ),
    );
    expect(container.textContent).toContain("Reply to ada@example.com");
  });

  it("does not send an empty draft", async () => {
    render(vi.fn());
    await pressSend();
    expect(invoke).not.toHaveBeenCalled();
  });
});
