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
  apply: vi.fn(async () => "applied" as "applied" | "image-missing"),
  share: vi.fn(),
  confirm: vi.fn((_request: { onConfirm: () => void }) => Promise.resolve(true)),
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
  applySavedTheme: state.apply,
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
  useConfirm: () => ({ confirm: state.confirm, dialog: null }),
}));
vi.mock("./SaveLookButton", () => ({
  SaveLookButton: () => createElement("button", { className: "theme-saved-add" }, "Save"),
}));
vi.mock("../../../runtime/savedDesigns", () => ({
  applyDesign: vi.fn(),
  canRemoveApplied: () => false,
  exportDesign: vi.fn(),
  importDesign: vi.fn(),
  openSavedDesign: vi.fn(),
}));
vi.mock("./designSelection", () => ({ readSelection: () => "null", removeCurrentDesign: vi.fn() }));
const { SavedDesigns } = await import("./SavedDesigns");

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
  state.apply.mockReset();
  state.apply.mockResolvedValue("applied");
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

it("shows one studio toolbar and one empty state only when nothing is saved", () => {
  const studio = () =>
    createElement(SavedDesigns, {
      appearance,
      working: false,
      perform: async (action: () => Promise<unknown>) => void (await action()),
      onError: () => {},
      openDesign: async () => {},
    });
  const text = () => container.textContent ?? "";
  state.themes = [];
  act(() => root.render(studio()));
  expect(container.querySelectorAll(".studio-saved-toolbar")).toHaveLength(1);
  expect(container.querySelectorAll(".theme-saved-add")).toHaveLength(1);
  expect(text()).toContain("Import design");
  expect(text().match(/No saved designs/g)).toHaveLength(1);
  expect(container.querySelector("select, [role=combobox]")).toBeNull();

  // Saved themes alone: their grid, no empty state and no second Save button.
  state.themes = [{ id: "night", name: "Siyah Ufuk", createdAt: 1, updatedAt: 1, look: {} }];
  act(() => root.render(studio()));
  expect(text()).not.toContain("No saved designs");
  expect(container.querySelectorAll(".theme-saved-card")).toHaveLength(1);
  expect(container.querySelectorAll(".theme-saved-add")).toHaveLength(1);

  // A saved design gets its own card with its kind and an Open item in its menu.
  state.themes = [
    {
      id: "lake",
      name: "Lake",
      createdAt: 1,
      updatedAt: 1,
      look: {},
      creation: { kind: "scene", prompt: "waves" },
    } as (typeof state.themes)[number],
  ];
  act(() => root.render(studio()));
  expect(text()).not.toContain("No saved designs");
  const card = container.querySelector(".theme-saved-card")!;
  expect(card.textContent).toContain("Live scene");
  expect(card.querySelector('[aria-label="Apply Lake"]')).toBeTruthy();
  act(() => card.querySelector<HTMLButtonElement>('[aria-label="More actions Lake"]')!.click());
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim()),
  ).toEqual(["Open", "Rename", "Export", "Delete"]);
});

it("names a failed delete as a delete, not a save", () => {
  state.confirm.mockClear();
  act(() => root.render(createElement(SavedThemes, { appearance })));
  openMenu();
  act(() => menuItem("Delete").click());
  expect(() => state.confirm.mock.calls[0]![0].onConfirm()).toThrow("Could not delete the theme.");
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

it("updates selectedLookName only when a saved theme is applied, not when its media is missing", async () => {
  writeGeneratorValue("selectedLookName", "Previous Look", "");
  state.apply.mockResolvedValueOnce("image-missing");
  act(() => root.render(createElement(SavedThemes, { appearance })));
  await act(async () => {
    primary().click();
  });
  expect(container.textContent).toContain(
    "Saved media is missing. Your current design is unchanged.",
  );
  expect(readGeneratorValue("selectedLookName", "")).toBe("Previous Look");

  state.apply.mockResolvedValueOnce("applied");
  await act(async () => {
    primary().click();
  });
  expect(readGeneratorValue("selectedLookName", "")).toBe("Siyah Ufuk");
});
