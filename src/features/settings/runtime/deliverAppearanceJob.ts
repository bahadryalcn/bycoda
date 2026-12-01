import type { z } from "zod";
import { t } from "../../../shared/i18n";
import type { AppearanceJobResultSchema } from "../../../shared/model/host-contracts/appearance";
import { addBackgroundLibraryImage, type BackgroundLibraryImage } from "../model/backgroundLibrary";
import type { DesignDraft } from "../model/designs";
import { parseThemeSuggestions, type ThemeSuggestion } from "../model/themeSuggestions";
import type { ChipImage } from "../ui/appearance/controls/ThemeGenerator";
import {
  generatorSession,
  writeGeneratorValue,
} from "../ui/appearance/controls/themeGeneratorSession";
import type { AppearanceJobView } from "./appearanceJobs";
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
    const suggestions = parseThemeSuggestions(result);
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
  writeGeneratorValue<Record<number, ChipImage>>("chipImages", {}, {});
  writeGeneratorValue<string | null>("imageFailure", null, null);
  writeGeneratorValue("suggestionPrompt", prompt, "");
  writeGeneratorValue<ThemeSuggestion[]>("suggestions", suggestions, []);
}

/** Puts a result where it belongs, unless that would replace a draft with unsaved edits. */
export function placeJobContent(
  job: AppearanceJobView,
  content: AppearanceJobContent,
  jobs: readonly AppearanceJobView[],
) {
  const { image, draft } = content;
  if (content.suggestions) replaceSuggestions(content.suggestions, job.prompt);
  else if (image && job.look) {
    const { batch, index } = job.look;
    if (batch === generatorSession.batch())
      writeGeneratorValue<Record<number, ChipImage>>(
        "chipImages",
        (current) => ({ ...current, [index]: { status: "done", image } }),
        {},
      );
  } else if (draft && draftReplaceable(draft.kind, jobs)) openDraft(draft, job.jobId);
}
