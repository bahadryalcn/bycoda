import { t } from "../../../../shared/i18n";
import { voiceReplyPending, type VoiceCallPhase } from "../../model/voiceVisualState";

/** The live status line for the companion. */
export function voiceStatusText(state: {
  status: "idle" | "connecting" | "live" | "reconnecting" | "sleeping" | "ready";
  muted: boolean;
  playback: boolean;
  phase: VoiceCallPhase;
  hearingInput: boolean;
  realtime: boolean;
  /** The app is waiting for the owner, not preparing a reply. */
  waitingOwner?: "question" | "review";
  /** The last words were heard, but they were not for the voice. */
  leftAlone?: boolean;
}) {
  const { status, muted, playback, phase, hearingInput, realtime, waitingOwner } = state;
  if (status === "live") {
    if (waitingOwner)
      return waitingOwner === "question"
        ? t("Waiting for your answer")
        : t("Waiting for your approval");
    if (voiceReplyPending(phase, playback)) return t("Working…");
    if (playback) return t("Assistant speaking");
    if (muted) return t("Connected with microphone off");
    if (phase === "speaking") return t("Receiving speech…");
    if (state.leftAlone) return t("Heard, not answered");
    return hearingInput ? t("Microphone is receiving sound") : t("Listening");
  }
  if (status === "reconnecting") return t("Reconnecting…");
  if (status === "sleeping") return t("Asleep");
  if (status === "ready") return t("Ready. Microphone is off.");
  if (status === "connecting")
    return realtime ? t("Connecting voice…") : t("Preparing local voice…");
  return t("Ready to connect");
}
