import { afterEach, beforeEach, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
vi.mock("./connections", () => ({ remoteRequest: request }));

import { reportTurnEnd, stopWatchingTurn, watchTurnEnd } from "./turnEnds";

let running: boolean;
let receipt: object | null;
const turn = (onEnded: () => void) => ({
  machineId: "machine",
  environmentId: "env",
  commandId: "message",
  onEnded,
});

beforeEach(() => {
  vi.useFakeTimers();
  running = true;
  receipt = { commandId: "message", sessionId: "chat", runId: "run", revision: 1 };
  request.mockReset().mockImplementation(async (_machine: string, method: string) =>
    method === "commands.status"
      ? receipt
      : {
          status: running ? "running" : "idle",
          runId: "run",
          session: { id: "chat", blocks: [{ id: "message", role: "user", text: "Fix the check" }] },
        },
  );
});
afterEach(() => {
  stopWatchingTurn("message");
  vi.useRealTimers();
});

it("reports the end once without a pane, also after a lost receipt and a failed read", async () => {
  const ended = vi.fn();
  receipt = null;
  watchTurnEnd(turn(ended));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(request).toHaveBeenCalledTimes(1);
  receipt = { commandId: "message", sessionId: "chat", runId: "run", revision: 1 };
  request.mockRejectedValueOnce(new Error("The machine is offline"));
  await vi.advanceTimersByTimeAsync(10_000);
  running = false;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(ended.mock.calls).toEqual([["completed"]]);
  const reads = request.mock.calls.length;
  await vi.advanceTimersByTimeAsync(300_000);
  expect(ended).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(reads);
});

it("ends at once for a command the Host finished without a turn", async () => {
  const ended = vi.fn();
  receipt = { commandId: "message", sessionId: "chat", revision: 1, turn: "none" };
  watchTurnEnd(turn(ended));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ended.mock.calls).toEqual([["completed"]]);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(request).toHaveBeenCalledTimes(1);
});

it("keeps reading a receipt that has neither a run id nor the mark", async () => {
  const ended = vi.fn();
  receipt = { commandId: "message", sessionId: "chat", revision: 1 };
  watchTurnEnd(turn(ended));
  await vi.advanceTimersByTimeAsync(15_000);
  expect(ended).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(2);
});

it("reports a deleted chat as cancelled", async () => {
  const ended = vi.fn();
  watchTurnEnd(turn(ended));
  request.mockImplementation(async (_machine: string, method: string) => {
    if (method === "commands.status") return receipt;
    throw new Error("Session not found on this machine");
  });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ended.mock.calls).toEqual([["cancelled"]]);
});

it("reports once when the pane sees the end first, and never for a refused message", async () => {
  const ended = vi.fn();
  watchTurnEnd(turn(ended));
  reportTurnEnd("message", "failed");
  reportTurnEnd("message", "completed");
  expect(ended.mock.calls).toEqual([["failed"]]);
  watchTurnEnd(turn(ended));
  expect(stopWatchingTurn("message")).toBe(ended);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(ended).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
});

it("stops after its last read without reporting an end", async () => {
  const ended = vi.fn();
  watchTurnEnd(turn(ended));
  await vi.advanceTimersByTimeAsync(1_500 * 60_000);
  const reads = request.mock.calls.length;
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(request).toHaveBeenCalledTimes(reads);
  expect(ended).not.toHaveBeenCalled();
});
