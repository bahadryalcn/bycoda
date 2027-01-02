// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { request, requestReconnect, recordRemoteCapabilities, registry } = vi.hoisted(() => ({
  request: vi.fn(),
  requestReconnect: vi.fn(),
  recordRemoteCapabilities: vi.fn(),
  registry: { missing: false },
}));
const machine = {
  id: "m1",
  name: "Mini",
  endpoint: "",
  environmentId: "env",
  ssh: { target: "me@mini", remotePort: 3774 },
};
vi.mock("./connections", () => ({
  knownRemoteMachine: () => machine,
  recordRemoteCapabilities,
  remoteMachineFor: async () => (registry.missing ? undefined : machine),
  remoteRequest: request,
  requestMachineReconnect: requestReconnect,
}));
const native = new Map<string, (event: { payload: unknown }) => void>();
const networkChanged = (event: { payload: { reason: "address" | "wake" } }) =>
  native.get("remote-network-changed")?.(event);
const machinePaired = (environmentId: string) =>
  native.get("remote-machine-paired")?.({ payload: { environmentId } });
vi.mock("../../../platform/tauri/listenWindow", () => ({
  listenWindow: (event: string, handler: (event: { payload: unknown }) => void) => {
    native.set(event, handler);
    return () => native.delete(event);
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

import { saveRemoteAutoReconnect } from "../../settings/model/settings";
import { invoke } from "@tauri-apps/api/core";
import {
  reconnectRemoteMachine,
  startRemoteAutoRecovery,
  isReconnecting,
  isReconnectRequested,
  cancelRemoteReconnect,
  PAUSE_RESUME_MS,
  RECONNECT_DESCRIBE_TIMEOUT_MS,
} from "./remoteReconnect";
import { invalidateConnection, readRemoteLifecycle } from "./remoteLifecycle";
import { focusMachine } from "./machineFocus";
import { setMachineEnabled } from "./machineEnabled";
import {
  applyRemoteConnection,
  forgetRemoteConnection,
  readRemoteConnection,
  recordRemoteConnection,
  resetRemoteHealth,
  subscribeRemoteRecovered,
} from "./remoteHealth";

const down = "Machine is unreachable. Check the host and SSH tunnel, then reconnect.";
const denied = "SSH connection failed: Permission denied (publickey).";
let stop: () => void;
let releaseFocus: () => void;
let online = true;

beforeEach(() => {
  localStorage.clear();
  online = true;
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
  // The longest jittered wait, so the ladder reads 2, 4, 8, 16 seconds.
  vi.spyOn(Math, "random").mockReturnValue(1);
  vi.useFakeTimers();
  vi.setSystemTime(0);
  resetRemoteHealth();
  registry.missing = false;
  request.mockReset();
  requestReconnect.mockReset();
  // The user works in this machine's project; unfocused machines have their own tests.
  releaseFocus = focusMachine("env");
  stop = startRemoteAutoRecovery();
});
afterEach(() => {
  stop();
  releaseFocus();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// A focus wake runs over the next frames, four subscribers per frame.
const focusWindow = async () => {
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(100);
};

describe("automatic recovery", () => {
  it("uses a verified returning listener within seconds even during an old SSH timeout", async () => {
    const probe = vi.mocked(invoke);
    probe.mockImplementation(async (command) =>
      command === "remote_probe_direct" ? { ready: true, attempts: [] } : undefined,
    );
    request.mockImplementation(
      () => new Promise((_, reject) => setTimeout(() => reject(down), 24_000)),
    );
    recordRemoteConnection("env", down);
    try {
      await vi.advanceTimersByTimeAsync(8_000);
      expect(readRemoteConnection("env").status).toBe("connected");
      await vi.advanceTimersByTimeAsync(20_000);
      expect(readRemoteConnection("env").status).toBe("connected");
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      probe.mockReset();
    }
  });
  it("counts a slow failed dial toward the minute between starts", async () => {
    const starts: number[] = [];
    request.mockImplementation(
      () =>
        new Promise((_, reject) => {
          starts.push(Date.now());
          setTimeout(() => reject(down), 24_000);
        }),
    );
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(starts.length).toBeGreaterThanOrEqual(6);
    for (const [i, start] of starts.slice(1).entries()) {
      expect(start - starts[i]).toBeLessThanOrEqual(60_000);
      expect(start - starts[i]).toBeGreaterThan(24_000);
    }
  });

  it.each(["failed", "answered", "off"])(
    "coalesces network changes during a dial that %s",
    async (result) => {
      request
        .mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              setTimeout(() => (result === "answered" ? resolve({}) : reject(down)), 24_000);
            }),
        )
        .mockResolvedValue({});
      recordRemoteConnection("env", down);
      await vi.advanceTimersByTimeAsync(3_000);
      networkChanged({ payload: { reason: "address" } });
      networkChanged({ payload: { reason: "wake" } });
      if (result === "off") setMachineEnabled("env", false);
      try {
        await vi.advanceTimersByTimeAsync(22_999);
        expect(request).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(100);
        expect(request).toHaveBeenCalledTimes(result === "failed" ? 2 : 1);
        if (result !== "off") expect(readRemoteConnection("env").status).toBe("connected");
      } finally {
        setMachineEnabled("env", true);
      }
    },
  );
  it("does not retry a refused host identity on timers, focus or network recovery", async () => {
    recordRemoteConnection(
      "env",
      "Host identity changed. Add this machine again before continuing.",
    );
    await focusWindow();
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(request).not.toHaveBeenCalled();
    expect(requestReconnect).not.toHaveBeenCalled();
    expect(readRemoteConnection("env").status).toBe("identity-mismatch");
  });
  it("retries a dropped machine after 2, 4 and 8 seconds, then reconnects it", async () => {
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(request).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(2);
    request.mockResolvedValue({ capabilities: [] });
    const recovered = vi.fn();
    const unsubscribe = subscribeRemoteRecovered(recovered);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(readRemoteConnection("env").status).toBe("connected");
    expect(recovered).toHaveBeenCalledTimes(1);
    // Coalesced recovery bypasses native cached failures without prompting.
    expect(request.mock.calls.every((call) => call[3] === true)).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(request).toHaveBeenCalledTimes(3);
    unsubscribe();
  });

  it("ends a reconnect whose describe never answers, retries later, and ignores its late answer", async () => {
    let answerStuck: (value: { capabilities?: unknown }) => void = () => {};
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerStuck = resolve;
        }),
    );
    request.mockResolvedValue({ capabilities: [] });
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(isReconnecting("env")).toBe(true);
    await vi.advanceTimersByTimeAsync(RECONNECT_DESCRIBE_TIMEOUT_MS - 1);
    expect(isReconnecting("env")).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(isReconnecting("env")).toBe(false);
    answerStuck({ capabilities: ["late"] });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(readRemoteConnection("env").status).toBe("connected");
    expect(recordRemoteCapabilities).not.toHaveBeenCalledWith("env", ["late"]);
  });

  it("shows the countdown for the same jittered delay the retry timer uses", async () => {
    // The first draw (the delay) is the shortest jitter; any later draw is the longest.
    // Two separate draws would make the label and the timer disagree.
    vi.mocked(Math.random).mockReturnValueOnce(0);
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    expect(readRemoteLifecycle("env").nextRetryAt).toBe(1_000);
    await vi.advanceTimersByTimeAsync(999);
    expect(request).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("gives a blocked machine three quiet fresh attempts, then waits for Reconnect", async () => {
    const blocked = Object.assign(new Error("RPC_WS_BLOCKED: Host authentication was refused"), {
      code: "RPC_WS_BLOCKED",
    });
    request.mockRejectedValue(blocked);
    recordRemoteConnection("env", blocked);
    expect(readRemoteConnection("env").status).toBe("connection-blocked");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(request).toHaveBeenCalledTimes(3);
    // A focus change does not add attempts beyond the quiet limit.
    await focusWindow();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls.every((call) => call[3] === true)).toBe(true);
    expect(readRemoteConnection("env").status).toBe("connection-blocked");
  });

  it.each([
    ["the network changed", () => networkChanged({ payload: { reason: "address" } })],
    ["this computer woke", () => networkChanged({ payload: { reason: "wake" } })],
    ["the network returned", () => window.dispatchEvent(new Event("online"))],
  ])("gives a blocked machine its quiet attempts again when %s", async (_, change) => {
    const blocked = Object.assign(new Error("RPC_WS_BLOCKED: Host authentication was refused"), {
      code: "RPC_WS_BLOCKED",
    });
    request.mockRejectedValue(blocked);
    recordRemoteConnection("env", blocked);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(request).toHaveBeenCalledTimes(3);
    // What refused it was on the old network; on this one it does not answer at first.
    request.mockRejectedValue(down);
    change();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(request).toHaveBeenCalledTimes(4);
    expect(readRemoteConnection("env").status).toBe("unreachable");
    // From here it is an ordinary outage: dialed until it answers.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(request.mock.calls.length).toBeGreaterThan(7);
    request.mockResolvedValue({ capabilities: [] });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(readRemoteConnection("env").status).toBe("connected");
  });

  it("dials again after a route whose identity could not be checked", async () => {
    request.mockRejectedValue(
      "RPC_WS_UNAVAILABLE: Machine is unreachable. Account route identity could not be verified.",
    );
    recordRemoteConnection(
      "env",
      "RPC_WS_UNAVAILABLE: Machine is unreachable. Account route identity could not be verified.",
    );
    expect(readRemoteConnection("env").status).toBe("unreachable");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("leaves a refused identity in every window once the machine is paired again", async () => {
    request.mockResolvedValue({ capabilities: [] });
    recordRemoteConnection("env", "RPC_WS_IDENTITY: Host possession proof failed");
    recordRemoteConnection("other", "RPC_WS_IDENTITY: Host possession proof failed");
    // Another window paired it: this one only hears of it.
    machinePaired("env");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(readRemoteConnection("env").status).toBe("connected");
    expect(readRemoteConnection("other").status).toBe("identity-mismatch");
  });

  it("does not disturb a working machine that is paired again", async () => {
    recordRemoteConnection("env");
    const { generation } = readRemoteLifecycle("env");
    machinePaired("env");
    expect(readRemoteConnection("env").status).toBe("connected");
    expect(readRemoteLifecycle("env").generation).toBe(generation);
  });

  it("starts the blocked attempts afresh once the machine has answered", async () => {
    const blocked = Object.assign(new Error("RPC_WS_BLOCKED: Host authentication was refused"), {
      code: "RPC_WS_BLOCKED",
    });
    request.mockRejectedValue(blocked);
    recordRemoteConnection("env", blocked);
    await vi.advanceTimersByTimeAsync(2_000 + 4_000 + 8_000);
    expect(request).toHaveBeenCalledTimes(3);
    // The user's own Reconnect answers; a later block gets its quiet attempts again.
    request.mockResolvedValue({ capabilities: [] });
    await expect(reconnectRemoteMachine("env")).resolves.toEqual({ ok: true });
    expect(readRemoteConnection("env").status).toBe("connected");
    request.mockRejectedValue(blocked);
    recordRemoteConnection("env", blocked);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("stops retrying a machine once it is disconnected or removed", async () => {
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(1);
    // What disconnecting or removing the machine does.
    invalidateConnection("env");
    forgetRemoteConnection("env");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(readRemoteConnection("env")).toEqual({ status: "connecting" });
  });

  it("keeps redialing a down machine nobody works in, at least once a minute", async () => {
    releaseFocus();
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    // 2, 4, 8, 16 and 32 seconds, then every minute.
    await vi.advanceTimersByTimeAsync(62_000);
    expect(request).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(request).toHaveBeenCalledTimes(15);
    request.mockResolvedValue({ capabilities: [] });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(readRemoteConnection("env").status).toBe("connected");
  });

  it("dials a waiting down machine at once when its project opens", async () => {
    releaseFocus();
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    releaseFocus = focusMachine("env");
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("keeps retrying while the window is hidden", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    const attempts = request.mock.calls.length;
    expect(attempts).toBeGreaterThan(30);
    request.mockResolvedValue({ capabilities: [] });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(request).toHaveBeenCalledTimes(attempts + 1);
    expect(readRemoteConnection("env").status).toBe("connected");
    visibility.mockRestore();
  });

  it("dials at once and restarts the ladder when this computer's network changes", async () => {
    releaseFocus();
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(2_000 + 4_000 + 8_000);
    expect(request).toHaveBeenCalledTimes(3);
    // The next attempt was sixteen seconds away.
    networkChanged({ payload: { reason: "address" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(request).toHaveBeenCalledTimes(5);
  });

  it("starts the dials of several down machines apart, the one in use first", async () => {
    request.mockRejectedValue(down);
    recordRemoteConnection("other-a", down);
    recordRemoteConnection("other-b", down);
    recordRemoteConnection("env", down);
    networkChanged({ payload: { reason: "wake" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    expect(readRemoteLifecycle("env").attempt).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(readRemoteLifecycle("other-a").attempt).toBe(1);
    expect(readRemoteLifecycle("other-b").attempt).toBe(1);
  });

  it("never dials a machine that waits for the owner while nobody works in it", async () => {
    releaseFocus();
    recordRemoteConnection("env", denied);
    // A passive read refused for the missing tunnel says nothing new about the sign-in.
    recordRemoteConnection("env", "Machine is unreachable. No active SSH tunnel.");
    expect(readRemoteConnection("env").status).toBe("needs-auth");
    await focusWindow();
    networkChanged({ payload: { reason: "address" } });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(request).not.toHaveBeenCalled();
  });

  it("does not dial a machine that is turned off, and connects it once it is turned on", async () => {
    request.mockResolvedValue({ capabilities: [] });
    recordRemoteConnection("env");
    setMachineEnabled("env", false);
    // What it answered before is no longer known to be true.
    expect(readRemoteConnection("env").status).toBe("connecting");
    networkChanged({ payload: { reason: "address" } });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(request).not.toHaveBeenCalled();
    setMachineEnabled("env", true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(readRemoteConnection("env").status).toBe("connected");
  });

  it("finds out by itself how a dial another request started ended", async () => {
    recordRemoteConnection("env");
    recordRemoteConnection(
      "env",
      "Machine is unreachable right now: a connection attempt is in progress.",
    );
    expect(readRemoteConnection("env").status).toBe("connecting");
    request.mockResolvedValue({ capabilities: [] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(readRemoteConnection("env").status).toBe("connected");
  });

  it("does not retry, or prompt, when SSH needs a password", async () => {
    recordRemoteConnection("env", denied);
    expect(readRemoteConnection("env").status).toBe("needs-auth");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(request).not.toHaveBeenCalled();
    expect(requestReconnect).not.toHaveBeenCalled();
  });

  it("retries at once when the window gains focus or the network returns", async () => {
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    await focusWindow();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("re-checks a machine waiting for sign-in on focus, without prompting", async () => {
    recordRemoteConnection("env", denied);
    request.mockResolvedValue({});
    await focusWindow();
    await vi.advanceTimersByTimeAsync(0);
    expect(readRemoteConnection("env").status).toBe("connected");
    expect(requestReconnect).not.toHaveBeenCalled();
  });

  it("does not dial a down machine again for focus events within 15 seconds", async () => {
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    await focusWindow();
    await vi.advanceTimersByTimeAsync(1_000);
    await focusWindow();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("measures focus cooldown from dial settlement after a slow SSH timeout and scales cooldown with failures without delaying manual reconnect", async () => {
    request.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error("SSH timed out connecting to the machine.")), 18_000);
        }),
    );
    recordRemoteConnection("env", down);
    // First focus triggers attempt #1 which takes 18 s to time out.
    await focusWindow();
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(18_000);

    // 2 s after the 18 s timeout settled (20 s after start), focus must still respect the 15 s cooldown.
    await vi.advanceTimersByTimeAsync(2_000);
    await focusWindow();
    expect(request).toHaveBeenCalledTimes(1);

    // Scheduled backoff attempt #2 runs at +4 s after attempt #1 settled and takes 18 s.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(18_000);

    // After 2 failures the focus cooldown doubles to 30 s from settlement: a focus at +20 s is skipped.
    // (Scheduled timer #3 is at +8 s, which runs attempt #3 and doubles cooldown to 60 s.)
    await vi.advanceTimersByTimeAsync(8_000);
    expect(request).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(18_000);

    // Now at 3 failures (60 s focus cooldown, 16 s timer): a brief hide/show (< 10 min) must NOT
    // reset retryCounts or fire an immediate dial.
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(5_000);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(3);

    // Bouncing machine focus right after a failure also respects cooldown.
    releaseFocus();
    releaseFocus = focusMachine("env");
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(3);

    // Manual reconnect is never delayed by focus cooldown or backoff.
    request.mockResolvedValueOnce({ capabilities: [] });
    await expect(reconnectRemoteMachine("env")).resolves.toEqual({ ok: true });
    expect(request).toHaveBeenCalledTimes(4);
    visibility.mockRestore();
  });

  it("re-checks a machine waiting for sign-in on focus at most once in five minutes", async () => {
    recordRemoteConnection("env", denied);
    request.mockRejectedValue(denied);
    await focusWindow();
    await vi.advanceTimersByTimeAsync(60_000);
    await focusWindow();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await focusWindow();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(2);
    expect(requestReconnect).not.toHaveBeenCalled();
  });

  it("keeps backing off a host that drops again at once, and starts over after a stable connection", async () => {
    request.mockRejectedValueOnce(down).mockResolvedValue({ capabilities: [] });
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(2_000 + 4_000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(readRemoteConnection("env").status).toBe("connected");
    // Dropped within 30 seconds: the next wait is the third rung, not the first.
    await vi.advanceTimersByTimeAsync(10_000);
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(7_999);
    expect(request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(3);
    // Up for 30 seconds: the next drop retries after the shortest wait again.
    await vi.advanceTimersByTimeAsync(30_000);
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("dials nothing while offline, and starts over at once when the network returns", async () => {
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(2_000 + 4_000 + 8_000);
    expect(request).toHaveBeenCalledTimes(3);
    online = false;
    window.dispatchEvent(new Event("offline"));
    await focusWindow();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(request).toHaveBeenCalledTimes(3);
    online = true;
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(4);
    // The ladder restarted: the next wait is about four seconds, not sixteen.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(request).toHaveBeenCalledTimes(5);
  });
});

describe("with automatic reconnecting turned off", () => {
  it("makes no timer, focus, network or visibility retries", async () => {
    saveRemoteAutoReconnect(false);
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await focusWindow();
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(request).not.toHaveBeenCalled();
    expect(readRemoteConnection("env").status).toBe("unreachable");
  });

  it("still reconnects when the user asks", async () => {
    saveRemoteAutoReconnect(false);
    recordRemoteConnection("env", down);
    request.mockResolvedValue({});
    expect(await reconnectRemoteMachine("env")).toEqual({ ok: true });
    expect(request).toHaveBeenCalledWith("m1", "environment.describe", {}, true);
    expect(readRemoteConnection("env").status).toBe("connected");
  });

  it("cancels waiting retries when switched off, and resumes at once when switched on", async () => {
    request.mockRejectedValue(down);
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(1_000);
    saveRemoteAutoReconnect(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(request).not.toHaveBeenCalled();
    // Turning it back on tries the machine that is down now, not after a wait.
    saveRemoteAutoReconnect(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    // ...and the schedule continues from there.
    await vi.advanceTimersByTimeAsync(3_999);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("re-checks a machine waiting for sign-in once when switched on, without prompting", async () => {
    saveRemoteAutoReconnect(false);
    recordRemoteConnection("env", denied);
    request.mockRejectedValue(denied);
    saveRemoteAutoReconnect(true);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(requestReconnect).not.toHaveBeenCalled();
  });
});

describe("a dropped tunnel", () => {
  it("starts the retry schedule once, without waiting for a request to fail", async () => {
    request.mockRejectedValue(down);
    recordRemoteConnection("env");
    applyRemoteConnection("env", {
      type: "tunnel-exit",
      exitCode: 255,
      stderr: "Timeout, server mini not responding.",
      at: 0,
    });
    expect(readRemoteConnection("env").status).toBe("unreachable");
    // A request failing just after the drop adds neither a state change nor a second timer.
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(request).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe("reconnectRemoteMachine", () => {
  it("marks only the attempts the user asked for, so background retries stay quiet", async () => {
    let finish!: (value: unknown) => void;
    request.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    recordRemoteConnection("env", down);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(isReconnecting("env")).toBe(true);
    expect(isReconnectRequested("env")).toBe(false);
    // Asking while a background attempt runs joins it and shows progress.
    const pending = reconnectRemoteMachine("env");
    expect(isReconnectRequested("env")).toBe(true);
    finish({});
    expect(await pending).toEqual({ ok: true });
    expect(isReconnecting("env")).toBe(false);
    expect(isReconnectRequested("env")).toBe(false);
  });

  it("ignores a late recovery after the route changes, without ending the replacement attempt", async () => {
    const finishes: ((value: unknown) => void)[] = [];
    request.mockImplementation(() => new Promise((resolve) => finishes.push(resolve)));
    const old = reconnectRemoteMachine("env");
    await vi.advanceTimersByTimeAsync(0);
    invalidateConnection("env");
    const replacement = reconnectRemoteMachine("env");
    await vi.advanceTimersByTimeAsync(0);
    finishes[0]({});
    expect((await old).ok).toBe(false);
    expect(isReconnecting("env")).toBe(true);
    expect(readRemoteConnection("env").status).not.toBe("connected");
    finishes[1]({});
    expect(await replacement).toEqual({ ok: true });
    expect(isReconnecting("env")).toBe(false);
  });

  it("cancels quiet recovery without accepting its late success or restarting retries", async () => {
    let finish!: (value: unknown) => void;
    request.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    recordRemoteConnection("env", down);
    const pending = reconnectRemoteMachine("env");
    await vi.advanceTimersByTimeAsync(0);
    cancelRemoteReconnect("env");
    finish({});
    expect((await pending).ok).toBe(false);
    expect(isReconnecting("env")).toBe(false);
    expect(readRemoteLifecycle("env").phase).toBe("waiting");
    await vi.advanceTimersByTimeAsync(120_000);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    expect(readRemoteConnection("env").status).toBe("unreachable");
    request.mockResolvedValue({});
    expect(await reconnectRemoteMachine("env")).toEqual({ ok: true });
  });
  it("resumes automatic recovery by itself once a stopped reconnect has waited out its pause", async () => {
    let finish!: (value: unknown) => void;
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    recordRemoteConnection("env", down);
    const pending = reconnectRemoteMachine("env");
    await vi.advanceTimersByTimeAsync(0);
    cancelRemoteReconnect("env");
    finish({});
    await pending;
    expect(readRemoteLifecycle("env").paused).toBe(true);
    request.mockResolvedValue({ capabilities: [] });
    await vi.advanceTimersByTimeAsync(PAUSE_RESUME_MS - 1);
    expect(request).toHaveBeenCalledTimes(1);
    expect(readRemoteLifecycle("env").paused).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(readRemoteLifecycle("env").paused).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(readRemoteConnection("env").status).toBe("connected");
  });
  it("asks for a fresh tunnel and reports success", async () => {
    recordRemoteConnection("env", down);
    request.mockResolvedValue({});
    expect(await reconnectRemoteMachine("env")).toEqual({ ok: true });
    expect(request).toHaveBeenCalledWith("m1", "environment.describe", {}, true);
    expect(readRemoteConnection("env").status).toBe("connected");
  });

  it("reports why it failed and hands over to Connections only for a sign-in", async () => {
    request.mockRejectedValue(down);
    const failed = await reconnectRemoteMachine("env", { signIn: true });
    expect(failed.ok).toBe(false);
    expect(requestReconnect).not.toHaveBeenCalled();
    request.mockRejectedValue(denied);
    await reconnectRemoteMachine("env", { signIn: false });
    expect(requestReconnect).not.toHaveBeenCalled();
    await reconnectRemoteMachine("env", { signIn: true });
    expect(requestReconnect).toHaveBeenCalledWith("m1");
  });

  it("shares one request between simultaneous attempts", async () => {
    request.mockResolvedValue({});
    await Promise.all([reconnectRemoteMachine("env"), reconnectRemoteMachine("env")]);
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe("reconnect failures", () => {
  it("explains a timed-out attempt in words instead of raw RPC text or an older reason", async () => {
    recordRemoteConnection("env", down);
    request.mockRejectedValue("Host rejected request: [RPC_TIMEOUT] request timed out");
    const result = await reconnectRemoteMachine("env");
    expect(result).toEqual({
      ok: false,
      error: "This computer didn’t answer in time. Try again in a moment.",
    });
  });

  it("does not turn an unregistered machine into an outage that retries forever", async () => {
    registry.missing = true;
    recordRemoteConnection("env", down);
    const result = await reconnectRemoteMachine("env");
    expect(result).toEqual({
      ok: false,
      error: "This computer is not connected to that computer.",
    });
    expect(readRemoteConnection("env").status).toBe("connecting");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(request).not.toHaveBeenCalled();
    expect(isReconnecting("env")).toBe(false);
  });
});
