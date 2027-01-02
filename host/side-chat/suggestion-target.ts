import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentModel } from "../../src/shared/model/agentModel";
import {
  modelBelongsToHarness,
  nativeModelId,
  resolveModel,
} from "../../src/features/sessions/model/models";
import type { HarnessId, Session } from "../../src/features/sessions/model/session";
import { economicalGitChoice } from "../../src/features/source-control/model/gitGenerationChoice";
import {
  NATIVE_TOOLS_KEY,
  NATIVE_TOOLS_READ_ONLY,
} from "../../src/integrations/harness/core/nativeToolLimits";
import { hostModelRoutingService } from "../model-routing/runtime";
import { readModelRouting } from "../model-routing/storage";
import { readDisabledProviders } from "../providers/disabled-providers";
import type { HostStore } from "../store";

export type SuggestionTarget = {
  harness: HarnessId;
  cwd: string;
  model: string;
  modelSettings: Record<string, string>;
  providerAccountId?: string;
};

/** Whole names only: "Gemini" and "MiniMax" are not small because of their letters. */
const LIGHT_MODEL = /(?<![a-z])(?:luna|mini(?!max)|nano|lite|flash|haiku|terra)/i;

/** A small model of the chat's own provider, or nothing: a suggestion never costs a large one. */
export function lightSuggestionModel(
  session: Pick<Session, "harness" | "providerAccountId">,
  catalog: readonly AgentModel[],
): Omit<SuggestionTarget, "cwd"> | undefined {
  const light = catalog.filter((model) =>
    LIGHT_MODEL.test(`${model.name} ${nativeModelId(model)}`),
  );
  const choice = economicalGitChoice(session.harness, light);
  const model = light.find(({ id }) => id === choice?.model);
  if (!choice || !model) return;
  return {
    harness: session.harness,
    model: nativeModelId(model),
    modelSettings: choice.modelSettings,
    providerAccountId: session.providerAccountId,
  };
}

/** The model the owner chose for message suggestions in Settings, or else a light one. */
export function suggestionTargets(ports: {
  store: HostStore;
  catalog(harness: HarnessId): Promise<readonly AgentModel[]>;
}) {
  return async (session: Session): Promise<SuggestionTarget | undefined> => {
    const routing = await readModelRouting(ports.store);
    let target: Omit<SuggestionTarget, "cwd"> | undefined;
    if (routing.roles["text.promptSuggestion"]) {
      const resolution = await hostModelRoutingService(ports.store).resolve({
        role: "text.promptSuggestion",
      });
      if (!resolution.ok) return;
      const { harness, model, modelSettings, providerAccountId } = resolution.target;
      if (!modelBelongsToHarness(harness, model)) return;
      target = {
        harness,
        model: nativeModelId(resolveModel(harness, model)),
        modelSettings: modelSettings ?? {},
        providerAccountId,
      };
    } else {
      const off = await readDisabledProviders(ports.store).catch(() => undefined);
      if (off?.includes(session.harness)) return;
      target = lightSuggestionModel(session, await ports.catalog(session.harness));
    }
    if (!target) return;
    // The prompt holds everything it needs, so it runs outside the project.
    const cwd = join(tmpdir(), "bycoda-message-suggestions");
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    return {
      ...target,
      cwd,
      modelSettings: { ...target.modelSettings, [NATIVE_TOOLS_KEY]: NATIVE_TOOLS_READ_ONLY },
    };
  };
}
