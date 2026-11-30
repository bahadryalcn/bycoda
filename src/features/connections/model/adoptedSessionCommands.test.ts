// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import {
  cancelAdoptedTurn,
  isAdoptedTurnStopping,
  observeAdoptedStop,
} from "./adoptedSessionCommands";

const io = vi.hoisted(() => ({
  invoke: vi.fn(),
  request: vi.fn(),
  wake: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: io.invoke }));
vi.mock("./connections", () => ({ remoteRequest: io.request }));
vi.mock("./hostWake", () => ({ noteAdoptedBeat: io.wake }));
const running = {
  revision: 5,
  session: { harness: "claude" },
  status: "running",
  runId: "host-run",
};
let snapshot: (typeof running | { status: string; runId?: string }) & {
  authorityGeneration?: number;
};
beforeEach(() => {
  vi.clearAllMocks();
  snapshot = running;
  io.invoke.mockResolvedValue([
    { id: "local", localHost: true, endpoint: "http://127.0.0.1:3776", environmentId: "home" },
  ]);
  io.request.mockImplementation(async (_machine, method) => {
    if (method === "sessions.get") return snapshot;
    if (method === "commands.dispatch") return { commandId: "accepted" };
    return null;
  });
});
it("fences Stop to the host run rather than stopping a local provider", async () => {
  const stop = cancelAdoptedTurn("s", "host-run");
  await vi.waitFor(() => expect(io.wake).toHaveBeenCalledOnce());
  expect(io.request).toHaveBeenCalledWith(
    "local",
    "commands.dispatch",
    expect.objectContaining({ type: "cancel", runId: "host-run" }),
    false,
    true,
    "home",
  );
  observeAdoptedStop("s", { status: "idle", revision: running.revision + 1 });
  await stop;
});
it("does not stop a successor that replaced the mirrored host run", async () => {
  await cancelAdoptedTurn("s", "previous-run");
  expect(io.request.mock.calls.some(([, method]) => method === "commands.dispatch")).toBe(false);
});

it("treats a rejected Stop as complete when the Host confirms the original run ended", async () => {
  io.request.mockImplementation(async (_machine, method) => {
    if (method === "sessions.get") return snapshot;
    snapshot = { status: "idle" };
    throw new Error("This request belongs to a finished or replaced turn");
  });
  await expect(cancelAdoptedTurn("s", "host-run")).resolves.toBeUndefined();
  expect(io.wake).toHaveBeenCalledOnce();
});

it("keeps Stop pending after acceptance and ignores a second click until a newer mirror settles it", async () => {
  const attempt = cancelAdoptedTurn("s", "host-run");
  await vi.waitFor(() => expect(io.wake).toHaveBeenCalledOnce());
  observeAdoptedStop("s", { status: "idle", revision: running.revision });
  expect(isAdoptedTurnStopping("s")).toBe(true);
  await cancelAdoptedTurn("s", "host-run");
  expect(io.request.mock.calls.filter(([, method]) => method === "commands.dispatch")).toHaveLength(
    1,
  );
  observeAdoptedStop("s", {
    status: "running",
    runId: "successor",
    revision: running.revision + 1,
  });
  await attempt;
  expect(isAdoptedTurnStopping("s")).toBe(false);
});

it("reports a failed Stop when the original run is still active", async () => {
  const failure = new Error("RPC outcome unknown");
  io.request.mockImplementation(async (_machine, method) => {
    if (method === "sessions.get") return running;
    throw failure;
  });
  await expect(cancelAdoptedTurn("s", "host-run")).rejects.toBe(failure);
  expect(isAdoptedTurnStopping("s")).toBe(false);
});

it("rechecks after an unconfirmed Stop and lets the user retry if the run is still active", async () => {
  vi.useFakeTimers();
  try {
    const result = expect(cancelAdoptedTurn("s", "host-run")).rejects.toThrow(
      "The Host has not confirmed that the turn stopped",
    );
    await vi.advanceTimersByTimeAsync(15_000);
    await result;
    expect(io.request.mock.calls.filter(([, method]) => method === "sessions.get")).toHaveLength(2);
    expect(isAdoptedTurnStopping("s")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
