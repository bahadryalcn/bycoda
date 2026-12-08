import type { z } from "zod";
import { t } from "../../../shared/i18n";
import type { AppearanceJobResultSchema } from "../../../shared/model/host-contracts/appearance";
import { addBackgroundLibraryImage, type BackgroundLibraryImage } from "../model/backgroundLibrary";
import type { DesignDraft } from "../model/designs";
import { parseThemeSuggestions, type ThemeSuggestion } from "../model/themeSuggestions";
import type { ThemeBackgroundMode } from "../model/themeSuggestionFields";
import type { ChipImage } from "../ui/appearance/controls/ThemeGenerator";
import type { BackgroundImageProvider } from "../ui/appearance/controls/themeSuggestionRequest";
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
    const suggestions = parseThemeSuggestions(result, false, job.backgroundMode);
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

/** Shows a new list of looks. Drawings for the old list stay in the activity list. */
export function replaceSuggestions(suggestions: ThemeSuggestion[], prompt: string) {
  generatorSession.bumpBatch();
  generatorSession.invalidateImageIntent();
  writeGeneratorValue<number | null>("selectedIndex", null, null);
  writeGeneratorValue<number | null>("reviewIndex", null, null);
  writeGeneratorValue<Record<string, number>>("reviewJobIndices", {}, {});
  writeGeneratorValue<Record<number, string>>("reviewPrompts", {}, {});
  writeGeneratorValue<Record<number, ChipImage>>("chipImages", {}, {});
  writeGeneratorValue<string | null>("imageFailure", null, null);
  writeGeneratorValue("suggestionPrompt", prompt, "");
  writeGeneratorValue<ThemeSuggestion[]>("suggestions", suggestions, []);
}

/** A review adds a candidate and selects it. Reopening the same review only selects its result. */
export function presentReviewedThemes(
  jobId: string,
  suggestions: ThemeSuggestion[],
  prompt: string,
): number {
  const indices = readGeneratorValue<Record<string, number>>("reviewJobIndices", {});
  let index = indices[jobId];
  if (index === undefined) {
    const existing = readGeneratorValue<ThemeSuggestion[]>("suggestions", []);
    const nextIndex = existing.length;
    writeGeneratorValue("suggestions", [...existing, ...suggestions], []);
    writeGeneratorValue("reviewJobIndices", { ...indices, [jobId]: nextIndex }, {});
    writeGeneratorValue<Record<number, string>>(
      "reviewPrompts",
      (current) => ({ ...current, [nextIndex]: prompt }),
      {},
    );
    index = nextIndex;
  }
  writeGeneratorValue("reviewIndex", index, null);
  return index;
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
  const batch = generatorSession.batch();
  const alreadyDrawing = jobs.some(
    (entry) =>
      entry.look?.batch === batch &&
      entry.look.index === index &&
      (entry.phase === "running" || entry.phase === "cancelling" || entry.phase === "saving"),
  );
  if (alreadyDrawing) return;
  const imageProvider =
    job.request.imageProvider ??
    readGeneratorValue<BackgroundImageProvider>("imageProvider", "codex");
  startJob(
    {
      kind: "image",
      name: look.name,
      prompt: look.imagePrompt ?? `${job.prompt || look.name}, ${look.accent}`,
      harness: job.request.harness,
      model: job.request.model,
      imageProvider,
    },
    { look: { batch, index } },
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
  if (content.suggestions && job.revisionOf) {
    if (job.revisionOf.batch !== generatorSession.batch()) return;
    const index = presentReviewedThemes(job.jobId, content.suggestions, job.prompt);
    maybeStartLookImage(job, content.suggestions[0], index, jobs, startJob);
  } else if (content.suggestions) {
    replaceSuggestions(content.suggestions, job.prompt);
    maybeStartLookImage(job, content.suggestions[0], 0, jobs, startJob);
  } else if (image && job.look) {
    const { batch, index } = job.look;
    if (batch === generatorSession.batch())
      writeGeneratorValue<Record<number, ChipImage>>(
        "chipImages",
        (current) => ({ ...current, [index]: { status: "done", image } }),
        {},
      );
  } else if (draft && draftReplaceable(draft.kind, jobs)) openDraft(draft, job.jobId);
}
