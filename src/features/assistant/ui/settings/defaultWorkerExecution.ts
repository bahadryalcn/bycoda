import type { AssistantExecution } from "../../../../shared/model/host-contracts/assistant";
import { useModelSource } from "../../../sessions/public/modelSource";
import { defaultModelSettings } from "../../../sessions/public/models";
import { HARNESSES } from "../../../../shared/model/harnessIdentity";

/**
 * The worker execution the live catalog offers by default: Codex, or else the first provider that
 * is ready, so one provider of any kind is enough. `null` when no default model is
 * available. Callers turn `null` into "Choose a worker model before enabling job execution."
 * instead of saving an unavailable fallback.
 */
export function useDefaultWorkerExecution() {
  const modelSource = useModelSource();
  return (
    runtimeMode: AssistantExecution["runtimeMode"] = "supervised",
  ): AssistantExecution | null => {
    const resolved = ["codex" as const, ...HARNESSES]
      .filter((harness) => modelSource.available(harness))
      .map((harness) => ({ harness, model: modelSource.resolve(harness, "") }))
      .find(
        ({ harness, model }) =>
          model.harness === harness &&
          !!model.id.trim() &&
          modelSource
            .modelsFor(harness)
            .some((offered) => offered.harness === harness && offered.id === model.id),
      )?.model;
    if (!resolved) return null;
    return {
      harness: resolved.harness,
      model: resolved.id,
      modelSettings: defaultModelSettings(resolved),
      runtimeMode,
      maxRunMinutes: 60,
    };
  };
}
