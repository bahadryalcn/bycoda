import { t } from "../../../shared/i18n/core";
import { classifyRemoteError, presentRemoteError } from "../../connections/public/remoteFailure";

/**
 * Why a secrets read failed, safe to show: only allowlisted localized guidance for known Host
 * refusals or connection reasons, never a raw Host payload or code. `undefined` falls back to
 * the caller's generic localized failure message.
 */
export function secretsLoadReason(error: unknown): string | undefined {
  const failure = classifyRemoteError(error);
  const text = failure.message;
  // Specific proof markers precede broad authorization, because proof-required carries both.
  if (/\[RPC_PROOF_REQUIRED\]/.test(text))
    return t(
      "Re-pair this computer over a private connection (SSH, local network or Tailscale). This machine does not accept an unbound computer over a public tunnel.",
    );
  if (/\[RPC_PROOF_INVALID\]/.test(text))
    return t(
      "This computer’s device proof was not accepted. Check this computer’s clock, or pair it again.",
    );
  if (/\[RPC_ROUTE_REJECTED\]/.test(text))
    return t(
      "A proxy or origin header in front of the machine was refused. Check the route to it.",
    );
  if (/\[RPC_AUTHORIZATION\]/.test(text) || failure.kind === "identity")
    return t(
      "This machine no longer accepts this computer’s pairing. Add it again in Settings → Devices & sharing.",
    );
  if (failure.kind === "outdated") return t("bycoda Host on the machine needs an update.");
  if (failure.kind === "disabled" || failure.kind === "temporary" || failure.kind === "unreachable")
    return presentRemoteError(error, { explicit: true });
  return undefined;
}
