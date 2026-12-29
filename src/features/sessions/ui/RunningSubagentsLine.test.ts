// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DELEGATION_PARENT_KEY } from "../../../shared/model/host-contracts/delegation";
import { newSession, type Block, type Session } from "../model/session";
import { resetSessionsStore } from "../model/sessionsStore";
import { delegatedCardBlock } from "../model/delegatedCards";
import { AgentTranscript } from "./AgentTranscript";
import { consumeViewDelegated } from "./delegatedFocus";

let container: HTMLDivElement;
let root: Root;

const startedAt = Date.UTC(2026, 11, 27, 10, 0, 0);
const blocks: Block[] = [
  { id: "prompt", role: "user", text: "split the work", startedAt, durationMs: 60_000 },
  { id: "answer", role: "assistant", text: "Both subagents are on it." },
];

const parent: Session = { ...newSession("claude", "/repo", "claude:model"), id: "parent" };

function child(id: string, busy: boolean, kind: "subagent" | "advisor" = "subagent"): Session {
  return {
    ...newSession("codex", "/repo", "codex:model"),
    id,
    busy,
    modelSettings: {
      [DELEGATION_PARENT_KEY]: JSON.stringify({
        parentSessionId: "parent",
        runId: `run-${id}`,
        kind,
        model: "codex:model",
        startedAt: startedAt + 5_000,
      }),
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(startedAt + 95_000);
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
  resetSessionsStore([]);
  vi.useRealTimers();
  container.remove();
  vi.unstubAllGlobals();
});

function render(props: Partial<Parameters<typeof AgentTranscript>[0]> = {}) {
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        sessionId: "parent",
        delegatedRunOwner: "parent",
        blocks,
        busy: false,
        visible: true,
        liveStatusInDock: true,
        ...props,
      }),
    ),
  );
}

const line = () => container.querySelector("[data-turn-activity]");
const waiting = () => container.querySelector<HTMLDetailsElement>("[data-running-subagents]");

it("ends a finished turn with the subagents that still run, until the last one ends", () => {
  resetSessionsStore([parent, child("a", true), child("b", true), child("c", true, "advisor")]);
  render();
  expect(line()?.textContent).toContain("Waiting for subagents: 2");
  expect(line()?.textContent).toContain("1m 30s");
  const reply = container.querySelector("[data-transcript-reply]");
  expect(reply?.lastElementChild).toBe(waiting());
  expect(waiting()?.contains(line())).toBe(true);

  act(() => resetSessionsStore([parent, child("a", false), child("b", true)]));
  expect(line()?.textContent).toContain("Waiting for subagents: 1");

  act(() => resetSessionsStore([parent, child("a", false), child("b", false)]));
  expect(line()).toBeNull();
});

it.each([
  { count: 1, cards: false },
  { count: 2, cards: true },
  { count: 3, cards: true },
  { count: 4, cards: true },
  { count: 5, cards: false },
  { count: 6, cards: true },
])("shows $count running subagents started in an earlier turn at the line", ({ count, cards }) => {
  const children = Array.from({ length: count }, (_, index) => child(`c${index}`, true));
  resetSessionsStore([parent, ...children, child("ended", false), child("asked", true, "advisor")]);
  render();
  expect(waiting()?.open).toBe(true);
  expect(waiting()?.querySelectorAll("[data-subagent-card]")).toHaveLength(cards ? count : 0);
  const list = waiting()?.querySelector("[data-subagent-list]");
  expect(list?.getAttribute("data-subagent-list")).toBe(cards ? undefined : String(count));
  const open = [...waiting()!.querySelectorAll<HTMLButtonElement>("button")].filter((button) =>
    button.getAttribute("aria-label")?.startsWith("Open "),
  );
  expect(open).toHaveLength(count);
  act(() => open[0].click());
  expect(consumeViewDelegated("parent")).toBe("c0");
});

it("starts closed when the same turn already shows the running subagents", () => {
  resetSessionsStore([parent, child("a", true), child("b", true)]);
  render({
    blocks: [blocks[0], ...["a", "b"].map((id) => delegatedCardBlock(child(id, true))), blocks[1]],
  });
  expect(container.querySelectorAll("[data-subagent-card]")).toHaveLength(2);
  expect(waiting()?.open).toBe(false);
  act(() => {
    waiting()!.open = true;
    waiting()!.dispatchEvent(new Event("toggle"));
  });
  expect(waiting()?.querySelectorAll("[data-subagent-card]")).toHaveLength(2);
});

it("opens the provider's own background subagents from the line", () => {
  const running = blocks.map((block) => ({ ...block, durationMs: undefined }));
  const native: Block = {
    id: "native",
    role: "tool",
    text: "Review the diff",
    tool: { kind: "agent", status: "in_progress", callId: "native" },
    agentRun: { name: "Review the diff", steps: [] },
  };
  resetSessionsStore([{ ...parent, busy: true, blocks: [running[0], native, running[1]] }]);
  render({ blocks: running, busy: true, backgroundTasks: ["review"], backgroundAgents: 1 });
  expect(waiting()?.querySelector("[data-subagent-list='1']")?.textContent).toContain(
    "Review the diff",
  );
});

it("keeps the turn's own duration back until its subagents end", () => {
  resetSessionsStore([parent, child("a", true)]);
  render({ subagentsRunning: true });
  expect(container.textContent).not.toContain("Worked for");
  act(() => resetSessionsStore([parent, child("a", false)]));
  render({ subagentsRunning: false });
  expect(container.textContent).toContain("Worked for 1m");
});

it("says so when the turn is held open by the provider's own background subagents", () => {
  resetSessionsStore([parent]);
  const running = blocks.map((block) => ({ ...block, durationMs: undefined }));
  render({ blocks: running, busy: true, backgroundTasks: ["review"], backgroundAgents: 1 });
  expect(line()?.textContent).toContain("Waiting for subagents: 1");

  render({ blocks: running, busy: true, backgroundTasks: ["npm run dev"], backgroundAgents: 0 });
  expect(line()).toBeNull();
});
