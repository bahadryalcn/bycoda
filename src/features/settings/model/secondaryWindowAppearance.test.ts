// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { APPEARANCE_DEFAULTS, saveAppearancePreferences } from "./appearancePreferences";
import { saveThemePreference } from "./appearance";
import { contrastRatio } from "./accentContrast";
import { bootSecondaryWindowAppearance } from "./secondaryWindowAppearance";
import { TEXT_INK_MIN_CONTRAST } from "./textInk";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ setTheme: vi.fn(async () => {}) }),
}));

beforeEach(() => {
  localStorage.clear();
  document.documentElement.style.cssText = "";
  document.documentElement.className = "";
  delete document.documentElement.dataset.textColor;
  delete document.documentElement.dataset.textColorCustom;
});

it("uses the same appearance bootstrap in every secondary-window entry", () => {
  const entries = [
    "../../host-tools/desktopControlWindowMain.tsx",
    "../../permissions/ui/permissionHelperMain.tsx",
    "../../quick-composer/main.tsx",
    "../../voice/voiceOverlayMain.tsx",
  ];

  for (const path of entries) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    expect(source, path).toContain("bootSecondaryWindowAppearance()");
    expect(source, path).not.toMatch(
      /SCHEME_CHANGE_EVENT|subscribeThemeStorage|watchSystemColorScheme/,
    );
  }
});

it("applies interfaceTextSize and contrast-safe textColor on secondary window boot and scheme switch", () => {
  saveThemePreference("dark");
  saveAppearancePreferences({
    ...APPEARANCE_DEFAULTS,
    interfaceTextSize: 16,
    textColor: "custom",
    textColorCustom: "#3b82f6",
  });

  const reapply = bootSecondaryWindowAppearance();
  const root = document.documentElement;
  expect(root.style.getPropertyValue("--ui-type-scale")).toBe(String(16 / 14));
  expect(root.dataset.textColor).toBe("custom");
  const darkInk = root.style.getPropertyValue("--ui-text-ink");
  expect(darkInk).toMatch(/^#[0-9a-f]{6}$/);
  expect(contrastRatio(darkInk, "#000000")).toBeGreaterThanOrEqual(TEXT_INK_MIN_CONTRAST);

  saveThemePreference("light");
  reapply();
  const lightInk = root.style.getPropertyValue("--ui-text-ink");
  expect(lightInk).toMatch(/^#[0-9a-f]{6}$/);
  expect(lightInk).not.toBe(darkInk);
  expect(contrastRatio(lightInk, "#ffffff")).toBeGreaterThanOrEqual(TEXT_INK_MIN_CONTRAST);
});
