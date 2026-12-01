import { Button } from "../../../../shared/ui/Button";
import { LiveText } from "../../../../shared/ui/LiveText";
import { Text } from "../../../../shared/ui/Text";
import { InfoPopover } from "../../../../shared/ui/InfoPopover";
import { OverflowTooltip } from "../../../../shared/ui/Tooltip";
import { Square } from "../../../../shared/ui/icons";
import { t } from "../../../../shared/i18n";
import { VoiceCallScene } from "./VoiceCallScene";
import type { VoiceCallArtworkState } from "./voiceCallArtwork";
import styles from "./VoiceCompanionParts.module.css";

/** The call stage: the orb, the status line and the words in flight. */
export function VoiceCompanionStatus({
  artwork,
  fullScreen,
  working,
  audioLevel,
  outputLevel,
  face,
  statusText,
  sessionStatusText,
  privacy,
  yielding,
  caption,
  captionPartial = false,
  statusError = false,
  drawer,
  onStopWork,
}: {
  artwork: VoiceCallArtworkState;
  fullScreen?: boolean;
  working: boolean;
  audioLevel: { readonly current: number };
  /** Loudness of what the speaker plays. */
  outputLevel?: { readonly current: number };
  /** Whether the orb shows a face while the assistant speaks. */
  face?: boolean;
  statusText: string;
  sessionStatusText: string;
  /** Where audio goes, only when it leaves this computer; empty for local voice. */
  privacy: string;
  /** The idle orb makes room for an error notice beneath it. */
  yielding?: boolean;
  /** The latest spoken line, shown under the status. */
  caption: string;
  /** The line is still changing, so it is faded. */
  captionPartial?: boolean;
  /** The status names a failure, so it wraps and is never cut off. */
  statusError?: boolean;
  /** The open full-screen drawer, which can cover the orb. */
  drawer?: string;
  onStopWork: () => void;
}) {
  const work = working ? sessionStatusText : "";
  return (
    <div className={styles.stage} data-layout="stage" data-full-call={fullScreen || undefined}>
      <div className={styles.status}>
        <VoiceCallScene
          part="orb"
          state={artwork}
          level={audioLevel}
          outputLevel={outputLevel}
          face={face}
          expanded={fullScreen}
          size={yielding ? "small" : "stage"}
          drawer={drawer}
        />
        <div className={styles.statusText}>
          <div className={styles.statusLine}>
            <LiveText
              size={fullScreen ? "heading" : "body"}
              weight="medium"
              leading="snug"
              lines={fullScreen && !statusError ? 2 : undefined}
              truncate={!fullScreen && !statusError}
              text={statusText}
            />
            {working && (
              <Button
                iconOnly
                size="sm"
                variant="ghost"
                label={t("Stop work")}
                onClick={onStopWork}
                className={styles.statusEnd}
              >
                <Square className="icon-sm" />
              </Button>
            )}
          </div>
          {work ? (
            <OverflowTooltip label={work}>
              <Text as="span" size="caption" tone="secondary" leading="snug" truncate>
                {work}
              </Text>
            </OverflowTooltip>
          ) : null}
          {privacy ? (
            <div className={styles.meta}>
              <InfoPopover label={t("Privacy")}>
                <p>{privacy}</p>
              </InfoPopover>
            </div>
          ) : null}
        </div>
      </div>
      {fullScreen || caption ? (
        <div className={styles.captionSlot}>
          {caption && (
            <Text
              as="p"
              size={fullScreen ? "body" : "secondary"}
              tone={captionPartial ? "muted" : "secondary"}
              leading="normal"
              lines={fullScreen ? 2 : 4}
              className={styles.spoken}
            >
              {caption}
            </Text>
          )}
        </div>
      ) : null}
    </div>
  );
}
