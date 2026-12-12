import { createStore } from "../../../shared/lib/store";
import {
  acceptAppearanceStorageChange,
  readAppearanceValue,
  writeAppearanceValue,
} from "./appearancePersistence";
import { APPEARANCE_RANGES } from "./themeRanges";

/**
 * "Panel and menu opacity": how much of the theme-tinted floating surface covers the frosted
 * blur behind menus, popovers, dialogs and floating panels (`--user-glass-opacity`). Unset follows
 * the theme (84% dark, 86% light); 100 paints those surfaces solid and drops the backdrop blur,
 * the cheapest setting for the GPU.
 */
export const GLASS_OPACITY_KEY = "bycoda.glassOpacity.v1";
export const GLASS_OPACITY_MIN = APPEARANCE_RANGES.glassOpacity.min;
export const GLASS_OPACITY_MAX = APPEARANCE_RANGES.glassOpacity.max;
export const GLASS_OPACITY_THEME_DEFAULT = { dark: 84, light: 86 } as const;

const listeners = createStore();
let watching = false;

/** A whole percent in range, or null when the stored value is missing or unusable. */
export function normalizeGlassOpacity(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(GLASS_OPACITY_MAX, Math.max(GLASS_OPACITY_MIN, Math.round(value)));
}

/** The chosen opacity in percent; null follows the theme. */
export function loadGlassOpacity(): number | null {
  try {
    const raw = readAppearanceValue(GLASS_OPACITY_KEY);
    return raw === null ? null : normalizeGlassOpacity(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function applyGlassOpacity(value: number | null): void {
  const next = normalizeGlassOpacity(value);
  const root = document.documentElement;
  if (next === null) root.style.removeProperty("--user-glass-opacity");
  else root.style.setProperty("--user-glass-opacity", `${next}%`);
  root.classList.toggle("glass-solid-overlay", next === GLASS_OPACITY_MAX);
}

function notify() {
  applyGlassOpacity(loadGlassOpacity());
  listeners.notify();
}

/** Saves a percent, or null to follow the theme again. */
export function saveGlassOpacity(value: number | null): boolean {
  const next = normalizeGlassOpacity(value);
  return writeAppearanceValue(
    GLASS_OPACITY_KEY,
    next === null ? null : JSON.stringify(next),
    "glass-opacity",
    notify,
  );
}

export function subscribeGlassOpacity(listener: () => void) {
  return listeners.subscribe(listener);
}

export function initGlassOpacity(): void {
  applyGlassOpacity(loadGlassOpacity());
  if (watching) return;
  watching = true;
  window.addEventListener("storage", (event) => {
    if (event.storageArea && event.storageArea !== localStorage) return;
    if (event.key !== GLASS_OPACITY_KEY && event.key !== null) return;
    acceptAppearanceStorageChange(GLASS_OPACITY_KEY);
    notify();
  });
}
