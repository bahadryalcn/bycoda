// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { openSelect, selectTrigger } from "../../../../../shared/ui/Select.test-support";
import { APPEARANCE_DEFAULTS } from "../../../model/appearancePreferences";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { InterfaceSection } from "./InterfaceSection";

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);

function render() {
  const appearance = {
    uiScale: 1,
    diffPalette: "default",
    collapsedProjectRailMode: "compact",
    preferences: APPEARANCE_DEFAULTS,
    onUiScale: vi.fn(),
    onDiffPalette: vi.fn(),
    onCollapsedProjectRailMode: vi.fn(),
    onPreferences: vi.fn(),
  } as unknown as AppearanceSettings;
  act(() => root.render(createElement(InterfaceSection, { appearance })));
}

afterEach(() => {
  act(() => root.render(null));
});

it("orders Interface groups with Readability and Sidebar ahead of Scrollbars", () => {
  render();
  const titles = [...host.querySelectorAll(".settings-section-title")].map(
    (node) => node.textContent,
  );
  expect(titles).toEqual([
    "Size",
    "Readability",
    "Sidebar",
    "Scrollbars",
    "Alternating row stripes",
  ]);
});

it("labels the largest scrollbar size as Extra large instead of XLarge", async () => {
  render();
  const sizeRow = host.querySelector("#setting-scrollbar-size");
  if (!sizeRow) return;
  const options = await openSelect(selectTrigger(sizeRow, "Scrollbar size"));
  const labels = options.map((option) => option.textContent?.trim());
  expect(labels).toContain("Extra large");
  expect(labels).not.toContain("XLarge");
});
