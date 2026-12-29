import { t } from "../../../shared/i18n/core";
import { TimeoutError } from "../../../shared/lib/withTimeout";
import { WORKSPACE_NOT_REGISTERED_MESSAGE } from "../../../shared/model/host-contracts/schemas";
import {
  actionableUnreachableReason,
  localizeConnectionReason,
  PAIRING_REFUSED,
  PROOF_REQUIRED,
  ROUTE_REJECTED,
  sanitizeConnectionError,
  WS_BLOCKED_REASON,
  WS_DISCOVERY_REASON,
  WS_IDENTITY_REASON,
  WS_ROUTE_CHANGED_REASON,
  WS_SCHEMA_REASON,
  WS_STORE_REASON,
  WS_TASK_REASON,
  WS_TLS_REASON,
} from "./connectionReason";

/** Why a request to a connected machine failed, as far as the user can act on it. */
export type RemoteFailureKind =
  /** The machine or its SSH tunnel is down, or this computer is not connected to it. */
  | "unreachable"
  /** The saved host identity was refused; the owner must pair this machine again. */
  | "identity"
  /** The host is too old to know this command. */
  | "outdated"
  /** This app does not offer the command for projects on another machine. */
  | "unsupported"
  /** The machine is busy or a request timed out; the same request can be sent again. */
  | "temporary"
  /** The owner turned this machine off here: native admission refused the request locally, so
   * nothing was sent. It is no answer and no outage; it says nothing about the machine. */
  | "disabled"
  /** The machine answered with an error of its own (a git failure, a bad path). */
  | "other";

export type RemoteFailure = { kind: RemoteFailureKind; message: string };

/** Messages from `remote.rs`, `remote_ssh.rs`, `remoteCommands.ts` and the host. */
const UNREACHABLE =
  /RPC_HOST_UNAVAILABLE|RPC_CONNECTION_INTERRUPTED|RPC_DNS|RPC_PROXY|Machine is unreachable|Host is not running on the machine|SSH connection failed|SSH timed out|Could not start OpenSSH|Machine is no longer connected|machine isn.t connected on this computer|Connect this project.s machine|Connection ?(reset|aborted)|ConnectionReset|ConnectionAborted|ConnectionRefused|TimedOut|forcibly closed|os error 10(053|054|060)|Broken pipe/i;
/** The native SSH slot refused the request before sending anything: another dial is in progress. */
export const MACHINE_CONNECTING =
  "Machine is unreachable right now: a connection attempt is in progress.";
/** What a read gets on this computer when no reconnect runs; the same words as the native refusal. */
export const NO_ACTIVE_TUNNEL = "Machine is unreachable. No active SSH tunnel.";
/** `remote_ssh.rs` refused to start a missing SSH tunnel for a passive background request (`allowConnect: false`).
 * Matches both the current wording and the legacy `AUTO_RECONNECT_OFF` wording. */
const NO_ACTIVE_SSH_TUNNEL =
  /^(?:Error: )?(?:RPC_WS_SSH:\s*)?Machine is unreachable\. (?:No active SSH tunnel\.|Automatic reconnect is off; reconnect it yourself\.)$/;
/** `LOCAL_HOST_UPDATING` from `transport_health.rs`: this app stopped the Host on this computer to
 * install its update, so the refused connect is a planned pause, not an outage. Nothing was sent. */
const LOCAL_HOST_UPDATING =
  /^(?:Error: )?Machine is unreachable\. bycoda Host on this computer is being updated;/;
/** A request whose connection was replaced mid-flight: not an outage, its outcome is unknown. */
const SUPERSEDED = /Connection changed while the request was running/;
/** `TimeoutError` after it was turned into text (`String(error)`). */
const LOCAL_TIMEOUT = /TimeoutError: .*timed out after \d+ ?ms/i;
/** `account_routes.rs` refused the request because the machine is switched off on this computer. */
const MACHINE_DISABLED = /^(?:Error: )?(?:RPC_WS_DISABLED:\s*)?Machine connection is disabled\.?$/;
const OUTDATED =
  /Unsupported (host method|remote operation|workspace command)|Update bycoda Host in (?:Settings → Devices & sharing|(?:Connections|Machines) settings)/i;
const UNSUPPORTED = /isn.t available for projects on another machine/i;
/**
 * HTTP failures from `remote.rs`: the deadline passed or the answer was not a host's. A read
 * whose owner moved while it ran (`SessionReadError("source-changed")`) answers on the next read.
 */
const TEMPORARY =
  /\[RPC_TIMEOUT\]|\[RPC_PROTOCOL\]|^Invalid host response$|Host read capacity is busy|Host pending (read request|control queue) limit reached|Session read owner changed; retry/;
const HOST_RESTART_CODE = /^(?:HOST_STOPPING|HOST_DB_CLOSING)$/;
const HOST_RESTART_TEXT = /^(?:Host is stopping|Host database is (?:closing|closed))\.?$/i;
const TRANSIENT_CODE =
  /^(?:SSH_CONNECTING|ABORT_ERR|REQUEST_CANCELLED|RPC_CANCELLED|HOST_RPC_DEADLINE|RPC_TIMEOUT|RPC_PROTOCOL|RPC_WS_(?:DEADLINE|OVERLOAD|DETACHED|CANCELLED|RETRYABLE))$/;
const TRANSIENT_TEXT =
  /^(?:Request cancell?ed|AbortError(?::.*)?|Host did not answer .+ within \d+ s)\.?$/i;
const PERMANENT_CODE =
  /^(?:EACCES|EPERM|ENOENT|FILE_CHANGED|FORBIDDEN|NOT_FOUND|INVALID_(?:INPUT|PARAMS|ARGUMENT)|RPC_(?:AUTHORIZATION|VALIDATION|NOT_FOUND)|RPC_WS_(?:VALIDATION|RESOURCE_RETIRED))$/;
const PERMANENT_TEXT =
  /^(?:permission denied|access denied|unauthori[sz]ed|forbidden|invalid (?:input|argument|params?|request)|validation failed|(?:[\w -]+ )?not found|no such file)(?:\b|$)/i;

export function remoteErrorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string")
    return error.message;
  return String(error);
}

/** Whether the Host refused this computer's credential (`Host rejected request [RPC_AUTHORIZATION]`). */
export function isHostAuthorizationRefusal(error: unknown): boolean {
  return /\[RPC_AUTHORIZATION\]/.test(remoteErrorText(error));
}

/** Native failures retain a code; persisted view errors may retain only its prefix. */
export function nativeConnectionFailureCode(error: unknown): string | undefined {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (typeof code === "string" && /^RPC_WS_[A-Z_]+$/.test(code)) return code;
  const message = remoteErrorText(error).replace(
    /^(?:Error: )?(?:Host rejected request:\s*)?/i,
    "",
  );
  return message
    .match(/^(?:\[(RPC_WS_[A-Z_]+)\]|(RPC_WS_[A-Z_]+):)/)
    ?.slice(1)
    .find(Boolean);
}

function failureCode(error: unknown, message: string): string {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return typeof code === "string"
    ? code
    : (message
        .match(/^(?:\[([A-Z][A-Z_]+)\]|([A-Z][A-Z_]+):)/)
        ?.slice(1)
        .find(Boolean) ?? "");
}

export function isHostRestartFailure(error: unknown): boolean {
  const message = remoteErrorText(error).replace(
    /^(?:Error: )?(?:Host rejected request:\s*)?/i,
    "",
  );
  return (
    HOST_RESTART_CODE.test(failureCode(error, message)) ||
    HOST_RESTART_TEXT.test(message.replace(/^RPC_WS_INTERRUPTED:\s*/, ""))
  );
}

/** Sorts a rejected remote request into what the user can do about it. The
 * original text is kept as the message, minus the host's own prefix. */
export function classifyRemoteError(error: unknown): RemoteFailure {
  const text = remoteErrorText(error);
  // Checkpoint review errors carry a typed marker for programs; people never need to read it.
  const message =
    text
      .replace(/^(?:Error: )?(?:Host rejected request:\s*)?/i, "")
      .replace(/\s*\[CHECKPOINT_(?:RECORDING|FAILED)\]/g, "")
      .trim() || text;
  const code = nativeConnectionFailureCode(error);
  if (code === "RPC_WS_DISABLED" || MACHINE_DISABLED.test(text.trim()))
    return { kind: "disabled", message };
  if (code === "RPC_WS_IDENTITY") return { kind: "identity", message };
  if (code === "RPC_WS_UNSUPPORTED") return { kind: "outdated", message };
  // The Host answered and the lane stays open; only this one result was refused, and asking
  // again returns the same reply. It is a failed request, never a lost connection.
  if (code === "RPC_WS_RESULT") return { kind: "other", message };
  if (
    code &&
    [
      "RPC_WS_BLOCKED",
      "RPC_WS_SCHEMA",
      "RPC_WS_TLS",
      "RPC_WS_UNAVAILABLE",
      "RPC_WS_INTERRUPTED",
      "RPC_WS_DISCOVERY",
    ].includes(code)
  )
    return { kind: "unreachable", message };
  if (code && ["RPC_WS_STORE", "RPC_WS_ROUTE_CHANGED", "RPC_WS_TASK"].includes(code))
    return { kind: "temporary", message };
  // A 401 from the Host means its device row for this computer is gone: only pairing again helps.
  if (
    /Host identity changed\. Add this machine again before continuing\.|\[RPC_AUTHORIZATION\]/i.test(
      text,
    )
  )
    return { kind: "identity", message };
  if (OUTDATED.test(text)) return { kind: "outdated", message };
  if (UNSUPPORTED.test(text)) return { kind: "unsupported", message };
  const operationCode = failureCode(error, message);
  const operationText = message.replace(
    /^(?:(?:RPC_WS_REMOTE|ETIMEDOUT):\s*|\[RPC_WS_RETRYABLE\]\s*)/,
    "",
  );
  if (PERMANENT_CODE.test(operationCode) || PERMANENT_TEXT.test(operationText))
    return { kind: "other", message };
  if (/^RPC_(?:HOST_UNAVAILABLE|CONNECTION_INTERRUPTED|DNS|PROXY)$/.test(operationCode))
    return { kind: "unreachable", message };
  if (
    isHostRestartFailure(error) ||
    isGitStartTimeout(error) ||
    TRANSIENT_CODE.test(operationCode) ||
    TRANSIENT_TEXT.test(operationText) ||
    /\b(?:catalog )?probe timed out\.?$/i.test(operationText) ||
    error instanceof TimeoutError ||
    (error !== null &&
      typeof error === "object" &&
      (("name" in error && error.name === "AbortError") ||
        ("retryable" in error && error.retryable === true)))
  )
    return { kind: "temporary", message };
  // A Host rejection proves transport worked. Its operation may mention SSH or
  // another service being unreachable; that is not this machine's connection.
  if (/^(?:Error: )?Host rejected request:/i.test(text)) {
    if (TEMPORARY.test(operationText)) return { kind: "temporary", message };
    return { kind: "other", message };
  }
  if (SUPERSEDED.test(text) || LOCAL_TIMEOUT.test(text)) return { kind: "temporary", message };
  // The native SSH slot has a dial in progress; no remote operation or failed dial occurred.
  if (isMachineConnectingRefusal(error)) return { kind: "temporary", message };
  if (isLocalHostUpdating(error)) return { kind: "temporary", message };
  if (UNREACHABLE.test(text)) return { kind: "unreachable", message };
  if (TEMPORARY.test(text)) return { kind: "temporary", message };
  return { kind: "other", message };
}

/** Whether the native SSH layer refused to dial a missing tunnel for a passive request (`allowConnect: false`). */
export function isNoActiveSshTunnelError(error: unknown): boolean {
  return NO_ACTIVE_SSH_TUNNEL.test(remoteErrorText(error).trim());
}

/** The queue's deadline expired before a Git child process could run. */
export function isGitStartTimeout(error: unknown): boolean {
  const message = remoteErrorText(error).replace(
    /^(?:Error: )?(?:Host rejected request:\s*)?/i,
    "",
  );
  return (
    failureCode(error, message) === "GIT_START_TIMEOUT" ||
    /^(?:(?:RPC_WS_REMOTE|ETIMEDOUT):\s*)?Command timed out before launch\.?$/i.test(message)
  );
}

/** A request ended because its deadline passed, as opposed to a busy or replaced
 * connection. One proves nothing; a run of them with no answer in between means
 * the machine is not answering at all. */
export function isTimeoutFailure(error: unknown): boolean {
  if (classifyRemoteError(error).kind !== "temporary") return false;
  const text = remoteErrorText(error);
  return (
    error instanceof TimeoutError ||
    nativeConnectionFailureCode(error) === "RPC_WS_DEADLINE" ||
    failureCode(error, text) === "HOST_RPC_DEADLINE" ||
    /\[RPC_TIMEOUT\]/.test(text) ||
    LOCAL_TIMEOUT.test(text)
  );
}

/** The Host refused a process because its folder is not (or no longer) a managed workspace.
 * Nothing started; the same folder will be refused again until its workspace returns. */
export function isWorkspaceNotRegisteredRefusal(error: unknown): boolean {
  return (
    remoteErrorText(error)
      .replace(/^(?:Error: )?(?:Host rejected request:\s*)?(?:RPC_WS_REMOTE:\s*)?/i, "")
      .trim() === WORKSPACE_NOT_REGISTERED_MESSAGE
  );
}

/** The fixed messages thrown in English (they are matched above) shown in the user's language. */
function localizeRemoteMessage(message: string): string {
  const text = message.replace(/^(?:Host rejected request:\s*)?(?:RPC_WS_REMOTE:\s*)?/i, "");
  if (/^Host read failed\.?(?:\s+The operation outcome is unknown;.*)?$/i.test(text)) {
    return t("Couldn’t load from the machine");
  }
  const known: Record<string, string> = {
    [WORKSPACE_NOT_REGISTERED_MESSAGE]: t(
      "This folder is no longer a registered workspace on this machine. Reopen its project or worktree, then start again.",
    ),
    "Update bycoda Host in Settings → Devices & sharing to use this on projects on another machine.":
      t(
        "Update bycoda Host in Settings → Devices & sharing to use this on projects on another machine.",
      ),
    "Update bycoda Host in Settings → Devices & sharing to use this project’s files.": t(
      "Update bycoda Host in Settings → Devices & sharing to use this project’s files.",
    ),
    "Update bycoda Host in Settings → Devices & sharing to browse folders outside projects.": t(
      "Update bycoda Host in Settings → Devices & sharing to browse folders outside projects.",
    ),
    "The other machine’s bycoda Host needs updating to copy skills. Update it in Settings → Devices & sharing.":
      t(
        "The other machine’s bycoda Host needs updating to copy skills. Update it in Settings → Devices & sharing.",
      ),
    "The other machine’s bycoda Host needs updating to delete skills. Update it in Settings → Devices & sharing.":
      t(
        "The other machine’s bycoda Host needs updating to delete skills. Update it in Settings → Devices & sharing.",
      ),
    "Update bycoda Host in Settings → Devices & sharing before controlling this desktop turn.": t(
      "Update bycoda Host in Settings → Devices & sharing before controlling this desktop turn.",
    ),
    "This isn’t available for projects on another machine yet.": t(
      "This isn’t available for projects on another machine yet.",
    ),
  };
  // Older Hosts can still name the previous settings page in an update request.
  const current = text.replace(
    /in (?:Machines|Connections) settings/g,
    "in Settings → Devices & sharing",
  );
  return known[current] ?? (text || message);
}

/** This computer refused the request before sending it (it did not match its contract), so the
 * machine neither answered nor failed to. Such a refusal is no proof of a connection either way. */
export function isLocalRefusal(error: unknown): boolean {
  return nativeConnectionFailureCode(error) === "RPC_WS_VALIDATION";
}

/** The machine itself cannot be asked right now, as opposed to one command failing. */
export const isConnectionFailure = (failure: RemoteFailure) =>
  failure.kind === "unreachable" || failure.kind === "outdated" || failure.kind === "identity";

/** The request cannot succeed by being sent again: the Host is too old to know the command, or this
 * app does not offer it for another machine. Retry buttons stay hidden for these. */
export function isUnsupportedRemoteRoute(error: unknown): boolean {
  const kind = classifyRemoteError(error).kind;
  return kind === "outdated" || kind === "unsupported";
}

/** Codes of native failures the owner must act on; never treated as a passing outage. */
const HARD_WS_CODES = ["RPC_WS_BLOCKED", "RPC_WS_SCHEMA", "RPC_WS_TLS"];

/**
 * A request failed only because the link to the machine dropped or the machine
 * was busy. These usually clear within seconds, so the shared connection notice
 * (shown after a short grace period) covers them and screens stay quiet.
 */
export function isTransientTransportError(error: unknown): boolean {
  const failure = classifyRemoteError(error);
  if (failure.kind === "temporary") return true;
  if (failure.kind !== "unreachable") return false;
  const code = nativeConnectionFailureCode(error);
  return !(code && HARD_WS_CODES.includes(code));
}

/** An unclassified background read can be superseded by its stream's next snapshot.
 * Wait before announcing it, without giving it transport retry authority. */
export function canAwaitReadConfirmation(error: unknown): boolean {
  const failure = classifyRemoteError(error);
  if (failure.kind !== "other") return false;
  const code = failureCode(error, failure.message);
  const message = failure.message.replace(/^RPC_WS_REMOTE:\s*/, "");
  return (
    (!code || code === "RPC_WS_REMOTE") &&
    !PERMANENT_TEXT.test(message) &&
    !/\b(?:unauthenticated|authenticated|authentication|unauthori[sz]ed|authori[sz]ation|credentials?|sign[ -]in|log[ -]in|permission|forbidden|malformed|schema|identity|incompatible)\b/i.test(
      message,
    )
  );
}

/**
 * What a screen should show for a failed request: nothing (`undefined`) for a
 * transient transport error, otherwise the classified, human message. An
 * explicit user action passes `{ explicit: true }` to always get a message.
 */
export function presentRemoteError(
  error: unknown,
  options: { explicit: true } | { graceExpired: true },
): string;
export function presentRemoteError(
  error: unknown,
  options?: { explicit?: boolean; graceExpired?: boolean },
): string | undefined;
export function presentRemoteError(
  error: unknown,
  options: { explicit?: boolean; graceExpired?: boolean } = {},
): string | undefined {
  if (classifyRemoteError(error).kind === "disabled")
    return t("This machine is turned off. Turn it on in Settings → Devices & sharing.");
  const raw = remoteErrorText(error);
  const wsCode = nativeConnectionFailureCode(error);
  const typedUncertain =
    typeof error === "object" &&
    error !== null &&
    "uncertain" in error &&
    (error as { uncertain?: unknown }).uncertain === true;
  const uncertainText = /outcome is unknown/i.test(raw);
  if (wsCode === "RPC_WS_RESULT")
    return typedUncertain || uncertainText
      ? t("Remote outcome is unknown. Check the target before another run.")
      : t(
          "This machine’s Host sent a reply this app can’t read, so this request failed. The connection is fine. Update the Host on that machine.",
        );
  if (wsCode === "RPC_WS_BLOCKED")
    return /\[RPC_ROUTE_REJECTED\]/.test(raw)
      ? localizeConnectionReason(ROUTE_REJECTED)
      : localizeConnectionReason(WS_BLOCKED_REASON);
  if (wsCode === "RPC_WS_SCHEMA") return localizeConnectionReason(WS_SCHEMA_REASON);
  if (wsCode === "RPC_WS_TLS") return localizeConnectionReason(WS_TLS_REASON);
  if (wsCode === "RPC_WS_IDENTITY") {
    if (/\[RPC_PROOF_REQUIRED\]/.test(raw)) return localizeConnectionReason(PROOF_REQUIRED);
    if (/\[RPC_AUTHORIZATION\]/.test(raw)) return localizeConnectionReason(PAIRING_REFUSED);
    return localizeConnectionReason(WS_IDENTITY_REASON);
  }
  if (!isTransientTransportError(error))
    // An error with no text still needs a visible message.
    return (
      localizeRemoteMessage(classifyRemoteError(error).message) ||
      t("Something went wrong. Try again.")
    );
  if (!options.explicit && !options.graceExpired) return undefined;
  if (wsCode === "RPC_WS_ROUTE_CHANGED")
    return typedUncertain || uncertainText
      ? t(
          "The connection changed while the request was running. Its outcome is unknown; refresh before retrying an action.",
        )
      : localizeConnectionReason(WS_ROUTE_CHANGED_REASON);
  if (SUPERSEDED.test(raw))
    return t(
      "The connection changed while the request was running. Its outcome is unknown; refresh before retrying an action.",
    );
  if (
    wsCode &&
    // A plain outage keeps the sentence that the shared connection notice and panels recognize.
    wsCode !== "RPC_WS_INTERRUPTED" &&
    wsCode !== "RPC_WS_UNAVAILABLE" &&
    (typedUncertain ||
      (uncertainText && wsCode !== "RPC_WS_DEADLINE" && wsCode !== "RPC_WS_REMOTE"))
  )
    return t("Remote outcome is unknown. Check the target before another run.");
  if (wsCode === "RPC_WS_DISCOVERY") return localizeConnectionReason(WS_DISCOVERY_REASON);
  if (wsCode === "RPC_WS_STORE") return localizeConnectionReason(WS_STORE_REASON);
  if (wsCode === "RPC_WS_TASK") return localizeConnectionReason(WS_TASK_REASON);
  if (isLocalHostUpdating(error))
    return t("The host on this computer is being updated. Try again when it finishes.");
  if (isHostRestartFailure(error))
    return t("The host on this computer is restarting. Try again in a moment.");
  if (isMachineConnectingRefusal(error))
    return t("Waiting for the connection to this computer. Try again once it is back.");
  if (classifyRemoteError(error).kind !== "unreachable") {
    const code = nativeConnectionFailureCode(error) ?? failureCode(error, remoteErrorText(error));
    if (code === "RPC_WS_DETACHED")
      return t("The connection was detached before this computer answered. Try again.");
    if (code === "RPC_WS_CANCELLED" || code === "REQUEST_CANCELLED" || code === "RPC_CANCELLED")
      return t("The request was cancelled before it finished. Try again.");
    if (isTimeoutFailure(error))
      return t("This computer didn’t answer in time. Try again in a moment.");
    return t("This computer is busy right now. Try again in a moment.");
  }
  // A cause the user can fix (address, proxy, stopped Host, SSH sign-in) is named, since
  // waiting never clears it. Only a plain outage gets the wait advice; an action is never
  // replayed on its own, as it could apply twice.
  return (
    actionableUnreachableReason(remoteErrorText(error)) ??
    t("Waiting for the connection to this computer. Try again once it is back.")
  );
}

/** A failed request as a screen shows it: the presented sentence and the raw text for Details. */
export type RemoteErrorView = { message: string; details: string };

/**
 * Presented message (always present, so an explicit action never fails silently) plus the raw
 * Host or transport text without the `Error:` and `Host rejected request:` prefixes. Show
 * `message`; keep `details` behind a Details disclosure and give it to the connection gate.
 */
export function describeRemoteError(error: unknown): RemoteErrorView {
  const failure = classifyRemoteError(error);
  return {
    message: presentRemoteError(error, { explicit: true }),
    // SSH, proxy and native WS failures can carry command lines or credentials: redact before display.
    details:
      failure.kind === "unreachable" || Boolean(nativeConnectionFailureCode(error))
        ? sanitizeConnectionError(failure.message)
        : failure.message,
  };
}

/**
 * A local action's failure as the text a toast or inline notice shows: a translated `summary`
 * for the action, then the cause with the `Error:` prefix removed and secrets or command lines
 * redacted, so the user can still act on it. A machine that is off or cannot be reached gets its
 * fixed sentence instead of `summary`, and a turned-off machine shows no native text at all.
 */
export function describeLocalError(error: unknown, summary: string): string {
  const failure = classifyRemoteError(error);
  if (failure.kind === "disabled") return presentRemoteError(error, { explicit: true });
  const lead = actionableUnreachableReason(remoteErrorText(error)) ?? summary;
  const cause = sanitizeConnectionError(failure.message.replace(/^Error:\s*/, ""));
  return cause ? `${lead}\n\n${cause}` : lead;
}

/** How long to wait before asking an unreachable machine again, given how
 * many requests in a row have failed. Each ask can cost an SSH attempt. */
export function unreachablePollDelay(failures: number): number {
  return failures <= 1 ? 15_000 : 30_000;
}

/** The Host on this computer refused the connect because this app is installing its update. It
 * proves the request was never sent; the Host answers again once the update finishes. */
function isLocalHostUpdating(error: unknown): boolean {
  return LOCAL_HOST_UPDATING.test(remoteErrorText(error));
}

/** Exactly the native refusal of a request that met a dial in progress. It proves the request was
 * never sent, so an idempotent read may ask again; no other failure qualifies. */
export function isMachineConnectingRefusal(error: unknown): boolean {
  return (
    remoteErrorText(error).replace(/^(?:Error: )?(?:RPC_WS_SSH:\s*)?/, "") === MACHINE_CONNECTING
  );
}

/** True for machine-level connection failures and native SSH-dial-in-progress refusals. */
export function isConnectionOrConnectingError(error: unknown): boolean {
  return isConnectionFailure(classifyRemoteError(error)) || isMachineConnectingRefusal(error);
}

/** Reasons that stop the whole machine link, so its one connection notice explains them. */
const PRESENTED_LINK_REASONS = [
  PAIRING_REFUSED,
  PROOF_REQUIRED,
  ROUTE_REJECTED,
  WS_BLOCKED_REASON,
  WS_DISCOVERY_REASON,
  WS_IDENTITY_REASON,
  WS_SCHEMA_REASON,
  WS_TLS_REASON,
];

/** Whether a presented (possibly translated) string is one of `presentRemoteError`'s own
 * machine-outage sentences rather than an independent operation failure. */
export function isPresentedConnectionOutage(error: unknown): boolean {
  const text = remoteErrorText(error).trim();
  if (!text) return false;
  return (
    PRESENTED_LINK_REASONS.some((reason) => text === localizeConnectionReason(reason)) ||
    text === t("Waiting for the connection to this computer. Try again once it is back.") ||
    text === t("The machine did not answer. It may be off, asleep or offline.") ||
    text === t("This machine is not connected on this computer.") ||
    text ===
      t(
        "The machine is reachable, but bycoda Host is not running there. Start it, then reconnect.",
      ) ||
    text === t("The machine address could not be resolved. Check the saved connection address.") ||
    text === t("The network proxy could not connect. Check the proxy and machine connection.") ||
    text ===
      t("SSH could not sign in to this machine. Sign in or check the SSH key, then reconnect.") ||
    text ===
      t(
        "SSH does not trust this machine’s host key. Review it in Settings → Devices & sharing, then reconnect.",
      )
  );
}
