import type { DesktopControlResponse } from "../../../src/shared/model/host-contracts/desktop-control";
import { failureCode } from "./failures";
import type { VoiceHealth } from "./tools";

/** Consume native status before the conversation layer redacts its message. Never expose configuration. */
export function desktopHealth(
  status: DesktopControlResponse["status"],
  presence?: { supported: boolean; locked: boolean },
): VoiceHealth {
  const health: VoiceHealth = {};
  if (presence)
    health.presence = !presence.supported ? "unknown" : presence.locked ? "locked" : "unlocked";
  if (!status) return health;
  health.computerUse = status.stopped ? "stopped" : status.enabled ? "enabled" : "disabled";
  if (status.verified) health.helper = "verified";
  else {
    const code = failureCode("", status.message?.slice(0, 4096) ?? "", "desktop.status");
    if (code === "DESKTOP_HELPER_CHECKSUM") health.helper = "checksum";
    else if (code === "DESKTOP_HELPER_MISSING" || (!status.installed && !status.message))
      health.helper = "missing";
    else if (code === "DESKTOP_HELPER_DEAD") health.helper = "dead";
    else if (status.installed || code === "DESKTOP_HELPER_CHANGED") health.helper = "changed";
  }
  for (const key of ["accessibility", "screenRecording"] as const) {
    const grant = status.permissions?.[key];
    if (grant === "granted" || grant === "denied") health[key] = grant;
    if (grant === "not-required") health[key] = "not_required";
  }
  return health;
}
