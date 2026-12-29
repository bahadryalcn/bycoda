import { invoke, isTauri } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

/** Font families installed on this computer; `monospace` is the subset for code and terminal. */
export type InstalledFonts = {
  status: "loading" | "ready" | "unavailable" | "error";
  all: string[];
  monospace: string[];
};

const LOADING: InstalledFonts = { status: "loading", all: [], monospace: [] };
let snapshot = LOADING;
let started = false;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

type LocalFontsWindow = Window & {
  queryLocalFonts?: () => Promise<readonly { family: string }[]>;
};

/** The desktop app lists fonts natively; a Chromium browser build uses the Local Font Access API. */
async function readFamilies(): Promise<string[]> {
  if (isTauri()) return invoke<string[]>("system_fonts_list");
  const query = (window as LocalFontsWindow).queryLocalFonts;
  if (typeof query !== "function") return [];
  const fonts = await query.call(window);
  return [...new Set(fonts.map((font) => font.family))]
    .filter((family) => !family.startsWith("."))
    .sort((left, right) => left.localeCompare(right));
}

const PROBE_GLYPHS = ["i", "M", "W", "0", "@", ".", " "] as const;

/** Equal advances for narrow and wide glyphs mark a fixed-pitch face. */
export function isMonospaceFamily(
  family: string,
  measure: (font: string, glyph: string) => number,
): boolean {
  const font = `32px "${family}", monospace`;
  const widths = PROBE_GLYPHS.map((glyph) => measure(font, glyph));
  const reference = widths[0]!;
  return reference > 0 && widths.every((width) => Math.abs(width - reference) < 0.01);
}

function canvasMeasure(): ((font: string, glyph: string) => number) | undefined {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return undefined;
  return (font, glyph) => {
    context.font = font;
    return context.measureText(glyph).width;
  };
}

function publish(next: InstalledFonts) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function loadFamilies(): Promise<void> {
  if (inFlight) return inFlight;
  if (snapshot.status === "ready") return Promise.resolve();
  if (snapshot.status !== "loading") publish(LOADING);
  const run = readFamilies()
    .then(
      (all) => {
        const measure = canvasMeasure();
        publish({
          status: all.length > 0 ? "ready" : "unavailable",
          all,
          monospace: measure ? all.filter((family) => isMonospaceFamily(family, measure)) : all,
        });
      },
      () => publish({ status: "error", all: [], monospace: [] }),
    )
    .finally(() => {
      if (inFlight === run) inFlight = null;
    });
  inFlight = run;
  return run;
}

function startLoading() {
  if (started) return;
  started = true;
  void loadFamilies();
}

/** User-triggered retry shared across all subscribers; retains cached fonts once loaded. */
export function retryInstalledFonts(): Promise<void> {
  started = true;
  return loadFamilies();
}

function subscribe(listener: () => void) {
  startLoading();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Installed families, listed once per app run on first use. */
export function useInstalledFonts(): InstalledFonts {
  return useSyncExternalStore(subscribe, () => snapshot);
}
