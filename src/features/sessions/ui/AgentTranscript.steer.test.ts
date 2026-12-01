// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

vi.mock("../hooks/useTranscriptLayout", () => ({ useTranscriptLayout: () => "chat" }));
vi.mock("../hooks/useTranscriptAnchor", () => ({ useTranscriptAnchor: () => true }));

let container: HTMLDivElement;
let root: Root;
let animate: ReturnType<typeof vi.fn>;

const running: Block[] = [
  { id: "u1", role: "user", text: "Build the shop page", startedAt: 1 },
  { id: "a1", role: "assistant", text: "I will start with the layout." },
  // A delegated run has its own row only while its turn is live; settling folds it away.
  {
    id: "t1",
    role: "tool",
    text: "Layout review",
    tool: { callId: "t1", kind: "agent", status: "in_progress" },
    agentRun: { name: "Layout review", steps: [] },
  },
];
const steer = (id: string): Block => ({
  id,
  role: "user",
  text: "Also add a footer",
  continuationOf: "u1",
});

function render(blocks: Block[]) {
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks,
        busy: true,
        visible: true,
        liveStatusInDock: true,
      }),
    ),
  );
}

const turn = (id: string) =>
  container.querySelector<HTMLElement>(`[data-transcript-turn="${id}"]`)!;

/** Gives the scroller real geometry, then scrolls the reader up to 500. */
function readHistory() {
  const scroller = container.querySelector<HTMLElement>(".agent-transcript")!;
  let top = 2200;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => 3000 },
    clientHeight: { get: () => 800 },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, 2200));
      },
    },
  });
  act(() => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -400 }));
    scroller.scrollTop = 500;
    scroller.dispatchEvent(new Event("scroll"));
  });
  expect(scroller.scrollTop).toBe(500);
  return scroller;
}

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
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  // A prompt row at the top of an 800 px view is where the entrance animation would play.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return (
      this.dataset.promptAnchor ? { top: 0, height: 60 } : { top: 0, height: 800 }
    ) as DOMRect;
  });
  animate = vi.fn(() => ({ cancel: vi.fn() }));
  HTMLElement.prototype.animate = animate as never;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the running turn's rows mounted when a steer arrives", () => {
  render(running);
  const owner = turn("u1");
  const rows = () => [...owner.querySelectorAll("[data-transcript-search-item]")];
  const before = rows();
  expect(before.length).toBeGreaterThanOrEqual(3);

  for (const blocks of [
    [...running, steer("s1")],
    [...running, steer("s1"), steer("s2")],
  ]) {
    render(blocks);
    expect(turn("u1") === owner).toBe(true);
    const after = rows();
    expect(after).toHaveLength(before.length);
    expect(after.every((row, index) => row === before[index])).toBe(true);
  }
});

it("does not move the reader or play the prompt animation for a steer", () => {
  render(running);
  const scroller = readHistory();
  animate.mockClear();

  render([...running, steer("s1")]);
  const first = turn("s1");
  render([...running, steer("s1"), steer("s2")]);

  expect(scroller.scrollTop).toBe(500);
  expect(scroller.hasAttribute("data-jump-pill")).toBe(true);
  expect(
    animate.mock.contexts.some((element) => (element as HTMLElement).dataset.promptAnchor),
  ).toBe(false);
  // The first steer stays mounted although the reader's window of turns is held.
  expect(turn("s1") === first).toBe(true);
  // The reserved space belongs to the run, not to the steer.
  expect(turn("s2").dataset.transcriptRun).toBe("u1");

  // A new prompt still returns to the end.
  render([...running, steer("s1"), steer("s2"), { id: "u2", role: "user", text: "Next task" }]);
  expect(scroller.scrollTop).toBe(2200);
  expect(turn("u2").dataset.transcriptRun).toBeUndefined();
});

it("stays in place when a steer is the first message in the loaded window", () => {
  const output = running.slice(1);
  render(output);
  const scroller = readHistory();

  render([...output, steer("s1")]);

  expect(scroller.scrollTop).toBe(500);
});
