import type { VoiceVisualState } from "../../model/voiceVisualState";
import type { VoiceCompanionStatus } from "./voiceCompanionTypes";

export type VoiceCallArtworkState = VoiceVisualState | "reconnecting";

/** Red, green and blue from 0 to 255. */
export type VoiceCallRgb = readonly [number, number, number];

export function callArtworkState(
  status: VoiceCompanionStatus,
  visualState: VoiceVisualState,
): VoiceCallArtworkState {
  if (visualState === "error") return visualState;
  if (status === "reconnecting") return "reconnecting";
  return visualState;
}

/**
 * The colour of the call art, the same in every window size: one blue while the call works for the
 * owner, danger for a failure and a muted ink while nothing is live. The shape of the wave and the
 * status words say what it is doing. The accent is not used: by default it is a neutral grey that
 * reads as muted.
 */
export function callArtworkTone(state: VoiceCallArtworkState) {
  switch (state) {
    case "off":
    case "muted":
    case "connected":
      return "muted";
    case "error":
      return "danger";
    default:
      return "info";
  }
}

export const callInk = ([red, green, blue]: VoiceCallRgb, alpha = 1) =>
  `rgba(${Math.round(red)}, ${Math.round(green)}, ${Math.round(blue)}, ${alpha})`;
