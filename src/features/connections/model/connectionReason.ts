import { t } from "../../../shared/i18n/core";
import { errorText } from "../../../shared/lib/errors";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import type { RemoteConnectionStatus } from "./remoteConnection";
import { classifySshFailure, localizeSshFailureHint, parseSshStartFailure } from "./sshFailure";

/** Takes anything secret or machine-sized out of an error before it is shown:
 * bearer tokens, key=value credentials and whole `ssh …` command lines. */
export function sanitizeConnectionError(text: string): string {
  const cleaned = text
    .replace(/Bearer\s+[\w.~+/=-]+/gi, "Bearer …")
    .replace(/\b(token|password|passphrase|secret)\s*[=:]\s*\S+/gi, "$1 …")
    .replace(/\bssh(?:\.exe)?\s+-\S.*/gi, "")
    .replace(/\s*Open Settings → (?:Machines|Connections) and reconnect[^.]*\.?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 200 ? truncateGraphemes(cleaned, 198) : cleaned;
}

/** A failed step as the translated title the owner reads plus its sanitized raw text for Details. */
export function connectionProblem(title: string, reason: unknown) {
  return { title, details: sanitizeConnectionError(errorText(reason)) };
}

/** The machine answered 403 for its route: a proxy or origin header, not the pairing. */
export const ROUTE_REJECTED =
  "A proxy or origin header in front of the machine was refused. Check the route to it.";

/** The machine answered 401: its device row for this computer is gone, so only pairing again helps. */
export const PAIRING_REFUSED =
  "This machine no longer accepts this computer’s pairing. Add it again in Settings → Devices & sharing.";

/** The machine refused an unbound pairing on a public tunnel: only pairing again over a private route helps. */
export const PROOF_REQUIRED =
  "Re-pair this computer over a private connection (SSH, local network or Tailscale). This machine does not accept an unbound computer over a public tunnel.";

export const WS_BLOCKED_REASON =
  "This connection was blocked. Check the machine’s sign-in, TLS or protocol settings and reconnect.";
export const WS_SCHEMA_REASON =
  "This app and the machine’s Host could not agree on the connection protocol. Update Bycoda on both computers and reconnect.";
export const WS_TLS_REASON =
  "The secure TLS connection to this machine was refused. Check its certificate and reconnect.";
export const WS_IDENTITY_REASON =
  "This machine’s Host identity changed. Add this machine again in Settings → Devices & sharing.";
export const WS_DISCOVERY_REASON =
  "Could not verify this machine’s Host. Check the connection and try again.";
export const WS_STORE_REASON =
  "Could not read saved connection settings on this computer. Try again.";
export const WS_ROUTE_CHANGED_REASON =
  "The saved connection changed before the request started. Try again.";
export const WS_TASK_REASON = "A local connection task ended unexpectedly. Try again.";

/** A short reason for a status, for banners and tooltips. */
export function connectionReason(status: RemoteConnectionStatus, raw: string): string {
  if (status === "outdated-host") return "bycoda Host on the machine needs an update.";
  if (status === "identity-mismatch") {
    if (/\[RPC_PROOF_REQUIRED\]/.test(raw)) return PROOF_REQUIRED;
    if (/\[RPC_AUTHORIZATION\]/.test(raw)) return PAIRING_REFUSED;
    if (/^(?:Error:\s*)?RPC_WS_IDENTITY:|Host identity changed/i.test(raw))
      return WS_IDENTITY_REASON;
  }
  if (status === "connection-blocked") {
    if (/\[RPC_ROUTE_REJECTED\]/.test(raw)) return ROUTE_REJECTED;
    if (/^(?:Error:\s*)?RPC_WS_TLS:/i.test(raw)) return WS_TLS_REASON;
    if (/^(?:Error:\s*)?RPC_WS_SCHEMA:/i.test(raw)) return WS_SCHEMA_REASON;
    if (/^(?:Error:\s*)?RPC_WS_BLOCKED:/i.test(raw)) return WS_BLOCKED_REASON;
  }
  if (/^(?:Error:\s*)?RPC_WS_DISCOVERY:/i.test(raw)) return WS_DISCOVERY_REASON;
  if (status === "host-not-running")
    return "The machine is reachable, but bycoda Host is not running there. Start it, then reconnect.";
  if (/Machine is unreachable/i.test(raw))
    return "The machine did not answer. It may be off, asleep or offline.";
  if (
    /no longer connected|isn.t connected on this computer|Connect this project.s machine/i.test(raw)
  )
    return "This machine is not connected on this computer.";
  if (/SSH timed out/i.test(raw)) return "SSH timed out connecting to the machine.";
  if (/Could not start OpenSSH/i.test(raw)) {
    const detail = sanitizeConnectionError(
      raw.replace(/^.*?Could not start OpenSSH[^:]*:\s*/i, ""),
    );
    return detail ? `Could not start OpenSSH: ${detail}` : "Could not start OpenSSH.";
  }
  if (/SSH connection failed/i.test(raw)) {
    const detail = sanitizeConnectionError(raw.replace(/^.*?SSH connection failed[^:]*:\s*/i, ""));
    return detail ? `SSH could not connect: ${detail}` : "SSH could not connect.";
  }
  return sanitizeConnectionError(raw) || "The machine did not answer.";
}

/** `connectionReason` in the user's language, for the fixed sentences it returns. */
export function localizeConnectionReason(reason: string): string {
  const known: Record<string, string> = {
    "bycoda Host on the machine needs an update.": t("bycoda Host on the machine needs an update."),
    "The machine is reachable, but bycoda Host is not running there. Start it, then reconnect.": t(
      "The machine is reachable, but bycoda Host is not running there. Start it, then reconnect.",
    ),
    "The machine did not answer. It may be off, asleep or offline.": t(
      "The machine did not answer. It may be off, asleep or offline.",
    ),
    "This machine is not connected on this computer.": t(
      "This machine is not connected on this computer.",
    ),
    [ROUTE_REJECTED]: t(
      "A proxy or origin header in front of the machine was refused. Check the route to it.",
    ),
    [PAIRING_REFUSED]: t(
      "This machine no longer accepts this computer’s pairing. Add it again in Settings → Devices & sharing.",
    ),
    [PROOF_REQUIRED]: t(
      "Re-pair this computer over a private connection (SSH, local network or Tailscale). This machine does not accept an unbound computer over a public tunnel.",
    ),
    [WS_BLOCKED_REASON]: t(
      "This connection was blocked. Check the machine’s sign-in, TLS or protocol settings and reconnect.",
    ),
    [WS_SCHEMA_REASON]: t(
      "This app and the machine’s Host could not agree on the connection protocol. Update Bycoda on both computers and reconnect.",
    ),
    [WS_TLS_REASON]: t(
      "The secure TLS connection to this machine was refused. Check its certificate and reconnect.",
    ),
    [WS_IDENTITY_REASON]: t(
      "This machine’s Host identity changed. Add this machine again in Settings → Devices & sharing.",
    ),
    [WS_DISCOVERY_REASON]: t(
      "Could not verify this machine’s Host. Check the connection and try again.",
    ),
    [WS_STORE_REASON]: t("Could not read saved connection settings on this computer. Try again."),
    [WS_ROUTE_CHANGED_REASON]: t(
      "The saved connection changed before the request started. Try again.",
    ),
    [WS_TASK_REASON]: t("A local connection task ended unexpectedly. Try again."),
    "SSH could not connect.": t("SSH could not connect."),
    "SSH timed out connecting to the machine.": t("SSH timed out connecting to the machine."),
    "Could not start OpenSSH.": t("Could not start OpenSSH."),
    "The SSH connection dropped.": t("The SSH connection dropped."),
    "The machine did not answer.": t("The machine did not answer."),
  };
  if (known[reason]) return known[reason];
  const sshHint = localizeSshFailureHint(reason);
  if (sshHint !== reason) return sshHint;
  const sshStart = /^Could not start OpenSSH:\s*(.+)$/.exec(reason);
  if (sshStart) return t("Could not start OpenSSH: {p0}", { p0: sshStart[1]! });
  const sshFailed = /^SSH could not connect:\s*(.+)$/.exec(reason);
  if (sshFailed) return t("SSH could not connect: {p0}", { p0: sshFailed[1]! });
  const sshDropped = /^The SSH connection dropped:\s*(.+)$/.exec(reason);
  if (sshDropped) return t("The SSH connection dropped: {p0}", { p0: sshDropped[1]! });
  return reason;
}

/**
 * Why an explicit action on an unreachable machine failed, when the cause is one the user can
 * fix (a mistyped address, a broken proxy, a stopped Host, an SSH sign-in or host-key refusal).
 * `undefined` for a plain outage, where waiting is the right advice. Fixed sentences only: the
 * raw text never reaches the message.
 */
export function actionableUnreachableReason(text: string): string | undefined {
  if (/\[RPC_DNS\]/.test(text))
    return t("The machine address could not be resolved. Check the saved connection address.");
  if (/\[RPC_PROXY\]/.test(text))
    return t("The network proxy could not connect. Check the proxy and machine connection.");
  if (/Host is not running on the machine/i.test(text))
    return localizeConnectionReason(connectionReason("host-not-running", text));
  if (
    /no longer connected|isn.t connected on this computer|Connect this project.s machine/i.test(
      text,
    )
  )
    return localizeConnectionReason(connectionReason("unreachable", text));
  const start = parseSshStartFailure(text);
  if (!start) return undefined;
  const { kind } = classifySshFailure(start);
  if (kind === "needs-auth")
    return t(
      "SSH could not sign in to this machine. Sign in or check the SSH key, then reconnect.",
    );
  if (kind === "host-key")
    return t(
      "SSH does not trust this machine’s host key. Review it in Settings → Devices & sharing, then reconnect.",
    );
  return undefined;
}
