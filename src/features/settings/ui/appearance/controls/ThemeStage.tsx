import { useRef, useSyncExternalStore } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
import { Maximize2 } from "../../../../../shared/ui/icons";
import { InfoTooltip } from "../../../../../shared/ui/InfoPopover";
import { SectionLabel } from "../../../../../shared/ui/SectionLabel";
import { SettingsFeedback } from "../../../../../shared/ui/settings";
import { StatusText } from "../../../../../shared/ui/StatusText";
import { Text } from "../../../../../shared/ui/Text";
import { isLightScheme } from "../../../model/appearance";
import { backdropStatsForLiveScene } from "../../../model/backdropAnalysis";
import {
  libraryImageSrc,
  loadCurrentLibraryImageId,
  subscribeBackgroundLibrary,
  type BackgroundLibraryImage,
} from "../../../model/backgroundLibrary";
import { saveLiveBackground } from "../../../model/liveBackground";
import { calibrateLook } from "../../../model/lookCalibration";
import {
  nextLiveBackgroundScene,
  type ThemeBackgroundMode,
} from "../../../model/themeSuggestionFields";
import {
  suggestionAreas,
  type ThemeSuggestion,
  type ThemeSuggestionArea,
} from "../../../model/themeSuggestions";
import { isActiveJob, useAppearanceJobs } from "../../../runtime/appearanceJobs";
import {
  replaceLookInPlace,
  type LookCalibrationRecord,
} from "../../../runtime/deliverAppearanceJob";
import type { LookImage, LookPreview } from "../../../runtime/themeTurns";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { applyDrawnImageTuning, applyThemeSuggestion } from "./applyThemeSuggestion";
import { ResultActions } from "./ResultActions";
import {
  DEFAULT_THEME_BACKGROUND_MODE,
  generatorSession,
  readGeneratorValue,
  useGeneratorState,
  writeGeneratorValue,
} from "./themeGeneratorSession";
import { ThemeReviewPreview } from "./ThemeReviewPreview";
import { themeSuggestionFailureDetail } from "./themeSuggestionRequest";
import type { Generation } from "./useGeneration";

const areaLabel = (area: ThemeSuggestionArea) => {
  switch (area) {
    case "theme":
      return t("Theme");
    case "typography":
      return t("Typography");
    case "interface":
      return t("Interface");
    case "chat":
      return t("Chat");
    case "background":
      return t("Background");
    case "motion":
      return t("Motion");
  }
};

/** The chosen look, large: one action puts it and its image in use; nothing changes before that. */
export function ThemeStage({
  appearance,
  look,
  index,
  generation,
  onChange,
}: {
  appearance: AppearanceSettings;
  look: ThemeSuggestion;
  index: number;
  generation: Generation;
  onChange: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const jobs = useAppearanceJobs();
  const [, setPreview] = useGeneratorState<LookPreview | null>("lookPreview", null);
  const [applyingImage, setApplyingImage] = useGeneratorState<string | null>("applyingImage", null);
  const [imageFailure, setImageFailure] = useGeneratorState<string | null>("imageFailure", null);
  const [images, setImages] = useGeneratorState<Record<number, LookImage>>("chipImages", {});
  const [calibrations] = useGeneratorState<Record<number, LookCalibrationRecord>>(
    "lookCalibrations",
    {},
  );
  const [selectedIndex, setSelectedIndex] = useGeneratorState<number | null>("selectedIndex", null);
  const [, setLookName] = useGeneratorState("selectedLookName", "");
  const [backgroundMode] = useGeneratorState<ThemeBackgroundMode>(
    "backgroundMode",
    DEFAULT_THEME_BACKGROUND_MODE,
  );
  const currentImageId = useSyncExternalStore(
    subscribeBackgroundLibrary,
    loadCurrentLibraryImageId,
  );
  const session = generatorSession;
  const image = images[index]?.image;
  const calibration = calibrations[index];
  const drawing = jobs.some((job) => job.look?.index === index && isActiveJob(job));
  const polishing = jobs.some((job) => job.refineOf?.index === index && isActiveJob(job));
  const applying = applyingImage !== null || !!appearance.chatBackgroundBusy;
  // A picture drawn after the look was put in use still waits for the owner.
  const used = selectedIndex === index && (!image || drawing || currentImageId === image.id);
  const areas = suggestionAreas(look).map(areaLabel);

  const failImage = (error: unknown) =>
    setImageFailure(themeSuggestionFailureDetail(error) || t("Could not use the generated image."));

  /** Puts a drawn library image in place and tunes it so text stays readable. */
  const applyImage = async (drawn: BackgroundLibraryImage) => {
    const intent = session.imageIntent();
    const stored = await appearance.onChooseChatBackground(drawn.path, {
      libraryId: drawn.id,
      isCurrent: () => intent === session.imageIntent(),
    });
    if (intent !== session.imageIntent()) return;
    if (!stored) throw new Error(t("Could not use the generated image."));
    applyDrawnImageTuning(session.appearance() as AppearanceSettings, look);
  };

  /** Images and live scenes exclude each other; a look without an image clears the active one. */
  const use = () => {
    session.invalidateImageIntent();
    const hasImage = drawing || !!image || !!look.imagePrompt;
    const expectsImage = hasImage || backgroundMode === "image";
    applyThemeSuggestion(appearance, look, {
      deferImageTuning: expectsImage && (drawing || !image),
      hasBackgroundImage: hasImage,
      clearChatBackground: false,
    });
    setLookName(look.name);
    // While its picture is still drawing, the job store puts it in place on arrival.
    session.select(index);
    setSelectedIndex(index);
    setImageFailure(null);
    if (image && !drawing) {
      setApplyingImage(image.id);
      applyImage(image)
        .finally(() => setApplyingImage(null))
        .catch(failImage);
    } else if (!expectsImage && appearance.chatBackgroundPath)
      appearance.onClearChatBackground().catch(failImage);
  };

  /** Gives the look a picture (again) and drops a live scene that would compete with it. */
  const drawImage = () => {
    const { liveIntensity: _liveIntensity, ...background } = look.background ?? {};
    const savedPrompt = readGeneratorValue<Record<number, string>>("savedImagePrompts", {})[index];
    const next: ThemeSuggestion = {
      ...look,
      ...(look.imagePrompt || !savedPrompt ? {} : { imagePrompt: savedPrompt }),
      background: { ...background, liveScene: "none" },
    };
    replaceLookInPlace(index, next);
    setImageFailure(null);
    generation.drawLook(next, index);
  };

  /** Gives the look the next live scene, without its picture, and keeps the chat readable. */
  const nextScene = () => {
    const scene = nextLiveBackgroundScene(look.background?.liveScene);
    const { imagePrompt, image: _image, ...rest } = look;
    if (imagePrompt)
      writeGeneratorValue<Record<number, string>>(
        "savedImagePrompts",
        (current) => ({ ...current, [index]: imagePrompt }),
        {},
      );
    const next = calibrateLook(
      {
        ...rest,
        background: {
          ...look.background,
          liveScene: scene,
          liveIntensity: look.background?.liveIntensity ?? 35,
        },
      },
      backdropStatsForLiveScene(scene),
      {
        effectiveScheme: isLightScheme() ? "light" : "dark",
        existingContrast: appearance.preferences?.contrast,
        existingAccentReadability: appearance.preferences?.accentReadability,
        allowHueShift: false,
      },
    );
    replaceLookInPlace(index, next.look);
    writeGeneratorValue<Record<number, LookCalibrationRecord>>(
      "lookCalibrations",
      (current) => ({
        ...current,
        [index]: { adjustments: next.adjustments, stats: next.stats },
      }),
      {},
    );
    setImages(({ [index]: _dropped, ...others }) => others);
    setImageFailure(null);
    if (selectedIndex !== index) return;
    session.invalidateImageIntent();
    applyThemeSuggestion(appearance, next.look, {
      deferImageTuning: false,
      hasBackgroundImage: false,
      clearChatBackground: false,
    });
    saveLiveBackground(scene);
    if (appearance.chatBackgroundPath) appearance.onClearChatBackground().catch(failImage);
  };

  return (
    <div className="studio-stage-content" data-theme-review>
      <SectionLabel
        actions={
          polishing || drawing ? null : calibration?.autoRefined ? (
            <StatusText tone="done">{t("Verified for this background")}</StatusText>
          ) : calibration?.adjustments.length ? (
            <InfoTooltip label={t("Tuned for this background")}>
              {calibration.adjustments.join(" · ")}
            </InfoTooltip>
          ) : undefined
        }
      >
        {look.name}
      </SectionLabel>
      <ThemeReviewPreview
        appearance={appearance}
        look={look}
        canvas={canvas}
        imageSrc={image && libraryImageSrc(image)}
      />
      {areas.length > 1 ? (
        <Text size="caption" tone="muted">
          {t("Changes: {p1}", { p1: areas.join(", ") })}
        </Text>
      ) : null}
      <ResultActions
        generation={generation}
        used={used && !applying}
        useBlocked={applying ? t("Wait for the current operation to finish") : undefined}
        using={applying}
        onUse={use}
        onChange={onChange}
      />
      <div className="design-studio-actions">
        <Button
          size="sm"
          variant="ghost"
          disabled={drawing}
          disabledReason={t("Wait for the current operation to finish")}
          onClick={drawImage}
        >
          {image ? t("Change image") : t("Generate image")}
        </Button>
        <Button size="sm" variant="ghost" onClick={nextScene}>
          {t("Change live background")}
        </Button>
        {image ? (
          <Button
            iconOnly
            size="sm"
            variant="ghost"
            label={t("Preview {p0}", { p0: look.name })}
            onClick={() => setPreview({ image, name: look.name })}
          >
            <Maximize2 />
          </Button>
        ) : null}
      </div>
      {imageFailure !== null ? (
        <SettingsFeedback
          state="error"
          onDismiss={() => setImageFailure(null)}
          extra={
            <ErrorDetails title={t("Could not use the generated image.")} detail={imageFailure} />
          }
        >
          {t("Could not use the generated image.")}
        </SettingsFeedback>
      ) : null}
    </div>
  );
}
