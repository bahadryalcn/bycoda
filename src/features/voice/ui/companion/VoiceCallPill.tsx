import type { ComponentPropsWithoutRef } from "react";
import { t } from "../../../../shared/i18n";
import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import { Button } from "../../../../shared/ui/Button";
import { Heading } from "../../../../shared/ui/Heading";
import { Mic, MicOff, PhoneOff } from "../../../../shared/ui/icons";
import { Text } from "../../../../shared/ui/Text";
import { OverflowTooltip, Tooltip } from "../../../../shared/ui/Tooltip";
import type { VoiceCompanionStatus } from "./voiceCompanionTypes";
import styles from "./VoiceCompanionParts.module.css";

/**
 * Who is on the call and the latest line, in the compact pill of the app and of the floating
 * window: the name, the quieter scope beside it and one line below.
 */
export function VoicePillHeading({
  name,
  scope,
  tooltip,
  summary,
  level,
}: {
  name: string;
  scope?: string;
  /** The full target when the scope does not name it; unset shows the text only when clipped. */
  tooltip?: string;
  summary: string;
  level: 1 | 2;
}) {
  return (
    <Text as="div" size="inherit" tone="inherit" leading="snug" className={styles.pillHeading}>
      <Tooltip
        asChild
        label={tooltip ?? [name, scope].filter(Boolean).join(" ")}
        when={tooltip ? "always" : "overflow"}
      >
        <Heading size="caption" leading="snug" level={level} truncate>
          <span>{name}</span>
          {scope ? (
            <>
              {" "}
              <Text size="inherit" tone="muted" weight="regular">
                {scope}
              </Text>
            </>
          ) : null}
        </Heading>
      </Tooltip>
      <OverflowTooltip label={summary}>
        <Text truncate size="caption" tone="secondary" leading="inherit" aria-hidden="true">
          {truncateGraphemes(summary, 96)}
        </Text>
      </OverflowTooltip>
    </Text>
  );
}

/** Ends the call. Quiet red on a red tint: easy to find, but the microphone stays the main button. */
export function VoiceEndButton({ size, onClose }: { size?: "lg"; onClose: () => void }) {
  return (
    <Button
      touchTarget={size ? undefined : "control"}
      iconOnly
      shape="pill"
      size={size}
      variant="ghost"
      tone="danger"
      selected
      label={t("Disconnect voice")}
      onClick={onClose}
    >
      <PhoneOff className="icon-sm" />
    </Button>
  );
}

/** The pill's two call controls, the same round pair as the middle and the end of the dock. */
export function VoicePillCall({
  status,
  muted,
  startDisabled,
  startDisabledReason,
  microphone,
  onStart,
  onToggleMute,
  onClose,
}: {
  status: VoiceCompanionStatus;
  muted: boolean;
  startDisabled: boolean;
  startDisabledReason: string;
  /** Extra microphone handlers, such as the device menu on right-click. */
  microphone?: ComponentPropsWithoutRef<"button">;
  onStart: () => void;
  onToggleMute: () => void;
  onClose: () => void;
}) {
  const live = status === "live";
  const canTalk = status === "idle" || status === "sleeping" || status === "ready";
  const label = canTalk ? (status === "idle" ? t("Start voice") : t("Talk")) : t("Mute microphone");
  return (
    <>
      <Button
        touchTarget="control"
        iconOnly
        shape="pill"
        variant={canTalk || (live && !muted) ? "primary" : "secondary"}
        label={label}
        loading={status === "connecting" || status === "reconnecting"}
        disabled={canTalk ? startDisabled : !live}
        disabledReason={canTalk && startDisabled ? startDisabledReason : undefined}
        selected={live && muted}
        pressed={canTalk ? undefined : muted}
        onClick={canTalk ? onStart : onToggleMute}
        {...microphone}
      >
        {muted || status === "ready" || status === "sleeping" ? (
          <MicOff className="icon-sm" />
        ) : (
          <Mic className="icon-sm" />
        )}
      </Button>
      {status !== "idle" && <VoiceEndButton onClose={onClose} />}
    </>
  );
}
