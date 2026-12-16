// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

vi.mock("../hooks/useTranscriptLayout", () => ({
  useTranscriptLayout: () => "full",
}));
vi.mock("../hooks/useTranscriptAnchor", () => ({
  useTranscriptAnchor: () => false,
}));

let container: HTMLDivElement;
let root: Root;

function conversation(turns: number): Block[] {
  return Array.from({ length: turns }, (_, index): Block[] => [
    { id: `u${index}`, role: "user", text: `Question ${index}` },
    { id: `a${index}`, role: "assistant", text: `Answer ${index}` },
  ]).flat();
}

function renderedTurns() {
  return container.querySelectorAll("[data-transcript-turn]").length;
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("transcript first paint", () => {
  it("waits for history before expanding the initial window", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await act(async () => {
      root.render(createElement(AgentTranscript, { blocks: [], historyLoading: true }));
    });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    const blocks = conversation(30);
    flushSync(() => root.render(createElement(AgentTranscript, { blocks })));
    expect(renderedTurns()).toBe(3);
    expect(container.textContent).toContain("Answer 29");
    await vi.waitFor(() => expect(renderedTurns()).toBe(20));
  });

  it("folds peer messages but keeps kickoff prompts visible", () => {
    const author = { kind: "conversation", id: "peer", name: "Studio", reason: "message" } as const;
    const blocks: Block[] = [
      { id: "start", role: "user", text: "Start work", author: { ...author, reason: "kickoff" } },
      { id: "msg", role: "user", text: "Status report", author },
    ];
    flushSync(() => root.render(createElement(AgentTranscript, { blocks, visible: true })));
    expect(container.textContent).toContain("Studio");
    expect(
      container.querySelector('[data-prompt-anchor="start"] [data-agent-message]'),
    ).toBeTruthy();
    const fold = container.querySelector<HTMLDetailsElement>('[data-prompt-anchor="msg"] details');
    expect(fold?.open).toBe(false);
    flushSync(() => fold!.querySelector("summary")!.click());
    expect(fold?.open).toBe(true);
    expect(container.querySelector('[data-prompt-anchor="msg"] [data-agent-message]')).toBeTruthy();
  });
  it("paints the latest turns first and builds the window after", async () => {
    flushSync(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: conversation(30),
          visible: true,
        }),
      ),
    );
    expect(renderedTurns()).toBe(3);

    await vi.waitFor(() => expect(renderedTurns()).toBe(20));
    expect(container.textContent).not.toContain("Question 0");

    const scroller = container.querySelector<HTMLElement>(".agent-transcript")!;
    scroller.scrollTop = 0;
    flushSync(() =>
      scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true })),
    );
    await vi.waitFor(() => expect(renderedTurns()).toBe(30));
    expect(container.textContent).toContain("Question 0");
  });

  it("stays pinned to the end while the window grows above it", async () => {
    flushSync(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: conversation(30),
          visible: true,
        }),
      ),
    );
    const scroller = container.querySelector<HTMLElement>(".agent-transcript");
    if (!scroller) throw new Error("missing scroller");
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      get: () => renderedTurns() * 100,
    });

    await vi.waitFor(() => expect(renderedTurns()).toBe(20));
    expect(scroller.scrollTop).toBe(2000);
  });

  it("shows every turn of a short chat at once", () => {
    flushSync(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: conversation(2),
          visible: true,
        }),
      ),
    );
    expect(renderedTurns()).toBe(2);
  });

  it("marks only the last turn live so settled turns can be contained without size containment", () => {
    flushSync(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: conversation(3),
          visible: true,
        }),
      ),
    );
    const turns = [...container.querySelectorAll<HTMLElement>("[data-transcript-turn]")];
    expect(turns.map((turn) => turn.classList.contains("transcript-turn-live"))).toEqual([
      false,
      false,
      true,
    ]);
  });
});
