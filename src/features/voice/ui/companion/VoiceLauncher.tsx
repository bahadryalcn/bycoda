import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { useEffect, type ReactNode, type Ref } from "react";
import { IS_MAC } from "../../../../platform/tauri/platform";
import { useStableCallback } from "../../../../shared/hooks/useStableCallback";
import { t } from "../../../../shared/i18n";
import { AssistantAvatarMark, hasCustomAssistantAvatar } from "../../../assistant/public/avatar";
import { Button } from "../../../../shared/ui/Button";
import { AppWindow, VoiceRoom } from "../../../../shared/ui/icons";
import { Portal } from "../../../../shared/ui/Portal";
import { StatusDot } from "../../../../shared/ui/StatusDot";
import { keybindingPressed } from "../../../settings/public/settings";
import { useKeybindingShortcut } from "../../../settings/public/useKeybindingShortcut";
import type { VoiceVisual } from "../../model/voiceSettings";
import type { VoiceVisualState } from "../../model/voiceVisualState";
import type { useVoiceWake } from "../useVoiceWake";
import styles from "../VoiceCompanion.module.css";
import { useVoiceLauncherSlot } from "./voiceLauncherSlot";

export const VOICE_OPEN_COMPANION = "Voice: Open Companion";

export type VoiceWakeControls = ReturnType<typeof useVoiceWake>;

/** Default chord: Mod+Shift+K. Rebinding and disabling go through `keybindingPressed`. */
export function voiceOpenShortcutPressed(event: KeyboardEvent): boolean {
  if (event.isComposing || event.repeat || event.defaultPrevented) return false;
  const defaultMatch =
    (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === "k";
  return keybindingPressed(VOICE_OPEN_COMPANION, event, defaultMatch);
}

/**
 * Where a closed companion's control sits: docked in the sidebar footer beside Settings when
 * that footer is visible, otherwise floating in the window corner.
 */
export function VoiceLauncherFrame({ children }: { children: ReactNode }) {
  const slot = useVoiceLauncherSlot();
  if (slot) return <Portal target={slot}>{children}</Portal>;
  return <div className={styles.launcher}>{children}</div>;
}

/** Shown while the companion floats in its own window: brings it back into this window. */
export function VoiceReturnButton({
  ref,
  onReturn,
}: {
  ref: Ref<HTMLButtonElement>;
  onReturn: () => void;
}) {
  return (
    <VoiceLauncherFrame>
      <Button
        ref={ref}
        iconOnly
        selected
        label={t("Return voice companion to this window")}
        onClick={onReturn}
      >
        <AppWindow className="icon-md" />
      </Button>
    </VoiceLauncherFrame>
  );
}

/** Corner dot on the avatar: none while voice is off, grey in standby, live states pulse green. */
export function voiceStatusTone(state: VoiceVisualState) {
  if (state === "off") return undefined;
  if (state === "muted") return "neutral";
  if (state === "connecting") return "warning";
  if (state === "error") return "danger";
  return "success";
}

/**
 * Closed voice companion: the assistant's avatar (its default portrait when none was chosen,
 * the name's initial when the image fails) and a status dot. Docked controls show the name
 * when the rail is expanded.
 * Before setup there is no assistant yet, so the voice visual stands in. The open shortcut works
 * from anywhere in the app.
 */
export function VoiceLauncher({
  ref,
  visual: _visual,
  name,
  avatar,
  state,
  onOpen,
  returnToWindow = false,
  wakeControls,
}: {
  ref: Ref<HTMLButtonElement>;
  visual: VoiceVisual;
  name: string;
  avatar: string | undefined;
  state: VoiceVisualState;
  onOpen: () => void;
  returnToWindow?: boolean;
  wakeControls?: VoiceWakeControls;
}) {
  const shortcut = useKeybindingShortcut(VOICE_OPEN_COMPANION);
  const open = useStableCallback(onOpen);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (!voiceOpenShortcutPressed(event)) return;
      event.preventDefault();
      open();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [open]);
  const slot = useVoiceLauncherSlot();
  const compact = slot?.hasAttribute("data-compact") === true;
  const docked = Boolean(slot);
  const label = returnToWindow
    ? t("Return voice companion to this window")
    : name
      ? t("Talk to {p0}", { p0: name })
      : t("Voice companion");
  const tone = voiceStatusTone(state);
  const wake = wakeControls?.indicator;
  const showCustomAvatar = Boolean(name && hasCustomAssistantAvatar(avatar));
  const icon = (
    <span className={styles.launcherAvatar} data-state={state}>
      {showCustomAvatar ? (
        <AssistantAvatarMark
          avatarSize={slot ? "sm" : undefined}
          className={slot ? undefined : styles.launcherMark}
          value={avatar}
          name={name}
          size="caption"
          tone="secondary"
          weight="medium"
          leading="none"
        />
      ) : (
        <VoiceRoom className="icon-md" strokeWidth={1.5} aria-hidden />
      )}
      {tone && (
        <StatusDot
          className={styles.launcherDot}
          tone={tone}
          size="fixed"
          appearance="solid"
          halo="floating"
        />
      )}
      {wake && (
        <StatusDot
          className={styles.launcherWakeDot}
          data-wake-status={wake.kind}
          tone={wake.kind === "listening" ? "success" : "warning"}
          appearance="solid"
          halo="floating"
        />
      )}
    </span>
  );
  return (
    <VoiceLauncherFrame>
      <Button
        ref={ref}
        shape={docked ? undefined : "pill"}
        variant={slot ? "ghost" : "secondary"}
        size={docked ? "sm" : undefined}
        iconOnly={docked}
        {...(slot
          ? { className: styles.launcherButton }
          : surfaceAttributes({ variant: "floating", frame: "pane" }, styles.launcherButton))}
        data-docked={slot ? "" : undefined}
        label={label}
        aria-description={wake ? wakeStatusText(wake) : undefined}
        tooltip={docked || returnToWindow ? label : undefined}
        shortcut={shortcut}
        tooltipSide={compact ? "right" : "top"}
        startIcon={docked ? undefined : icon}
        truncate={false}
        onClick={onOpen}
      >
        {docked ? icon : name || t("Voice")}
      </Button>
    </VoiceLauncherFrame>
  );
}

function wakeStatusText(wake: NonNullable<VoiceWakeControls["indicator"]>) {
  switch (wake.kind) {
    case "listening":
      return t("Listening for “{p0}” only", { p0: wake.phrase });
    case "paused":
      return t("Paused: too much background speech");
    case "pack":
      return t("Wake phrase needs the local voice pack");
    case "error":
      return t("Wake phrase stopped listening. Check the microphone.");
  }
}
