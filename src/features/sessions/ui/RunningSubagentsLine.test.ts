// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DELEGATION_PARENT_KEY } from "../../../shared/model/host-contracts/delegation";
import { newSession, type Block, type Session } from "../model/session";
import { resetSessionsStore } from "../model/sessionsStore";
import { AgentTranscript } from "./AgentTranscript";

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

it("ends a finished turn with the subagents that still run, until the last one ends", () => {
  resetSessionsStore([parent, child("a", true), child("b", true), child("c", true, "advisor")]);
  render();
  expect(line()?.textContent).toContain("Waiting for subagents: 2");
  expect(line()?.textContent).toContain("1m 30s");
  const reply = container.querySelector("[data-transcript-reply]");
  expect(reply?.lastElementChild).toBe(line());

  act(() => resetSessionsStore([parent, child("a", false), child("b", true)]));
  expect(line()?.textContent).toContain("Waiting for subagents: 1");

  act(() => resetSessionsStore([parent, child("a", false), child("b", false)]));
  expect(line()).toBeNull();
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
