import {
  DESKTOP_SYSTEM_ACTIONS,
  type DesktopSystemAction,
} from "../../../src/shared/model/host-contracts/desktop-control";
import type { ByPilotActionResult } from "../bypilot-windows";
import { VoiceToolInputError } from "../../voice/voice-tool-error";

export type ByPilotSystemInput = {
  action: DesktopSystemAction;
  level?: number;
  muted?: boolean;
  enabled?: boolean;
};

export type ByPilotSystemStatus = {
  volumePercent?: number;
  muted?: boolean;
  brightnessPercent?: number;
  wifiEnabled?: boolean;
  bluetoothEnabled?: boolean;
  batteryPercent?: number;
  charging?: boolean;
  cpuLoadPercent?: number;
  memoryUsedPercent?: number;
  memoryTotalBytes?: number;
  memoryAvailableBytes?: number;
  monitorsCount?: number;
};

export type ByPilotSystemResult = ByPilotActionResult & {
  system?: ByPilotSystemStatus;
};

/** The one value an action takes. Actions without an entry take none. */
const ACTION_VALUE: Partial<Record<DesktopSystemAction, "level" | "muted" | "enabled">> = {
  "set-volume": "level",
  "set-brightness": "level",
  "set-mute": "muted",
  "set-wifi": "enabled",
  "set-bluetooth": "enabled",
};
const VALUES = ["level", "muted", "enabled"] as const;

/** Checks an action against its value and returns only the fields that action uses. */
export function validateSystemInput(input: ByPilotSystemInput): ByPilotSystemInput {
  const { action } = input;
  if (!(DESKTOP_SYSTEM_ACTIONS as readonly string[]).includes(action))
    throw new VoiceToolInputError("Unsupported system action. Choose a listed action.");
  const value = ACTION_VALUE[action];
  const extra = VALUES.filter((name) => name !== value && input[name] !== undefined);
  if (extra.length)
    throw new VoiceToolInputError(`System ${action} does not accept ${extra.join(" or ")}.`);
  if (value === "level") {
    const { level } = input;
    if (typeof level !== "number" || !Number.isInteger(level) || level < 0 || level > 100)
      throw new VoiceToolInputError(
        `System ${action} requires level, a whole number from 0 to 100.`,
      );
    return { action, level };
  }
  if (value) {
    if (typeof input[value] !== "boolean")
      throw new VoiceToolInputError(`System ${action} requires a boolean ${value} value.`);
    return { action, [value]: input[value] };
  }
  return { action };
}

export const systemFailure = (code: string, message: string): ByPilotSystemResult => ({
  ok: false,
  verified: false,
  delivery: "not_delivered",
  code,
  message,
});

/** The process could not be started, so it did nothing. */
export function neverStarted(error: unknown): boolean {
  const { code, killed, signal } = error as Record<string, unknown>;
  return !killed && !signal && (code === "ENOENT" || code === "EACCES");
}

/**
 * True only when a macOS command ran to its end and refused, or never started. A timeout, a kill,
 * a lost worker and an unanswered Apple event (-1712) can all follow the effect.
 */
export function commandRefused(error: unknown): boolean {
  const { code, killed, signal, stderr } = error as Record<string, unknown>;
  if (killed || signal) return false;
  if (neverStarted(error)) return true;
  return typeof code === "number" && !/-1712|timed out/i.test(String(stderr ?? ""));
}
