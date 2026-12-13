import { expect, it } from "vitest";
import { withAutoCompactSettings } from "./autoCompact";
import { CLAUDE_COMPACT_SETTINGS } from "./claudeCompact";
import type { ModelSetting } from "./models";
import {
  autoCompactWindowRange,
  isRunChoiceSetting,
  runSetting,
  runSettingValue,
  speedTier,
} from "./runSettingChoices";

const [compact, window] = CLAUDE_COMPACT_SETTINGS as [ModelSetting, ModelSetting];
const tiers = (...values: string[]): ModelSetting => ({
  id: "serviceTier",
  label: "Service tier",
  kind: "select",
  value: "default",
  options: values.map((value) => ({ value, label: value })),
});

it("shows auto-compact as two choices and reads a saved on as the default", () => {
  expect(runSetting(compact).options).toEqual([
    { value: "default", label: "On (Default)" },
    { value: "off", label: "Off" },
  ]);
  expect(["default", "on", "off"].map((value) => runSettingValue(compact, value))).toEqual([
    "default",
    "default",
    "off",
  ]);
  expect(runSetting(runSetting(compact))).toEqual(runSetting(compact));
});

it("leaves an unknown auto-compact mode to the catalog's own choices", () => {
  const other = { ...compact, options: [...compact.options, { value: "smart", label: "Smart" }] };
  expect(runSetting(other)).toBe(other);
  expect(isRunChoiceSetting(other)).toBe(false);
  expect(runSettingValue(other, "on")).toBe("on");
});

it("names the speed tier of every speed choice and none for other settings", () => {
  const setting = tiers("flex", "default", "priority", "ultrafast", "custom");
  expect(setting.options.map((option) => speedTier(setting, option.value))).toEqual([
    "slow",
    "standard",
    "fast",
    "ultrafast",
    undefined,
  ]);
  expect(speedTier(compact, "default")).toBeUndefined();
});

it("puts Standard first and keeps every real speed tier", () => {
  const setting = tiers("fast", "default", "ultrafast");
  expect(runSetting(setting).options.map((option) => option.label)).toEqual([
    "Standard",
    "Fast",
    "ultrafast",
  ]);
  expect(isRunChoiceSetting(setting)).toBe(true);
  // Every tier list uses the shared choice, however long, so each tier keeps its icon.
  expect(isRunChoiceSetting(tiers("default", "flex", "fast", "ultrafast"))).toBe(true);
});

it("places the window on the saved, inherited or model value", () => {
  expect(autoCompactWindowRange(window, undefined, 200_000)).toEqual({
    min: 200_000,
    max: 1_000_000,
    step: 50_000,
    value: 200_000,
  });
  expect(autoCompactWindowRange(window, undefined, 200_000, "500000")).toMatchObject({
    value: 500_000,
    tokens: 500_000,
    inherited: 500_000,
  });
  // An explicit default over an inherited number is the provider's choice, so it names none.
  expect(autoCompactWindowRange(window, "default", 200_000, "500000")).toMatchObject({
    value: 200_000,
    tokens: undefined,
    inherited: 500_000,
  });
  // A window off the slider keeps its real number, and its position does not stand for it.
  expect(autoCompactWindowRange(window, undefined, 200_000, "120000")).toMatchObject({
    value: 200_000,
    tokens: 120_000,
    inherited: undefined,
  });
  expect(autoCompactWindowRange({ ...window, options: [] }, undefined, 200_000)).toBeUndefined();
});

it("keeps Codex inside the model's context window", () => {
  const model = withAutoCompactSettings({
    id: "codex:test",
    harness: "codex",
    name: "Test",
    contextWindow: 400_000,
  });
  const setting = model.settings!.find((item) => item.id === "autoCompactWindow")!;
  expect(autoCompactWindowRange(setting, "1000000", model.contextWindow)).toMatchObject({
    max: 400_000,
    value: 400_000,
    tokens: 400_000,
  });
});
