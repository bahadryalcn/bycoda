import type { AssistantExecution } from "../../../../shared/model/host-contracts/assistant";
import { useModelSource } from "../../../sessions/public/modelSource";
import { defaultModelSettings } from "../../../sessions/public/models";
import { HARNESSES } from "../../../../shared/model/harnessIdentity";

/**
 * The worker execution the live catalog offers by default: Codex, or else the first provider that
 * is ready, so one provider of any kind is enough. Only a list that the provider itself gave
 * counts: the bundled one names models that may not exist here. `null` when no default model is
 * available. Callers turn `null` into "Choose a worker model before enabling job execution."
 * instead of saving an unavailable fallback.
 */
export function useDefaultWorkerExecution() {
  const modelSource = useModelSource();
  return async (
    runtimeMode: AssistantExecution["runtimeMode"] = "supervised",
  ): Promise<AssistantExecution | null> => {
    for (const harness of new Set(["codex" as const, ...HARNESSES])) {
      if (!modelSource.available(harness)) continue;
      if (modelSource.verify && !(await modelSource.verify(harness))) continue;
      const model = modelSource.resolve(harness, "");
      const offered = modelSource
        .modelsFor(harness)
        .some((entry) => entry.harness === harness && entry.id === model.id);
      if (model.harness !== harness || !model.id.trim() || !offered) continue;
      return {
        harness,
        model: model.id,
        modelSettings: defaultModelSettings(model),
        runtimeMode,
        maxRunMinutes: 60,
      };
    }
    return null;
  };
}
