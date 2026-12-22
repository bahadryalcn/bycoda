import { convertFileSrc } from "@tauri-apps/api/core";
import {
  canAttachTextPromptImage,
  canRunHarnessTextPrompt,
} from "../../../../../integrations/harness";
import { t } from "../../../../../shared/i18n";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { truncateGraphemes } from "../../../../../shared/lib/text/truncate";
import { themePalette } from "../../../../../shared/theme/palette";
import type { StudioKind } from "../../../model/aiStudio";
import { isLightScheme } from "../../../model/appearance";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import { imageContextForLook } from "../../../model/backdropAnalysis";
import { libraryImageSrc } from "../../../model/backgroundLibrary";
import type { DesignDraft } from "../../../model/designs";
import { useInstalledFonts } from "../../../model/installedFonts";
import type { ThemeBackgroundMode } from "../../../model/themeSuggestionFields";
import { randomThemeSuggestions, type ThemeSuggestion } from "../../../model/themeSuggestions";
import {
  isActiveJob,
  readAppearanceJobs,
  startAppearanceJob,
  useAppearanceJobs,
  type AppearanceJobPlacement,
  type AppearanceJobRequest,
  type AppearanceJobView,
} from "../../../runtime/appearanceJobs";
import type { LookCalibrationRecord } from "../../../runtime/deliverAppearanceJob";
import { sourcePending, useDraftSlot } from "../../../runtime/designDrafts";
import {
  lookBrief,
  presentThemes,
  readLookImages,
  readLooks,
  useLooks,
} from "../../../runtime/themeTurns";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { renderImageJpeg, renderLookCompositeJpeg } from "./lookCompositeRenderer";
import {
  DEFAULT_THEME_BACKGROUND_MODE,
  generatorSession,
  readGeneratorValue,
  useGeneratorState,
} from "./themeGeneratorSession";
import { currentAppearanceForModel, type BackgroundImageProvider } from "./themeSuggestionRequest";
import { useThemeGeneratorModel } from "./useThemeGeneratorModel";

/** The Host's own limits, checked here so a long prompt is never sent to fail. */
export const PROMPT_MAX: Record<StudioKind, number> = {
  themes: 500,
  image: 600,
  scene: 2000,
  motion: 2000,
};
const REVISION_SOURCE_MAX = 120_000;
/** How many earlier results a new attempt is told to differ from; the Host's limit. */
const AVOID_MAX = 12;

/** Six looks without a model, led by the scheme the owner sees now. */
export function shuffleLooks() {
  presentThemes(
    crypto.randomUUID(),
    randomThemeSuggestions(Math.random, isLightScheme() ? "light" : "dark"),
    "",
    true,
  );
}

const isDrawing = (index: number) =>
  readAppearanceJobs().some((job) => job.look?.index === index && isActiveJob(job));

/** Starts the studio's generations: a new one, a change to the shown result, or another try. */
export function useGeneration({
  kind,
  project,
  appearance,
}: {
  kind: StudioKind;
  project?: string;
  appearance: AppearanceSettings;
}) {
  const [choice] = useThemeGeneratorModel();
  const fonts = useInstalledFonts();
  const [imageProvider] = useGeneratorState<BackgroundImageProvider>("imageProvider", "codex");
  const [backgroundMode] = useGeneratorState<ThemeBackgroundMode>(
    "backgroundMode",
    DEFAULT_THEME_BACKGROUND_MODE,
  );
  const [shown] = useGeneratorState<number | null>("reviewIndex", null);
  const looks = useLooks();
  const slot = useDraftSlot(kind === "themes" ? "image" : kind);
  const jobs = useAppearanceJobs();

  const look = shown === null ? undefined : looks[shown];
  const draft = kind === "themes" ? undefined : slot?.draft;
  const source = draft?.source ?? "";
  const running = jobs.find((job) => job.kind === kind && !job.look && isActiveJob(job));
  const drawsImages =
    kind === "image" ||
    (kind === "themes" && (backgroundMode === "auto" || backgroundMode === "image"));
  /** Model, account and image provider as chosen now. */
  const picked = {
    harness: choice.harness,
    model: choice.model,
    modelSettings: choice.modelSettings,
    providerAccountId: choice.providerAccountId,
    ...(drawsImages ? { imageProvider } : {}),
  };

  const start = (
    prompt: string,
    extra: Partial<AppearanceJobRequest> = {},
    placement: AppearanceJobPlacement = {},
  ) => {
    const { preferences, ...snapshot } = captureAppearanceSnapshot();
    startAppearanceJob(
      {
        kind,
        name: truncateGraphemes(prompt.replace(/\s+/g, " "), 60).slice(0, 160),
        prompt,
        ...picked,
        ...(kind === "image"
          ? {
              imageContext: imageContextForLook(
                {
                  scheme: snapshot.scheme,
                  canvas: preferences?.canvasBackground,
                  hue: snapshot.hue ?? 0,
                  saturation: snapshot.saturation ?? 0,
                  darkLightness: snapshot.darkLightness,
                  accent: snapshot.accent ?? themePalette.accent,
                },
                isLightScheme() ? "light" : "dark",
              ),
            }
          : {
              currentLook: currentAppearanceForModel(
                kind === "themes" ? backgroundMode : undefined,
              ),
            }),
        ...(kind === "themes"
          ? { installedFonts: { all: fonts.all, monospace: fonts.monospace } }
          : {}),
        ...extra,
      },
      { project, ...(kind === "themes" ? { backgroundMode } : {}), ...placement },
    );
  };

  /** Asks for a change to one look; the answer is a new look beside it. */
  const changeLook = async (target: ThemeSuggestion, index: number, message: string) => {
    const image = readLookImages()[index];
    const stats = readGeneratorValue<Record<number, LookCalibrationRecord>>("lookCalibrations", {})[
      index
    ]?.stats;
    // Without a sample the model still reviews the settings, so a failed capture never blocks.
    const preview = canAttachTextPromptImage(choice.harness)
      ? await renderLookCompositeJpeg(target, appearance, image && libraryImageSrc(image.image))
      : undefined;
    start(
      lookBrief(index) || target.name,
      {
        name: target.name,
        review: {
          candidate: target,
          ...(preview ? { preview } : {}),
          ...(stats ? { backdrop: stats } : {}),
          feedback: message,
        },
      },
      { message, revisionOf: { index } },
    );
  };

  const changeDraft = async (target: DesignDraft, message: string) => {
    if (kind !== "image") {
      start(message, {
        previousSource: kind === "scene" ? source : JSON.stringify(target.look),
      });
      return;
    }
    const previousImage = await renderImageJpeg(convertFileSrc(target.path!));
    if (!previousImage) throw new Error(t("Could not read this image."));
    start(message, { previousImage });
  };

  const changeable =
    kind === "themes"
      ? look?.name
      : draft &&
          (kind === "motion" ||
            (kind === "scene"
              ? !!source
              : !!draft.path && chatBackgroundKind(draft.path) === "image"))
        ? draft.name
        : undefined;
  const madeBy = slot?.resultOf ? jobs.find((job) => job.jobId === slot.resultOf) : undefined;
  const brief = kind === "themes" ? (shown === null ? "" : lookBrief(shown)) : draft?.prompt;

  return {
    running,
    /** A new try uses the model and account chosen now, so a failed sign-in can be passed by. */
    retryChoice: ({ request }: AppearanceJobView): Partial<AppearanceJobRequest> => ({
      harness: choice.harness,
      model: choice.model,
      modelSettings: choice.modelSettings,
      providerAccountId: choice.providerAccountId,
      ...(request?.imageProvider ? { imageProvider } : {}),
      ...(request?.review && !canAttachTextPromptImage(choice.harness)
        ? { review: { ...request.review, preview: undefined } }
        : {}),
    }),
    /** Name of the shown result when a message can change it. */
    changeable,
    unsupported:
      kind !== "image" && !canRunHarnessTextPrompt(choice.harness)
        ? t("Choose a model that supports text actions to create a design.")
        : undefined,
    changeBlocked:
      kind !== "scene"
        ? undefined
        : sourcePending(slot)
          ? t("Update the preview before saving or applying source changes.")
          : source.length > REVISION_SOURCE_MAX
            ? t("This source is too large for AI revision. Edit the source directly.")
            : undefined,
    create: (prompt: string) => start(prompt),
    change: async (message: string) => {
      if (look && shown !== null && kind === "themes") await changeLook(look, shown, message);
      else if (draft) await changeDraft(draft, message);
    },
    /** Another answer to the same request; unset when nothing says what was asked. */
    another:
      kind === "themes" && look && !brief
        ? shuffleLooks
        : brief
          ? () => {
              const message = t("Try something else");
              if (kind === "themes") {
                const seen = readLooks().filter((_, index) => lookBrief(index) === brief);
                start(
                  brief,
                  { avoid: seen.map((entry) => entry.name).slice(-AVOID_MAX) },
                  { message },
                );
                return;
              }
              // The same request again, so another try at a change still changes the same source.
              const { previousSource, previousImage, avoid = [] } = madeBy?.request ?? {};
              const name = draft?.name.trim().slice(0, 160);
              start(
                brief,
                {
                  ...(previousSource ? { previousSource } : {}),
                  ...(previousImage ? { previousImage } : {}),
                  avoid: [...avoid, ...(name ? [name] : [])].slice(-AVOID_MAX),
                },
                { message },
              );
            }
          : undefined,
    /** Draws the background of one look. Its last image stays until the new one is stored. */
    drawLook: (target: ThemeSuggestion, index: number) => {
      if (isDrawing(index)) return;
      if (readLookImages()[index]) generatorSession.invalidateImageIntent();
      startAppearanceJob(
        {
          kind: "image",
          name: target.name,
          prompt:
            target.imagePrompt ??
            truncateGraphemes(`${lookBrief(index) || target.name}, ${target.accent}`, 600),
          ...picked,
          imageProvider,
          imageContext: imageContextForLook(target, isLightScheme() ? "light" : "dark"),
        },
        { look: { index }, backgroundMode },
      );
    },
  };
}
export type Generation = ReturnType<typeof useGeneration>;
