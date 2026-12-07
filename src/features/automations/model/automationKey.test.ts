import { expect, it } from "vitest";
import type { Automation } from "./automations";
import { automationKey, automationSelection } from "./automationKey";

const entry = (id: string, machineId?: string) =>
  ({ id, ...(machineId ? { host: { machineId } } : {}) }) as Automation;

it("selects the automation an edit belongs to, not the first listed", () => {
  const list = [entry("weekly", "m1"), entry("nightly", "m1")];
  expect(
    automationSelection(
      list,
      automationKey(list[0]!),
      { id: "nightly", hostMachineId: "m1" },
      true,
    ),
  ).toEqual({ selectedId: automationKey(list[1]!), orphaned: false });
});

it("orphans an edit whose automation left the list instead of pairing it with another", () => {
  const list = [entry("weekly", "m1")];
  const draft = { id: "nightly", hostMachineId: "m1" };
  expect(automationSelection(list, null, draft, true)).toEqual({
    selectedId: null,
    orphaned: true,
  });
  // While the list is still arriving the edit keeps its own automation.
  expect(automationSelection(list, null, draft, false)).toEqual({
    selectedId: JSON.stringify(["m1", "nightly"]),
    orphaned: false,
  });
});

it("keeps the retained choice or falls back to the first without an edit", () => {
  const list = [entry("weekly"), entry("nightly")];
  expect(automationSelection(list, automationKey(list[1]!), null, true).selectedId).toBe(
    automationKey(list[1]!),
  );
  expect(automationSelection(list, "gone", { id: undefined }, true).selectedId).toBe(
    automationKey(list[0]!),
  );
});
