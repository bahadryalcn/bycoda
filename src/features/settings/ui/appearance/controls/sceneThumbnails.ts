import type { LiveBackground, LiveBackgroundColor } from "../../../model/liveBackground";
import { readLivePalette } from "../../live-background/palette";
import { createBackgroundRenderer } from "../../live-background/renderer";
import type { LiveBackgroundPalette } from "../../live-background/types";

const THUMB_SIZE = 120;
const STILL_TIME = 12;
const STILL_SIGNAL = { presence: 1 };
const MAX_CACHE_ENTRIES = 64;

const cache = new Map<string, string>();

function readPalette(host: HTMLElement, color: LiveBackgroundColor): LiveBackgroundPalette {
  const probe = document.createElement("span");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  host.appendChild(probe);
  try {
    return readLivePalette(probe, color);
  } finally {
    probe.remove();
  }
}

function cacheKey(effect: Exclude<LiveBackground, "none">, palette: LiveBackgroundPalette): string {
  return `${effect}|${palette.content}|${palette.accent}`;
}

export function readCachedSceneThumbnail(
  effect: Exclude<LiveBackground, "none">,
  host: HTMLElement,
  color: LiveBackgroundColor,
): string | null {
  const palette = readPalette(host, color);
  return cache.get(cacheKey(effect, palette)) ?? null;
}

/**
 * Renders one still frame of a live background into an offscreen canvas and immediately disposes
 * its renderer so the picker never keeps multiple WebGL contexts alive at once.
 */
export function renderSceneThumbnail(
  effect: Exclude<LiveBackground, "none">,
  host: HTMLElement,
  color: LiveBackgroundColor,
): string | null {
  if (typeof document === "undefined") return null;
  const palette = readPalette(host, color);
  const key = cacheKey(effect, palette);
  const existing = cache.get(key);
  if (existing) return existing;

  const canvas = document.createElement("canvas");
  canvas.width = THUMB_SIZE;
  canvas.height = THUMB_SIZE;
  const renderer = createBackgroundRenderer(effect, canvas, palette);
  if (!renderer) return null;

  try {
    renderer.resize(THUMB_SIZE, THUMB_SIZE, 1);
    renderer.draw(STILL_TIME, 0.016, STILL_SIGNAL);
    const dataUrl = canvas.toDataURL("image/png");
    if (!dataUrl || dataUrl === "data:,") return null;
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(key, dataUrl);
    return dataUrl;
  } catch {
    return null;
  } finally {
    renderer.dispose();
  }
}
