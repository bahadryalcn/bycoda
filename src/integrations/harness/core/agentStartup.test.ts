import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginAgentStartup, markAgentStartup } from "./agentStartup";

beforeEach(() => void vi.useFakeTimers({ toFake: ["performance"] }));
afterEach(() => void vi.useRealTimers());

const after = (ms: number) => vi.advanceTimersByTime(ms);

it("reports each stage of a start once, with the checkpoint that ran beside it", () => {
  const report = vi.fn();
  const startup = beginAgentStartup("s1", report);
  after(5);
  markAgentStartup("s1", "checkpointStarted");
  after(10);
  markAgentStartup("s1", "prepared");
  after(20);
  // Some adapters number their process.
  markAgentStartup("s1#2", "launchRequested", { agent: "codex" });
  after(40);
  markAgentStartup("s1#2", "launched");
  after(80);
  markAgentStartup("s1", "initialized");
  after(100);
  markAgentStartup("s1", "checkpointed");
  markAgentStartup("s1", "promptReleased");
  after(200);
  markAgentStartup("s1", "firstEvent");
  markAgentStartup("s1", "firstEvent");
  startup.end("failed");

  expect(report).toHaveBeenCalledExactlyOnceWith("ok", {
    totalMs: 455,
    admitMs: 5,
    instructionsMs: 10,
    toolsMs: 20,
    launchMs: 40,
    initializeMs: 80,
    checkpointWaitMs: 100,
    firstEventMs: 200,
    checkpointMs: 250,
    toProcessMs: 75,
    agent: "codex",
  });
});

it("reports a cancelled start, and nothing for a turn sent to a warm agent", () => {
  const cancelled = vi.fn();
  const start = beginAgentStartup("s1", cancelled);
  markAgentStartup("s1", "launchRequested");
  start.end("cancelled");
  expect(cancelled).toHaveBeenCalledExactlyOnceWith("cancelled", expect.any(Object));

  const warm = vi.fn();
  beginAgentStartup("s1", warm);
  markAgentStartup("s1", "prepared");
  markAgentStartup("s1", "firstEvent");
  expect(warm).not.toHaveBeenCalled();
});
