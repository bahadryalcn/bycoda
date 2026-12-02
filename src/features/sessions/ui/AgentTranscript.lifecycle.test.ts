// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

/** Hovers a control until the shared tooltip opens and returns its text (key caps included). */
async function tooltipText(element: HTMLElement): Promise<string> {
  await act(async () => {
    element.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 520));
  });
  const text = document.querySelector('[role="tooltip"]')?.textContent ?? "";
  await act(async () => {
    element.dispatchEvent(new Event("pointerout", { bubbles: true }));
  });
  return text;
}

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("refreshes every historical Edit from here action when idle eligibility changes", async () => {
  const blocks: Block[] = Array.from({ length: 3 }, (_, index): Block[] => [
    { id: `user-${index}`, role: "user", text: `Request ${index}` },
    { id: `answer-${index}`, role: "assistant", text: `Answer ${index}` },
  ]).flat();
  const onRewindMessage = vi.fn();
  const buttons = () => [
    ...host.querySelectorAll<HTMLButtonElement>('[aria-label="Edit from here"]'),
  ];
  const renderEligibility = async (eligible: boolean) =>
    act(async () =>
      root.render(
        createElement(AgentTranscript, {
          blocks,
          busy: false,
          onRewindMessage,
          canRewindMessage: () => eligible,
        }),
      ),
    );
  await renderEligibility(false);
  expect(buttons()).toHaveLength(3);
  expect(buttons().every((button) => button.getAttribute("aria-disabled") === "true")).toBe(true);
  // No block identity, busy state or action callback changes: only a completed
  // preparation/permission check makes the existing messages rewindable.
  await renderEligibility(true);
  expect(buttons().every((button) => button.getAttribute("aria-disabled") !== "true")).toBe(true);
  await act(async () => buttons()[1].click());
  expect(onRewindMessage).toHaveBeenCalledExactlyOnceWith(blocks[2], "edit");
  await renderEligibility(false);
  expect(buttons().every((button) => button.getAttribute("aria-disabled") === "true")).toBe(true);
});

it("reveals a remote page whose callback resolves before its blocks reach React", async () => {
  const latest: Block[] = [{ id: "latest", role: "user", text: "Latest message" }];
  let resolve!: (count: number) => void;
  const load = vi.fn(
    () =>
      new Promise<number>((done) => {
        resolve = done;
      }),
  );
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: latest,
        remoteHistoryHasMore: true,
        onLoadRemoteHistory: load,
      }),
    ),
  );
  const scroller = host.querySelector<HTMLElement>(".agent-transcript")!;
  act(() => scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true })));
  expect(load).toHaveBeenCalledOnce();
  await act(async () => resolve(20));
  const older: Block[] = Array.from({ length: 20 }, (_, index) => ({
    id: `older-${index}`,
    role: "user",
    text: `Older message ${index}`,
  }));
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [...older, ...latest],
        remoteHistoryHasMore: false,
        onLoadRemoteHistory: load,
      }),
    ),
  );
  expect(host.textContent).toContain("Older message 0");
  expect(load).toHaveBeenCalledOnce();
});

it("clears old owner handles before publishing to a new pooled-transcript owner", async () => {
  const first = vi.fn();
  const next = vi.fn();
  const blocks: Block[] = [{ id: "user", role: "user", text: "Message" }];
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks,
        onJumpToBottomReady: first,
        onRevealReady: first,
        onNavigateReady: first,
      }),
    ),
  );
  expect(first.mock.calls.every(([callback]) => typeof callback === "function")).toBe(true);
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks,
        onJumpToBottomReady: next,
        onRevealReady: next,
        onNavigateReady: next,
      }),
    ),
  );
  expect(first.mock.calls.slice(-3)).toEqual([[null], [null], [null]]);
  expect(next.mock.calls.every(([callback]) => typeof callback === "function")).toBe(true);
  await act(async () => root.unmount());
  expect(next.mock.calls.slice(-3)).toEqual([[null], [null], [null]]);
});

const footerButton = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === name,
  );

it("returns an uncertain follow-up to the message box only once the turn ended", async () => {
  const followUpDelivery = "uncertain" as const;
  const block: Block = {
    id: "recoverable",
    role: "user",
    text: "Change direction",
    draft: true,
    followUpDelivery,
  };
  const onEditDraft = vi.fn();
  const render = (busy: boolean) =>
    root.render(createElement(AgentTranscript, { blocks: [block], busy, onEditDraft }));
  await act(async () => render(true));
  const putBack = footerButton("Put in message box")!;
  expect(putBack.getAttribute("aria-disabled")).toBe("true");
  expect(await tooltipText(putBack)).toContain("Wait for the active turn to finish");
  await act(async () => putBack.click());
  expect(onEditDraft).not.toHaveBeenCalled();
  await act(async () => render(false));
  expect(putBack.getAttribute("aria-disabled")).not.toBe("true");
  expect(
    putBack.parentElement?.parentElement?.querySelector('[role="status"]')?.textContent,
  ).toContain("May have been delivered");
  await act(async () => putBack.click());
  expect(onEditDraft).toHaveBeenCalledExactlyOnceWith(block);
});

it("keeps the controls of a draft someone else wrote during a running turn", async () => {
  const block: Block = {
    id: "draft",
    role: "user",
    text: "An agent's draft",
    draft: true,
    agentText: true,
  };
  const onSendDraft = vi.fn();
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [block],
        busy: true,
        onSendDraft,
        onRemoveDraft: vi.fn(),
      }),
    ),
  );
  const send = footerButton("Send draft")!;
  expect(send.getAttribute("aria-disabled")).not.toBe("true");
  expect(footerButton("Remove draft")!.disabled).toBe(false);
  await act(async () => send.click());
  expect(onSendDraft).toHaveBeenCalledExactlyOnceWith(block);
});

it("catches up hidden text and callbacks on activation without a custom comparator", async () => {
  const original: Block[] = [{ id: "prompt", role: "user", text: "Original" }];
  const ready = vi.fn();
  await act(async () =>
    root.render(createElement(AgentTranscript, { blocks: original, visible: true })),
  );
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [{ ...original[0], text: "Changed while hidden" }],
        visible: false,
        onNavigateReady: ready,
      }),
    ),
  );
  await act(async () =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [{ ...original[0], text: "Latest visible text" }],
        visible: true,
        onNavigateReady: ready,
      }),
    ),
  );
  expect(host.textContent).toContain("Latest visible text");
  expect(host.querySelector<HTMLElement>(".agent-transcript")?.style.display).not.toBe("none");
  expect(ready).toHaveBeenLastCalledWith(expect.any(Function));
});
