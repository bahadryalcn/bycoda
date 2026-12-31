import { t, useLocale } from "../../../../../shared/i18n";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { ChatBackgroundMedia } from "../../ChatBackgroundMedia";
import { Button } from "../../../../../shared/ui/Button";
import { Dices } from "../../../../../shared/ui/icons";
import { Text } from "../../../../../shared/ui/Text";
import { workspaceBackgroundImage } from "../../../../../shared/theme/workspaceBackground";
import { useBackgroundPlaybackEnabled } from "../../../model/decorativeMotion";
import {
  saveLiveBackground,
  saveLiveBackgroundIntensity,
  type LiveBackground,
} from "../../../model/liveBackground";
import { randomBackgroundCombination } from "../../../model/backgroundSuggestions";
import {
  saveWorkspaceBackground,
  type WorkspaceBackground,
} from "../../../model/workspaceBackground";
import { chatBackgroundSrc } from "../../../model/appearance";
import { IS_LINUX } from "../../../../../platform/tauri/platform";
import { LiveBackgroundCanvas } from "../../LiveBackgroundCanvas";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import styles from "./BackgroundPreview.module.css";

/** Compact header action: rolls a random scene, intensity and gradient in one step. */
export function RandomCombinationButton({ background }: { background: WorkspaceBackground }) {
  useLocale();
  const roll = () => {
    const combination = randomBackgroundCombination();
    saveLiveBackground(combination.scene);
    saveLiveBackgroundIntensity(combination.intensity);
    saveWorkspaceBackground(
      { ...background, ...combination.gradient },
      {
        base: background,
        fields: Object.keys(combination.gradient) as (keyof WorkspaceBackground)[],
      },
    );
  };
  return (
    <Button size="sm" variant="secondary" startIcon={<Dices />} onClick={roll}>
      {t("Random combination")}
    </Button>
  );
}

/**
 * Live composite of the real layers, bottom to top: Live, Image, Color, Glass. Glass shows only
 * when it applies. The live canvas pauses off screen (LiveBackgroundCanvas observes visibility).
 */
export function BackgroundPreview({
  appearance,
  light,
  effect,
  intensity,
  background,
}: {
  appearance: AppearanceSettings;
  light: boolean;
  effect: LiveBackground;
  intensity: number;
  background: WorkspaceBackground;
}) {
  useLocale();
  const motionEnabled = useBackgroundPlaybackEnabled();
  const src = chatBackgroundSrc(appearance.chatBackgroundPath);
  const hasImage = Boolean(appearance.chatBackgroundPath && src);
  const hasLive = effect !== "none";
  const glassActive = (IS_LINUX || appearance.windowGlass) && !light && !hasLive;
  return (
    <div className={styles.preview}>
      <div className={styles.stage} aria-hidden>
        {hasLive ? (
          <div className={styles.layer} style={{ opacity: intensity }}>
            <LiveBackgroundCanvas
              effect={effect}
              intensity={1}
              still={!motionEnabled}
              demoSpeech
              className="absolute inset-0"
            />
          </div>
        ) : null}
        {hasImage && chatBackgroundKind(appearance.chatBackgroundPath) !== "image" ? (
          <ChatBackgroundMedia
            path={appearance.chatBackgroundPath}
            className={styles.layer}
            style={
              {
                "--chat-media-opacity":
                  appearance.preferences?.chatBackgroundLayer === false
                    ? 1
                    : appearance.chatBackgroundEmptyOpacity,
                "--chat-media-blur": `${appearance.chatBackgroundBlur}px`,
              } as React.CSSProperties
            }
          />
        ) : hasImage && src ? (
          <img
            className={styles.layer}
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            style={{
              opacity:
                appearance.preferences?.chatBackgroundLayer === false
                  ? 1
                  : appearance.chatBackgroundEmptyOpacity,
              filter: `blur(${appearance.chatBackgroundBlur}px)`,
            }}
          />
        ) : null}
        {background.enabled ? (
          <div
            className={`${styles.layer} ${styles.color}`}
            style={{
              backgroundImage: workspaceBackgroundImage(background),
              opacity: background.strength / 100,
            }}
          />
        ) : null}
        <div className={styles.window}>
          <div
            className={styles.sidebar}
            data-glass={glassActive || undefined}
            style={{ "--glass-opacity": appearance.opacity } as React.CSSProperties}
          >
            <span data-selected />
            <span />
            <span />
            <Text as="div" size="caption" tone="secondary" truncate>
              {t("Sidebar")}
            </Text>
          </div>
          <div className={styles.main}>
            <Text as="div" size="caption" tone="secondary" truncate>
              {t("Chat")}
            </Text>
            <span />
          </div>
        </div>
      </div>
    </div>
  );
}
