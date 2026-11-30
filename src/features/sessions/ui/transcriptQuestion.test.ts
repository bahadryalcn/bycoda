// @vitest-environment happy-dom
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  followTop,
  questionHeld,
  questionOffset,
  registerQuestionCard,
  revealQuestion,
  sameQuestionCard,
} from "./transcriptQuestion";

function scrollerWithCard(geometry: { scrollHeight: number; cardTop: number; cardHeight: number }) {
  const scroller = document.createElement("div");
  const card = document.createElement("div");
  card.append(document.createElement("input"));
  scroller.append(card);
  document.body.append(scroller);
  vi.spyOn(scroller, "scrollHeight", "get").mockReturnValue(geometry.scrollHeight);
  vi.spyOn(scroller, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
  vi.spyOn(card, "getBoundingClientRect").mockImplementation(
    () => ({ top: geometry.cardTop - scroller.scrollTop, height: geometry.cardHeight }) as DOMRect,
  );
  return { scroller, card };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("the open question's registry", () => {
  it("follows the end of the chat when no question is open", () => {
    const scroller = document.createElement("div");
    vi.spyOn(scroller, "scrollHeight", "get").mockReturnValue(900);
    expect(followTop(scroller)).toBe(900);
    expect(questionOffset(scroller)).toBeNull();
    expect(questionHeld(scroller, false)).toBe(false);
    expect(revealQuestion(scroller)).toBe(false);
  });

  it("forgets a card that left, but not a newer one registered for the same scroller", () => {
    const { scroller, card } = scrollerWithCard({
      scrollHeight: 1000,
      cardTop: 700,
      cardHeight: 90,
    });
    const forget = registerQuestionCard(scroller, card);
    expect(questionOffset(scroller)).toBe(700);

    const next = document.createElement("div");
    const forgetNext = registerQuestionCard(scroller, next);
    forget();
    expect(questionOffset(scroller)).not.toBeNull();
    forgetNext();
    expect(questionOffset(scroller)).toBeNull();
  });

  it("stops at the start of a card taller than the window and at the end otherwise", () => {
    const tall = scrollerWithCard({ scrollHeight: 2000, cardTop: 1200, cardHeight: 700 });
    registerQuestionCard(tall.scroller, tall.card);
    expect(followTop(tall.scroller)).toBe(1192);

    const short = scrollerWithCard({ scrollHeight: 2000, cardTop: 1850, cardHeight: 100 });
    registerQuestionCard(short.scroller, short.card);
    // Past the real end: the browser clamps it to the end of the chat.
    expect(followTop(short.scroller)).toBe(1842);
    expect(followTop(short.scroller)).toBeGreaterThan(2000 - 400);
  });

  it("holds only while the reader works in the card", () => {
    const { scroller, card } = scrollerWithCard({
      scrollHeight: 2000,
      cardTop: 1200,
      cardHeight: 700,
    });
    registerQuestionCard(scroller, card);
    expect(questionHeld(scroller, false)).toBe(false);

    card.querySelector("input")!.focus();
    expect(questionHeld(scroller, false)).toBe(true);
    // Following the end, only a card taller than the window needs the hold.
    expect(questionHeld(scroller, true)).toBe(true);
    vi.spyOn(card, "getBoundingClientRect").mockReturnValue({ top: 1500, height: 120 } as DOMRect);
    expect(questionHeld(scroller, true)).toBe(false);
  });

  it("reveals the card's start and puts the keys in its first field", () => {
    const { scroller, card } = scrollerWithCard({
      scrollHeight: 2000,
      cardTop: 1200,
      cardHeight: 700,
    });
    registerQuestionCard(scroller, card);
    expect(revealQuestion(scroller)).toBe(true);
    expect(scroller.scrollTop).toBe(1192);
    expect(document.activeElement).toBe(card.querySelector("input"));
  });
});

describe("sameQuestionCard", () => {
  const card = (props: Record<string, unknown>) => createElement("section", props);

  it("treats an element rebuilt with the same props as the same card", () => {
    const draft = { requestId: 1 };
    expect(sameQuestionCard(card({ draft }), card({ draft }))).toBe(true);
    expect(sameQuestionCard(undefined, undefined)).toBe(true);
  });

  it("sees a changed prop, a missing card and another component", () => {
    expect(
      sameQuestionCard(card({ draft: { requestId: 1 } }), card({ draft: { requestId: 1 } })),
    ).toBe(false);
    expect(sameQuestionCard(card({ a: 1 }), undefined)).toBe(false);
    expect(sameQuestionCard(card({ a: 1 }), createElement("div", { a: 1 }))).toBe(false);
    expect(sameQuestionCard(card({ a: 1 }), card({ a: 1, b: 2 }))).toBe(false);
  });
});
