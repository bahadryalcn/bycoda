import { createStore } from "../../../shared/lib/store";
import {
  acceptAppearanceStorageChange,
  readAppearanceValue,
  writeAppearanceValue,
} from "./appearancePersistence";
import { APPEARANCE_RANGES } from "./themeRanges";

/**
 * "Panel and menu blur": the frosted blur behind menus, popovers, dialogs and floating panels
 * (`--glass-blur`). Unset follows the theme (12px dark, 8px light); 0 drops the floating glass
 * filter without changing the selected opacity.
 */
export const GLASS_BLUR_KEY = "bycoda.glassBlur.v1";
export const GLASS_BLUR_MIN = APPEARANCE_RANGES.glassBlur.min;
export const GLASS_BLUR_MAX = APPEARANCE_RANGES.glassBlur.max;
export const GLASS_BLUR_THEME_DEFAULT = { dark: 12, light: 8 } as const;

const listeners = createStore();
let watching = false;

/** A whole number in range, or null when the stored value is missing or unusable. */
export function normalizeGlassBlur(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(GLASS_BLUR_MAX, Math.max(GLASS_BLUR_MIN, Math.round(value)));
}

/** The chosen blur in px; null follows the theme. */
export function loadGlassBlur(): number | null {
  try {
    const raw = readAppearanceValue(GLASS_BLUR_KEY);
    return raw === null ? null : normalizeGlassBlur(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function applyGlassBlur(value: number | null): void {
  const next = normalizeGlassBlur(value);
  const root = document.documentElement;
  if (next === null) root.style.removeProperty("--user-glass-blur");
  else root.style.setProperty("--user-glass-blur", `${next}px`);
  root.classList.toggle("glass-blur-off", next === 0);
}

function notify() {
  applyGlassBlur(loadGlassBlur());
  listeners.notify();
}

/** Saves a px value, or null to follow the theme again. */
export function saveGlassBlur(value: number | null): boolean {
  const next = normalizeGlassBlur(value);
  return writeAppearanceValue(
    GLASS_BLUR_KEY,
    next === null ? null : JSON.stringify(next),
    "glass-blur",
    notify,
  );
}

export function subscribeGlassBlur(listener: () => void) {
  return listeners.subscribe(listener);
}

export function initGlassBlur(): void {
  applyGlassBlur(loadGlassBlur());
  if (watching) return;
  watching = true;
  window.addEventListener("storage", (event) => {
    if (event.storageArea && event.storageArea !== localStorage) return;
    if (event.key !== GLASS_BLUR_KEY && event.key !== null) return;
    acceptAppearanceStorageChange(GLASS_BLUR_KEY);
    notify();
  });
}
