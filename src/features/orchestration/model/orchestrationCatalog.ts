import { HARNESSES } from "../../sessions/model/session";
import { isModelEnabled, isPickerProviderVisible, modelsFor } from "../../sessions/model/models";
import {
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { validateOrchestrationSettings } from "./orchestrationPlan";

/** Discover worker choices only when the user sends an orchestration request. */
export async function discoverOrchestrationSettings() {
  await probeHarnessAvailability();
  // Workers never come from a provider or model turned off in Settings.
  const installed = HARNESSES.filter(
    (harness) => isHarnessAvailable(harness) && isPickerProviderVisible(harness),
  );
  await refreshHarnessCatalogs(installed);
  return validateOrchestrationSettings({
    maxWorkers: 2,
    choices: installed.filter(isHarnessAvailable).flatMap((harness) =>
      modelsFor(harness)
        .filter(({ id }) => isModelEnabled(id))
        .map(({ id, name }) => ({ harness, model: id, name })),
    ),
  });
}
