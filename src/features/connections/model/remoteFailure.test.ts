import { describe, expect, it } from "vitest";
import { TimeoutError } from "../../../shared/lib/withTimeout";
import {
  classifyRemoteError,
  describeLocalError,
  describeRemoteError,
  isConnectionFailure,
  isConnectionOrConnectingError,
  isHostAuthorizationRefusal,
  isLocalRefusal,
  isPresentedConnectionOutage,
  isTimeoutFailure,
  isTransientTransportError,
  isUnsupportedRemoteRoute,
  isWorkspaceNotRegisteredRefusal,
  presentRemoteError,
  unreachablePollDelay,
} from "./remoteFailure";
import { delegatedDiscoveryFailure } from "./useDelegatedRunDiscovery";

describe("a machine turned off on this computer", () => {
  const code = Object.assign(new Error("Machine connection is disabled"), {
    code: "RPC_WS_DISABLED",
  });

  it.each([
    code,
    "RPC_WS_DISABLED: Machine connection is disabled",
    "Error: Machine connection is disabled",
    "Machine connection is disabled",
  ])("classifies %s as disabled, not an answer or an outage", (error) => {
    const failure = classifyRemoteError(error);
    expect(failure.kind).toBe("disabled");
    expect(isConnectionFailure(failure)).toBe(false);
    expect(isTransientTransportError(error)).toBe(false);
    expect(isTimeoutFailure(error)).toBe(false);
  });

  it("shows a turned-off sentence even for passive loads, never the native English", () => {
    expect(presentRemoteError(code)).toBe(
      "This computer is turned off. Turn it on in Settings → Devices & sharing.",
    );
    expect(presentRemoteError(code, { explicit: true })).not.toMatch(/disabled/i);
  });

  it("does not take a host's own error that mentions it for a refusal", () => {
    expect(
      classifyRemoteError("Host rejected request: Machine connection is disabled by policy").kind,
    ).toBe("other");
  });
});

describe("classifyRemoteError", () => {
  it("keeps the native in-progress SSH dial temporary without ignoring a genuine outage", () => {
    const connecting = "Machine is unreachable right now: a connection attempt is in progress.";
    expect(classifyRemoteError(connecting).kind).toBe("temporary");
    expect(isConnectionOrConnectingError(connecting)).toBe(true);
    expect(isConnectionOrConnectingError("RPC_WS_OVERLOAD: busy")).toBe(false);
    expect(presentRemoteError(connecting, { explicit: true })).toBe(
      "Waiting for the connection to this computer. Try again once it is back.",
    );
    expect(presentRemoteError(connecting, { graceExpired: true })).toBe(
      "Waiting for the connection to this computer. Try again once it is back.",
    );
    expect(classifyRemoteError("Machine is unreachable: SSH timed out").kind).toBe("unreachable");
  });
  it.each([
    ["RPC_WS_BLOCKED", "unreachable"],
    ["RPC_WS_SCHEMA", "unreachable"],
    ["RPC_WS_TLS", "unreachable"],
    ["RPC_WS_UNAVAILABLE", "unreachable"],
    ["RPC_WS_INTERRUPTED", "unreachable"],
    ["RPC_WS_IDENTITY", "identity"],
    ["RPC_WS_UNSUPPORTED", "outdated"],
  ])("classifies native %s as a connection failure", (code, kind) => {
    const error = Object.assign(new Error("Host admission failed"), { code });
    expect(classifyRemoteError(error).kind).toBe(kind);
    expect(classifyRemoteError(`${code}: Host admission failed`).kind).toBe(kind);
    expect(isConnectionFailure(classifyRemoteError(error))).toBe(true);
  });

  // CANCELLED once surfaced as a lasting "Retry workspace" error on a background read.
  it.each(["RPC_WS_DEADLINE", "RPC_WS_OVERLOAD", "RPC_WS_DETACHED", "RPC_WS_CANCELLED"])(
    "classifies native %s as temporary, not a lost connection",
    (code) => {
      const error = Object.assign(new Error("Host request was not sent"), { code });
      expect(classifyRemoteError(error)).toEqual({
        kind: "temporary",
        message: "Host request was not sent",
      });
      expect(classifyRemoteError(`${code}: Host request was not sent`).kind).toBe("temporary");
      expect(isConnectionFailure(classifyRemoteError(error))).toBe(false);
    },
  );

  it("keeps workspace containment and request-specific Native failures local to the operation", () => {
    for (const message of [
      "Host rejected request: Path is outside this machine’s projects",
      "RPC_WS_VALIDATION: Invalid workspace path",
      "RPC_WS_RESOURCE_RETIRED: Session was removed",
    ])
      expect(isConnectionFailure(classifyRemoteError(message))).toBe(false);
  });
  it("shows a process refused for a folder that is no longer a workspace without the transport code", () => {
    const sentence =
      "This folder is no longer a registered workspace on this machine. Reopen its project or worktree, then start again.";
    const error = `RPC_WS_REMOTE: ${sentence}`;
    expect(classifyRemoteError(error).kind).toBe("other");
    expect(isTransientTransportError(error)).toBe(false);
    expect(presentRemoteError(error, { explicit: true })).toBe(
      "This folder is no longer a registered workspace on this computer. Reopen its project or worktree, then start again.",
    );
    expect(isWorkspaceNotRegisteredRefusal(error)).toBe(true);
    expect(isWorkspaceNotRegisteredRefusal(new Error(sentence))).toBe(true);
    expect(
      isWorkspaceNotRegisteredRefusal(
        "RPC_WS_REMOTE: The Host operation could not be confirmed. Refresh its state before retrying.",
      ),
    ).toBe(false);
  });
  it("presents a clean summary for RPC_WS_REMOTE Host read failed while keeping raw details", () => {
    const raw =
      "RPC_WS_REMOTE: Host read failed. The operation outcome is unknown; reconcile its command receipt before retrying.";
    expect(presentRemoteError(raw, { explicit: true })).toBe("Couldn’t load from the computer");
    expect(describeRemoteError(raw)).toEqual({
      message: "Couldn’t load from the computer",
      details: raw,
    });
    expect(presentRemoteError("RPC_WS_REMOTE: Custom refusal", { explicit: true })).toBe(
      "Custom refusal",
    );
  });
  it.each([
    "Machine is unreachable. Check the host and SSH tunnel, then reconnect.",
    "SSH connection failed: Permission denied. Open Settings → Machines and reconnect to check access.",
    "SSH timed out. Open Settings → Machines and reconnect to authenticate.",
    "Could not start OpenSSH: not found",
    "The host request did not complete [RPC_HOST_UNAVAILABLE] (workspace.run:read_text_file).",
    "The host request did not complete [RPC_CONNECTION_INTERRUPTED] (workspace.run).",
    "Machine is no longer connected",
    "This project’s machine isn’t connected on this computer.",
    "Connect this project’s machine to open its files.",
  ])("treats %j as unreachable", (text) => {
    expect(classifyRemoteError(text).kind).toBe("unreachable");
    expect(classifyRemoteError(new Error(text)).kind).toBe("unreachable");
  });

  it.each([
    "The host request did not complete [RPC_TIMEOUT] (workspace.run). The host exceeded the request deadline.",
    "The host request did not complete [RPC_PROTOCOL] (git.index). The endpoint did not return a valid host response.",
    "Invalid host response",
    // A Host refusing a read for capacity, as older desktops reported it.
    "Host rejected request: Host read capacity is busy; retry later.",
    "RPC_WS_OVERLOAD: Host read capacity is busy; retry later.",
    "Host pending read request limit reached",
    // The session's owner moved while the list was read; the next read answers.
    "Host rejected request: Session read owner changed; retry",
    "Session read owner changed; retry",
  ])("classifies %j as temporary, not a lost connection", (text) => {
    expect(classifyRemoteError(text).kind).toBe("temporary");
    expect(classifyRemoteError(new Error(text)).kind).toBe("temporary");
    expect(isConnectionFailure(classifyRemoteError(text))).toBe(false);
  });

  it("classifies a bounded wait that elapsed (Host discovery) as temporary", () => {
    const error = new TimeoutError("Host discovery", 20_000);
    expect(classifyRemoteError(error)).toEqual({
      kind: "temporary",
      message: "Host discovery timed out after 20000ms",
    });
    expect(delegatedDiscoveryFailure(error)).toBeUndefined();
  });

  it("recognises a host that does not know the command", () => {
    for (const text of [
      "Host rejected request: Unsupported workspace command",
      "Host rejected request: Unsupported host method",
      "Unsupported remote operation",
      "Update Bycoda Host in Machines settings to use this project’s files.",
      "Update bycoda Host in Settings → Devices & sharing to use this project’s files.",
    ])
      expect(classifyRemoteError(text).kind).toBe("outdated");
  });

  it("strips the host's own prefix from the message", () => {
    expect(
      classifyRemoteError("Host rejected request: Update bycoda Host in Machines settings."),
    ).toEqual({
      kind: "outdated",
      message: "Update bycoda Host in Machines settings.",
    });
  });

  it("points users to the current device page for update errors from older Hosts", () => {
    const error = "Update bycoda Host in Machines settings to use this project’s files.";
    expect(presentRemoteError(error)).toBe(
      "Update bycoda in Settings → Devices & sharing to use this project’s files.",
    );
  });

  it("recognises a command this app does not offer remotely", () => {
    expect(
      classifyRemoteError(new Error("This isn’t available for projects on another machine yet."))
        .kind,
    ).toBe("unsupported");
  });

  it("leaves the host's own errors alone, without its prefix", () => {
    expect(classifyRemoteError("Host rejected request: Branch x does not exist")).toEqual({
      kind: "other",
      message: "Branch x does not exist",
    });
    expect(
      classifyRemoteError("The host request did not complete. Retry to confirm its result.").kind,
    ).toBe("other");
    expect(classifyRemoteError({ code: 1 }).kind).toBe("other");
  });

  it("only machine-level kinds count as connection failures", () => {
    expect(isConnectionFailure({ kind: "unreachable", message: "" })).toBe(true);
    expect(isConnectionFailure({ kind: "outdated", message: "" })).toBe(true);
    expect(isConnectionFailure({ kind: "unsupported", message: "" })).toBe(false);
    expect(isConnectionFailure({ kind: "other", message: "" })).toBe(false);
  });

  it("slows polling to 15 then 30 seconds", () => {
    expect([1, 2, 5].map(unreachablePollDelay)).toEqual([15_000, 30_000, 30_000]);
  });
});

it("classifies serialized RPC transport errors without losing their message", () => {
  expect(
    classifyRemoteError({
      message: "The host request did not complete [RPC_HOST_UNAVAILABLE] (workspace.run).",
    }).kind,
  ).toBe("unreachable");
});
it("does not mistake a Host operation error for a transport outage", () => {
  expect(
    classifyRemoteError("Host rejected request: SSH connection failed in deployment script").kind,
  ).toBe("other");
});

describe("presentRemoteError", () => {
  it("never returns an empty message for an error without text", () => {
    expect(presentRemoteError(new Error(""), { explicit: true })).toBe(
      "Something went wrong. Try again.",
    );
    expect(presentRemoteError(new Error(""))).toBe("Something went wrong. Try again.");
  });

  it.each([
    "RPC_WS_INTERRUPTED: Host connection was interrupted",
    "Connection changed while the request was running. Its outcome is unknown; refresh before retrying an action.",
    "ConnectionReset: os error 10054",
    "ConnectionAborted",
    "TimedOut",
    "RPC_WS_DEADLINE: late",
    "RPC_WS_OVERLOAD: busy",
  ])("hides transient transport error %s on background reads", (text) => {
    expect(isTransientTransportError(text)).toBe(true);
    expect(presentRemoteError(text)).toBeUndefined();
    expect(presentRemoteError(text, { explicit: true })).toBeTruthy();
  });

  it("asks the user to repeat an action once the link is back instead of showing transport text", () => {
    expect(presentRemoteError("ConnectionReset: os error 10054", { explicit: true })).toBe(
      "Waiting for the connection to this computer. Try again once it is back.",
    );
    expect(presentRemoteError("RPC_WS_OVERLOAD: busy", { explicit: true })).toBe(
      "This computer is busy right now. Try again in a moment.",
    );
    expect(
      presentRemoteError("RPC_WS_DEADLINE: Host request deadline elapsed", { explicit: true }),
    ).toBe("This computer didn’t answer in time. Try again in a moment.");
    expect(
      presentRemoteError("RPC_WS_DETACHED: Native consumer detached before host replied", {
        explicit: true,
      }),
    ).toBe("The connection was detached before this computer answered. Try again.");
    expect(
      presentRemoteError("RPC_WS_CANCELLED: Host request was cancelled while awaiting reply", {
        explicit: true,
      }),
    ).toBe("The request was cancelled before it finished. Try again.");
    expect(presentRemoteError("HOST_STOPPING: Host is stopping.", { explicit: true })).toBe(
      "bycoda on this computer is restarting. Try again in a moment.",
    );
    expect(presentRemoteError("Permission denied", { explicit: true })).toBe("Permission denied");
  });

  it.each(["Not a Git repository", "Unsupported host method"])(
    "keeps real failure %s visible",
    (text) => {
      expect(isTransientTransportError(text)).toBe(false);
      expect(presentRemoteError(text)).toBe(text);
    },
  );

  it("maps all eight native WS failure codes to friendly messages with sanitized details for both typed errors and stored prefixes", () => {
    const hardCases: Array<[string, string, RegExp]> = [
      ["RPC_WS_BLOCKED", "Owner sign-in is required Bearer secret-token", /blocked/i],
      ["RPC_WS_SCHEMA", "Protocol mismatch token=secret", /protocol/i],
      ["RPC_WS_TLS", "Certificate refused password=secret", /TLS/i],
      ["RPC_WS_IDENTITY", "Saved Host identity changed Bearer abc", /identity changed/i],
    ];
    for (const [code, detail, expected] of hardCases) {
      const stored = `${code}: ${detail}`;
      const typed = Object.assign(new Error(stored), { code, uncertain: false });
      for (const sample of [stored, typed]) {
        expect(isTransientTransportError(sample)).toBe(false);
        const presented = presentRemoteError(sample);
        expect(presented).toMatch(expected);
        expect(presented).not.toContain(code);
        const view = describeRemoteError(sample);
        expect(view.message).toBe(presented);
        expect(view.details).not.toContain("secret");
      }
    }

    const transientCases: Array<[string, string, RegExp]> = [
      ["RPC_WS_DISCOVERY", "Authenticated Host discovery failed Bearer secret", /verify/i],
      ["RPC_WS_STORE", "Native connection store is unavailable", /connection settings/i],
      ["RPC_WS_ROUTE_CHANGED", "Native connection changed before admission", /changed/i],
      ["RPC_WS_TASK", "host_connection_attach task failed: join error", /task ended/i],
    ];
    for (const [code, detail, expected] of transientCases) {
      const stored = `${code}: ${detail}`;
      const typed = Object.assign(new Error(stored), { code, uncertain: false });
      for (const sample of [stored, typed]) {
        expect(isTransientTransportError(sample)).toBe(true);
        expect(presentRemoteError(sample)).toBeUndefined();
        const presented = presentRemoteError(sample, { explicit: true });
        expect(presented).toMatch(expected);
        expect(presented).not.toContain(code);
        const view = describeRemoteError(sample);
        expect(view.message).toBe(presented);
        expect(view.details).not.toContain("secret");
      }
    }
  });

  it("reports unknown outcome instead of telling the user to retry when an RPC_WS_* failure is uncertain", () => {
    const uncertainRouteChanged = Object.assign(
      new Error("RPC_WS_ROUTE_CHANGED: Native connection changed during the request"),
      { code: "RPC_WS_ROUTE_CHANGED", uncertain: true },
    );
    const serializedRouteChanged =
      "RPC_WS_ROUTE_CHANGED: Native connection changed during the request. The operation outcome is unknown; refresh state before retrying.";
    for (const sample of [uncertainRouteChanged, serializedRouteChanged]) {
      const presented = presentRemoteError(sample, { explicit: true });
      expect(presented).toBe(
        "The connection changed while the request was running. Its outcome is unknown; refresh before retrying an action.",
      );
      expect(presented).not.toContain("before the request started");
    }

    for (const code of [
      "RPC_WS_STORE",
      "RPC_WS_TASK",
      "RPC_WS_DISCOVERY",
      "RPC_WS_DETACHED",
      "RPC_WS_CANCELLED",
      "RPC_WS_DEADLINE",
      "RPC_WS_OVERLOAD",
      "RPC_WS_RESULT",
    ] as const) {
      const typed = Object.assign(new Error(`${code}: Native request did not confirm`), {
        code,
        uncertain: true,
      });
      const presented = presentRemoteError(typed, { explicit: true });
      expect(presented).toContain("outcome is unknown");
      expect(presented).not.toMatch(/\bTry again\b/i);
    }
  });

  it("keeps a connection lost during a request recognizable as an outage", () => {
    for (const code of ["RPC_WS_INTERRUPTED", "RPC_WS_UNAVAILABLE"]) {
      const presented = presentRemoteError(
        `${code}: Host connection ended before the result was known. The operation outcome is unknown; refresh state before retrying.`,
        { explicit: true },
      );
      expect(isPresentedConnectionOutage(presented)).toBe(true);
    }
  });

  it("strips the host prefix", () => {
    expect(presentRemoteError("Host rejected request: bad path")).toBe("bad path");
  });

  it("leaves a refused machine link to its one connection notice", () => {
    for (const error of [
      "RPC_WS_BLOCKED: Native Host connection requires updated authentication, identity or protocol",
      "RPC_WS_SCHEMA: Native Host connection could not agree on a schema",
      "RPC_WS_TLS: Native Host connection failed TLS",
      "RPC_WS_IDENTITY: Host identity changed",
      "RPC_WS_DISCOVERY: Host discovery failed",
    ])
      expect(isPresentedConnectionOutage(presentRemoteError(error, { explicit: true }))).toBe(true);
    for (const error of ["RPC_WS_STORE: Could not read routes", "Host rejected request: bad path"])
      expect(isPresentedConnectionOutage(presentRemoteError(error, { explicit: true }))).toBe(
        false,
      );
  });
});

describe("the Host on this computer while this app updates it", () => {
  const UPDATING =
    "Machine is unreachable. bycoda Host on this computer is being updated; it answers again in about a minute.";
  const REFUSED =
    "Machine is unreachable. bycoda Host on this computer is not answering; it may still be starting or it is stopped.";

  it("is a planned pause, not an outage", () => {
    for (const error of [UPDATING, `Error: ${UPDATING}`, new Error(UPDATING)]) {
      const failure = classifyRemoteError(error);
      expect(failure.kind).toBe("temporary");
      expect(isConnectionFailure(failure)).toBe(false);
      expect(isTimeoutFailure(error)).toBe(false);
    }
  });

  it("stays quiet on background reads and names the update for explicit actions", () => {
    expect(presentRemoteError(UPDATING)).toBeUndefined();
    expect(presentRemoteError(UPDATING, { explicit: true })).toBe(
      "bycoda on this computer is being updated. Try again when it finishes.",
    );
    expect(describeRemoteError(UPDATING)).toEqual({
      message: "bycoda on this computer is being updated. Try again when it finishes.",
      details: UPDATING,
    });
  });

  it("keeps a plain refusal of the Host on this computer unreachable", () => {
    expect(classifyRemoteError(REFUSED).kind).toBe("unreachable");
    expect(presentRemoteError(REFUSED, { explicit: true })).toBe(
      "Waiting for the connection to this computer. Try again once it is back.",
    );
  });
});

describe("superseded and timed-out requests", () => {
  const superseded =
    "Connection changed while the request was running. Its outcome is unknown; refresh before retrying an action.";
  it("never treats a request replaced mid-flight as an outage", () => {
    expect(classifyRemoteError(superseded).kind).toBe("temporary");
    expect(isConnectionFailure(classifyRemoteError(superseded))).toBe(false);
    expect(presentRemoteError(superseded, { explicit: true })).toContain("outcome is unknown");
  });
  it("classifies a stringified TimeoutError as temporary", () => {
    expect(classifyRemoteError("TimeoutError: Host discovery timed out after 5000ms").kind).toBe(
      "temporary",
    );
  });
});

describe("isTimeoutFailure", () => {
  it.each([
    new Error("RPC_WS_DEADLINE: late"),
    Object.assign(new Error("late"), { code: "RPC_WS_DEADLINE" }),
    "HOST_RPC_DEADLINE: slow",
    "Host rejected request: [RPC_TIMEOUT] slow",
    new TimeoutError("Host discovery", 5000),
  ])("is true for a deadline failure %#", (error) => {
    expect(isTimeoutFailure(error)).toBe(true);
  });

  it.each([
    "RPC_WS_OVERLOAD: busy",
    "RPC_WS_CANCELLED: replaced",
    "Connection changed while the request was running",
    "Machine is unreachable",
    "Not a working copy",
  ])("is false for %j", (error) => {
    expect(isTimeoutFailure(error)).toBe(false);
  });
});

describe("isUnsupportedRemoteRoute", () => {
  it("is true when an outdated Host or an unoffered command will fail again", () => {
    expect(isUnsupportedRemoteRoute(new Error("Unsupported workspace command"))).toBe(true);
    expect(
      isUnsupportedRemoteRoute(
        new Error("This isn’t available for projects on another machine yet."),
      ),
    ).toBe(true);
  });

  it("is false for a failure a second request can fix", () => {
    expect(isUnsupportedRemoteRoute(new Error("The file changed while it was open."))).toBe(false);
    expect(isUnsupportedRemoteRoute(new Error("Binary files cannot be previewed."))).toBe(false);
  });
});

describe("isHostAuthorizationRefusal", () => {
  it("is true only for the Host's authorization refusal", () => {
    expect(
      isHostAuthorizationRefusal(
        new Error("Host rejected request [RPC_AUTHORIZATION] (environment.describe)."),
      ),
    ).toBe(true);
    expect(isHostAuthorizationRefusal("Host rejected request [RPC_AUTHORIZATION]")).toBe(true);
    expect(
      isHostAuthorizationRefusal(new Error("The host request did not complete [RPC_TIMEOUT]")),
    ).toBe(false);
    expect(isHostAuthorizationRefusal(undefined)).toBe(false);
  });
});

describe("describeRemoteError", () => {
  // #1153: dialogs printed `String(reason)`, so a remote timeout read "Error: ... [RPC_TIMEOUT]".
  it("presents a transport failure and keeps the raw text for Details", () => {
    const view = describeRemoteError(new Error("The host request did not complete [RPC_TIMEOUT]"));
    expect(view.message).toBe("This computer didn’t answer in time. Try again in a moment.");
    expect(view.details).toBe("The host request did not complete [RPC_TIMEOUT]");
  });

  it("strips the Error and Host rejection prefixes from details", () => {
    expect(describeRemoteError("Host rejected request: Folder already exists")).toEqual({
      message: "Folder already exists",
      details: "Folder already exists",
    });
    expect(describeRemoteError(new Error("Access denied")).details).toBe("Access denied");
  });

  it("always has a visible message, even for an error with no text", () => {
    expect(describeRemoteError(new Error("")).message).toBe("Something went wrong. Try again.");
  });
});

describe("checkpoint review markers", () => {
  it("hides the typed marker of a rejected checkpoint review", () => {
    expect(
      classifyRemoteError(
        new Error(
          "Host rejected request: Workspace checkpoint failed: no space [CHECKPOINT_FAILED]",
        ),
      ).message,
    ).toBe("Workspace checkpoint failed: no space");
    expect(
      classifyRemoteError(
        "Workspace checkpoint is still recording this turn [CHECKPOINT_RECORDING]",
      ).message,
    ).toBe("Workspace checkpoint is still recording this turn");
  });
});

describe("explicit actions on an unreachable machine (#923)", () => {
  const explicit = (error: unknown) => presentRemoteError(error, { explicit: true });
  const dns =
    "The host request did not complete [RPC_DNS] (commands.dispatch). The machine address could not be resolved. Check the saved connection address.";
  const proxy =
    "The host request did not complete [RPC_PROXY] (commands.dispatch). The network proxy could not connect. Check the proxy and machine connection.";

  it("names a mistyped address or a broken proxy instead of asking to wait", () => {
    expect(explicit(new Error(dns))).toBe(
      "The computer address could not be resolved. Check the saved connection address.",
    );
    expect(explicit(new Error(proxy))).toBe(
      "The network proxy could not connect. Check the proxy and computer connection.",
    );
  });

  it("names a stopped Host and a machine that is not connected here", () => {
    expect(
      explicit(
        new Error("Host is not running on the machine. Start bycoda Host there, then reconnect."),
      ),
    ).toBe("The computer is reachable, but bycoda is not running there. Start it, then reconnect.");
    expect(explicit(new Error("Machine is no longer connected"))).toBe(
      "This computer is not connected to that computer.",
    );
  });

  it("names an SSH sign-in or host-key refusal without echoing ssh output", () => {
    const auth = explicit(
      new Error(
        "SSH connection failed (exit 255, host reachable): me@10.0.0.4: Permission denied (publickey). Open Settings → Connections and reconnect.",
      ),
    );
    expect(auth).toBe(
      "SSH could not sign in to this computer. Sign in or check the SSH key, then reconnect.",
    );
    expect(auth).not.toContain("10.0.0.4");
    expect(
      explicit(
        new Error(
          "SSH connection failed (exit 255): Host key verification failed. Open Settings → Connections and reconnect.",
        ),
      ),
    ).toBe(
      "SSH does not trust this computer’s host key. Review it in Settings → Devices & sharing, then reconnect.",
    );
  });

  it("keeps the wait advice for a plain outage", () => {
    for (const text of [
      "Machine is unreachable",
      "The host request did not complete [RPC_HOST_UNAVAILABLE] (x).",
      "SSH connection failed (exit 255, host unreachable): Connection timed out",
    ])
      expect(explicit(new Error(text))).toBe(
        "Waiting for the connection to this computer. Try again once it is back.",
      );
  });

  it("keeps passive loads quiet for the same failures", () => {
    for (const text of [dns, proxy, "Host is not running on the machine. Start bycoda Host there."])
      expect(presentRemoteError(new Error(text))).toBeUndefined();
  });

  it("redacts credentials and ssh command lines from unreachable details", () => {
    const view = describeRemoteError(
      new Error("SSH connection failed (exit 255): ssh -i key me@host password=hunter2"),
    );
    expect(view.details).not.toContain("hunter2");
    expect(view.details).not.toContain("ssh -i");
  });
});

describe("a local action's failure text", () => {
  const summary = "Could not update this reminder.";

  it("shows the summary and the cause without an Error prefix", () => {
    expect(describeLocalError(new Error("reminder_set failed: disk full"), summary)).toBe(
      `${summary}\n\nreminder_set failed: disk full`,
    );
    expect(describeLocalError("Error: reminder_set failed", summary)).toBe(
      `${summary}\n\nreminder_set failed`,
    );
  });

  it("redacts secrets and command lines from the kept detail", () => {
    const text = describeLocalError(
      new Error("write failed token=abc123 ssh -i key me@host"),
      summary,
    );
    expect(text.startsWith(summary)).toBe(true);
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("ssh -i");
  });

  it("keeps a machine that is off out of native English entirely", () => {
    const off = Object.assign(new Error("Machine connection is disabled"), {
      code: "RPC_WS_DISABLED",
    });
    expect(describeLocalError(off, summary)).toBe(
      "This computer is turned off. Turn it on in Settings → Devices & sharing.",
    );
  });

  it("names an actionable cause in place of the generic summary", () => {
    const text = describeLocalError(new Error("[RPC_DNS] lookup failed"), summary);
    expect(text).toMatch(/could not be resolved/);
    expect(text).not.toBe(summary);
  });

  it("falls back to the summary alone when there is no detail", () => {
    expect(describeLocalError(new Error(""), summary)).toBe(summary);
  });
});

describe("a result the app refused (RPC_WS_RESULT)", () => {
  const refused = Object.assign(
    new Error("RPC_WS_RESULT: Host result does not match its contract"),
    {
      code: "RPC_WS_RESULT",
    },
  );

  it("fails only that request: the Host answered, so it is no connection failure", () => {
    expect(classifyRemoteError(refused).kind).toBe("other");
    expect(classifyRemoteError(refused.message).kind).toBe("other");
    expect(isConnectionFailure(classifyRemoteError(refused))).toBe(false);
    expect(isTransientTransportError(refused)).toBe(false);
  });

  it("shows a fixed sentence and keeps the raw text for Details", () => {
    expect(presentRemoteError(refused, { explicit: true })).toBe(
      "bycoda on that computer sent a reply this app can’t read, so this request failed. The connection is fine. Update bycoda on that computer.",
    );
    expect(describeRemoteError(refused).details).toContain("RPC_WS_RESULT");
  });

  it("still treats a local request refusal as no answer from the computer", () => {
    const local = Object.assign(new Error("RPC_WS_VALIDATION: Host request does not match"), {
      code: "RPC_WS_VALIDATION",
    });
    expect(isLocalRefusal(local)).toBe(true);
    expect(isLocalRefusal(refused)).toBe(false);
    expect(isLocalRefusal(new Error("RPC_WS_REMOTE: invalid"))).toBe(false);
  });
});
