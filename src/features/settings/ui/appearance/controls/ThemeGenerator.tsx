import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { useEffect, useSyncExternalStore } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { Badge } from "../../../../../shared/ui/Badge";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { Button } from "../../../../../shared/ui/Button";
import { ImageLightbox } from "../../../../../shared/ui/ImageLightbox";
import { SectionLabel } from "../../../../../shared/ui/SectionLabel";
import { Skeleton, SkeletonBar } from "../../../../../shared/ui/Skeleton";
import { StatusText } from "../../../../../shared/ui/StatusText";
import { Check, Dices, Maximize2, RefreshCw } from "../../../../../shared/ui/icons";
import { MediaToolbarButton } from "../../../../../shared/ui/MediaToolbar";
import { isLightScheme } from "../../../model/appearance";
import { backdropStatsForLiveScene, imageContextForLook } from "../../../model/backdropAnalysis";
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
  randomThemeSuggestions,
  suggestionAreas,
  suggestionSwatches,
  type ThemeSuggestion,
  type ThemeSuggestionArea,
} from "../../../model/themeSuggestions";
import { SettingsFeedback } from "../../../../../shared/ui/settings";
import {
  isActiveJob,
  readAppearanceJobs,
  startAppearanceJob,
  useAppearanceJobs,
} from "../../../runtime/appearanceJobs";
import {
  replaceSuggestions,
  type LookCalibrationRecord,
} from "../../../runtime/deliverAppearanceJob";
import { useThemeGeneratorModel } from "./useThemeGeneratorModel";
import { applyDrawnImageTuning, applyThemeSuggestion } from "./applyThemeSuggestion";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import {
  themeSuggestionFailureDetail,
  type BackgroundImageProvider,
} from "./themeSuggestionRequest";
import {
  DEFAULT_THEME_BACKGROUND_MODE,
  generatorSession,
  readGeneratorValue,
  useGeneratorState,
  writeGeneratorValue,
} from "./themeGeneratorSession";
import { AppearanceCard } from "./AppearanceCard";
import { LookArt } from "./LookArt";
import { generationRunningLabel } from "./ThemeGenerationActivity";
import { ThemeReview } from "./ThemeReview";
import "./ThemeControls.css";

/** The image state of one suggestion chip: drawing, ready (with the stored file) or failed. */
export type ChipImage =
  | { status: "loading" }
  | { status: "done"; image: BackgroundLibraryImage }
  | { status: "error"; detail: string };

/** The drawn image shown large, with the card it was drawn for. */
export type LookPreview = {
  image: BackgroundLibraryImage;
  name: string;
  look?: { batch: number; index: number };
};

/**
 * The image state behind choosing a chip: a drawing in flight ("wait"), a finished one to review
 * ("review"), or none yet ("draw", which the card's Generate image action starts).
 */
export function chipImageAction(image: ChipImage | undefined): "wait" | "review" | "draw" {
  if (image?.status === "loading") return "wait";
  if (image?.status === "done") return "review";
  return "draw";
}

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

/**
 * Choosing a suggestion applies its appearance; generated images stay available for review.
 */
export function ThemeGenerator({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  const [preview, setPreview] = useGeneratorState<LookPreview | null>("lookPreview", null);
  const [applyingImage, setApplyingImage] = useGeneratorState<string | null>("applyingImage", null);
  const currentImageId = useSyncExternalStore(
    subscribeBackgroundLibrary,
    loadCurrentLibraryImageId,
  );
  // Everything below survives closing Settings (see themeGeneratorSession.ts).
  const [choice] = useThemeGeneratorModel();
  const [suggestions, setSuggestions] = useGeneratorState<ThemeSuggestion[]>("suggestions", []);
  const jobs = useAppearanceJobs();
  const [backgroundMode] = useGeneratorState<ThemeBackgroundMode>(
    "backgroundMode",
    DEFAULT_THEME_BACKGROUND_MODE,
  );
  const [withImage] = useGeneratorState("withImage", false);
  const [, setLookName] = useGeneratorState("selectedLookName", "");
  const [imageProvider] = useGeneratorState<BackgroundImageProvider>("imageProvider", "codex");
  const [imageFailure, setImageFailure] = useGeneratorState<string | null>("imageFailure", null);
  /** Image state per suggestion index; cleared when the suggestions change. */
  const [chipImages] = useGeneratorState<Record<number, ChipImage>>("chipImages", {});
  const [lookCalibrations] = useGeneratorState<Record<number, LookCalibrationRecord>>(
    "lookCalibrations",
    {},
  );
  const [selectedIndex, setSelectedIndex] = useGeneratorState<number | null>("selectedIndex", null);
  const [reviewIndex, setReviewIndex] = useGeneratorState<number | null>("reviewIndex", null);
  const [reviewPrompts] = useGeneratorState<Record<number, string>>("reviewPrompts", {});
  const [suggestionPrompt] = useGeneratorState("suggestionPrompt", "");
  const briefFor = (index: number) => reviewPrompts[index] ?? suggestionPrompt;
  /** Counters live in the session (not refs) so work that finishes after closing still checks them. */
  const session = generatorSession;
  // Background work applies through the newest mounted Appearance, or the last one if closed.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- binds the session store's appearance handle while mounted
  useEffect(() => session.bindAppearance(appearance), [session, appearance]);

  /** Puts a drawn library image in place and tunes it so text stays readable. */
  const applyImage = async (image: BackgroundLibraryImage, suggestion: ThemeSuggestion) => {
    session.invalidateImageIntent();
    const intent = session.imageIntent();
    const live = session.appearance() as AppearanceSettings;
    const stored = await live.onChooseChatBackground(image.path, {
      libraryId: image.id,
      isCurrent: () => intent === session.imageIntent(),
    });
    if (intent !== session.imageIntent()) return false;
    if (!stored) throw new Error(t("Could not use the generated image."));
    applyDrawnImageTuning(live, suggestion);
    return true;
  };

  const applyCandidate = (image: BackgroundLibraryImage, suggestion: ThemeSuggestion) => {
    if (readGeneratorValue("applyingImage", null) !== null || appearance.chatBackgroundBusy) return;
    setImageFailure(null);
    setApplyingImage(image.id);
    applyImage(image, suggestion)
      .then((applied) => {
        if (applied) setPreview((current) => (current?.image.id === image.id ? null : current));
      })
      .finally(() => setApplyingImage(null))
      .catch((error: unknown) =>
        setImageFailure(
          themeSuggestionFailureDetail(error) || t("Could not use the generated image."),
        ),
      );
  };

  const isDrawing = (index: number, batch: number, requests = readAppearanceJobs()) =>
    requests.some(
      (job) => job.look?.batch === batch && job.look.index === index && isActiveJob(job),
    );

  /** The last image stays on its card until the job store has saved a replacement. */
  const startImage = (suggestion: ThemeSuggestion, index: number, invalidateSelection = false) => {
    const batch = session.batch();
    setImageFailure(null);
    if (isDrawing(index, batch)) return;
    if (invalidateSelection) session.invalidateImageIntent();
    const effectiveScheme = isLightScheme() ? "light" : "dark";
    startAppearanceJob(
      {
        kind: "image",
        name: suggestion.name,
        prompt:
          suggestion.imagePrompt ?? `${briefFor(index) || suggestion.name}, ${suggestion.accent}`,
        harness: choice.harness,
        model: choice.model,
        modelSettings: choice.modelSettings,
        providerAccountId: choice.providerAccountId,
        imageProvider,
        imageContext: imageContextForLook(suggestion, effectiveScheme),
      },
      { look: { batch, index }, backgroundMode },
    );
  };

  /** Swaps the reviewed look to a background image (disabling any conflicting live scene). */
  const changeLookImage = (suggestion: ThemeSuggestion, index: number) => {
    const { liveIntensity: _liveIntensity, ...restBackground } = suggestion.background ?? {};
    const savedPrompt = readGeneratorValue<Record<number, string>>("savedImagePrompts", {})[index];
    const updated: ThemeSuggestion = {
      ...suggestion,
      ...(suggestion.imagePrompt || !savedPrompt ? {} : { imagePrompt: savedPrompt }),
      background: { ...restBackground, liveScene: "none" },
    };
    setSuggestions((current) =>
      current.map((entry, entryIndex) => (entryIndex === index ? updated : entry)),
    );
    startImage(updated, index, true);
  };

  /** Cycles the reviewed look to the next live background scene, clears image conflict and recalibrates chat. */
  const changeLookLiveBackground = (suggestion: ThemeSuggestion, index: number) => {
    const nextScene = nextLiveBackgroundScene(suggestion.background?.liveScene);
    if (suggestion.imagePrompt) {
      writeGeneratorValue<Record<number, string>>(
        "savedImagePrompts",
        (current) => ({ ...current, [index]: suggestion.imagePrompt! }),
        {},
      );
    }
    const { imagePrompt: _imagePrompt, image: _image, ...rest } = suggestion;
    const rawUpdated: ThemeSuggestion = {
      ...rest,
      background: {
        ...suggestion.background,
        liveScene: nextScene,
        liveIntensity: suggestion.background?.liveIntensity ?? 35,
      },
    };
    const calibrated = calibrateLook(rawUpdated, backdropStatsForLiveScene(nextScene), {
      effectiveScheme: isLightScheme() ? "light" : "dark",
      existingContrast: appearance.preferences?.contrast,
      existingAccentReadability: appearance.preferences?.accentReadability,
      allowHueShift: false,
    });
    const updated = calibrated.look;
    setSuggestions((current) =>
      current.map((entry, entryIndex) => (entryIndex === index ? updated : entry)),
    );
    writeGeneratorValue<Record<number, LookCalibrationRecord>>(
      "lookCalibrations",
      (current) => ({
        ...current,
        [index]: { adjustments: calibrated.adjustments, stats: calibrated.stats },
      }),
      {},
    );
    writeGeneratorValue<Record<number, ChipImage>>(
      "chipImages",
      (current) => {
        if (!(index in current)) return current;
        const next = { ...current };
        delete next[index];
        return next;
      },
      {},
    );
    setImageFailure(null);
    if (selectedIndex === index) {
      session.invalidateImageIntent();
      applyThemeSuggestion(appearance, updated, {
        deferImageTuning: false,
        hasBackgroundImage: false,
        clearChatBackground: false,
      });
      saveLiveBackground(nextScene);
      if (appearance.chatBackgroundPath) {
        appearance
          .onClearChatBackground()
          .catch((error: unknown) => setImageFailure(themeSuggestionFailureDetail(error)));
      }
    }
  };

  /** Inspects a look and auto-starts image generation when the look specifies an imagePrompt. */
  const inspectLook = (index: number) => {
    setReviewIndex(index);
    const look = suggestions[index];
    if (!look?.imagePrompt) return;
    if (backgroundMode !== "auto" && backgroundMode !== "image") return;
    if (chipImages[index] || isDrawing(index, session.batch())) return;
    startImage(look, index);
  };

  /**
   * One Apply per look: sets theme, and applies the look's drawn image and image tuning together
   * when ready (or queues it if the image is currently drawing). Background images and live scenes
   * stay mutually exclusive; a look without an image clears any active chat background image.
   */
  const choose = (suggestion: ThemeSuggestion, index: number) => {
    session.invalidateImageIntent();
    const image: ChipImage | undefined = isDrawing(index, session.batch())
      ? { status: "loading" }
      : readGeneratorValue<Record<number, ChipImage>>("chipImages", {})[index];
    const action = chipImageAction(image);
    const hasImage = action === "review" || action === "wait" || Boolean(suggestion.imagePrompt);
    const expectsImage =
      hasImage || backgroundMode === "image" || (backgroundMode === "auto" && withImage);
    applyThemeSuggestion(appearance, suggestion, {
      deferImageTuning: expectsImage && action !== "review",
      hasBackgroundImage: hasImage,
      clearChatBackground: false,
    });
    setLookName(suggestion.name);
    session.select(index);
    setSelectedIndex(index);
    setImageFailure(null);
    if (image?.status === "done") {
      applyCandidate(image.image, suggestion);
    } else if (!expectsImage && appearance.chatBackgroundPath) {
      appearance
        .onClearChatBackground()
        .catch((error: unknown) => setImageFailure(themeSuggestionFailureDetail(error)));
    }
  };

  const random = () => {
    // The scheme the owner sees now leads the roll; the other scheme's three follow.
    const next = randomThemeSuggestions(Math.random, isLightScheme() ? "light" : "dark");
    replaceSuggestions(next, "");
  };

  const batch = session.batch();
  // An image drawn for an older list is only shown; its card is gone.
  const previewIndex = preview?.look?.batch === batch ? preview.look.index : undefined;
  const previewLook = previewIndex === undefined ? undefined : suggestions[previewIndex];
  const applying = applyingImage !== null || appearance.chatBackgroundBusy;
  const inspecting = reviewIndex ?? 0;
  const candidate = suggestions[inspecting];
  const running = jobs.find((job) => job.kind === "themes" && isActiveJob(job));

  return (
    <div className="theme-generator">
      <SectionLabel
        actions={
          <Button
            size="sm"
            startIcon={<Dices />}
            tooltip={t("Roll six random looks without a model")}
            onClick={random}
          >
            {t("Shuffle looks")}
          </Button>
        }
      >
        {t("Looks")}
      </SectionLabel>
      {suggestions.length === 0 && running ? (
        <div className="theme-looks-waiting">
          <StatusText tone="running">{generationRunningLabel(running)}</StatusText>
          <div className="theme-looks">
            {[0, 1, 2].map((slot) => (
              // Only the first placeholder speaks; the other two repeat it visually.
              <div
                key={slot}
                {...surfaceAttributes(
                  { frame: "pane", radius: "preview" },
                  "theme-look-placeholder",
                )}
                aria-hidden={slot > 0 || undefined}
                data-look-placeholder=""
              >
                <span className="theme-look-placeholder-art">
                  <Skeleton
                    delay={false}
                    label={slot === 0 ? generationRunningLabel(running) : undefined}
                    aria-hidden={slot > 0 || undefined}
                    className="absolute inset-0"
                    placeholder={<SkeletonBar height="100%" className="absolute inset-0" />}
                  />
                </span>
                <SkeletonBar width="60%" />
              </div>
            ))}
          </div>
        </div>
      ) : suggestions.length === 0 ? (
        <div className="design-studio-preview">
          <EmptyState
            context="panel"
            illustration="preview-waiting"
            title={t("Your preview appears here")}
          />
        </div>
      ) : (
        <ul className="theme-looks" aria-label={t("Suggested themes")}>
          {suggestions.map((suggestion, index) => {
            const image = chipImages[index];
            const drawing = isDrawing(index, batch, jobs);
            const inUse = image?.status === "done" && currentImageId === image.image.id;
            const wantsImage =
              backgroundMode === "image" ||
              (backgroundMode === "auto" && (Boolean(suggestion.imagePrompt) || withImage));
            const areas = suggestionAreas(suggestion).map(areaLabel);

            return (
              <AppearanceCard
                key={`${suggestion.name}-${index}`}
                as="li"
                className="theme-look-card"
                title={suggestion.name}
                label={t("Preview theme {p0}", { p0: suggestion.name })}
                subtitle={
                  areas.length > 1 ? t("Changes: {p1}", { p1: areas.join(", ") }) : undefined
                }
                selected={inspecting === index}
                onSelect={() => inspectLook(index)}
                badge={selectedIndex === index ? <Badge size="sm">{t("In use")}</Badge> : undefined}
                preview={
                  <LookArt
                    swatches={suggestionSwatches(suggestion)}
                    image={image?.status === "done" ? libraryImageSrc(image.image) : null}
                    drawing={drawing ? t("Generating image…") : undefined}
                  />
                }
                menu={
                  image?.status === "done" ? (
                    <Button
                      iconOnly
                      size="sm"
                      variant="ghost"
                      label={t("Preview {p0}", { p0: suggestion.name })}
                      onClick={() => {
                        setImageFailure(null);
                        setPreview({
                          image: image.image,
                          name: suggestion.name,
                          look: { batch, index },
                        });
                      }}
                    >
                      <Maximize2 />
                    </Button>
                  ) : undefined
                }
                footer={
                  image?.status === "done" ? (
                    <div className="theme-look-actions">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={drawing}
                        disabledReason={t("Wait for the current operation to finish")}
                        onClick={() => startImage(suggestion, index, true)}
                      >
                        {t("Change image")}
                      </Button>
                      <Button
                        size="sm"
                        disabled={applying || inUse}
                        disabledReason={
                          inUse
                            ? t("This image is already in use.")
                            : t("Wait for the current operation to finish")
                        }
                        loading={applyingImage === image.image.id}
                        onClick={() => applyCandidate(image.image, suggestion)}
                      >
                        {inUse ? t("In use") : t("Use image")}
                      </Button>
                    </div>
                  ) : wantsImage ? (
                    <div className="theme-look-actions">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={drawing}
                        disabledReason={t("Wait for the current operation to finish")}
                        onClick={() => startImage(suggestion, index, true)}
                      >
                        {t("Generate image")}
                      </Button>
                    </div>
                  ) : undefined
                }
              />
            );
          })}
        </ul>
      )}
      {candidate ? (
        <ThemeReview
          appearance={appearance}
          look={candidate}
          brief={briefFor(inspecting)}
          batch={batch}
          active={running}
          applied={selectedIndex === inspecting}
          imageDrawing={isDrawing(inspecting, batch, jobs)}
          polishing={jobs.some(
            (job) =>
              job.refineOf?.batch === batch &&
              job.refineOf.index === inspecting &&
              isActiveJob(job),
          )}
          imageSrc={
            chipImages[inspecting]?.status === "done"
              ? libraryImageSrc(chipImages[inspecting]!.image)
              : undefined
          }
          calibration={lookCalibrations[inspecting]}
          onChangeImage={() => changeLookImage(candidate, inspecting)}
          onChangeLiveBackground={() => changeLookLiveBackground(candidate, inspecting)}
          onApply={() => choose(candidate, inspecting)}
        />
      ) : null}
      {imageFailure !== null ? (
        <SettingsFeedback
          state="error"
          onDismiss={() => setImageFailure(null)}
          extra={
            imageFailure ? (
              <ErrorDetails title={t("Could not use the generated image.")} detail={imageFailure} />
            ) : undefined
          }
        >
          {t("Could not use the generated image.")}
        </SettingsFeedback>
      ) : null}
      {preview ? (
        <ImageLightbox
          src={libraryImageSrc(preview.image)}
          alt={preview.name}
          notice={imageFailure ?? undefined}
          onClose={() => setPreview(null)}
          actions={
            previewLook && previewIndex !== undefined ? (
              <>
                <MediaToolbarButton
                  label={t("Change image")}
                  disabled={isDrawing(previewIndex, batch, jobs)}
                  onClick={() => {
                    startImage(previewLook, previewIndex, true);
                    setPreview(null);
                  }}
                >
                  <RefreshCw className="icon-sm" />
                </MediaToolbarButton>
                <MediaToolbarButton
                  label={currentImageId === preview.image.id ? t("In use") : t("Use image")}
                  disabled={applying || currentImageId === preview.image.id}
                  loading={applyingImage === preview.image.id}
                  onClick={() => applyCandidate(preview.image, previewLook)}
                >
                  <Check className="icon-sm" />
                </MediaToolbarButton>
              </>
            ) : undefined
          }
        />
      ) : null}
    </div>
  );
}
