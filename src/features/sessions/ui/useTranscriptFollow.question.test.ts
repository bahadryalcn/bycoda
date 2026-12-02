// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerQuestionCard } from "./transcriptQuestion";
import { useTranscriptFollow, type TranscriptFollow } from "./useTranscriptFollow";

/**
 * A scroller whose geometry the test owns: a 400px window over content whose open question
 * starts at `cardTop` (in scrolled content) and is `cardHeight` tall.
 */
const layout = { clientHeight: 400, scrollHeight: 2000, cardTop: 1500, cardHeight: 500 };
let top = 0;
/** Every observer the hooks create, in creation order; a layout change notifies all of them. */
let observers: (() => void)[] = [];
let root: Root;
let container: HTMLDivElement;
let scroller: HTMLDivElement;
let card: HTMLDivElement;
let follow: TranscriptFollow | undefined;
let unregister: () => void;

function Probe() {
  follow = useTranscriptFollow({ visible: true, lastUserId: undefined, anchorTurn: false });
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(() => callback([], this as unknown as ResizeObserver));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.assign(layout, { clientHeight: 400, scrollHeight: 2000, cardTop: 1500, cardHeight: 500 });
  top = 0;
  observers = [];
  scroller = document.createElement("div");
  scroller.className = "agent-transcript";
  const content = document.createElement("div");
  content.setAttribute("data-transcript-content", "");
  card = document.createElement("div");
  card.setAttribute("data-transcript-question", "");
  card.append(document.createElement("textarea"));
  content.append(card);
  scroller.append(content);
  document.body.append(scroller);
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, layout.scrollHeight - layout.clientHeight));
    },
  });
  vi.spyOn(scroller, "clientHeight", "get").mockImplementation(() => layout.clientHeight);
  vi.spyOn(scroller, "scrollHeight", "get").mockImplementation(() => layout.scrollHeight);
  vi.spyOn(scroller, "getBoundingClientRect").mockImplementation(
    () => ({ top: 0, height: layout.clientHeight }) as DOMRect,
  );
  vi.spyOn(card, "getBoundingClientRect").mockImplementation(
    () => ({ top: layout.cardTop - top, height: layout.cardHeight }) as DOMRect,
  );
  unregister = registerQuestionCard(scroller, card);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  unregister();
  container.remove();
  scroller.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  act(() => root.render(createElement(Probe)));
  act(() => follow!.setScroller(scroller));
}
/** The layout changed (text streamed, the card grew); the observer reports it. */
function relayout(change: Partial<typeof layout>) {
  Object.assign(layout, change);
  act(() => observers.forEach((notify) => notify()));
}

describe("following the end with an open question", () => {
  it("shows the end of a card that fits the window", () => {
    Object.assign(layout, { cardHeight: 100, cardTop: 1840 });
    mount();
    expect(top).toBe(1600);
  });

  it("shows the start of a card taller than the window, not its end", () => {
    mount();
    // 1500 - 8: the first line with a little air, though the end of the chat is at 1600.
    expect(top).toBe(1492);
    // Streamed text above the card moves it down; the view follows the card's start.
    relayout({ scrollHeight: 2100, cardTop: 1600 });
    expect(top).toBe(1592);
  });

  it("leaves a reader who scrolled up where they are when the card appears or grows", () => {
    mount();
    follow!.stickToBottom.current = false;
    top = 300;
    relayout({ scrollHeight: 2600, cardTop: 2100, cardHeight: 700 });
    expect(top).toBe(300);
  });
});

describe("working in the open question", () => {
  it("keeps the card's top edge still while it grows above or inside", () => {
    // Room below the card, as the transcript's bottom padding leaves.
    Object.assign(layout, { scrollHeight: 2400 });
    mount();
    card.querySelector("textarea")!.focus();
    // The reader scrolled down inside the tall card to its fields.
    act(() => {
      top = 1700;
      scroller.dispatchEvent(new Event("scroll"));
    });
    // Streamed text above pushes the card down by 60px: the view moves with it.
    relayout({ scrollHeight: 2460, cardTop: 1560 });
    expect(top).toBe(1760);
    // Typing makes the card taller; its top edge does not move, so neither does the view.
    relayout({ scrollHeight: 2560, cardHeight: 600 });
    expect(top).toBe(1760);
  });

  it("keeps a short card's end in view while the reader types", () => {
    Object.assign(layout, { cardHeight: 100, cardTop: 1840 });
    mount();
    card.querySelector("textarea")!.focus();
    relayout({ scrollHeight: 2040, cardHeight: 140 });
    expect(top).toBe(1640);
  });

  it("holds a reader who is away from the end on the card they are typing in", () => {
    mount();
    follow!.stickToBottom.current = false;
    act(() => {
      top = 1300;
      scroller.dispatchEvent(new Event("scroll"));
    });
    card.querySelector("textarea")!.focus();
    act(() => {
      scroller.dispatchEvent(new Event("scroll"));
    });
    relayout({ scrollHeight: 2080, cardTop: 1580 });
    expect(top).toBe(1380);
  });
});
