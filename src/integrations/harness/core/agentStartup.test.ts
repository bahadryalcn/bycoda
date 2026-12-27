import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginAgentStartup, markAgentStartup, timeAgentStartupWait } from "./agentStartup";

beforeEach(() => void vi.useFakeTimers({ toFake: ["performance"] }));
afterEach(() => void vi.useRealTimers());

const after = (ms: number) => vi.advanceTimersByTime(ms);
const wait = (name: Parameters<typeof timeAgentStartupWait>[1], ms: number) =>
  timeAgentStartupWait("s1", name, async () => after(ms));

it("reports each stage and wait of a start once, under its own name", async () => {
  const report = vi.fn();
  const startup = beginAgentStartup("s1", report);
  after(5);
  markAgentStartup("s1", "checkpointStarted");
  after(10);
  await wait("modelListMs", 3_000);
  await wait("helperAccountsMs", 700);
  markAgentStartup("s1", "prepared");
  after(20);
  // Some adapters number their process.
  markAgentStartup("s1#2", "launchRequested", { agent: "codex" });
  after(40);
  markAgentStartup("s1#2", "launched");
  after(80);
  markAgentStartup("s1", "initialized");
  // Codex opens its thread before it asks to send.
  after(1_500);
  markAgentStartup("s1", "sessionReady");
  const checkpoint = wait("checkpointWaitMs", 100);
  markAgentStartup("s1", "checkpointed");
  await checkpoint;
  after(30);
  markAgentStartup("s1", "promptSent");
  after(200);
  markAgentStartup("s1", "firstEvent");
  markAgentStartup("s1", "firstEvent");
  startup.end("failed");

  expect(report).toHaveBeenCalledExactlyOnceWith("ok", {
    totalMs: 5_685,
    admitMs: 5,
    instructionsMs: 10,
    modelListMs: 3_000,
    helperAccountsMs: 700,
    toolsMs: 20,
    launchMs: 40,
    initializeMs: 80,
    sessionMs: 1_500,
    checkpointWaitMs: 100,
    sendMs: 30,
    firstEventMs: 200,
    checkpointMs: 5_450,
    toProcessMs: 3_775,
    agent: "codex",
  });
});

it("keeps a checkpoint the start waited for before the launch out of the stage around it", async () => {
  const report = vi.fn();
  beginAgentStartup("s1", report);
  markAgentStartup("s1", "prepared");
  await wait("checkpointWaitMs", 900);
  after(20);
  markAgentStartup("s1", "launchRequested");
  after(60);
  // This adapter opens its session on the way to the prompt.
  markAgentStartup("s1", "promptSent");
  markAgentStartup("s1", "firstEvent");
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "ok",
    expect.objectContaining({ checkpointWaitMs: 900, toolsMs: 20, sessionMs: 60 }),
  );
});

it("counts waits that overlap once", async () => {
  const report = vi.fn();
  beginAgentStartup("s1", report);
  let release!: () => void;
  const listed = new Promise<void>((resolve) => (release = resolve));
  const first = timeAgentStartupWait("s1", "modelListMs", () => listed);
  after(100);
  const second = timeAgentStartupWait("s1", "modelListMs", () => listed);
  after(300);
  release();
  await Promise.all([first, second]);
  after(50);
  markAgentStartup("s1", "prepared");
  markAgentStartup("s1", "launchRequested");
  markAgentStartup("s1", "firstEvent");
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "ok",
    expect.objectContaining({ totalMs: 450, modelListMs: 400, instructionsMs: 50 }),
  );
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
