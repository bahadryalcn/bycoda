import { canRunHarnessTextPrompt, runHarnessTextPrompt } from "../../../integrations/harness";
import { resolveHelperModel } from "../../model-routing/public/helpers";
import { isRemoteProvider } from "../../connections/public/protocol";
import { isModelEnabled, modelBelongsToHarness } from "./models";
import type { Block, HarnessId } from "./session";
import { defaultTitleChoice } from "./titlePreferences";
import { cleanSuggestion, suggestionPrompt } from "./messageSuggestionText";

export async function generateMessageSuggestion(
  blocks: readonly Block[],
  harness: HarnessId,
  signal: AbortSignal,
) {
  const prompt = suggestionPrompt(blocks);
  if (!prompt || signal.aborted) return;
  const target = await resolveHelperModel("text.promptSuggestion", {
    automatic: () => {
      const choice = defaultTitleChoice(harness) ?? defaultTitleChoice();
      if (!choice || !isRemoteProvider(choice.harness)) return;
      return { ...choice, harness: choice.harness, modelSettings: choice.modelSettings ?? {} };
    },
  });
  if (
    !target ||
    signal.aborted ||
    !canRunHarnessTextPrompt(target.harness) ||
    !isModelEnabled(target.model) ||
    !modelBelongsToHarness(target.harness, target.model)
  )
    return;
  const result = await runHarnessTextPrompt({
    ...target,
    cwd: "~",
    ephemeral: true,
    intent: "plan",
    signal,
    timeoutMs: 12000,
    maxOutputChars: 2048,
    prompt,
  });
  if (!signal.aborted) return cleanSuggestion(result);
}
