import type { Ref } from "react";
import { Button } from "../../../../shared/ui/Button";
import { MessageSquare, Mic, MicOff, Hand, Volume2, VolumeX, X } from "../../../../shared/ui/icons";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { t } from "../../../../shared/i18n";
import { VoiceTurnControl } from "../VoiceTurnControl";
import type { VoiceCompanionStatus } from "./voiceCompanionTypes";
import { VoiceEndButton } from "./VoiceCallPill";
import { useVoiceDeviceContextMenu } from "./voiceDeviceMenus";
import styles from "./VoiceCompanionParts.module.css";

/**
 * The expanded footer, the same in the panel, the full screen and the floating window: one
 * capsule of round buttons with the microphone in the middle. Only the open microphone is filled;
 * disconnect is a quiet red. While live, the turn-ending choice sits quietly above it. Right-click on
 * the mic or speaker picks its device.
 */
export function VoiceCompanionControls({
  status,
  startDisabled,
  muted,
  speakerMuted,
  manual,
  chatShown,
  chatToggleRef,
  chatPanelId,
  onToggleChat,
  chatHidden,
  reconnect,
  menuSurface,
  onMenuError,
  onStart,
  onClose,
  onToggleMute,
  onToggleSpeaker,
  onSilence,
  onFinish,
  onManualChange,
}: {
  status: VoiceCompanionStatus;
  startDisabled: boolean;
  muted: boolean;
  speakerMuted: boolean;
  manual: boolean;
  /** Whether the conversation is open: beside the small companion or at the left of the full screen. */
  chatShown: boolean;
  chatToggleRef?: Ref<HTMLButtonElement>;
  chatPanelId?: string;
  onToggleChat?: () => void;
  /** Keeps the toggle's slot while a question fills the stage, so the dock does not shift. */
  chatHidden?: boolean;
  /** A failure stands and the call can start again: the primary button reads Reconnect. */
  reconnect?: boolean;
  menuSurface?: "native";
  onMenuError?: () => void;
  onStart: () => void;
  onClose: () => void;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
  onSilence: () => void;
  onFinish: () => void;
  onManualChange: (manual: boolean) => void;
}) {
  const microphoneMenu = useVoiceDeviceContextMenu("audioinput");
  const outputMenu = useVoiceDeviceContextMenu("audiooutput");
  const canTalk = status === "idle" || status === "sleeping" || status === "ready";
  const connecting = status === "connecting" || status === "reconnecting";
  const tray = surfaceAttributes({ tone: "neutral", radius: "pill" }, styles.callDock);
  const chat = onToggleChat && (
    <Button
      ref={chatToggleRef}
      iconOnly
      shape="pill"
      size="lg"
      variant="ghost"
      textTone="secondary"
      label={t("Conversation")}
      aria-controls={chatPanelId}
      className={chatHidden ? "invisible" : undefined}
      pressed={chatShown}
      onClick={onToggleChat}
    >
      <MessageSquare className="icon-sm" />
    </Button>
  );
  const connectingLabel = status === "reconnecting" ? t("Stop") : t("Cancel");
  if (connecting)
    return (
      <div {...tray}>
        <Button
          shape="pill"
          size="lg"
          variant="ghost"
          textTone="secondary"
          label={connectingLabel}
          startIcon={<X className="icon-sm" />}
          onClick={onClose}
        >
          {connectingLabel}
        </Button>
      </div>
    );
  if (canTalk)
    return (
      <div {...tray}>
        {chat}
        <Button
          variant="primary"
          shape="pill"
          size="lg"
          data-voice-start
          disabled={startDisabled}
          disabledReason={
            startDisabled ? t("Select a workspace or session to start voice.") : undefined
          }
          onClick={onStart}
          startIcon={<Mic className="icon-sm" />}
        >
          {reconnect ? t("Reconnect") : status === "idle" ? t("Start voice") : t("Talk")}
        </Button>
        {status !== "idle" && <VoiceEndButton size="lg" onClose={onClose} />}
      </div>
    );
  return (
    <div className={styles.callFooter}>
      {status === "live" && (
        <div className={styles.turn}>
          <VoiceTurnControl
            menuSurface={menuSurface}
            onMenuError={onMenuError}
            manual={manual}
            muted={muted}
            onManualChange={onManualChange}
            onFinish={onFinish}
          />
        </div>
      )}
      <div {...tray}>
        {chat}
        <Button
          iconOnly
          shape="pill"
          size="lg"
          variant="ghost"
          textTone="secondary"
          label={t("Mute speaker")}
          pressed={speakerMuted}
          onClick={onToggleSpeaker}
          {...(menuSurface !== "native" ? outputMenu.trigger : undefined)}
        >
          {speakerMuted ? <VolumeX className="icon-sm" /> : <Volume2 className="icon-sm" />}
        </Button>
        {menuSurface !== "native" && outputMenu.menu}
        <Button
          iconOnly
          shape="pill"
          size="lg"
          label={t("Mute microphone")}
          variant={muted ? "secondary" : "primary"}

          disabled={status !== "live"}
          disabledReason={t("Voice is not connected yet.")}
          pressed={muted}
          onClick={onToggleMute}
          {...(menuSurface !== "native" ? microphoneMenu.trigger : undefined)}
        >
          {muted ? <MicOff className="icon-sm" /> : <Mic className="icon-sm" />}
        </Button>
        {menuSurface !== "native" && microphoneMenu.menu}
        <Button
          iconOnly
          shape="pill"
          size="lg"
          variant="ghost"
          textTone="secondary"
          label={t("Stop speaking")}
          onClick={onSilence}
        >
          <Hand className="icon-sm" />
        </Button>
        <VoiceEndButton size="lg" onClose={onClose} />
      </div>
    </div>
  );
}
