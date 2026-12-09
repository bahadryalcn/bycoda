import type { HarnessId } from "../../../src/features/sessions/model/session";
import {
  mergeModelSettings,
  nativeModelId,
  resolveModel,
} from "../../../src/features/sessions/model/models";
import { economicalGitChoice } from "../../../src/features/source-control/model/gitGenerationChoice";
import { registerBuiltinHarnesses } from "../../../src/integrations/harness/core/register";
import { runHarnessTextPrompt } from "../../../src/integrations/harness/core/registry";
import {
  NATIVE_TOOLS_KEY,
  NATIVE_TOOLS_READ_ONLY,
} from "../../../src/integrations/harness/core/nativeToolLimits";
import type { AgentModel } from "../../../src/shared/model/agentModel";
import type { ReviewGuideSettings } from "../../../src/shared/model/host-contracts/pull-requests";
import { firstProviderOn } from "../../providers/disabled-providers";

/** Providers whose read-only plan mode can walk a checkout and answer in text. */
export const GUIDE_HARNESSES: readonly HarnessId[] = ["claude", "codex"];
const RUN_MS = 15 * 60_000;

export type GuideModelPorts = {
  /** Providers this Host runs. */
  providers: readonly HarnessId[];
  /** Providers the owner turned off; undefined when unreadable. */
  disabledProviders(): Promise<readonly string[] | undefined>;
  /** The Host's model catalog of one provider for the project checkout. */
  catalog(harness: HarnessId, projectCwd: string): Promise<readonly AgentModel[]>;
  run?: typeof runHarnessTextPrompt;
};

type Choice = {
  harness: HarnessId;
  model: AgentModel;
  modelSettings: Record<string, string>;
  providerAccountId?: string;
};

/**
 * The model the settings name, else the one an automatic commit message would use: the first
 * provider of Claude and Codex that is on, with its economical model.
 */
export async function pickGuideModel(
  settings: ReviewGuideSettings,
  ports: GuideModelPorts,
  projectCwd: string,
): Promise<Choice> {
  if (settings.model) {
    const harness = settings.model.harness as HarnessId;
    if (!GUIDE_HARNESSES.includes(harness) || !ports.providers.includes(harness))
      throw new Error(
        `Review guides run on Claude or Codex; ${settings.model.harness} is not available on this Host.`,
      );
    const candidates = await ports.catalog(harness, projectCwd).catch(() => []);
    const model =
      candidates.find((candidate) => candidate.id === settings.model!.model) ??
      resolveModel(harness, settings.model.model);
    return { harness, model, modelSettings: {} };
  }
  // An unreadable list keeps every provider, as the commit message pick does.
  const off = await ports.disabledProviders().catch(() => undefined);
  const harness = firstProviderOn(ports.providers, off, (provider) =>
    GUIDE_HARNESSES.includes(provider),
  );
  if (!harness) throw new Error("Review guides need Claude or Codex on this Host.");
  const candidates = await ports.catalog(harness, projectCwd);
  const choice = economicalGitChoice(harness, candidates);
  if (!choice) throw new Error(`No ${harness} model is available on this Host.`);
  const model =
    candidates.find((candidate) => candidate.id === choice.model) ??
    resolveModel(harness, choice.model);
  return {
    harness,
    model,
    modelSettings: choice.modelSettings,
    ...(choice.providerAccountId ? { providerAccountId: choice.providerAccountId } : {}),
  };
}

/**
 * Runs the guide prompt in the pull request's checkout and returns the answer and the model used.
 * The checkout is someone else's files: the run gets its own process, loads no project settings
 * from it, works in plan mode and keeps only the tools that read.
 */
export async function runGuide(
  input: {
    checkout: string;
    projectCwd: string;
    prompt: string;
    settings: ReviewGuideSettings;
    signal?: AbortSignal;
  },
  ports: GuideModelPorts,
): Promise<{ output: string; model: { harness: string; model: string } }> {
  registerBuiltinHarnesses();
  const choice = await pickGuideModel(input.settings, ports, input.projectCwd);
  const output = await (ports.run ?? runHarnessTextPrompt)({
    cwd: input.checkout,
    harness: choice.harness,
    model: nativeModelId(choice.model),
    modelSettings: {
      ...mergeModelSettings(choice.model, choice.modelSettings),
      [NATIVE_TOOLS_KEY]: NATIVE_TOOLS_READ_ONLY,
    },
    ...(choice.providerAccountId ? { providerAccountId: choice.providerAccountId } : {}),
    intent: "plan",
    ephemeral: true,
    untrustedCwd: true,
    prompt: input.prompt,
    timeoutMs: RUN_MS,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return { output, model: { harness: choice.harness, model: choice.model.id } };
}
