import { themePalette } from "../../../../shared/theme/palette";
import type { VoiceVisualState } from "../../model/voiceVisualState";
import type { VoiceCompanionStatus } from "./voiceCompanionTypes";

export type VoiceCallPhase = "listening" | "speaking" | "transcribing" | "replying";
export type VoiceCallArtworkState = VoiceVisualState | "reconnecting" | "transcribing" | "acting";

export function callArtworkState(
  status: VoiceCompanionStatus,
  visualState: VoiceVisualState,
  phase?: VoiceCallPhase,
  acting = false,
): VoiceCallArtworkState {
  if (visualState === "error") return visualState;
  if (status === "reconnecting") return "reconnecting";
  if (visualState === "thinking" && acting) return "acting";
  if (visualState === "thinking" && phase === "transcribing") return "transcribing";
  return visualState;
}

const POOLS = [
  { x: 0.16, y: 0.31, size: 0.66, strength: 1, speed: 0.62 },
  { x: 0.86, y: 0.67, size: 0.63, strength: 0.85, speed: 0.43 },
  { x: 0.26, y: 1, size: 0.58, strength: 0.62, speed: 0.54 },
];

export function paintCallBackdrop(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: VoiceCallArtworkState,
  time: number,
  input: number,
  expanded: boolean,
) {
  const connecting = state === "connecting" || state === "reconnecting";
  const waiting =
    state === "thinking" || state === "acting" || state === "transcribing" || connecting;
  const replying = state === "assistant";
  const idle = state === "off" || state === "muted" || state === "error";
  const primary =
    state === "error"
      ? themePalette.dangerDark
      : waiting
        ? themePalette.voiceThink
        : replying
          ? themePalette.voiceReply
          : themePalette.voiceListen;
  const secondary =
    waiting || idle
      ? themePalette.voiceThinkGlow
      : replying
        ? themePalette.voiceReplyGlow
        : themePalette.voiceListenGlow;
  const strength = idle ? 0.24 : waiting ? 0.68 : 0.58;
  const breath =
    input * 0.32 +
    (waiting || replying ? (1 + Math.sin(time * (replying ? 4.8 : 1.6))) * 0.055 : 0);

  for (const [index, pool] of POOLS.entries()) {
    const phase = time * pool.speed + index * 1.7;
    const sweep = expanded ? 0.14 : 0.095;
    const x = width * (pool.x + Math.sin(phase) * sweep);
    const y = height * (pool.y + Math.cos(phase * 0.77) * sweep * 0.78);
    const radius = Math.max(width, height) * pool.size * (1 + breath);
    const light = context.createRadialGradient(x, y, 0, x, y, radius);
    light.addColorStop(0, index === 1 ? secondary : primary);
    light.addColorStop(1, "transparent");
    context.globalAlpha = (strength + breath * 0.28) * pool.strength;
    context.fillStyle = light;
    context.fillRect(0, 0, width, height);
  }
  context.globalAlpha = 1;
}
