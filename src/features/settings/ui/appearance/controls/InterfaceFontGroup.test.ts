// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_HUE_DEFAULT,
  THEME_SATURATION_DEFAULT,
} from "../../../model/appearance";
import {
  APPEARANCE_DEFAULTS,
  TEXT_COLOR_CUSTOM_DEFAULT,
  TEXT_COLOR_DEFAULT,
  type AppearancePreferences,
} from "../../../model/appearancePreferences";
import { deriveThemeTextSurfaces, resolveTextInk } from "../../../model/textInk";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { TypographySection } from "../sections/TypographySection";
import { InterfaceFontGroup } from "./InterfaceFontGroup";
import { TypographySpecimenDock } from "./TypographyPreview";

const pickerChange = vi.hoisted(() => ({ current: null as ((hex: string) => void) | null }));
vi.mock("../../../../../shared/ui/ColorPickerPopover", () => ({
  ColorPickerPopover: ({ onChange }: { onChange: (hex: string) => void }) => {
    pickerChange.current = onChange;
    return createElement("div", { "data-testid": "color-picker" });
  },
}));
vi.mock("../../../../../shared/ui/Popover", () => ({
  Popover: ({ children, onDismiss }: { children: unknown; onDismiss: () => void }) =>
    createElement(
      "div",
      { "data-testid": "popover" },
      children as never,
      createElement("button", { type: "button", "data-testid": "dismiss", onClick: onDismiss }),
    ),
}));
vi.mock("./FontPicker", () => ({
  FontPicker: ({ label, value }: { label: string; value: string }) =>
    createElement("button", { type: "button", "aria-label": `${label}: ${value}` }, value),
}));

const container = document.createElement("div");
document.body.append(container);
const root = createRoot(container);

function makeAppearance(
  overrides: Partial<AppearanceSettings> = {},
  prefOverrides: Partial<AppearancePreferences> = {},
) {
  const onPreferences = vi.fn();
  const preferences: AppearancePreferences = {
    ...APPEARANCE_DEFAULTS,
    ...prefOverrides,
  };
  const appearance = {
    preferences,
    onPreferences,
    themePreference: "dark",
    themeHue: THEME_HUE_DEFAULT,
    themeSaturation: THEME_SATURATION_DEFAULT,
    themeDarkLightness: THEME_DARK_LIGHTNESS_DEFAULT,
    ...overrides,
  } as unknown as AppearanceSettings;
  return { appearance, onPreferences };
}

function renderGroup(appearance: AppearanceSettings) {
  act(() => root.render(createElement(InterfaceFontGroup, { appearance })));
}

function row(id: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[data-setting-id="${id}"]`);
  if (!el) throw new Error(`Missing setting row ${id}`);
  return el;
}

function radioByLabel(scope: ParentNode, label: string): HTMLElement {
  const match = Array.from(scope.querySelectorAll<HTMLElement>('[role="radio"]')).find(
    (node) => node.textContent === label,
  );
  if (!match) throw new Error(`Missing radio "${label}"`);
  return match;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

afterEach(() => {
  act(() => root.render(null));
  pickerChange.current = null;
  document.documentElement.classList.remove("theme-light");
});

describe("InterfaceFontGroup", () => {
  it("edits and resets interfaceTextSize via NumberField and row reset", () => {
    const { appearance, onPreferences } = makeAppearance();
    renderGroup(appearance);

    const fontRow = row("interface-font");
    expect(fontRow.querySelector('button[aria-label^="Interface font:"]')).not.toBeNull();

    const sizeRow = row("interface-text-size");
    const input = sizeRow.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(input.min).toBe("11");
    expect(input.max).toBe("20");
    expect(input.step).toBe("1");
    expect(input.value).toBe("14");

    act(() => setInputValue(input, "16"));
    expect(onPreferences).toHaveBeenLastCalledWith({
      ...APPEARANCE_DEFAULTS,
      interfaceTextSize: 16,
    });

    // Re-render with modified size and click the row reset button.
    const modified = makeAppearance({}, { interfaceTextSize: 16 });
    renderGroup(modified.appearance);
    const resetBtn = row("interface-text-size").querySelector<HTMLButtonElement>(
      'button[aria-label="Restore default"]',
    )!;
    expect(resetBtn).not.toBeNull();
    act(() => resetBtn.click());
    expect(modified.onPreferences).toHaveBeenCalledWith({
      ...APPEARANCE_DEFAULTS,
      interfaceTextSize: APPEARANCE_DEFAULTS.interfaceTextSize,
    });
  });

  it("switches textColor theme -> neutral -> custom, updates custom color, and resets row and group", () => {
    const initial = makeAppearance();
    renderGroup(initial.appearance);

    const colorRow = row("interface-text-color");
    act(() => radioByLabel(colorRow, "Neutral").click());
    expect(initial.onPreferences).toHaveBeenCalledWith({
      ...APPEARANCE_DEFAULTS,
      textColor: "neutral",
    });

    const neutral = makeAppearance({}, { textColor: "neutral" });
    renderGroup(neutral.appearance);
    act(() => radioByLabel(row("interface-text-color"), "Custom").click());
    expect(neutral.onPreferences).toHaveBeenCalledWith({
      ...APPEARANCE_DEFAULTS,
      textColor: "custom",
    });

    const custom = makeAppearance({}, { textColor: "custom" });
    renderGroup(custom.appearance);
    const swatch = row("interface-text-color").querySelector<HTMLButtonElement>(
      'button[aria-label="Custom color"]',
    )!;
    expect(swatch).not.toBeNull();
    act(() => swatch.click());
    expect(container.querySelector('[data-testid="color-picker"]')).not.toBeNull();
    act(() => pickerChange.current!("#22aa88"));
    expect(custom.onPreferences).toHaveBeenCalledWith({
      ...APPEARANCE_DEFAULTS,
      textColor: "custom",
      textColorCustom: "#22aa88",
    });

    // Row reset restores textColor to default ("theme").
    const rowReset = row("interface-text-color").querySelector<HTMLButtonElement>(
      'button[aria-label="Restore default"]',
    )!;
    act(() => rowReset.click());
    expect(custom.onPreferences).toHaveBeenLastCalledWith({
      ...APPEARANCE_DEFAULTS,
      textColor: TEXT_COLOR_DEFAULT,
    });

    // Group reset restores interfaceFont, interfaceTextSize, textColor and textColorCustom.
    const dirtyGroup = makeAppearance(
      {},
      {
        interfaceFont: "Georgia",
        interfaceTextSize: 15,
        textColor: "custom",
        textColorCustom: "#22aa88",
      },
    );
    renderGroup(dirtyGroup.appearance);
    const groupReset = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reset interface font"]',
    )!;
    expect(groupReset).not.toBeNull();
    act(() => groupReset.click());
    expect(dirtyGroup.onPreferences).toHaveBeenCalledWith({
      ...APPEARANCE_DEFAULTS,
      interfaceFont: APPEARANCE_DEFAULTS.interfaceFont,
      interfaceTextSize: APPEARANCE_DEFAULTS.interfaceTextSize,
      textColor: TEXT_COLOR_DEFAULT,
      textColorCustom: TEXT_COLOR_CUSTOM_DEFAULT,
    });
  });

  it("displays the contrast-guarded resolved ink on the swatch rather than an unreadable raw seed", () => {
    // Pure black seed on a dark theme must be lifted by resolveTextInk to a readable ink.
    const darkUnreadable = "#000000";
    const { appearance } = makeAppearance(
      { themePreference: "dark" },
      { textColor: "custom", textColorCustom: darkUnreadable },
    );
    renderGroup(appearance);

    const surfaces = deriveThemeTextSurfaces({
      hue: appearance.themeHue,
      saturation: appearance.themeSaturation,
      darkLightness: appearance.themeDarkLightness,
      canvasBackground: appearance.preferences.canvasBackground,
      surfaceContrast: appearance.preferences.surfaceContrast,
    });
    const expectedDark = resolveTextInk({
      source: "custom",
      customColor: darkUnreadable,
      scheme: "dark",
      canvasHex: surfaces.dark.canvasHex,
      cardHex: surfaces.dark.cardHex,
      contrast: appearance.preferences.contrast,
    })!;

    const swatch = row("interface-text-color").querySelector<HTMLButtonElement>(
      'button[aria-label="Custom color"]',
    )!;
    const dot = swatch.querySelector<HTMLElement>("span[style]")!;
    expect(dot.style.getPropertyValue("--surface-user-color")).toBe(expectedDark.hex);
    expect(expectedDark.hex).not.toBe(darkUnreadable);
    expect(expectedDark.contrastOnCanvas).toBeGreaterThanOrEqual(4.5);
    expect(expectedDark.contrastOnCard).toBeGreaterThanOrEqual(4.5);

    // Pure white seed on a light theme must be darkened by resolveTextInk.
    const lightUnreadable = "#ffffff";
    const lightCase = makeAppearance(
      { themePreference: "light" },
      { textColor: "custom", textColorCustom: lightUnreadable },
    );
    renderGroup(lightCase.appearance);
    const expectedLight = resolveTextInk({
      source: "custom",
      customColor: lightUnreadable,
      scheme: "light",
      canvasHex: surfaces.light.canvasHex,
      cardHex: surfaces.light.cardHex,
      contrast: lightCase.appearance.preferences.contrast,
    })!;
    const lightDot = row("interface-text-color")
      .querySelector<HTMLButtonElement>('button[aria-label="Custom color"]')!
      .querySelector<HTMLElement>("span[style]")!;
    expect(lightDot.style.getPropertyValue("--surface-user-color")).toBe(expectedLight.hex);
    expect(expectedLight.hex).not.toBe(lightUnreadable);
    expect(expectedLight.contrastOnCanvas).toBeGreaterThanOrEqual(4.5);
    expect(expectedLight.contrastOnCard).toBeGreaterThanOrEqual(4.5);
  });
});

describe("TypographySection and TypographySpecimenDock", () => {
  it("renders all three groups beside one unified specimen dock with Canvas, Card, contrast badge, and required selectors", () => {
    const { appearance } = makeAppearance(
      { themePreference: "dark" },
      {
        interfaceFont: "Georgia",
        interfaceTextSize: 15,
        textColor: "custom",
        textColorCustom: "#3b82f6",
        codeSize: 14,
        terminalSize: 13,
      },
    );
    act(() => root.render(createElement(TypographySection, { appearance })));

    const dock = container.querySelector("[data-appearance-preview-dock]");
    expect(dock).not.toBeNull();
    expect(dock!.querySelector("[data-typography-specimen-dock]")).not.toBeNull();
    expect(dock!.querySelector(".font-specimen")).not.toBeNull();
    expect(dock!.querySelector('[data-surface="canvas"]')).not.toBeNull();
    expect(dock!.querySelector('[data-surface="card"]')).not.toBeNull();
    expect(dock!.querySelector(".code-sample")).not.toBeNull();
    expect(dock!.querySelector(".terminal-sample code")).not.toBeNull();

    const contrastBadge = dock!.querySelector("[data-typography-contrast]")!;
    expect(contrastBadge).not.toBeNull();
    expect(contrastBadge.textContent).toMatch(/^\d+\.\d:1, AA{1,2}$/);
    expect(dock!.textContent).toContain("Georgia");
    expect(dock!.textContent).toContain("15px");

    // Code font and Terminal drop repeated group prefixes while keeping full accessible control names.
    const rowTitle = (id: string) =>
      container.querySelector(`[data-setting-id="${id}"] .settings-row-title`)?.textContent;
    expect(rowTitle("code-font-size")).toBe("Size");
    expect(rowTitle("code-theme")).toBe("Theme");
    expect(rowTitle("terminal-font-size")).toBe("Size");
    expect(rowTitle("terminal-font-weight")).toBe("Weight");
    expect(rowTitle("terminal-line-height")).toBe("Line spacing");
    expect(container.querySelector('input[aria-label="Code font size"]')).not.toBeNull();
    expect(container.querySelector('[role="radiogroup"][aria-label="Code theme"]')).not.toBeNull();
    expect(
      container.querySelector('[role="radiogroup"][aria-label="Terminal font weight"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[role="radiogroup"][aria-label="Terminal line spacing"]'),
    ).not.toBeNull();
  });

  it("shows a live theme contrast readout when textColor is theme", () => {
    const { appearance } = makeAppearance({ themePreference: "light" }, { textColor: "theme" });
    act(() => root.render(createElement(TypographySpecimenDock, { appearance })));
    const contrastBadge = container.querySelector("[data-typography-contrast]")!;
    expect(contrastBadge.textContent).toMatch(/^\d+\.\d:1, AA{1,2}$/);
  });
});
