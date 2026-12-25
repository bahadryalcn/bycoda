// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function tool(id: string): Block {
  return {
    id,
    role: "tool",
    text: `Run ${id}`,
    tool: { kind: "shell", status: "in_progress" },
  };
}

function render(blocks: Block[]) {
  act(() => root.render(createElement(AgentTranscript, { blocks, busy: true })));
}

function stages() {
  return [...container.querySelectorAll(".zen-phase-step")].map((step) =>
    step.hasAttribute("data-waiting")
      ? "waiting"
      : step.hasAttribute("data-entering")
        ? "entering"
        : "settled",
  );
}

it("paces a newly arrived reply completed before its first paint", () => {
  const head: Block[] = [{ id: "user", role: "user", text: "Explain" }];
  render(head);
  const reply = "A newly completed answer with enough words for a bounded reveal.";
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [...head, { id: "reply", role: "assistant", text: reply }],
        busy: false,
      }),
    ),
  );
  const response = () =>
    container.querySelector('[data-selectable-agent-response="reply"] .agent-markdown');
  expect(response()?.textContent).toBe("");
  act(() => vi.advanceTimersByTime(2_000));
  expect(response()?.textContent).toBe(reply);
});

it.each([{ historyLoading: true }, { remoteHistoryLoading: true }, {}])(
  "shows late history immediately after an empty shell %o",
  (loading) => {
    act(() => root.render(createElement(AgentTranscript, { blocks: [], ...loading })));
    const reply = "This saved answer must be readable on the first frame.";
    render([
      { id: "user", role: "user", text: "Explain" },
      { id: "reply", role: "assistant", text: reply },
    ]);
    const response = container.querySelector(
      '[data-selectable-agent-response="reply"] .agent-markdown',
    );
    expect(response?.textContent).toBe(reply);
    expect(container.querySelector(".word-fading")).toBeNull();
  },
);

it.each([
  { sessionId: "other" },
  { sessionId: "target", historyLoading: true },
  { sessionId: "target", remoteHistoryLoading: true },
  { sessionId: "target", busy: false },
])("does not replay a saved reply after a prompt preview %o", (preview) => {
  const head: Block[] = [{ id: "user", role: "user", text: "Explain" }];
  act(() => root.render(createElement(AgentTranscript, { blocks: head, busy: true, ...preview })));
  const reply = "An answer restored together with its session.";
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        sessionId: "target",
        blocks: [...head, { id: "reply", role: "assistant", text: reply }],
      }),
    ),
  );
  expect(container.textContent).toContain(reply);
});

it("shows saved and newly reopened output immediately", () => {
  const head: Block[] = [{ id: "user", role: "user", text: "Explain" }];
  const reply: Block = { id: "reply", role: "assistant", text: "An already saved answer." };
  render([...head, reply]);
  const response = () =>
    container.querySelector('[data-selectable-agent-response="reply"] .agent-markdown');
  expect(response()?.textContent).toBe(reply.text);
  act(() => root.render(createElement(AgentTranscript, { blocks: head, visible: false })));
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [...head, { ...reply, text: "Output received while hidden." }],
        visible: true,
      }),
    ),
  );
  expect(response()?.textContent).toBe("Output received while hidden.");
});

const stepsSummary = () =>
  container.querySelector<HTMLElement>(
    'summary[aria-label^="Show the steps for"], summary[aria-label^="Hide the steps for"]',
  )!;

it("keeps a live group folded until the reader opens it", () => {
  const head: Block[] = [
    { id: "user", role: "user", text: "Review the diff" },
    { id: "intro", role: "assistant", text: "Checking the repo first." },
  ];
  render([...head, tool("first"), tool("second")]);
  expect(stepsSummary().getAttribute("aria-label")).toMatch(/^Show the steps for/);
  expect(stages()).toEqual([]);
  act(() => stepsSummary().click());
  render([...head, tool("first"), tool("second"), tool("third")]);
  expect(stages()).toHaveLength(3);
});

it("keeps output the reader opened in view when the next call starts", () => {
  const head: Block[] = [
    { id: "user", role: "user", text: "Review the diff" },
    { id: "intro", role: "assistant", text: "Checking the repo first." },
  ];
  const first = tool("first");
  const read: Block = { ...first, tool: { ...first.tool, detail: "output being read" } };
  render([...head, read]);
  act(() =>
    container.querySelector<HTMLElement>('summary[aria-label^="Show output for"]')!.click(),
  );
  expect(container.textContent).toContain("output being read");
  render([...head, read, tool("second")]);
  expect(stepsSummary().getAttribute("aria-label")).toMatch(/^Hide the steps for/);
  expect(container.querySelector("[data-tool-inspection]")?.textContent).toContain(
    "output being read",
  );
});

it("paces a burst of tool calls so each enters after the one before it", () => {
  const head: Block[] = [
    { id: "user", role: "user", text: "Review the diff" },
    { id: "intro", role: "assistant", text: "Checking the repo first." },
    tool("first"),
  ];
  const burst = [tool("second"), tool("third"), tool("fourth")];
  // A second call makes the live group; once it is opened, calls pace in as they arrive.
  render([...head, tool("opened")]);
  act(() => stepsSummary().click());
  expect(stages()).toEqual(["settled", "settled"]);
  render([...head, tool("opened"), ...burst]);

  // What was already settled stays settled; the new burst queues.
  expect(stages()).toEqual(["settled", "settled", "entering", "waiting", "waiting"]);

  // Later renders must not cut the queue short.
  render([...head, tool("opened"), ...burst]);
  expect(stages()).toEqual(["settled", "settled", "entering", "waiting", "waiting"]);

  act(() => vi.advanceTimersByTime(480));
  expect(stages()).toEqual(["settled", "settled", "entering", "entering", "waiting"]);

  act(() => vi.advanceTimersByTime(480));
  expect(stages()).toEqual(["settled", "settled", "entering", "entering", "entering"]);
});

it("settles entering steps on zen-step-in, and collapsing then reopening does not replay entrances", () => {
  const head: Block[] = [
    { id: "user", role: "user", text: "Review the diff" },
    { id: "intro", role: "assistant", text: "Checking the repo first." },
    tool("first"),
  ];
  const burst = [tool("second"), tool("third")];
  render([...head, tool("opened")]);
  act(() => stepsSummary().click());
  render([...head, tool("opened"), ...burst]);
  expect(stages()).toEqual(["settled", "settled", "entering", "waiting"]);

  // Other animations on the step do not settle it; its own zen-step-in does.
  const enteringStep = container.querySelectorAll<HTMLElement>(".zen-phase-step")[2]!;
  const enteringChild = enteringStep.firstElementChild as HTMLElement;
  const ignore = new Event("animationend", { bubbles: true });
  Object.defineProperty(ignore, "animationName", { value: "zen-step-open" });
  act(() => enteringChild.dispatchEvent(ignore));
  expect(stages()).toEqual(["settled", "settled", "entering", "waiting"]);

  const finish = new Event("animationend", { bubbles: true });
  Object.defineProperty(finish, "animationName", { value: "zen-step-in" });
  act(() => enteringChild.dispatchEvent(finish));
  expect(stages()).toEqual(["settled", "settled", "settled", "waiting"]);

  // Collapsing cancels pending waits and reopening shows already-seen steps as settled.
  act(() => stepsSummary().click());
  expect(stages()).toEqual([]);
  act(() => vi.advanceTimersByTime(1_000));
  act(() => stepsSummary().click());
  expect(stages()).toEqual(["settled", "settled", "settled", "settled"]);
});
