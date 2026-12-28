// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession, type Block } from "../model/session";
import { setSessions } from "../model/sessionsStore";
import { AgentTranscript } from "./AgentTranscript";

vi.mock("../hooks/useTranscriptLayout", () => ({ useTranscriptLayout: () => "chat" }));
vi.mock("../hooks/useTranscriptAnchor", () => ({ useTranscriptAnchor: () => true }));

const prompt: Block = {
  id: "prompt",
  role: "user",
  text: "Review the layout",
  startedAt: 1000,
  durationMs: 2000,
  turnMetrics: { inputTokens: 100, outputTokens: 20 },
};
const answer: Block = { id: "answer", role: "assistant", text: "Initial review." };
const notice: Block = {
  id: "notice",
  role: "user",
  text: "Subagent completion: Layout (child-run), status succeeded.\n\nChild result.",
  startedAt: 4000,
  durationMs: 4000,
  author: { kind: "delegation", runId: "child-run", title: "Layout", reason: "completion" },
};
const visibleNotice: Block = {
  ...notice,
  id: "visible-notice",
  text: "Collaboration message from Docs (other-run).\n\nVisible result.",
  startedAt: 9000,
  author: { kind: "delegation", runId: "other-run", title: "Docs", reason: "message" },
};
const followUp: Block = { id: "follow-up", role: "assistant", text: "Follow-up answer." };
const finalAnswer: Block = { id: "final", role: "assistant", text: "Final answer." };
const cwd = "G:/Projects/fixture";
let container: HTMLDivElement;
let root: Root;
let resizeCallbacks: Set<ResizeObserverCallback>;
const animate = vi.fn(() => ({ cancel: vi.fn() }));
const replyToAnswer = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resizeCallbacks = new Set();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe() {
        resizeCallbacks.add(this.callback);
      }
      unobserve() {}
      disconnect() {
        resizeCallbacks.delete(this.callback);
      }
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    top: 0,
    height: 800,
  } as DOMRect);
  animate.mockClear();
  HTMLElement.prototype.animate = animate as never;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  setSessions([
    { ...newSession("codex", cwd), id: "parent" },
    {
      ...newSession("claude", cwd),
      id: "child",
      title: "Layout",
      modelSettings: {
        delegationParent: JSON.stringify({
          parentSessionId: "parent",
          runId: "child-run",
          kind: "subagent",
          model: "claude:sonnet",
          startedAt: 1,
        }),
      },
    },
  ]);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setSessions([]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function render(blocks: Block[], busy = false, managed = false) {
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks,
        busy,
        managed,
        visible: true,
        harness: "codex",
        sessionId: "parent",
        delegatedRunOwner: "parent",
        onReplyToAnswer: replyToAnswer,
      }),
    ),
  );
}

const turn = (id: string) =>
  container.querySelector<HTMLElement>(`[data-transcript-turn="${id}"]`)!;
const receipt = (id: string) => turn(id).querySelector("[data-transcript-receipt]")!;
const workLine = (id: string) =>
  turn(id).querySelector<HTMLElement>("[data-fold-state]:not([inert]) .transcript-fold-line");
const pendingNotice = (block: Block): Block => ({
  ...block,
  startedAt: undefined,
  durationMs: undefined,
});

it("keeps completion time at the end of consecutive notices and preserves intermediate actions", () => {
  render([prompt, answer]);
  const original = turn("prompt");
  const actions = receipt("prompt").querySelector("[data-transcript-actions-row]");
  expect(receipt("prompt").querySelector("time")).not.toBeNull();

  render([prompt, answer, notice, followUp, visibleNotice, finalAnswer]);
  expect(turn("prompt")).toBe(original);
  expect(receipt("prompt").querySelector("[data-transcript-actions-row]")).toBe(actions);
  for (const id of ["prompt", "notice"]) {
    expect(turn(id).classList.contains("transcript-turn-continued")).toBe(true);
    expect(receipt(id).querySelector("time")).toBeNull();
    expect(receipt(id).querySelector('[aria-label="Copy response"]')).not.toBeNull();
    expect(receipt(id).querySelector('[aria-label="Reply to this answer"]')).not.toBeNull();
  }
  expect(receipt("prompt").querySelector('[aria-label="More actions"]')).not.toBeNull();
  expect(turn("notice").querySelector("[data-outline-anchor]")).not.toBeNull();
  expect(turn("notice").querySelector("[data-delegation-notice]")).toBeNull();
  expect(turn("visible-notice").querySelector("[data-delegation-notice]")?.textContent).toContain(
    "Message from Docs",
  );
  expect(receipt("visible-notice").querySelector("time")?.dateTime).toBe(
    new Date(13000).toISOString(),
  );
  expect(workLine("notice")).toBeNull();
  expect(workLine("visible-notice")).toBeNull();
});

it("keeps a stopped status on an intermediate reply", () => {
  render([{ ...prompt, turnOutcome: "stopped" }, answer, notice, followUp]);
  expect(turn("prompt").classList.contains("transcript-turn-continued")).toBe(true);
  expect(turn("prompt").querySelector("[data-stopped-turn]")).not.toBeNull();
});

it("keeps a reply close to the event row that follows it, with its own time", () => {
  const relay: Block = {
    ...notice,
    id: "relay",
    text: "Pass this on",
    author: { kind: "subagent", name: "Docs" } as Block["author"],
  };
  render([prompt, answer, relay, followUp]);
  expect(turn("prompt").classList.contains("transcript-turn-note")).toBe(true);
  expect(receipt("prompt").querySelector("time")).not.toBeNull();
  render([prompt, answer, { ...prompt, id: "next" }, followUp]);
  expect(turn("prompt").classList.contains("transcript-turn-note")).toBe(false);
});

it("does not list files again when the review below a follow-up shows them", () => {
  const edit: Block = {
    id: "edit",
    role: "tool",
    text: "Edit src/main.ts",
    tool: {
      kind: "edit",
      status: "completed",
      fileChanges: [{ path: "src/main.ts", counts: { additions: 3, deletions: 2 } }],
    },
  };
  const show = (blocks: Block[]) =>
    act(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks,
          cwd,
          visible: true,
          sessionId: "parent",
          onOpenFile: () => {},
          latestTurnReviewsChanges: true,
          latestTurnAccessory: "review",
        }),
      ),
    );
  const lists = () => container.querySelectorAll("[data-turn-changed-files]");
  show([prompt, edit, answer, notice, followUp]);
  expect(lists()).toHaveLength(0);
  show([prompt, edit, answer, { ...prompt, id: "next" }, followUp]);
  expect(lists()).toHaveLength(1);
});

it("keeps a provider error visible above a follow-up and breaks the chain at a handoff", () => {
  const failure: Block = {
    id: "failure",
    role: "system",
    notice: "error",
    text: "The provider rejected the request.",
  };
  const handoff: Block = { id: "handoff", role: "handoff", text: "" };
  render([prompt, failure, notice, followUp]);
  expect(turn("prompt").classList.contains("transcript-turn-continued")).toBe(true);
  expect(turn("prompt").textContent).toContain(failure.text);
  render([prompt, failure, handoff, notice, followUp]);
  expect(receipt("prompt").querySelector("time")).not.toBeNull();
  expect(workLine("notice")?.textContent).toContain("Worked for");
});

it("leaves a first turn and a managed notice as standalone replies", () => {
  render([notice, followUp]);
  expect(workLine("notice")?.textContent).toContain("Worked for");
  render([prompt, answer, notice, followUp], false, true);
  expect(turn("prompt").classList.contains("transcript-turn-continued")).toBe(false);
  expect(receipt("prompt").querySelector("time")).not.toBeNull();
  expect(workLine("notice")?.textContent).toContain("Worked for");
});

it("leads settled folded work with its summary and keeps the duration on the same row", () => {
  const tool: Block = {
    id: "read",
    role: "tool",
    text: "Read layout",
    tool: { kind: "read", callId: "read", status: "completed" },
  };
  render([prompt, answer, notice, tool, followUp]);
  const line = workLine("notice");
  expect(line?.querySelector(".font-medium")?.textContent).toMatch(/read/i);
  expect(line?.textContent).toContain("Worked for 4s");
});

function scrollGeometry() {
  const scroller = container.querySelector<HTMLElement>(".agent-transcript")!;
  let height = 3000;
  let top = 2200;
  Object.defineProperties(scroller, {
    scrollHeight: { get: () => height },
    clientHeight: { get: () => 800 },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, height - 800));
      },
    },
  });
  return {
    scroller,
    grow() {
      height += 200;
      act(() => {
        for (const resize of resizeCallbacks) resize([], {} as ResizeObserver);
      });
    },
  };
}

it("keeps a reader in place as successive notices start and settle", () => {
  render([prompt, answer]);
  const { scroller } = scrollGeometry();
  act(() => {
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -400 }));
    scroller.scrollTop = 500;
    scroller.dispatchEvent(new Event("scroll"));
  });
  render([prompt, answer, pendingNotice(notice)], true);
  expect(turn("notice").classList.contains("transcript-turn-anchor")).toBe(false);
  expect(workLine("notice")).not.toBeNull();
  expect(scroller.scrollTop).toBe(500);
  const first = turn("notice");
  render([prompt, answer, notice, followUp, pendingNotice(visibleNotice)], true);
  expect(turn("notice")).toBe(first);
  expect(turn("visible-notice").classList.contains("transcript-turn-anchor")).toBe(false);
  render([prompt, answer, notice, followUp, visibleNotice, finalAnswer]);
  expect(scroller.scrollTop).toBe(500);
  expect(scroller.hasAttribute("data-jump-pill")).toBe(true);
  expect(animate).not.toHaveBeenCalled();

  render([
    prompt,
    answer,
    notice,
    followUp,
    visibleNotice,
    finalAnswer,
    { id: "handoff", role: "handoff", text: "" },
  ]);
  expect(scroller.scrollTop).toBe(500);
});

it("follows streamed output at the bottom as a notice settles", () => {
  vi.useFakeTimers();
  render([prompt, answer]);
  const { scroller, grow } = scrollGeometry();
  const pending = pendingNotice(notice);
  render([prompt, answer, pending], true);
  const streamed = { ...followUp, streaming: true };
  render([prompt, answer, pending, streamed], true);
  act(() => vi.advanceTimersByTime(2000));
  grow();
  expect(scroller.scrollTop).toBe(2400);
  const reply = turn("notice").querySelector("[data-transcript-reply]");
  expect(reply?.textContent).toContain(followUp.text);
  render([prompt, answer, pending, { ...streamed, text: "Follow-up answer. More detail." }], true);
  act(() => vi.advanceTimersByTime(2000));
  grow();
  expect(reply?.textContent).toContain("More detail.");
  expect(scroller.scrollTop).toBe(2600);
  render([prompt, answer, notice, { ...followUp, text: "Follow-up answer. More detail." }]);
  expect(turn("notice").querySelector("[data-transcript-reply]")).toBe(reply);
  expect(workLine("notice")).toBeNull();
  expect(scroller.scrollTop).toBe(2600);
});
