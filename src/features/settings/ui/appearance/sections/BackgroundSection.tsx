import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { ChatBackgroundMedia } from "../../ChatBackgroundMedia";
import { DesignStudioButton } from "../controls/DesignStudioButton";
import { BackgroundName } from "../../BackgroundName";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
import { useEffect, useState, useSyncExternalStore } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { ImagePlus, Play } from "../../../../../shared/ui/icons";
import { Button } from "../../../../../shared/ui/Button";
import { Skeleton, SkeletonBar } from "../../../../../shared/ui/Skeleton";
import { IS_LINUX } from "../../../../../platform/tauri/platform";
import { useColorScheme } from "../../../../../shared/hooks/useColorScheme";
import { workspaceBackgroundImage } from "../../../../../shared/theme/workspaceBackground";
import { GradientBlurBackground } from "../../GradientBlurBackground";
import { GradientBackgroundCard } from "../../GradientBackgroundCard";
import {
  loadWorkspaceBackground,
  saveWorkspaceBackground,
  subscribeWorkspaceBackground,
} from "../../../model/workspaceBackground";
import {
  applyChatBackgroundBlur,
  applyChatBackgroundEmptyOpacity,
  applyChatBackgroundSessionOpacity,
  CHAT_BACKGROUND_EMPTY_OPACITY_DEFAULT,
  CHAT_BACKGROUND_SESSION_OPACITY_DEFAULT,
  CHAT_BACKGROUND_SCOPE_DEFAULT,
  CHAT_BACKGROUND_BLUR_DEFAULT,
  NEW_THREAD_BACKGROUND_EFFECT_DEFAULT,
  CHAT_BACKGROUND_BLUR_MAX,
  CHAT_BACKGROUND_BLUR_MIN,
  CHAT_BACKGROUND_OPACITY_MAX,
  CHAT_BACKGROUND_OPACITY_MIN,
  chatBackgroundSrc,
  NEW_THREAD_BACKGROUND_EFFECTS,
  NEW_THREAD_BACKGROUND_EFFECT_LABELS,
  NEW_THREAD_BACKGROUND_EFFECT_DESCRIPTIONS,
  type NewThreadBackgroundEffect,
} from "../../../model/appearance";
import {
  LIVE_BACKGROUND_COLOR_DEFAULT,
  LIVE_BACKGROUND_DEFAULT,
  LIVE_BACKGROUND_INTENSITY_DEFAULT,
  LIVE_BACKGROUND_INTENSITY_MAX,
  LIVE_BACKGROUND_INTENSITY_MIN,
  liveBackgroundLabel,
  saveLiveBackground,
  saveLiveBackgroundColor,
  saveLiveBackgroundIntensity,
  useLiveBackgroundColor,
  useLiveBackground,
  useLiveBackgroundIntensity,
  type LiveBackground,
} from "../../../model/liveBackground";
import {
  Group,
  Row,
  Segmented,
  Select,
  SettingsFeedback,
  Slider,
  Toggle,
} from "../../../../../shared/ui/settings";
import { AppearanceSaveFeedback, type AppearanceSettings } from "../../useAppearanceSettings";
import { AppearanceSection } from "./AppearanceSection";
import { LayerStack } from "../controls/LayerStack";
import { GlassControl } from "../controls/GlassControl";
import { DraftSlider } from "../controls/DraftSlider";
import { SceneStrip } from "../controls/SceneStrip";
import { BackgroundPreview, RandomCombinationButton } from "../controls/BackgroundPreview";
import { BackgroundLibrary } from "../controls/BackgroundLibrary";
import { ImageDropZone } from "../controls/ImageDropZone";
import { generatorSession } from "../controls/themeGeneratorSession";
import layerStyles from "../controls/LayerStack.module.css";
import imageStyles from "../controls/BackgroundImage.module.css";

export function BackgroundSection({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  const light = useColorScheme() === "light";
  const background = useSyncExternalStore(subscribeWorkspaceBackground, loadWorkspaceBackground);
  const effect = useLiveBackground();
  const intensity = useLiveBackgroundIntensity();
  const liveColor = useLiveBackgroundColor();
  const [lastScene, setLastScene] = useState<LiveBackground>("threads");
  if (effect !== "none" && lastScene !== effect) setLastScene(effect);
  // Live art covers the window, so glass cannot show behind it.
  const covered = effect !== "none";
  const glassOn = IS_LINUX || appearance.windowGlass;
  const glassApplies = glassOn && !light && !covered;
  const imageSrc =
    chatBackgroundKind(appearance.chatBackgroundPath) === "image"
      ? chatBackgroundSrc(appearance.chatBackgroundPath)
      : null;
  const livePercent = Math.round(intensity * 100);
  return (
    <AppearanceSection id="backgrounds" title={t("Backgrounds")}>
      <BackgroundPreview
        appearance={appearance}
        light={light}
        effect={effect}
        intensity={intensity}
        background={background}
      />
      <LayerStack
        label={t("Layers")}
        description={t("Layers from front to back")}
        action={<RandomCombinationButton background={background} />}
        layers={[
          {
            id: "glass",
            name: t("Glass"),
            enabled: glassOn,
            dimmed: !glassApplies,
            onToggle:
              IS_LINUX || light
                ? undefined
                : () => appearance.onWindowGlass(!appearance.windowGlass),
            strength: light
              ? undefined
              : covered
                ? t("Hidden (Live on)")
                : glassOn
                  ? `${Math.round(appearance.opacity * 100)}%`
                  : undefined,
            thumbnail: (
              <span
                className={layerStyles.glassSwatch}
                style={{ "--glass-opacity": appearance.opacity } as React.CSSProperties}
              />
            ),
            settingIds: [
              "window-glass",
              "sidebar-opacity",
              "main-pane-glass",
              "main-pane-opacity",
              "blur",
            ],
            anchorIds: [
              ...(IS_LINUX ? [] : ["window-glass"]),
              ...(appearance.bodyGlass ? [] : ["main-pane-opacity"]),
            ],
            content: <GlassControl appearance={appearance} light={light} covered={covered} />,
          },
          {
            id: "color",
            name: t("Color"),
            enabled: background.enabled,
            onToggle: () =>
              saveWorkspaceBackground(
                { ...background, enabled: !background.enabled },
                { base: background, fields: ["enabled"] },
              ),
            strength: background.enabled ? `${background.strength}%` : undefined,
            thumbnail: (
              <span
                className="workspace-background-preview"
                style={
                  {
                    "--workspace-background-image": workspaceBackgroundImage(background),
                    "--workspace-background-strength": background.strength / 100,
                  } as React.CSSProperties
                }
              />
            ),
            settingIds: [
              "workspace-background",
              "workspace-gradient-style",
              "workspace-gradient-colors",
              "workspace-gradient-angle",
              "workspace-gradient-strength",
            ],
            anchorIds: [
              "workspace-gradient-style",
              "workspace-gradient-colors",
              "workspace-gradient-angle",
              "workspace-gradient-strength",
            ],
            content: <GradientBackgroundCard />,
          },
          {
            id: "image",
            name: t("Chat background"),
            enabled: Boolean(appearance.chatBackgroundPath),
            noSwitch: true,
            strength: appearance.chatBackgroundPath
              ? `${appearance.chatBackgroundBlur}px`
              : undefined,
            thumbnail: imageSrc ? (
              <img src={imageSrc} alt="" loading="lazy" decoding="async" />
            ) : (
              <ImagePlus aria-hidden />
            ),
            settingIds: ["chat-background", "new-thread-background-effect"],
            content: <ChatBackgroundCard appearance={appearance} />,
          },
          {
            id: "live",
            name: t("Live"),
            enabled: effect !== "none",
            onToggle: () => saveLiveBackground(effect === "none" ? lastScene : "none"),
            strength:
              effect === "none" ? undefined : `${liveBackgroundLabel(effect)}, ${livePercent}%`,
            thumbnail: <Play aria-hidden />,
            settingIds: ["live-background"],
            content: (
              <Group
                id="live-background"
                title={null}
                action={<DesignStudioButton kind="scene" label={t("Create scene")} />}
                modified={
                  effect !== LIVE_BACKGROUND_DEFAULT ||
                  intensity !== LIVE_BACKGROUND_INTENSITY_DEFAULT ||
                  liveColor !== LIVE_BACKGROUND_COLOR_DEFAULT
                }
                resetLabel={t("Reset live background")}
                onReset={() => {
                  saveLiveBackground(LIVE_BACKGROUND_DEFAULT);
                  saveLiveBackgroundIntensity(LIVE_BACKGROUND_INTENSITY_DEFAULT);
                  saveLiveBackgroundColor(LIVE_BACKGROUND_COLOR_DEFAULT);
                }}
              >
                <SceneStrip
                  value={effect}
                  onChange={saveLiveBackground}
                  label={t("Live background scene")}
                />
                <Row
                  label={t("Color")}
                  dependsOn={effect !== "none"}
                  disabledReason={t("Choose a scene first.")}
                >
                  <Segmented
                    label={t("Live background color")}
                    value={liveColor}
                    options={[
                      { value: "neutral", label: t("Neutral") },
                      { value: "theme", label: t("Theme") },
                      { value: "accent", label: t("Accent") },
                    ]}
                    onChange={saveLiveBackgroundColor}
                    disabled={effect === "none"}
                  />
                </Row>
                <Row
                  label={t("Visibility")}
                  info={t("How strongly the scene shows through.")}
                  dependsOn={effect !== "none"}
                  disabledReason={t("Choose a scene first.")}
                >
                  <Slider
                    label={t("Live background visibility")}
                    value={livePercent}
                    display={`${livePercent}%`}
                    min={Math.round(LIVE_BACKGROUND_INTENSITY_MIN * 100)}
                    max={Math.round(LIVE_BACKGROUND_INTENSITY_MAX * 100)}
                    onChange={(value) => saveLiveBackgroundIntensity(value / 100)}
                    disabled={effect === "none"}
                  />
                </Row>
              </Group>
            ),
          },
        ]}
      />
      <AppearanceSaveFeedback settingIds={["chat-background", "live-background"]} />
    </AppearanceSection>
  );
}

export function ChatBackgroundCard({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  const src = chatBackgroundSrc(appearance.chatBackgroundPath);
  const media = chatBackgroundKind(appearance.chatBackgroundPath) !== "image";
  const hasImage = Boolean(appearance.chatBackgroundPath && src);
  const emptyVisibility = Math.round(appearance.chatBackgroundEmptyOpacity * 100);
  const sessionVisibility = Math.round(appearance.chatBackgroundSessionOpacity * 100);
  const busy = appearance.chatBackgroundBusy;
  const [decoded, setDecoded] = useState<{ src: string; state: "ready" | "error" } | null>(null);
  const [failedMedia, setFailedMedia] = useState<string | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Preloads browser Image element to track decode/error status for preview surface.
  useEffect(() => {
    if (!src || media) return;
    let active = true;
    const image = new Image();
    image.onload = () => {
      if (active) setDecoded({ src, state: "ready" });
    };
    image.onerror = () => {
      if (active) setDecoded({ src, state: "error" });
    };
    image.src = src;
    return () => {
      active = false;
      image.onload = null;
      image.onerror = null;
    };
  }, [src, media]);
  const imageState = media ? "ready" : decoded?.src === src ? decoded.state : "loading";
  const modified =
    appearance.preferences.chatBackgroundLayer === false ||
    Math.round(appearance.chatBackgroundEmptyOpacity * 100) !==
      Math.round(CHAT_BACKGROUND_EMPTY_OPACITY_DEFAULT * 100) ||
    Math.round(appearance.chatBackgroundSessionOpacity * 100) !==
      Math.round(CHAT_BACKGROUND_SESSION_OPACITY_DEFAULT * 100) ||
    appearance.chatBackgroundScope !== CHAT_BACKGROUND_SCOPE_DEFAULT ||
    appearance.chatBackgroundBlur !== CHAT_BACKGROUND_BLUR_DEFAULT ||
    appearance.newThreadBackgroundEffect !== NEW_THREAD_BACKGROUND_EFFECT_DEFAULT;
  const choose = (droppedPath?: string) => {
    if (busy) return;
    generatorSession.invalidateImageIntent();
    void appearance.onChooseChatBackground(droppedPath).catch(console.error);
  };
  const remove = () => {
    if (busy) return;
    generatorSession.invalidateImageIntent();
    void appearance.onClearChatBackground().catch(console.error);
  };

  return (
    <Group
      id="chat-background"
      title={null}
      action={<DesignStudioButton kind="image" label={t("Create background")} />}
      description={t(
        "Images, videos and HTML scenes stay on this device. Ask in chat to create or revise a scene, then apply it.",
      )}
      descriptionVisible
      modified={modified}
      resetLabel={t("Reset background settings")}
      onReset={() => {
        generatorSession.invalidateImageIntent();
        appearance.onChatBackgroundEmptyOpacity(
          Math.round(CHAT_BACKGROUND_EMPTY_OPACITY_DEFAULT * 100),
        );
        appearance.onChatBackgroundSessionOpacity(
          Math.round(CHAT_BACKGROUND_SESSION_OPACITY_DEFAULT * 100),
        );
        appearance.onPreferences({ ...appearance.preferences, chatBackgroundLayer: true });
        appearance.onChatBackgroundScope(CHAT_BACKGROUND_SCOPE_DEFAULT);
        appearance.onChatBackgroundBlur(CHAT_BACKGROUND_BLUR_DEFAULT);
        appearance.onNewThreadBackgroundEffect(NEW_THREAD_BACKGROUND_EFFECT_DEFAULT);
      }}
    >
      {hasImage ? (
        <>
          <Row label={t("Show on")} info={t("Empty sessions only, or every conversation.")}>
            <Segmented
              label={t("Show background on")}
              value={appearance.chatBackgroundScope}
              options={[
                {
                  value: "empty",
                  get label() {
                    return t("Empty only");
                  },
                },
                {
                  value: "all",
                  get label() {
                    return t("All sessions");
                  },
                },
              ]}
              onChange={appearance.onChatBackgroundScope}
            />
          </Row>
          {!media ? (
            <Row
              stacked
              label={t("Background effect")}
              info={NEW_THREAD_BACKGROUND_EFFECT_DESCRIPTIONS[appearance.newThreadBackgroundEffect]}
            >
              <Select
                hideLabel
                label={t("Background effect")}
                value={appearance.newThreadBackgroundEffect}
                options={NEW_THREAD_BACKGROUND_EFFECTS.map((effect) => ({
                  value: effect,
                  label: NEW_THREAD_BACKGROUND_EFFECT_LABELS[effect],
                }))}
                onChange={(value) =>
                  appearance.onNewThreadBackgroundEffect(value as NewThreadBackgroundEffect)
                }
                id="new-thread-background-effect"
              />
            </Row>
          ) : null}
          <Row
            label={t("Empty chat visibility")}
            info={t("Background strength before a chat has messages.")}
          >
            <DraftSlider
              label={t("Empty chat background visibility")}
              value={emptyVisibility}
              format={(next) => `${next}%`}
              min={Math.round(CHAT_BACKGROUND_OPACITY_MIN * 100)}
              max={Math.round(CHAT_BACKGROUND_OPACITY_MAX * 100)}
              apply={(next) => applyChatBackgroundEmptyOpacity(next / 100)}
              commit={appearance.onChatBackgroundEmptyOpacity}
            />
          </Row>
          <Row
            label={t("Session visibility")}
            info={t("Background strength once the conversation has messages.")}
          >
            <DraftSlider
              label={t("Session background visibility")}
              value={sessionVisibility}
              format={(next) => `${next}%`}
              min={Math.round(CHAT_BACKGROUND_OPACITY_MIN * 100)}
              max={Math.round(CHAT_BACKGROUND_OPACITY_MAX * 100)}
              apply={(next) => applyChatBackgroundSessionOpacity(next / 100)}
              commit={appearance.onChatBackgroundSessionOpacity}
            />
          </Row>
        </>
      ) : null}
      <div className={imageStyles.layout}>
        <ImageDropZone hasImage={hasImage} busy={busy} onChoose={choose}>
          {hasImage ? (
            <div
              className={`relative isolate h-full w-full overflow-hidden ${imageState === "ready" ? "chat-pane-background" : ""}`}
              data-project-chat-background="false"
              data-session-empty="true"
            >
              {media ? (
                <ChatBackgroundMedia
                  path={appearance.chatBackgroundPath}
                  onFail={() => setFailedMedia(appearance.chatBackgroundPath)}
                />
              ) : null}
              {imageState === "loading" ? (
                <Skeleton
                  label={t("Loading…")}
                  className="absolute inset-0"
                  placeholder={<SkeletonBar height="100%" className="absolute inset-0" />}
                />
              ) : imageState === "ready" &&
                appearance.newThreadBackgroundEffect === "gradient-blur" ? (
                <GradientBlurBackground className="gradient-blur-preview absolute inset-0" />
              ) : null}
            </div>
          ) : undefined}
        </ImageDropZone>
        <div className={imageStyles.side}>
          {hasImage ? (
            <>
              <BackgroundName path={appearance.chatBackgroundPath} />
              <div className={imageStyles.actions}>
                <Button
                  onClick={() => choose()}
                  disabled={busy}
                  loading={appearance.chatBackgroundOperation === "choose"}
                  loadingLabel={t("Opening…")}
                  stableWidth
                >
                  {t("Replace")}
                </Button>
                <Button
                  onClick={remove}
                  disabled={busy}
                  tone="danger"
                  loading={appearance.chatBackgroundOperation === "remove"}
                  loadingLabel={t("Removing…")}
                  stableWidth
                >
                  {t("Remove")}
                </Button>
              </div>
            </>
          ) : null}
          <Row label={t("Blur")} info={t("Applies to global and project images.")}>
            <DraftSlider
              label={t("Chat background blur")}
              value={appearance.chatBackgroundBlur}
              format={(next) => `${next}px`}
              min={CHAT_BACKGROUND_BLUR_MIN}
              max={CHAT_BACKGROUND_BLUR_MAX}
              apply={applyChatBackgroundBlur}
              commit={appearance.onChatBackgroundBlur}
            />
          </Row>
        </div>
      </div>
      <Row
        label={t("Chat background layer")}
        info={t(
          "Adds a layer over the image for readability. Text may be harder to read without it.",
        )}
        modified={appearance.preferences.chatBackgroundLayer === false}
        onReset={() =>
          appearance.onPreferences({ ...appearance.preferences, chatBackgroundLayer: true })
        }
      >
        <Toggle
          label={t("Chat background layer")}
          on={appearance.preferences.chatBackgroundLayer !== false}
          onChange={(on) =>
            appearance.onPreferences({ ...appearance.preferences, chatBackgroundLayer: on })
          }
        />
      </Row>
      {hasImage && imageState === "error" ? (
        <SettingsFeedback state="error">
          {t("Image could not be loaded. Choose another image or remove it.")}
        </SettingsFeedback>
      ) : null}
      {hasImage && media && failedMedia === appearance.chatBackgroundPath ? (
        <SettingsFeedback state="error">
          {t("This background could not be played. Choose another one or remove it.")}
        </SettingsFeedback>
      ) : null}
      {appearance.chatBackgroundError ? (
        <SettingsFeedback
          state="error"
          extra={<ErrorDetails detail={appearance.chatBackgroundError.detail} />}
        >
          {appearance.chatBackgroundError.operation === "remove"
            ? t("Could not remove the chat background.")
            : t("Could not set the chat background.")}
        </SettingsFeedback>
      ) : null}
      <BackgroundLibrary appearance={appearance} />
    </Group>
  );
}
