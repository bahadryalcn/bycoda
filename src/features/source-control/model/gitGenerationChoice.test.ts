import { expect, it, vi } from "vitest";

vi.mock("../../../integrations/harness/core/availabilityState", () => ({
  isHarnessAvailable: (id: string) => ["claude", "codex", "opencode"].includes(id),
}));
vi.mock("../../sessions/public/models", () => ({
  isPickerProviderVisible: (id: string) => id !== "claude" && id !== "opencode",
  modelsFor: () => [],
  nativeModelId: () => "",
  defaultModelSettings: () => ({}),
  modelEffortSetting: () => undefined,
}));
import { pickTextHarness } from "./gitGenerationChoice";

it("skips installed providers turned off in Settings, even the preferred one", () => {
  expect(pickTextHarness()).toBe("codex");
  expect(pickTextHarness("opencode")).toBe("codex");
});
