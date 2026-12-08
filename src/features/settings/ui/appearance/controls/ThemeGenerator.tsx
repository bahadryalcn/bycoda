import { surfaceAttributes, Surface } from "../../../../../shared/ui/Surface";
import { useEffect, useSyncExternalStore } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { Button } from "../../../../../shared/ui/Button";
import { ImageLightbox } from "../../../../../shared/ui/ImageLightbox";
import { SectionLabel } from "../../../../../shared/ui/SectionLabel";
import { Check, Dices, RefreshCw } from "../../../../../shared/ui/icons";
import { MediaToolbarButton } from "../../../../../shared/ui/MediaToolbar";
import { Text } from "../../../../../shared/ui/Text";
import {
  libraryImageSrc,
  loadCurrentLibraryImageId,
  subscribeBackgroundLibrary,
  type BackgroundLibraryImage,
} from "../../../model/backgroundLibrary";
import { saveLiveBackground } from "../../../model/liveBackground";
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
import { replaceSuggestions } from "../../../runtime/deliverAppearanceJob";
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
  const [selectedIndex, setSelectedIndex] = useGeneratorState<number | null>("selectedIndex", null);
  const [reviewIndex, setReviewIndex] = useGeneratorState<number | null>("reviewIndex", null);
  const [reviewPrompts] = useGeneratorState<Record<number, string>>("reviewPrompts", {});
  const [suggestionPrompt] = useGeneratorState("suggestionPrompt", "");
  const briefFor = (index: number) => reviewPrompts[index] ?? suggestionPrompt;
  /** Counters live in the session (not refs) so work that finishes after closing still checks them. */
  const session = generatorSession;
  // Background work applies through the newest mounted Appearance, or the last one if closed.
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
  const startImage = (suggestion: ThemeSuggestion, index: number) => {
    const batch = session.batch();
    setImageFailure(null);
    if (isDrawing(index, batch)) return;
    startAppearanceJob(
      {
        kind: "image",
        name: suggestion.name,
        prompt:
          suggestion.imagePrompt ?? `${briefFor(index) || suggestion.name}, ${suggestion.accent}`,
        harness: choice.harness,
        model: choice.model,
        imageProvider,
      },
      { look: { batch, index } },
    );
  };

  /** Swaps the reviewed look to a background image (disabling any conflicting live scene). */
  const changeLookImage = (suggestion: ThemeSuggestion, index: number) => {
    const { liveIntensity: _liveIntensity, ...restBackground } = suggestion.background ?? {};
    const updated: ThemeSuggestion = {
      ...suggestion,
      background: { ...restBackground, liveScene: "none" },
    };
    setSuggestions((current) =>
      current.map((entry, entryIndex) => (entryIndex === index ? updated : entry)),
    );
    startImage(updated, index);
  };

  /** Cycles the reviewed look to the next live background scene and clears any image conflict. */
  const changeLookLiveBackground = (suggestion: ThemeSuggestion, index: number) => {
    const nextScene = nextLiveBackgroundScene(suggestion.background?.liveScene);
    const { imagePrompt: _imagePrompt, image: _image, ...rest } = suggestion;
    const updated: ThemeSuggestion = {
      ...rest,
      background: {
        ...suggestion.background,
        liveScene: nextScene,
        liveIntensity: suggestion.background?.liveIntensity ?? 35,
      },
    };
    setSuggestions((current) =>
      current.map((entry, entryIndex) => (entryIndex === index ? updated : entry)),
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
   * Apply the theme now; background images and live scenes are mutually exclusive.
   * When a look does not use a background image, any active chat background image is cleared.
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
      deferImageTuning: expectsImage,
      hasBackgroundImage: hasImage,
      clearChatBackground: false,
    });
    setLookName(suggestion.name);
    session.select(index);
    setSelectedIndex(index);
    setImageFailure(null);
    if (!expectsImage && appearance.chatBackgroundPath) {
      appearance
        .onClearChatBackground()
        .catch((error: unknown) => setImageFailure(themeSuggestionFailureDetail(error)));
    }
  };

  const random = () => {
    const next = randomThemeSuggestions();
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
    <Surface variant="card" className="flex min-w-0 flex-col gap-3">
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
      {suggestions.length === 0 ? (
        <div className="design-studio-preview">
          <EmptyState
            context="panel"
            illustration="preview-waiting"
            title={t("Your preview appears here")}
          />
        </div>
      ) : null}
      {suggestions.length > 0 ? (
        <div className="theme-suggestions" role="group" aria-label={t("Suggested themes")}>
          {suggestions.map((suggestion, index) => {
            const [canvas, surface, line, accent] = suggestionSwatches(suggestion);
            const image = chipImages[index];
            const drawing = isDrawing(index, batch, jobs);
            const inUse = image?.status === "done" && currentImageId === image.image.id;
            const wantsImage =
              backgroundMode === "image" ||
              (backgroundMode === "auto" && (Boolean(suggestion.imagePrompt) || withImage));
            const areas = suggestionAreas(suggestion).map(areaLabel);

            return (
              <div
                key={`${suggestion.name}-${index}`}
                className="theme-suggestion-card"
                role="group"
                aria-label={suggestion.name}
              >
                <div className="theme-suggestion-heading">
                  <Button
                    size="sm"
                    variant="item"
                    className="theme-suggestion"
                    pressed={inspecting === index}
                    aria-label={t("Preview theme {p0}", { p0: suggestion.name })}
                    tooltip={t("Changes: {p1}", { p1: areas.join(", ") })}
                    onClick={() => inspectLook(index)}
                  >
                    <span className="theme-swatch-strip" aria-hidden="true">
                      <span
                        {...surfaceAttributes({ variant: "user-color" })}
                        style={{ "--surface-user-color": canvas } as React.CSSProperties}
                      />
                      <span
                        {...surfaceAttributes({ variant: "user-color" })}
                        style={{ "--surface-user-color": surface } as React.CSSProperties}
                      />
                      <span
                        {...surfaceAttributes({ variant: "user-color" })}
                        style={{ "--surface-user-color": line } as React.CSSProperties}
                      />
                      <span
                        {...surfaceAttributes({ variant: "user-color" })}
                        style={{ "--surface-user-color": accent } as React.CSSProperties}
                      />
                    </span>
                    <Text truncate>{suggestion.name}</Text>
                  </Button>
                  {image?.status === "done" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="theme-suggestion-preview"
                      aria-label={t("Preview {p0}", { p0: suggestion.name })}
                      onClick={() => {
                        setImageFailure(null);
                        setPreview({
                          image: image.image,
                          name: suggestion.name,
                          look: { batch, index },
                        });
                      }}
                    >
                      {t("Preview")}
                    </Button>
                  ) : null}
                </div>
                {image?.status === "done" ? (
                  <img
                    className="theme-suggestion-image"
                    src={libraryImageSrc(image.image)}
                    alt=""
                    decoding="async"
                    draggable={false}
                  />
                ) : null}
                {image?.status === "done" ? (
                  <div className="theme-suggestion-image-actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={drawing}
                      disabledReason={t("Wait for the current operation to finish")}
                      onClick={() => startImage(suggestion, index)}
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
                  <div className="theme-suggestion-image-actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={drawing}
                      disabledReason={t("Wait for the current operation to finish")}
                      onClick={() => startImage(suggestion, index)}
                    >
                      {t("Generate image")}
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {candidate ? (
        <ThemeReview
          appearance={appearance}
          look={candidate}
          brief={briefFor(inspecting)}
          batch={batch}
          active={running}
          applied={selectedIndex === inspecting}
          imageDrawing={isDrawing(inspecting, batch, jobs)}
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
                    startImage(previewLook, previewIndex);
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
    </Surface>
  );
}
