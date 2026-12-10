// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { SavedThemes } from "./SavedThemes";
import { readFileSync } from "node:fs";
import {
  readGeneratorValue,
  resetGeneratorSession,
  writeGeneratorValue,
} from "./themeGeneratorSession";

const state = vi.hoisted(() => ({
  rename: vi.fn(() => true),
  share: vi.fn(),
  themes: [{ id: "night", name: "Siyah Ufuk", createdAt: 1, updatedAt: 1, look: {} }] as {
    id: string;
    name: string;
    createdAt: number;
    updatedAt: number;
    look: object;
  }[],
}));
vi.mock("./savedThemeActions", () => ({
  renameTheme: state.rename,
  applySavedTheme: vi.fn(),
  deleteTheme: vi.fn(),
  overwriteWithCurrentLook: vi.fn(),
}));
vi.mock("../community/shareBridge", () => ({ openShareAppearance: state.share }));
vi.mock("../../../model/savedThemes", async (original) => ({
  ...(await original<object>()),
  useSavedThemes: () => state.themes,
}));
vi.mock("../../../model/backgroundLibrary", () => ({
  useBackgroundLibrary: () => ({ images: [] }),
  libraryImageSrc: () => "",
}));
vi.mock("../../../../../shared/ui/ConfirmDialog", () => ({
  useConfirm: () => ({ confirm: vi.fn(), dialog: null }),
}));
vi.mock("./SaveLookButton", () => ({
  SaveLookButton: () => createElement("button", { className: "theme-saved-add" }, "Save"),
}));

const container = document.createElement("div");
document.body.append(container);
const root = createRoot(container);
const appearance = { themeHue: 220, themeSaturation: 12 } as AppearanceSettings;
const primary = () =>
  container.querySelector<HTMLButtonElement>(".theme-saved-card [data-action-primary]")!;
const openMenu = () =>
  act(() =>
    container.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click(),
  );
const menuItem = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes(name),
  )!;

afterEach(() => {
  act(() => root.render(null));
  resetGeneratorSession();
  state.rename.mockClear();
  state.share.mockClear();
  state.themes = [{ id: "night", name: "Siyah Ufuk", createdAt: 1, updatedAt: 1, look: {} }];
});

it("blocks saved look application while an image change is pending", () => {
  act(() =>
    root.render(
      createElement(SavedThemes, {
        appearance: { ...appearance, chatBackgroundBusy: true } as AppearanceSettings,
      }),
    ),
  );
  expect(primary().getAttribute("aria-disabled")).toBe("true");
});

it("keeps the theme label and one actions menu button without a tooltip trigger", () => {
  act(() => root.render(createElement(SavedThemes, { appearance })));

  expect(primary().textContent).toBe("Siyah Ufuk");
  expect(
    Array.from(container.querySelectorAll(".theme-saved-actions button"), (button) =>
      button.getAttribute("aria-label"),
    ),
  ).toEqual(["More actions"]);
  // Only a truncated title may explain itself; the menu button has no tooltip.
  expect(container.querySelector(".theme-saved-actions [data-tooltip-owner]")).toBeNull();
});

it("renders every saved theme in one wrapping grid with the menu beside the title", () => {
  state.themes = Array.from({ length: 9 }, (_, index) => ({
    id: `look-${index}`,
    name: `Look ${index}`,
    createdAt: index,
    updatedAt: index,
    look: {},
  }));
  act(() => root.render(createElement(SavedThemes, { appearance })));

  const cards = container.querySelectorAll("ul.theme-saved > li.theme-saved-card");
  expect(cards).toHaveLength(9);
  expect(container.querySelector("[data-add]")).toBeNull();
  for (const card of cards) {
    const button = card.querySelector("[data-action-primary]")!;
    const menu = card.querySelector(".theme-saved-actions")!;
    // The menu is the primary button's sibling, so it never sits inside or over the title.
    expect(button.contains(menu)).toBe(false);
    expect(card.hasAttribute("data-has-menu")).toBe(true);
  }
  const themeControlsCss = readFileSync(
    "src/features/settings/ui/appearance/controls/ThemeControls.css",
    "utf8",
  );
  const grid = /\.theme-saved \{[^}]*\}/.exec(themeControlsCss)![0];
  expect(grid).toContain("display: grid");
  expect(grid).toContain("repeat(auto-fill, minmax(min(100%, 9.5rem), 1fr))");
  expect(themeControlsCss).not.toMatch(/\.theme-saved[^{]*\{[^}]*overflow-x/);
});

it("shows a quiet empty state and the save button only when asked", () => {
  state.themes = [];
  act(() => root.render(createElement(SavedThemes, { appearance, showSave: false })));
  expect(container.querySelector(".theme-saved")).toBeNull();
  expect(container.textContent).toContain(
    "Save your current look, or import one shared from the community.",
  );
  expect(container.querySelector(".theme-saved-add")).toBeNull();
  act(() => root.render(createElement(SavedThemes, { appearance })));
  expect(container.querySelector(".theme-saved-add")).not.toBeNull();
});

it("shares a saved theme from its menu", () => {
  act(() => root.render(createElement(SavedThemes, { appearance })));
  openMenu();
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim()),
  ).toEqual(["Share…", "Rename", "Update with current look", "Delete"]);
  act(() => menuItem("Share").click());
  expect(state.share).toHaveBeenCalledWith(state.themes[0]);
});

it.each([
  ["Siyah Ufuk", "Gece"],
  ["Other look", "Other look"],
])("renaming a saved theme tracks the name only when selected (%s)", async (selected, expected) => {
  writeGeneratorValue("selectedLookName", selected, "");
  act(() => root.render(createElement(SavedThemes, { appearance })));
  openMenu();
  act(() => menuItem("Rename").click());
  const input = document.querySelector<HTMLInputElement>("input[maxlength]")!;
  expect(input.value).toBe("Siyah Ufuk");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, "Gece");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(state.rename).toHaveBeenCalledWith("night", "Gece");
  expect(readGeneratorValue("selectedLookName", "")).toBe(expected);
});
