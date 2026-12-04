import type { VoiceVisualState } from "../../model/voiceVisualState";
import type { VoiceCompanionStatus } from "./voiceCompanionTypes";

export type VoiceCallArtworkState = VoiceVisualState | "reconnecting";

export function callArtworkState(
  status: VoiceCompanionStatus,
  visualState: VoiceVisualState,
): VoiceCallArtworkState {
  if (visualState === "error") return visualState;
  if (status === "reconnecting") return "reconnecting";
  return visualState;
}

export function paintCallBackdrop(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: VoiceCallArtworkState,
  time: number,
  input: number,
  expanded: boolean,
  accent: string,
) {
  const waiting = state === "thinking" || state === "connecting" || state === "reconnecting";
  const replying = state === "assistant";
  const resting = state === "off" || state === "muted" || state === "error";
  const pulse = waiting || replying ? (1 + Math.sin(time * (replying ? 2.6 : 1.6))) * 0.02 : 0;
  const x = width * (0.5 + Math.sin(time * 0.53) * 0.027);
  const y = height * (0.4 + Math.cos(time * 0.39) * 0.035);
  const radius = Math.min(width, height) * (expanded ? 0.67 : 0.75);
  const light = context.createRadialGradient(x, y, 0, x, y, radius);
  light.addColorStop(0, accent);
  light.addColorStop(1, "transparent");
  context.globalAlpha = resting ? 0.08 : 0.16 + pulse + input * 0.055;
  context.fillStyle = light;
  context.fillRect(0, 0, width, height);
  context.globalAlpha = 1;
}
