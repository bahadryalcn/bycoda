import {
  connectionReason,
  localizeConnectionReason,
  PAIRING_REFUSED,
  PROOF_REQUIRED,
  ROUTE_REJECTED,
  sanitizeConnectionError,
} from "./connectionReason";
import {
  classifyRemoteError,
  isLocalRefusal,
  isMachineConnectingRefusal,
  isNoActiveSshTunnelError,
  nativeConnectionFailureCode,
  remoteErrorText,
} from "./remoteFailure";
import { classifySshFailure, parseSshStartFailure } from "./sshFailure";

/** What this computer last learned about one remote machine, from the outcome
 * of every request any view made to it. */
export type RemoteConnectionStatus =
  /** The machine answered its latest request, and no dial or tunnel failure came after. */
  | "connected"
  /** Not known yet, or its tunnel is being dialed. */
  | "connecting"
  /** The machine or its SSH tunnel did not answer. */
  | "unreachable"
  /** SSH needs a password or passphrase a background attempt cannot give. */
  | "needs-auth"
  /** The machine's host key is unknown, changed or unusable; only the user can decide. */
  | "host-key"
  /** The saved bycoda Host identity changed; the machine must be added again. */
  | "identity-mismatch"
  /** Native authentication or protocol admission needs an explicit reconnect. */
  | "connection-blocked"
  /** SSH works, but Bycoda Host is not listening on the machine. */
  | "host-not-running"
  /** The host answered, but is too old for something the app asked. */
  | "outdated-host";

export type RemoteConnectionState = {
  status: RemoteConnectionStatus;
  /** Why the machine is not connected, in words fit for the user. */
  error?: string;
  /** When the machine last really answered, in this session of the app; kept through an outage. */
  lastSeen?: number;
};

/** A machine that stopped answering is "Reconnecting", not down, for this long: the
 * Host restart window. The workspace outage notice and the machine row share it. */
export const RECONNECT_GRACE_MS = 45_000;

export const INITIAL_CONNECTION: RemoteConnectionState = { status: "connecting" };

export type RemoteConnectionEvent =
  | { type: "ok"; at: number }
  | { type: "failure"; error: unknown; at: number }
  /** The SSH process behind the machine's tunnel ended by itself. */
  | { type: "tunnel-exit"; exitCode?: number | null; stderr: string; at: number }
  /** A reconnect worked, or Update Host finished: forget any problem. */
  | { type: "recovered"; at: number }
  /** The machine's address was edited: what was learned about the old one no
   * longer applies, and a connection to the new one is being made. */
  | { type: "reset" };

// The reason helpers live in `connectionReason.ts` so `remoteFailure.ts` can use them without a cycle.
export { connectionReason, localizeConnectionReason, sanitizeConnectionError };

/** The machine refused this computer's credential, as opposed to a changed Host identity. */
export function isPairingRefused(state: RemoteConnectionState): boolean {
  return (
    state.status === "identity-mismatch" &&
    (state.error === PAIRING_REFUSED || state.error === PROOF_REQUIRED)
  );
}

/** Which status a failed request means. `connected` when the machine itself
 * answered, even if with an error of its own. `status` is undefined for a
 * timeout, a bad answer, or a request this computer refused before sending it (a turned-off
 * machine included), which say nothing about the machine's state. `specific`
 * is false for the bare "did not answer" that every failed request ends in, which
 * must not replace a more precise reason that is already known. */
export function connectionOutcome(error: unknown): {
  status?: RemoteConnectionStatus;
  error?: string;
  specific?: boolean;
} {
  // This computer refused the request before sending it: the machine was not asked at all.
  if (isLocalRefusal(error)) return {};
  const wsCode = nativeConnectionFailureCode(error);
  const rawText = remoteErrorText(error);
  const codedText =
    wsCode && !new RegExp(`^(?:Error:\\s*)?${wsCode}:`, "i").test(rawText)
      ? `${wsCode}: ${rawText}`
      : rawText;
  if (
    ["RPC_WS_BLOCKED", "RPC_WS_SCHEMA", "RPC_WS_TLS"].includes(wsCode ?? "") ||
    /\[RPC_ROUTE_REJECTED\]/.test(rawText)
  )
    return {
      status: "connection-blocked",
      error: /\[RPC_ROUTE_REJECTED\]/.test(rawText)
        ? ROUTE_REJECTED
        : connectionReason("connection-blocked", codedText),
      specific: true,
    };
  const failure = classifyRemoteError(error);
  if (failure.kind === "identity")
    return {
      status: "identity-mismatch",
      error: connectionReason("identity-mismatch", codedText),
      specific: true,
    };
  if (failure.kind === "outdated")
    return { status: "outdated-host", error: connectionReason("outdated-host", failure.message) };
  // A refusal by this computer (its own switch, local native admission failure, or a command
  // this app does not offer for other machines) never reached the machine: no answer, no outage.
  if (
    ["temporary", "disabled", "unsupported"].includes(failure.kind) ||
    ["RPC_WS_ADMISSION", "RPC_WS_ROUTE"].includes(wsCode ?? "")
  )
    return {};
  if (failure.kind !== "unreachable") return { status: "connected" };
  if (wsCode === "RPC_WS_DISCOVERY")
    return {
      status: "unreachable",
      error: connectionReason("unreachable", codedText),
      specific: true,
    };
  const text = remoteErrorText(error);
  if (/Host is not running on the machine/i.test(text))
    return {
      status: "host-not-running",
      error: connectionReason("host-not-running", text),
      specific: true,
    };
  const start = parseSshStartFailure(text);
  if (start) {
    const { kind, hint } = classifySshFailure(start);
    if (kind !== "unreachable") return { status: kind, error: hint, specific: true };
  }
  return {
    status: "unreachable",
    error: connectionReason("unreachable", failure.message),
    specific: !/Machine is unreachable/i.test(text),
  };
}

/** What a tunnel that died tells about the machine. */
function tunnelExitOutcome(event: { exitCode?: number | null; stderr: string }) {
  const { kind, hint } = classifySshFailure(event);
  if (kind !== "unreachable") return { status: kind, error: hint };
  const detail = sanitizeConnectionError(event.stderr.split("\n").filter(Boolean).pop() ?? "");
  return {
    status: "unreachable" as const,
    error: detail ? `The SSH connection dropped: ${detail}` : "The SSH connection dropped.",
  };
}

/** The state after one event. Returns the same object when nothing changed. */
export function reduceConnection(
  state: RemoteConnectionState,
  event: RemoteConnectionEvent,
): RemoteConnectionState {
  switch (event.type) {
    case "reset":
      return state === INITIAL_CONNECTION ? state : INITIAL_CONNECTION;
    case "recovered":
      return { status: "connected", lastSeen: event.at };
    case "ok":
      // An old host keeps answering what it knows, so only a reconnect or an
      // update clears that notice.
      if (state.status === "outdated-host") return { ...state, lastSeen: event.at };
      if (state.status === "identity-mismatch" || state.status === "connection-blocked")
        return state;
      return { status: "connected", lastSeen: event.at };
    case "failure": {
      // Another request is dialing the tunnel, so the way in that last answered is gone.
      if (isMachineConnectingRefusal(event.error))
        return state.status === "connected" || state.status === "outdated-host"
          ? { status: "connecting", lastSeen: state.lastSeen }
          : state;
      // A read that found no tunnel adds nothing to a known outage, and must not turn a machine
      // that waits for a sign-in into one that is dialed again.
      if (isNoActiveSshTunnelError(event.error) && blocksSending(state.status)) return state;
      const outcome = connectionOutcome(event.error);
      // A timeout or a bad answer proves nothing either way: keep what is known.
      if (!outcome.status) return state;
      if (state.status === "identity-mismatch" && outcome.status !== "identity-mismatch")
        return state;
      if (
        state.status === "connection-blocked" &&
        !["identity-mismatch", "outdated-host", "connection-blocked"].includes(outcome.status)
      )
        return state;
      if (outcome.status === "connected")
        return reduceConnection(state, { type: "ok", at: event.at });
      const sameReason = state.error === outcome.error || (!!state.error && !outcome.specific);
      if (state.status === outcome.status && sameReason) return state;
      return { status: outcome.status, error: outcome.error, lastSeen: state.lastSeen };
    }
    case "tunnel-exit": {
      // A state that already waits for the user stays as it is.
      if (!["connected", "connecting", "outdated-host", "unreachable"].includes(state.status))
        return state;
      const outcome = tunnelExitOutcome(event);
      if (state.status === outcome.status && state.error === outcome.error) return state;
      return { ...outcome, lastSeen: state.lastSeen };
    }
  }
}

/** The first background attempt waits up to this long; each later one doubles it. */
const AUTO_RETRY_BASE_MS = 2_000;
/** Background attempts never wait longer, so a machine that comes back is found within a minute. */
export const AUTO_RETRY_MAX_MS = 60_000;
/** The ladder starts again only after a connection stayed up this long, so a
 * host that keeps dropping right after connecting still backs off. */
export const AUTO_RETRY_STABLE_MS = 30_000;

/** The wait before background attempt number `attempt` (0 is the first):
 * exponential up to one minute, jittered between half and all of that. */
export function autoRetryDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(AUTO_RETRY_MAX_MS, AUTO_RETRY_BASE_MS * 2 ** Math.max(attempt, 0));
  return Math.round(ceiling / 2 + (ceiling / 2) * random());
}

/** Whether to try again without asking the user: a machine that did not answer, whose
 * host is not running yet or whose dial has not ended, never one that needs a password,
 * a host-key decision or pairing. */
export const shouldAutoRetry = (status: RemoteConnectionStatus) =>
  status === "unreachable" || status === "host-not-running" || status === "connecting";

/** How many quiet attempts a machine whose admission was blocked gets before the
 * user must press Reconnect. A Host that restarts can refuse one attempt. */
export const BLOCKED_RETRY_LIMIT = 3;

/** Whether a message cannot reach the machine right now. */
export const blocksSending = (status: RemoteConnectionStatus) =>
  status === "unreachable" ||
  status === "needs-auth" ||
  status === "host-key" ||
  status === "host-not-running" ||
  status === "connection-blocked" ||
  status === "identity-mismatch";

/** Whether only a sign-in, answered in Connections settings, can fix it. */
export const needsSignIn = (status: RemoteConnectionStatus) =>
  status === "needs-auth" || status === "host-key";

/** How a project row marks its machine: a dot colour and a tooltip. `down`
 * rows can be clicked to reconnect. */
export function connectionIndicator(
  state: RemoteConnectionState,
  reconnecting: boolean,
): { tone: "connected" | "connecting" | "down"; label: string } {
  if (reconnecting) return { tone: "connecting", label: "Reconnecting" };
  switch (state.status) {
    case "connected":
      return { tone: "connected", label: "Connected" };
    case "outdated-host":
      return { tone: "connected", label: `Connected. ${state.error ?? ""}`.trim() };
    case "connecting":
      return { tone: "connecting", label: "Connecting" };
    default:
      return { tone: "down", label: `Not connected. ${state.error ?? ""}`.trim() };
  }
}

export type ReconnectOutcome = { ok: true } | { ok: false; error: string };

/** Sends a message through a connection that may have dropped. The message is
 * saved by `send` as soon as the view can start a turn (`ready`), so it never
 * leaves the composer for good. When the machine is down, a reconnect runs in the
 * background and the poll is woken when it answers; the saved request then goes
 * out without the user acting again. Only a machine that needs the user (a
 * sign-in, a changed identity) is awaited first: when that reconnect fails,
 * nothing is sent and the reason comes back for display. */
export async function sendAfterReconnect(options: {
  status: RemoteConnectionStatus;
  reconnect: () => Promise<ReconnectOutcome>;
  /** Resolves once the view can start a turn; not a time limit. */
  ready?: () => Promise<boolean> | boolean;
  send: () => boolean;
  /** Starts the view's poll now, because the machine may just have answered. */
  wake?: () => void;
}): Promise<{ sent: boolean; failure?: "reconnect"; error?: string }> {
  const { status } = options;
  if (needsSignIn(status) || status === "identity-mismatch") {
    const result = await options.reconnect();
    if (!result.ok) return { sent: false, failure: "reconnect", error: result.error };
    options.wake?.();
  } else if (blocksSending(status)) {
    options.reconnect().then(
      (result) => {
        if (result.ok) options.wake?.();
      },
      () => undefined,
    );
  }
  await options.ready?.();
  return { sent: options.send() };
}
