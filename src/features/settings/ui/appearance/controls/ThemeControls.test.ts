// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { StateLadder } from "./StateLadder";
import { ToneSliders } from "./ToneSliders";
import { themeSuggestionFailureDetail } from "./themeSuggestionRequest";
import { ThemeSection } from "../sections/ThemeSection";
import { loadInteractionTint, saveInteractionTint } from "../../../model/interactionTint";
import type { AppearanceSettings } from "../../useAppearanceSettings";

const bridge = vi.hoisted(() => ({ importLook: vi.fn(), share: vi.fn() }));
vi.mock("../community/shareBridge", () => ({
  openImportAppearance: bridge.importLook,
  openShareAppearance: bridge.share,
}));
vi.mock("../../../model/backgroundLibrary", () => ({
  useBackgroundLibrary: () => ({ images: [] }),
  libraryImageSrc: () => "",
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("docks the preview beside four groups and imports from the Saved themes header", async () => {
  localStorage.clear();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const appearance = {
    themePreference: "system",
    themeHue: 216,
    themeSaturation: 20,
    themeDarkLightness: 8,
    accentColor: null,
    chatBackgroundScope: "empty",
    chatBackgroundPath: null,
    chatBackgroundBusy: false,
    preferences: {
      accentReadability: "auto",
      surfaceContrast: 125,
      canvasBackground: "tinted",
    },
    onThemePreference: vi.fn(),
    onTint: vi.fn(),
    onDarkLightness: vi.fn(),
    onAccentColor: vi.fn(),
    onPreferences: vi.fn(),
  } as unknown as AppearanceSettings;
  try {
    await act(async () => root.render(createElement(ThemeSection, { appearance })));
    const dock = host.querySelector("[data-appearance-preview-dock]")!;
    expect(dock.querySelector(".theme-preview")).not.toBeNull();
    // The palettes row holds only the cards; the preview lives in the dock alone.
    expect(host.querySelector("#setting-theme-palettes .theme-preview")).toBeNull();
    expect(
      Array.from(host.querySelectorAll(".settings-section-title"), (title) => title.textContent),
    ).toEqual(["Theme", "Saved themes", "Tone", "Interaction states"]);
    for (const id of [
      "theme",
      "theme-palettes",
      "accent-color",
      "canvas-background",
      "saved-themes",
      "hue",
      "saturation",
      "surface-contrast",
      "interaction-tint",
      "interaction-strength",
    ])
      expect(host.querySelector(`[data-setting-id="${id}"]`), id).not.toBeNull();
    const saved = host.querySelector('[data-setting-id="saved-themes"]')!;
    expect(saved.querySelector(".settings-group-action .theme-saved-add")).not.toBeNull();
    expect(saved.querySelector(".theme-saved-panel .theme-saved-add")).toBeNull();
    const importButton = [
      ...saved.querySelectorAll<HTMLButtonElement>(".settings-group-action button"),
    ].find((button) => button.textContent?.trim() === "Import")!;
    await act(async () => importButton.click());
    expect(bridge.importLook).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

describe("theme generation failure detail", () => {
  it("keeps the Host's reason as one short line and drops empty ones", () => {
    expect(
      themeSuggestionFailureDetail(
        new Error("Selected model does not support text actions.\n  Choose a supported model."),
      ),
    ).toBe("Selected model does not support text actions. Choose a supported model.");
    expect(themeSuggestionFailureDetail("  Local host unavailable ")).toBe(
      "Local host unavailable",
    );
    expect(themeSuggestionFailureDetail(new Error("x".repeat(400)))).toHaveLength(160);
    expect(themeSuggestionFailureDetail(new Error(""))).toBe("");
    expect(themeSuggestionFailureDetail(undefined)).toBe("");
    expect(themeSuggestionFailureDetail({ code: 7 })).toBe("");
  });
});

it("labels tone sliders and shows depth in dark mode", async () => {
  localStorage.setItem("bycoda.colorScheme", "dark");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const appearance = {
    themeHue: 216,
    themeSaturation: 20,
    themeDarkLightness: 8,
    preferences: { surfaceContrast: 125 },
    onTint: vi.fn(),
    onDarkLightness: vi.fn(),
    onPreferences: vi.fn(),
  } as unknown as AppearanceSettings;
  try {
    await act(async () => root.render(createElement(ToneSliders, { appearance })));
    expect(host.querySelector("#setting-surface-contrast")).not.toBeNull();
    expect(host.textContent).toContain("125%");
    expect(host.textContent).toContain("216°");
    expect(host.querySelector("#setting-hue")).not.toBeNull();
    expect(host.querySelector("#setting-saturation")).not.toBeNull();
    expect(host.querySelector("#setting-dark-lightness")).not.toBeNull();
    // Background tone moved to the Theme group; Tone holds only the sliders, with one reset.
    expect(host.querySelector("#setting-canvas-background")).toBeNull();
    expect(host.querySelector(".settings-section-title")?.textContent).toBe("Tone");
    const reset = host.querySelector<HTMLButtonElement>(".settings-group-heading .settings-reset")!;
    await act(async () => reset.click());
    expect(appearance.onTint).toHaveBeenCalledWith(216, 24);
    expect(appearance.onDarkLightness).toHaveBeenCalledWith(7);
    expect(appearance.onPreferences).toHaveBeenCalledWith({ surfaceContrast: 100 });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  }
});

it("toggles accent readability and keeps its search anchor", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onPreferences = vi.fn();
  const appearance = {
    themePreference: "dark",
    themeHue: 216,
    themeSaturation: 20,
    themeDarkLightness: 8,
    accentColor: null,
    chatBackgroundPath: null,
    preferences: { accentReadability: "auto", surfaceContrast: 125, canvasBackground: "tinted" },
    onAccentColor: vi.fn(),
    onPreferences,
  } as unknown as AppearanceSettings;
  try {
    await act(async () => root.render(createElement(ThemeSection, { appearance })));
    const strong = [
      ...host.querySelectorAll<HTMLButtonElement>('#setting-accent-readability [role="radio"]'),
    ].find((radio) => radio.textContent === "Strong")!;
    expect(strong.getAttribute("aria-checked")).toBe("false");
    await act(async () => strong.click());
    expect(onPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ accentReadability: "strong" }),
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("saves interaction source, clamps strength and opens the custom picker", async () => {
  localStorage.clear();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(StateLadder)));
    expect(host.querySelector("#setting-interaction-tint")).not.toBeNull();
    expect(host.querySelector("#setting-interaction-strength")).not.toBeNull();
    expect(host.querySelector(".settings-reset")).toBeNull();
    const custom = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "Custom",
    )!;
    await act(async () => custom.click());
    expect(loadInteractionTint().source).toBe("custom");
    // One reset on the Interaction states group heading, none on the rows.
    expect(host.querySelectorAll(".settings-reset")).toHaveLength(1);
    expect(host.querySelector(".settings-group-heading .settings-reset")).not.toBeNull();
    const color = document.querySelector<HTMLInputElement>('input[aria-label="Hex color"]')!;
    expect(color).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(color, "#123456");
      color.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(loadInteractionTint().customColor).toBe("#123456");
    await act(async () => {
      saveInteractionTint({ source: "custom", customColor: "#123456", strength: 300 });
    });
    expect(loadInteractionTint()).toEqual({
      source: "custom",
      customColor: "#123456",
      strength: 200,
    });
    await act(async () => {
      saveInteractionTint({ source: "theme", customColor: null, strength: 1 });
    });
    expect(loadInteractionTint().strength).toBe(50);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
