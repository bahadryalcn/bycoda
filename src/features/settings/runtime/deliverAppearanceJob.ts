import type { z } from "zod";
import { canAttachTextPromptImage } from "../../../integrations/harness";
import { t } from "../../../shared/i18n";
import type { AppearanceJobResultSchema } from "../../../shared/model/host-contracts/appearance";
import { isLightScheme } from "../model/appearance";
import { APPEARANCE_DEFAULTS, loadAppearancePreferences } from "../model/appearancePreferences";
import {
  backdropStatsForLiveScene,
  decodeAndAnalyzeImage,
  imageContextForLook,
  type BackdropStats,
} from "../model/backdropAnalysis";
import {
  addBackgroundLibraryImage,
  libraryImageSrc,
  type BackgroundLibraryImage,
} from "../model/backgroundLibrary";
import type { DesignDraft } from "../model/designs";
import { calibrateLook } from "../model/lookCalibration";
import {
  filterSuggestionInstalledFonts,
  parseThemeSuggestions,
  type ThemeSuggestion,
} from "../model/themeSuggestions";
import type { ThemeBackgroundMode } from "../model/themeSuggestionFields";
import type { AppearanceSettings } from "../ui/useAppearanceSettings";
import {
  applyDrawnImageTuning,
  applyThemeSuggestion,
} from "../ui/appearance/controls/applyThemeSuggestion";
import { renderLookCompositeJpeg } from "../ui/appearance/controls/lookCompositeRenderer";
import {
  currentAppearanceForModel,
  type BackgroundImageProvider,
} from "../ui/appearance/controls/themeSuggestionRequest";
import {
  DEFAULT_THEME_BACKGROUND_MODE,
  generatorSession,
  readGeneratorValue,
  writeGeneratorValue,
} from "../ui/appearance/controls/themeGeneratorSession";
import type {
  AppearanceJobPlacement,
  AppearanceJobRequest,
  AppearanceJobView,
} from "./appearanceJobs";
import { designDraftFromResult } from "./createDesign";
import { draftReplaceable, openDraft } from "./designDrafts";
import { lookBrief, presentThemes, readLookImages, readLooks, type LookImage } from "./themeTurns";

export const DEFAULT_AUTO_REFINE = true;

/** Calibration record kept per suggestion card so the UI can explain adjustments and guard refines. */
export type LookCalibrationRecord = {
  adjustments: string[];
  stats?: BackdropStats;
  autoRefined?: boolean;
};

/** What a finished job produced, validated and stored. Exactly one field is set. */
export type AppearanceJobContent = {
  suggestions?: ThemeSuggestion[];
  image?: BackgroundLibraryImage;
  draft?: DesignDraft;
};

/** Validates the Host's result and stores its media. The active appearance never changes here. */
export async function convertJobResult(
  job: AppearanceJobView,
  result: z.infer<typeof AppearanceJobResultSchema>,
): Promise<AppearanceJobContent> {
  if (job.kind === "themes") {
    const installedFonts = job.request?.installedFonts;
    const suggestions = parseThemeSuggestions(result, false, job.backgroundMode).map((entry) =>
      filterSuggestionInstalledFonts(entry, installedFonts),
    );
    if (!suggestions.length) throw new Error(t("The model returned no usable theme."));
    return { suggestions };
  }
  if (!result.design) throw new Error(t("The model returned no usable background"));
  if (job.look) {
    if (!result.design.path) throw new Error(t("The model returned no usable background"));
    return {
      image: await addBackgroundLibraryImage(result.design.path, {
        source: "generated",
        prompt: job.prompt,
      }),
    };
  }
  return {
    draft: await designDraftFromResult({ kind: job.kind, prompt: job.prompt }, result.design),
  };
}

/** Replaces an existing look card in place (keeping its image and selection) after auto-refine. */
export function replaceLookInPlace(index: number, suggestion: ThemeSuggestion) {
  writeGeneratorValue<ThemeSuggestion[]>(
    "suggestions",
    (current) =>
      index >= 0 && index < current.length
        ? current.map((entry, entryIndex) => (entryIndex === index ? suggestion : entry))
        : current,
    [],
  );
}

function calibrationEnv(allowHueShift = true) {
  const prefs = loadAppearancePreferences();
  return {
    effectiveScheme: (isLightScheme() ? "light" : "dark") as "dark" | "light",
    existingContrast: prefs.contrast,
    existingAccentReadability: prefs.accentReadability,
    allowHueShift,
  };
}

function maybeStartLookImage(
  job: AppearanceJobView,
  look: ThemeSuggestion | undefined,
  index: number,
  jobs: readonly AppearanceJobView[],
  startJob?: (request: AppearanceJobRequest, placement?: AppearanceJobPlacement) => string,
) {
  if (!startJob || !look || !job.request) return;
  const mode =
    job.backgroundMode ??
    readGeneratorValue<ThemeBackgroundMode>("backgroundMode", DEFAULT_THEME_BACKGROUND_MODE);
  if (mode !== "image" && mode !== "auto") return;
  if (mode === "auto" && !look.imagePrompt) return;
  const alreadyDrawing = jobs.some(
    (entry) =>
      entry.look?.index === index &&
      (entry.phase === "running" || entry.phase === "cancelling" || entry.phase === "saving"),
  );
  if (alreadyDrawing) return;
  const imageProvider =
    job.request.imageProvider ??
    readGeneratorValue<BackgroundImageProvider>("imageProvider", "codex");
  const effectiveScheme = isLightScheme() ? "light" : "dark";
  startJob(
    {
      kind: "image",
      name: look.name,
      prompt: look.imagePrompt ?? `${job.prompt || look.name}, ${look.accent}`,
      harness: job.request.harness,
      model: job.request.model,
      modelSettings: job.request.modelSettings,
      providerAccountId: job.request.providerAccountId,
      imageProvider,
      imageContext: imageContextForLook(look, effectiveScheme),
    },
    { look: { index }, backgroundMode: mode },
  );
}

/**
 * Post-image harmonization pipeline:
 * 1. Measures real image luminance, reading-column busyness and dominant hue (free).
 * 2. Deterministically calibrates opacity, blur, chat surface, ink and hue so blur-0 contrast holds.
 * 3. If the owner already selected this look while its image was drawing, applies the complete look.
 * 4. If auto-verify is enabled and the provider supports vision, renders a 1280x720 composite JPEG
 *    and launches one automatic refine pass that replaces the look in place.
 */
async function harmonizeLookForImage(
  job: AppearanceJobView,
  image: BackgroundLibraryImage,
  index: number,
  startJob?: (request: AppearanceJobRequest, placement?: AppearanceJobPlacement) => string,
) {
  const src = libraryImageSrc(image);
  const stats = await decodeAndAnalyzeImage(src);
  const current = readLooks()[index];
  if (!current) return;

  const calibrated = stats ? calibrateLook(current, stats, calibrationEnv(true)) : null;
  const nextLook = calibrated?.look ?? current;

  if (calibrated) {
    replaceLookInPlace(index, nextLook);
    writeGeneratorValue<Record<number, LookCalibrationRecord>>(
      "lookCalibrations",
      (records) => ({
        ...records,
        [index]: {
          adjustments: calibrated.adjustments,
          stats: calibrated.stats,
        },
      }),
      {},
    );
  }

  // If the owner already clicked Apply on this look while its image was still drawing, apply now.
  if (generatorSession.selected() === index) {
    const intent = generatorSession.imageIntent();
    const live = generatorSession.appearance() as AppearanceSettings | null;
    if (live?.onChooseChatBackground) {
      try {
        applyThemeSuggestion(live, nextLook, {
          deferImageTuning: true,
          hasBackgroundImage: true,
          clearChatBackground: false,
        });
        const stored = await live.onChooseChatBackground(image.path, {
          libraryId: image.id,
          isCurrent: () => intent === generatorSession.imageIntent(),
        });
        if (stored && intent === generatorSession.imageIntent()) {
          applyDrawnImageTuning(live, nextLook);
        }
      } catch (error) {
        console.error("Could not apply arrived look image:", error);
      }
    }
  }

  // Automatic one-pass visual self-verification for vision-capable providers.
  if (
    !startJob ||
    !job.request ||
    !readGeneratorValue("autoRefine", DEFAULT_AUTO_REFINE) ||
    !canAttachTextPromptImage(job.request.harness as Parameters<typeof canAttachTextPromptImage>[0])
  ) {
    return;
  }
  const live = generatorSession.appearance() as AppearanceSettings | null;
  const preview = await renderLookCompositeJpeg(
    nextLook,
    { preferences: live?.preferences ?? APPEARANCE_DEFAULTS },
    src,
  );
  if (!preview) return;

  const mode =
    job.backgroundMode ??
    readGeneratorValue<ThemeBackgroundMode>("backgroundMode", DEFAULT_THEME_BACKGROUND_MODE);

  startJob(
    {
      kind: "themes",
      name: nextLook.name,
      prompt: lookBrief(index) || nextLook.name,
      harness: job.request.harness,
      model: job.request.model,
      modelSettings: job.request.modelSettings,
      providerAccountId: job.request.providerAccountId,
      ...(job.request.imageProvider ? { imageProvider: job.request.imageProvider } : {}),
      currentLook: currentAppearanceForModel(mode),
      review: {
        candidate: nextLook,
        preview,
        auto: true,
        ...(calibrated?.stats ? { backdrop: calibrated.stats } : {}),
      },
    },
    { refineOf: { index }, backgroundMode: mode },
  );
}

/** Puts a result where it belongs, unless that would replace a draft with unsaved edits. */
export function placeJobContent(
  job: AppearanceJobView,
  content: AppearanceJobContent,
  jobs: readonly AppearanceJobView[],
  startJob?: (request: AppearanceJobRequest, placement?: AppearanceJobPlacement) => string,
) {
  const { image, draft } = content;
  if (content.suggestions && job.refineOf) {
    const { index } = job.refineOf;
    const existingRecord = readGeneratorValue<Record<number, LookCalibrationRecord>>(
      "lookCalibrations",
      {},
    )[index];
    const polished = content.suggestions[0];
    if (!polished) return;
    // Final deterministic guard ensures the model never weakens legibility on its refine pass.
    const stats =
      existingRecord?.stats ?? backdropStatsForLiveScene(polished.background?.liveScene);
    const guarded = stats
      ? calibrateLook(polished, stats, calibrationEnv(false))
      : { look: polished, adjustments: [], stats: undefined };
    replaceLookInPlace(index, guarded.look);
    writeGeneratorValue<Record<number, LookCalibrationRecord>>(
      "lookCalibrations",
      (records) => ({
        ...records,
        [index]: {
          adjustments: [...(existingRecord?.adjustments ?? []), ...guarded.adjustments].slice(0, 8),
          stats: guarded.stats ?? existingRecord?.stats,
          autoRefined: true,
        },
      }),
      {},
    );
    if (generatorSession.selected() === index) {
      const live = generatorSession.appearance() as AppearanceSettings | null;
      if (live) {
        applyThemeSuggestion(live, guarded.look, {
          deferImageTuning: false,
          hasBackgroundImage: !!readLookImages()[index] || Boolean(guarded.look.imagePrompt),
          clearChatBackground: false,
        });
      }
    }
  } else if (content.suggestions) {
    const env = calibrationEnv(false);
    const calibrations: Record<number, LookCalibrationRecord> = {};
    const calibratedSuggestions = content.suggestions.map((entry, idx) => {
      const liveStats = backdropStatsForLiveScene(entry.background?.liveScene);
      if (!liveStats) return entry;
      const result = calibrateLook(entry, liveStats, env);
      if (result.adjustments.length > 0 || result.stats) {
        calibrations[idx] = { adjustments: result.adjustments, stats: result.stats };
      }
      return result.look;
    });
    const source = job.revisionOf?.index;
    const sourcePrompt = source === undefined ? undefined : readLooks()[source]?.imagePrompt;
    const start = presentThemes(job.jobId, calibratedSuggestions, job.prompt);
    writeGeneratorValue<Record<number, LookCalibrationRecord>>(
      "lookCalibrations",
      (records) => ({
        ...records,
        ...Object.fromEntries(
          Object.entries(calibrations).map(([offset, record]) => [start + Number(offset), record]),
        ),
      }),
      {},
    );
    // A change that leaves the picture alone keeps it instead of paying for the same one again.
    const kept = source === undefined ? undefined : readLookImages()[source];
    if (kept && calibratedSuggestions[0]?.imagePrompt === sourcePrompt && sourcePrompt) {
      writeGeneratorValue<Record<number, LookImage>>(
        "chipImages",
        (current) => ({ ...current, [start]: kept }),
        {},
      );
      writeGeneratorValue<Record<number, LookCalibrationRecord>>(
        "lookCalibrations",
        (records) => ({ ...records, [start]: { adjustments: [], stats: records[source!]?.stats } }),
        {},
      );
    } else maybeStartLookImage(job, calibratedSuggestions[0], start, jobs, startJob);
  } else if (image && job.look) {
    const { index } = job.look;
    writeGeneratorValue<Record<number, LookImage>>(
      "chipImages",
      (current) => ({ ...current, [index]: { status: "done", image } }),
      {},
    );
    void harmonizeLookForImage(job, image, index, startJob).catch(console.error);
  } else if (draft && draftReplaceable(draft.kind, jobs)) openDraft(draft, job.jobId);
}
