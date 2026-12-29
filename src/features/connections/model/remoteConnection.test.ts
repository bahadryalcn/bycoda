import { describe, expect, it, vi } from "vitest";
import { setLanguagePreference } from "../../../shared/i18n";
import {
  autoRetryDelay,
  blocksSending,
  connectionIndicator,
  connectionOutcome,
  INITIAL_CONNECTION,
  isPairingRefused,
  localizeConnectionReason,
  reduceConnection,
  sanitizeConnectionError,
  sendAfterReconnect,
  shouldAutoRetry,
  type RemoteConnectionState,
} from "./remoteConnection";
import { PROOF_REQUIRED } from "./connectionReason";

const down = "Machine is unreachable. Check the host and SSH tunnel, then reconnect.";
const denied =
  "SSH connection failed: user@host: Permission denied (publickey). Open Settings → Machines and reconnect to check access.";
const timedOut = "SSH timed out connecting to the machine.";

describe("connectionOutcome", () => {
  it("gives no status for a request refused because the machine is turned off", () => {
    const refused = Object.assign(new Error("Machine connection is disabled"), {
      code: "RPC_WS_DISABLED",
    });
    expect(connectionOutcome(refused)).toEqual({});
    for (const state of [
      { status: "connected", lastSeen: 10 },
      { status: "unreachable", error: "down", lastSeen: 10 },
    ] as const)
      expect(reduceConnection(state, { type: "failure", error: refused, at: 20 })).toBe(state);
  });

  it.each(["RPC_WS_BLOCKED", "RPC_WS_TLS", "RPC_WS_SCHEMA"])(
    "holds sending for %s until explicit recovery",
    (code) => {
      const error = Object.assign(new Error(`${code}: Host admission failed`), { code });
      const state = reduceConnection(
        { status: "connected", lastSeen: 10 },
        { type: "failure", error, at: 20 },
      );
      expect(state).toMatchObject({ status: "connection-blocked", lastSeen: 10 });
      expect(blocksSending(state.status)).toBe(true);
      expect(shouldAutoRetry(state.status)).toBe(false);
      expect(reduceConnection(state, { type: "ok", at: 30 })).toBe(state);
      expect(reduceConnection(state, { type: "failure", error: down, at: 40 })).toBe(state);
      expect(reduceConnection(state, { type: "recovered", at: 50 })).toEqual({
        status: "connected",
        lastSeen: 50,
      });
    },
  );
  it("tells a silent machine from one that needs a sign-in", () => {
    expect(connectionOutcome(down).status).toBe("unreachable");
    expect(
      connectionOutcome(new Error("SSH connection failed: Connection timed out.")).status,
    ).toBe("unreachable");
    expect(connectionOutcome(denied).status).toBe("needs-auth");
    // Background attempts never prompt (BatchMode), so a timeout is the network.
    expect(connectionOutcome(timedOut).status).toBe("unreachable");
    expect(connectionOutcome("SSH connection failed: Host key verification failed.").status).toBe(
      "host-key",
    );
    expect(connectionOutcome("Host is not running on the machine. Start it.").status).toBe(
      "host-not-running",
    );
  });

  it("uses ssh's exit status and the port check the desktop sends along", () => {
    const tagged = (tag: string, stderr: string) =>
      `SSH connection failed (${tag}): ${stderr}. Open Settings`;
    expect(connectionOutcome(tagged("exit 255, host reachable", "")).status).toBe("needs-auth");
    expect(connectionOutcome(tagged("exit 255, host unreachable", "")).status).toBe("unreachable");
    expect(connectionOutcome(tagged("exit 255", "mystery")).status).toBe("unreachable");
    expect(
      connectionOutcome(tagged("exit 255, host unreachable", "Permission denied (publickey)."))
        .status,
    ).toBe("needs-auth");
  });

  it("reads an old host and a machine that answered with its own error", () => {
    expect(connectionOutcome("Host rejected request: Unsupported workspace command").status).toBe(
      "outdated-host",
    );
    expect(connectionOutcome("Host rejected request: Branch x does not exist")).toEqual({
      status: "connected",
    });
  });

  it("explains the reason briefly and never shows commands or secrets", () => {
    expect(connectionOutcome(down).error).toBe(
      "The machine did not answer. It may be off, asleep or offline.",
    );
    expect(connectionOutcome(denied).error).toMatch(/password or key/);
    const leaky = connectionOutcome(
      "SSH connection failed: ssh -T -o BatchMode=yes -i /home/me/key host. Bearer abc.def-123 token=hunter2",
    ).error!;
    expect(leaky).not.toMatch(/BatchMode|abc\.def|hunter2|ssh -T/);
  });
});

describe("sanitizeConnectionError", () => {
  it("drops the settings hint, collapses whitespace and bounds the length", () => {
    expect(
      sanitizeConnectionError(
        "No route\n to host. Open Settings → Machines and reconnect to check access.",
      ),
    ).toBe("No route to host.");
    expect(sanitizeConnectionError("x".repeat(500)).length).toBe(198);
  });

  it("keeps a complete grapheme at the truncation boundary", () => {
    const prefix = "x".repeat(196) + "👩‍💻";
    expect(sanitizeConnectionError(prefix + "y".repeat(10))).toBe(prefix + "…");
  });
});

describe("reduceConnection", () => {
  const ok = (at: number) => ({ type: "ok", at }) as const;
  const fail = (error: unknown, at = 0) => ({ type: "failure", error, at }) as const;

  it("moves between connected, unreachable and needs-auth, keeping when it was last seen", () => {
    let state = reduceConnection(INITIAL_CONNECTION, ok(100));
    expect(state).toEqual({ status: "connected", lastSeen: 100 });
    state = reduceConnection(state, fail(down, 200));
    expect(state).toMatchObject({ status: "unreachable", lastSeen: 100 });
    state = reduceConnection(state, fail(denied, 300));
    expect(state).toMatchObject({ status: "needs-auth", lastSeen: 100 });
    state = reduceConnection(state, ok(400));
    expect(state).toEqual({ status: "connected", lastSeen: 400 });
  });

  it("returns the same object for a repeated failure", () => {
    const state = reduceConnection(INITIAL_CONNECTION, fail(down));
    expect(reduceConnection(state, fail(down, 5))).toBe(state);
  });

  it("shows a dropped tunnel at once, and one drop is one change", () => {
    let state = reduceConnection(INITIAL_CONNECTION, ok(100));
    const exit = {
      type: "tunnel-exit",
      exitCode: 255,
      stderr: "Timeout, server mini not responding.",
      at: 200,
    } as const;
    state = reduceConnection(state, exit);
    expect(state).toMatchObject({ status: "unreachable", lastSeen: 100 });
    expect(state.error).toMatch(/dropped.*not responding/);
    // The request that fails next only says "did not answer": nothing changes.
    expect(reduceConnection(state, fail(down, 250))).toBe(state);
    expect(reduceConnection(state, exit)).toBe(state);
    // A drop that needs the user says so.
    const signIn = reduceConnection(state, {
      ...exit,
      stderr: "user@mini: Permission denied (publickey).",
    });
    expect(signIn.status).toBe("needs-auth");
  });

  it("ignores a late tunnel exit once the machine waits for the user", () => {
    const waiting = reduceConnection(INITIAL_CONNECTION, fail(denied));
    expect(reduceConnection(waiting, { type: "tunnel-exit", stderr: "", at: 1 })).toBe(waiting);
  });

  it("leaves a connected machine's state alone when a request times out", () => {
    const state = { status: "connected", lastSeen: 100 } as const;
    const timeout =
      "The host request did not complete [RPC_TIMEOUT] (workspace.run). The host exceeded the request deadline.";
    expect(reduceConnection(state, fail(timeout, 200))).toBe(state);
    expect(reduceConnection(state, fail("Invalid host response", 200))).toBe(state);
  });

  it("keeps an unreachable machine unreachable when a request times out", () => {
    const state = reduceConnection(INITIAL_CONNECTION, fail(down, 200));
    expect(state.status).toBe("unreachable");
    expect(
      reduceConnection(
        state,
        fail("The host request did not complete [RPC_PROTOCOL] (git.index).", 300),
      ),
    ).toBe(state);
  });

  it("does not mark a machine connected for a timeout or a bad answer", () => {
    expect(connectionOutcome("Invalid host response").status).toBeUndefined();
    expect(
      connectionOutcome("The host request did not complete [RPC_TIMEOUT] (workspace.run). Retry.")
        .status,
    ).toBeUndefined();
    const connecting = reduceConnection(INITIAL_CONNECTION, fail("Invalid host response", 5));
    expect(connecting).toBe(INITIAL_CONNECTION);
  });

  it("treats a revoked pairing as an identity problem: no blind retry, pair again", () => {
    const text =
      "Host rejected request [RPC_AUTHORIZATION] (workspace.run). This machine no longer accepts this computer's pairing; pair it again.";
    expect(connectionOutcome(text)).toEqual({
      status: "identity-mismatch",
      error:
        "This machine no longer accepts this computer’s pairing. Add it again in Settings → Devices & sharing.",
      specific: true,
    });
    const state = reduceConnection({ status: "connected", lastSeen: 10 }, fail(text, 20));
    expect(state).toMatchObject({ status: "identity-mismatch", lastSeen: 10 });
    expect(reduceConnection(state, ok(30))).toBe(state);
    expect(blocksSending(state.status)).toBe(true);
  });

  it("tells the owner to re-pair privately when a public tunnel refused an unbound computer", () => {
    const text =
      "Host rejected request [RPC_AUTHORIZATION] [RPC_PROOF_REQUIRED] (environment.describe). Re-pair this computer over a private connection (SSH, the local network or Tailscale): this machine does not accept an unbound computer over a public tunnel.";
    const outcome = connectionOutcome(text);
    expect(outcome).toMatchObject({ status: "identity-mismatch", specific: true });
    expect(outcome.error).toBe(PROOF_REQUIRED);
    const state = reduceConnection({ status: "connected", lastSeen: 10 }, fail(text, 20));
    expect(isPairingRefused(state)).toBe(true);
    expect(reduceConnection(state, ok(30))).toBe(state);
  });

  it("blocks a machine whose route a proxy refused, with its own reason", () => {
    const text =
      "Host rejected request [RPC_ROUTE_REJECTED] (sessions.queue.get). A proxy or origin header in front of the machine was refused; check the route to it.";
    expect(connectionOutcome(text)).toEqual({
      status: "connection-blocked",
      error: "A proxy or origin header in front of the machine was refused. Check the route to it.",
      specific: true,
    });
    const state = reduceConnection({ status: "connected", lastSeen: 10 }, fail(text, 20));
    expect(state).toMatchObject({ status: "connection-blocked", lastSeen: 10 });
    expect(reduceConnection(state, ok(30))).toBe(state);
  });

  it("counts a machine's own error as an answer", () => {
    const state = reduceConnection(INITIAL_CONNECTION, fail(down));
    expect(reduceConnection(state, fail("Host rejected request: nope", 9)).status).toBe(
      "connected",
    );
  });

  it("keeps an outdated host noticed until a reconnect or update", () => {
    let state = reduceConnection(INITIAL_CONNECTION, fail("Unsupported host method"));
    expect(state.status).toBe("outdated-host");
    state = reduceConnection(state, ok(1));
    expect(state.status).toBe("outdated-host");
    expect(reduceConnection(state, { type: "recovered", at: 2 })).toEqual({
      status: "connected",
      lastSeen: 2,
    });
  });
});

describe("automatic retry rule", () => {
  it("doubles the wait up to one minute, jittered between half and all of it", () => {
    const most = () => 1;
    const least = () => 0;
    expect([0, 1, 2, 3, 4, 5, 20].map((attempt) => autoRetryDelay(attempt, most))).toEqual([
      2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000,
    ]);
    expect([0, 8].map((attempt) => autoRetryDelay(attempt, least))).toEqual([1_000, 30_000]);
  });

  it("only retries a machine that is silent or still owes an answer, never one that needs the owner", () => {
    for (const status of ["unreachable", "host-not-running", "connecting"] as const)
      expect(shouldAutoRetry(status)).toBe(true);
    for (const status of [
      "needs-auth",
      "host-key",
      "identity-mismatch",
      "connection-blocked",
      "connected",
      "outdated-host",
    ] as const)
      expect(shouldAutoRetry(status)).toBe(false);
  });
});

describe("a dial in progress", () => {
  const connecting = "Machine is unreachable right now: a connection attempt is in progress.";
  const fail = (error: unknown) => ({ type: "failure", error, at: 20 }) as const;

  it("ends the previous connected at once and keeps when the machine last answered", () => {
    for (const refusal of [connecting, new Error(connecting), `RPC_WS_SSH: ${connecting}`])
      expect(reduceConnection({ status: "connected", lastSeen: 10 }, fail(refusal))).toEqual({
        status: "connecting",
        lastSeen: 10,
      });
  });

  it("changes nothing about a machine already known to be down", () => {
    const state = { status: "unreachable", error: "off", lastSeen: 10 } as const;
    expect(reduceConnection(state, fail(connecting))).toBe(state);
  });
});

it("keeps the reason a machine waits for the owner when a read finds no tunnel", () => {
  const refused = {
    type: "failure",
    error: "Machine is unreachable. No active SSH tunnel.",
    at: 20,
  } as const;
  for (const status of ["needs-auth", "host-key", "host-not-running", "unreachable"] as const) {
    const state = { status, error: "why", lastSeen: 10 };
    expect(reduceConnection(state, refused)).toBe(state);
  }
  expect(reduceConnection({ status: "connected", lastSeen: 10 }, refused)).toMatchObject({
    status: "unreachable",
    lastSeen: 10,
  });
});

it("does not count a command this app refuses for other machines as an answer", () => {
  const state = { status: "unreachable", error: "off", lastSeen: 10 } as const;
  expect(
    reduceConnection(state, {
      type: "failure",
      error: new Error("This isn’t available for projects on another machine yet."),
      at: 20,
    }),
  ).toBe(state);
});

describe("sendAfterReconnect", () => {
  const base = () => ({
    reconnect: vi.fn(async () => ({ ok: true }) as const),
    send: vi.fn(() => true),
    wake: vi.fn(),
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("sends at once when the machine is not known to be down", async () => {
    const fakes = base();
    expect(await sendAfterReconnect({ status: "connected", ...fakes })).toEqual({ sent: true });
    expect(fakes.reconnect).not.toHaveBeenCalled();
    expect(fakes.wake).not.toHaveBeenCalled();
  });

  it("saves and sends at once while the machine is down, without waiting for it", async () => {
    let finish!: (value: { ok: boolean }) => void;
    const fakes = {
      ...base(),
      reconnect: vi.fn(() => new Promise<never>((resolve) => (finish = resolve as never))),
    };
    expect(await sendAfterReconnect({ status: "unreachable", ...fakes })).toEqual({ sent: true });
    expect(fakes.send).toHaveBeenCalledTimes(1);
    expect(fakes.reconnect).toHaveBeenCalledTimes(1);
    expect(fakes.wake).not.toHaveBeenCalled();
    finish({ ok: true });
    await settle();
    expect(fakes.wake).toHaveBeenCalledTimes(1);
  });

  it("wakes the poll once a background reconnect answers, and not after a failure", async () => {
    const fakes = base();
    await sendAfterReconnect({ status: "connection-blocked", ...fakes });
    await settle();
    expect(fakes.wake).toHaveBeenCalledTimes(1);
    const failed = {
      ...base(),
      reconnect: vi.fn(async () => ({ ok: false, error: "no" }) as const),
    };
    await sendAfterReconnect({ status: "unreachable", ...failed });
    await settle();
    expect(failed.wake).not.toHaveBeenCalled();
  });

  it("holds a message only when a sign-in is needed and the reconnect fails, and says why", async () => {
    const fakes = base();
    fakes.reconnect.mockResolvedValue({ ok: false, error: "no answer" } as never);
    expect(await sendAfterReconnect({ status: "needs-auth", ...fakes })).toEqual({
      sent: false,
      failure: "reconnect",
      error: "no answer",
    });
    expect(fakes.send).not.toHaveBeenCalled();
  });

  it("waits for a sign-in before sending, then wakes the poll", async () => {
    const fakes = base();
    expect(await sendAfterReconnect({ status: "host-key", ...fakes })).toEqual({ sent: true });
    expect(fakes.reconnect.mock.invocationCallOrder[0]).toBeLessThan(
      fakes.send.mock.invocationCallOrder[0],
    );
    expect(fakes.wake).toHaveBeenCalledTimes(1);
  });

  it("waits for the view to be ready before sending, without a time limit", async () => {
    let ready!: (value: boolean) => void;
    const fakes = {
      ...base(),
      ready: vi.fn(() => new Promise<boolean>((resolve) => (ready = resolve))),
    };
    const pending = sendAfterReconnect({ status: "connected", ...fakes });
    await settle();
    expect(fakes.send).not.toHaveBeenCalled();
    ready(true);
    expect(await pending).toEqual({ sent: true });
    expect(fakes.send).toHaveBeenCalledTimes(1);
  });

  it("reports a declined message as not sent", async () => {
    const declined = { ...base(), send: vi.fn(() => false) };
    expect(await sendAfterReconnect({ status: "connected", ...declined })).toEqual({ sent: false });
  });
});

describe("indicators", () => {
  const state = (status: RemoteConnectionState["status"], error?: string) => ({ status, error });

  it("marks connected green, connecting amber and a lost machine red", () => {
    expect(connectionIndicator(state("connected"), false).tone).toBe("connected");
    expect(connectionIndicator(state("connecting"), false).tone).toBe("connecting");
    expect(connectionIndicator(state("unreachable", "It is off."), false)).toEqual({
      tone: "down",
      label: "Not connected. It is off.",
    });
    expect(connectionIndicator(state("needs-auth"), true).tone).toBe("connecting");
    expect(connectionIndicator(state("outdated-host", "Needs update."), false).tone).toBe(
      "connected",
    );
  });

  it("blocks sending only when messages cannot get through", () => {
    expect(blocksSending("unreachable")).toBe(true);
    expect(blocksSending("needs-auth")).toBe(true);
    expect(blocksSending("host-key")).toBe(true);
    expect(blocksSending("host-not-running")).toBe(true);
    expect(blocksSending("outdated-host")).toBe(false);
    expect(blocksSending("connecting")).toBe(false);
  });
});

describe("a result the app refused (RPC_WS_RESULT)", () => {
  const refused = Object.assign(new Error("RPC_WS_RESULT: Host result does not match"), {
    code: "RPC_WS_RESULT",
  });

  it("is an answer from the machine, never a blocked or unreachable connection", () => {
    expect(connectionOutcome(refused)).toEqual({ status: "connected" });
    const connected = { status: "connected", lastSeen: 10 } as const;
    const next = reduceConnection(connected, { type: "failure", error: refused, at: 20 });
    expect(next.status).toBe("connected");
    expect(blocksSending(next.status)).toBe(false);
  });

  it("does not lift a connection that is really blocked", () => {
    const blocked = { status: "connection-blocked", error: "TLS", lastSeen: 10 } as const;
    expect(reduceConnection(blocked, { type: "failure", error: refused, at: 20 })).toBe(blocked);
  });

  it("gives no status for a request this computer refused before sending it", () => {
    const local = Object.assign(new Error("RPC_WS_VALIDATION: Host request does not match"), {
      code: "RPC_WS_VALIDATION",
    });
    expect(connectionOutcome(local)).toEqual({});
    const down = { status: "unreachable", error: "down", lastSeen: 10 } as const;
    expect(reduceConnection(down, { type: "failure", error: local, at: 20 })).toBe(down);
  });

  it("strips native WS prefixes for blocked/identity errors and never marks local admission failures connected", () => {
    for (const [code, expectedStatus] of [
      ["RPC_WS_BLOCKED", "connection-blocked"],
      ["RPC_WS_SCHEMA", "connection-blocked"],
      ["RPC_WS_TLS", "connection-blocked"],
      ["RPC_WS_IDENTITY", "identity-mismatch"],
      ["RPC_WS_DISCOVERY", "unreachable"],
    ] as const) {
      const stored = `${code}: raw detail`;
      const typed = Object.assign(new Error("raw detail"), { code });
      for (const sample of [stored, typed]) {
        const outcome = connectionOutcome(sample);
        expect(outcome.status).toBe(expectedStatus);
        expect(outcome.error).toBeTruthy();
        expect(outcome.error).not.toContain(code);
      }
    }
    for (const code of ["RPC_WS_STORE", "RPC_WS_ROUTE_CHANGED", "RPC_WS_TASK"] as const) {
      const stored = `${code}: local admission issue`;
      const typed = Object.assign(new Error("local admission issue"), { code });
      expect(connectionOutcome(stored)).toEqual({});
      expect(connectionOutcome(typed)).toEqual({});
    }
  });

  it("localizes host-key hints and dropped SSH prefixes in non-English locales while keeping redaction", async () => {
    try {
      await setLanguagePreference("de");
      const hostKey = connectionOutcome("SSH connection failed: Host key verification failed.");
      expect(hostKey.status).toBe("host-key");
      const localizedHostKey = localizeConnectionReason(hostKey.error!);
      expect(localizedHostKey).not.toBe(hostKey.error);
      expect(localizedHostKey).not.toContain("Sign in and reconnect");

      const dropped = reduceConnection(
        { status: "connected", lastSeen: 10 },
        {
          type: "tunnel-exit",
          exitCode: 255,
          stderr: "Connection reset by peer token=secret123",
          at: 20,
        },
      );
      expect(dropped.status).toBe("unreachable");
      const localizedDropped = localizeConnectionReason(dropped.error!);
      expect(localizedDropped).not.toBe(dropped.error);
      expect(localizedDropped).not.toContain("The SSH connection dropped");
      expect(localizedDropped).toContain("Connection reset by peer");
      expect(localizedDropped).not.toContain("secret123");

      const droppedBare = reduceConnection(
        { status: "connected", lastSeen: 10 },
        { type: "tunnel-exit", exitCode: 255, stderr: "", at: 20 },
      );
      expect(localizeConnectionReason(droppedBare.error!)).not.toBe(droppedBare.error);
    } finally {
      await setLanguagePreference("en");
    }
  });

  it("localizes SSH timeout and OpenSSH start failures while preserving sanitized OS details", async () => {
    try {
      await setLanguagePreference("de");
      const timeoutOutcome = connectionOutcome(timedOut);
      expect(timeoutOutcome.status).toBe("unreachable");
      const localizedTimeout = localizeConnectionReason(timeoutOutcome.error!);
      expect(localizedTimeout).not.toBe(timeoutOutcome.error);
      expect(localizedTimeout).not.toContain("SSH timed out");

      const startOutcome = connectionOutcome(
        "Could not start OpenSSH: No such file or directory token=secret123",
      );
      expect(startOutcome.status).toBe("unreachable");
      const localizedStart = localizeConnectionReason(startOutcome.error!);
      expect(localizedStart).not.toBe(startOutcome.error);
      expect(localizedStart).not.toContain("Could not start OpenSSH");
      expect(localizedStart).toContain("No such file or directory");
      expect(localizedStart).not.toContain("secret123");

      const startBare = connectionOutcome("Could not start OpenSSH:");
      expect(startBare.status).toBe("unreachable");
      const localizedBare = localizeConnectionReason(startBare.error!);
      expect(localizedBare).not.toBe(startBare.error);
      expect(localizedBare).not.toContain("Could not start OpenSSH");
    } finally {
      await setLanguagePreference("en");
    }
  });
});
