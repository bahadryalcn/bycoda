import { expect, it } from "vitest";
import { keepQuickSettings, quickLaunchSettings } from "./quickHelperChoices";

const defaults = { effort: "low", crossAdvisor: "shop", crossSubagents: "auto" };

it("sends only the helpers the owner decided", () => {
  expect(quickLaunchSettings(defaults, {})).toEqual({ effort: "low" });
  const effort = keepQuickSettings({
    kept: {},
    shown: defaults,
    next: { ...defaults, effort: "high" },
    defaults,
  });
  expect(effort).toEqual({ effort: "high" });

  const off = keepQuickSettings({
    kept: effort,
    shown: { ...defaults, ...effort },
    next: { ...defaults, ...effort, crossAdvisor: "null" },
    defaults,
  });
  expect(off).toEqual({ effort: "high", crossAdvisor: "null" });
  expect(quickLaunchSettings({ ...defaults, ...off }, off)).toEqual(off);
  // It stays through another change, and a reset opens it again.
  const shown = { ...defaults, ...off };
  expect(
    keepQuickSettings({ kept: off, shown, next: { ...shown, effort: "low" }, defaults }),
  ).toEqual({ effort: "low", crossAdvisor: "null" });
  expect(keepQuickSettings({ kept: off, shown, next: defaults, defaults })).toEqual({
    effort: "low",
  });
});

it("keeps a helper picked again with its current value", () => {
  const again = { kept: {}, shown: defaults, next: defaults, defaults };
  expect(keepQuickSettings({ ...again, repicked: "crossAdvisor" })).toEqual({
    effort: "low",
    crossAdvisor: "shop",
  });
  expect(keepQuickSettings({ ...again, repicked: "effort" })).toEqual({ effort: "low" });
});
