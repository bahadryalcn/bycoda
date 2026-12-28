// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

let root: Root;
let host: HTMLDivElement;
let reveal: ((id: string) => boolean) | null;
let jump: (() => void) | null;
const conversation = (): Block[] =>
  Array.from({ length: 200 }, (_, index): Block[] => [
    { id: `u-${index}`, role: "user", text: `Question ${index}` },
    ...(index === 90
      ? [
          {
            id: "pending",
            role: "tool" as const,
            text: "echo approval",
            tool: { kind: "shell" as const, status: "pending" as const },
            approval: { requestId: 1 },
          },
        ]
      : []),
    { id: `a-${index}`, role: "assistant", text: `Answer ${index}` },
  ]).flat();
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
  reveal = null;
  jump = null;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function render(blocks: Block[], busy = true) {
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks,
        busy,
        onApproval: vi.fn(),
        onRevealReady: (value) => {
          reveal = value;
        },
        onJumpToBottomReady: (value) => {
          jump = value;
        },
      }),
    ),
  );
}

it("keeps pending approval and live output mounted outside bounded historical window", () => {
  render(conversation());
  act(() => {
    expect(reveal?.("u-0")).toBe(true);
  });
  expect(host.querySelectorAll("[data-transcript-turn]")).toHaveLength(62);
  expect(host.querySelector('[data-transcript-turn="u-0"]')).not.toBeNull();
  expect(host.querySelector('[data-transcript-turn="u-90"]')?.textContent).toContain(
    "Open this request in its conversation to respond.",
  );
  expect(host.querySelector('[data-transcript-turn="u-199"]')).not.toBeNull();
  expect(host.textContent).toContain("Load newer messages");
  expect(
    [...host.querySelectorAll("button")].some((button) =>
      button.textContent?.includes("Jump to latest"),
    ),
  ).toBe(true);
  act(() => jump?.());
  expect(host.querySelector('[data-transcript-turn="u-0"]')).toBeNull();
  expect(host.querySelector('[data-transcript-turn="u-199"]')).not.toBeNull();
  // Twenty tail turns plus the still unresolved original approval, never a hidden permission action.
  expect(host.querySelectorAll("[data-transcript-turn]")).toHaveLength(21);
});

it("offers only the live jump when the last turn is already shown below the history page", () => {
  render(conversation().slice(0, 122));
  act(() => reveal?.("u-0"));

  expect(host.querySelectorAll("[data-transcript-turn]")).toHaveLength(61);
  expect(host.querySelector('[data-transcript-turn="u-60"]')).not.toBeNull();
  expect(host.textContent).toContain("Jump to latest");
  expect(host.textContent).not.toContain("Load newer messages");
});

/** Gives the scroller a real range, so scroll events decide whether the reader follows the end. */
function scrollable() {
  const scroller = host.querySelector<HTMLDivElement>(".agent-transcript")!;
  let top = 2600;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => 3000 },
    clientHeight: { get: () => 400 },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, 2600));
      },
    },
  });
  const scrollTo = (value: number) =>
    act(() => {
      scroller.scrollTop = value;
      scroller.dispatchEvent(new Event("scroll"));
    });
  return {
    leave: () => {
      act(() => {
        scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      });
      scrollTo(1500);
    },
    returnToEnd: () => {
      scrollTo(2000);
      scrollTo(2600);
    },
  };
}
/** From turn 30 on, subagent messages start the turns: unlike a prompt, they never move the reader. */
const exchange = (index: number): Block[] => [
  {
    id: `u-${index}`,
    role: "user",
    text: `Question ${index}`,
    ...(index >= 30
      ? {
          author: {
            kind: "delegation" as const,
            runId: `run-${index}`,
            title: "Docs",
            reason: "message" as const,
          },
        }
      : {}),
  },
  { id: `a-${index}`, role: "assistant", text: `Answer ${index}` },
];
const exchanges = (count: number) => Array.from({ length: count }, (_, i) => exchange(i)).flat();

it("shows every newer turn once the reader is back at the live end", () => {
  render(exchanges(30));
  const reader = scrollable();
  reader.leave();
  // Several runs start while the reader is above, so the ones between are not mounted.
  render(exchanges(31));
  render(exchanges(33));
  expect(host.textContent).toContain("Load newer messages");
  reader.returnToEnd();
  expect(host.textContent).not.toContain("Load newer messages");
  expect(host.textContent).not.toContain("Jump to latest");
  expect(host.querySelector('[data-transcript-turn="u-31"]')).not.toBeNull();
  // The window follows new turns again.
  render(exchanges(36));
  expect(host.textContent).not.toContain("Jump to latest");
  expect(host.querySelector('[data-transcript-turn="u-34"]')).not.toBeNull();
});

it("keeps the history page when its end does not show the latest turn", () => {
  render(conversation().slice(0, 160), false);
  const reader = scrollable();
  act(() => reveal?.("u-0"));
  reader.leave();
  reader.returnToEnd();
  expect(host.querySelector('[data-transcript-turn="u-0"]')).not.toBeNull();
  expect(host.textContent).toContain("Load newer messages");
  expect(host.textContent).toContain("Jump to latest");
});

it("follows new turns after the reader opened an earlier page and came back", () => {
  render(exchanges(30));
  const reader = scrollable();
  act(() => reveal?.("u-0"));
  reader.leave();
  expect(host.querySelector('[data-transcript-turn="u-0"]')).not.toBeNull();
  reader.returnToEnd();
  render(exchanges(64));
  expect(host.textContent).not.toContain("Load newer messages");
  expect(host.textContent).not.toContain("Jump to latest");
  expect(host.querySelector('[data-transcript-turn="u-62"]')).not.toBeNull();
});

it("retains a reader's selected historical DOM while latest output arrives", () => {
  const blocks = conversation();
  render(blocks);
  act(() => reveal?.("u-0"));
  const original = host.querySelector<HTMLElement>('[data-transcript-turn="u-0"]')!;
  const range = document.createRange();
  range.selectNodeContents(original);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  render([
    ...blocks,
    { id: "u-200", role: "user", text: "Next question" },
    { id: "a-200", role: "assistant", text: "Streaming" },
  ]);
  expect(host.querySelector('[data-transcript-turn="u-0"]')).toBe(original);
  expect(selection.toString()).toContain("Question 0");
  expect(original.querySelector('[aria-label="Copy message"]')).not.toBeNull();
  expect(host.querySelector('[data-transcript-turn="u-200"]')).not.toBeNull();
  selection.removeAllRanges();
});
