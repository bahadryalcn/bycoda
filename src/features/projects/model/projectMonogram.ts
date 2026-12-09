import { useSyncExternalStore } from "react";
import { projectKey, projectName } from "../../../shared/lib/paths";
import { loadTabGroupLabels, resolveTabGroupLabel } from "../../workspace/public/tabGroups";
import { loadProjectGroups } from "./projectGroups";
import { knownProjectPaths } from "./recents";

export const MONOGRAM_GRID = 22;

export type ProjectMonogram = {
  /** Normalized lookup seed. */
  seed: string;
  /** Always-uppercase two-character code (or one character for single-letter names). */
  code: string;
  /** First displayed character (uppercase). */
  firstChar: string;
  /** Second displayed character (always uppercase). */
  secondChar: string;
  /** Outer silhouette index (0..MONOGRAM_SILHOUETTES.length - 1). */
  shapeIndex: number;
  /** SVG path string for the outer frame on the 22x22 canvas. */
  shapePath: string;
  /** Primary hue angle in degrees (0..359). */
  hue: number;
  /** Solid vivid single-color background fill (WCAG-readable against pure white ink). */
  fill: string;
  /** Pure white text ink color. */
  ink: string;
  /** Font size on the 22x22 canvas, scaled to character widths and silhouette tightness so text never crowds edges. */
  fontSize: number;
  /** Letter spacing on the 22x22 canvas. */
  letterSpacing: string;
  /** Verified WCAG 2.1 contrast ratio between `fill` and `ink`. */
  contrastRatio: number;
};

type Hsl = readonly [number, number, number];

/** Eight distinct architectural silhouettes filling the 22x22 viewBox edge-to-edge. */
export const MONOGRAM_SILHOUETTES = [
  // 0: Chamfered top-right (chip cut)
  "M4.2 0.6 H14.8 L21.4 7.2 V17.8 A3.6 3.6 0 0 1 17.8 21.4 H4.2 A3.6 3.6 0 0 1 0.6 17.8 V4.2 A3.6 3.6 0 0 1 4.2 0.6 Z",
  // 1: Circle
  "M11 0.5 A10.5 10.5 0 1 1 10.99 0.5 Z",
  // 2: Diagonal leaf
  "M7.4 0.6 H18.6 A2.8 2.8 0 0 1 21.4 3.4 V14.6 A6.8 6.8 0 0 1 14.6 21.4 H3.4 A2.8 2.8 0 0 1 0.6 18.6 V7.4 A6.8 6.8 0 0 1 7.4 0.6 Z",
  // 3: Soft octagon
  "M6.4 0.6 H15.6 L21.4 6.4 V15.6 L15.6 21.4 H6.4 L0.6 15.6 V6.4 Z",
  // 4: Squircle
  "M5.4 0.6 H16.6 A4.8 4.8 0 0 1 21.4 5.4 V16.6 A4.8 4.8 0 0 1 16.6 21.4 H5.4 A4.8 4.8 0 0 1 0.6 16.6 V5.4 A4.8 4.8 0 0 1 5.4 0.6 Z",
  // 5: Reverse diagonal leaf
  "M3.4 0.6 H14.6 A6.8 6.8 0 0 1 21.4 7.4 V18.6 A2.8 2.8 0 0 1 18.6 21.4 H7.4 A6.8 6.8 0 0 1 0.6 14.6 V3.4 A2.8 2.8 0 0 1 3.4 0.6 Z",
  // 6: Arch dome
  "M11 0.6 A10.4 10.4 0 0 1 21.4 11 V17.8 A3.6 3.6 0 0 1 17.8 21.4 H4.2 A3.6 3.6 0 0 1 0.6 17.8 V11 A10.4 10.4 0 0 1 11 0.6 Z",
  // 7: Chamfered bottom-left
  "M4.2 0.6 H17.8 A3.6 3.6 0 0 1 21.4 4.2 V17.8 A3.6 3.6 0 0 1 17.8 21.4 H7.2 L0.6 14.8 V4.2 A3.6 3.6 0 0 1 4.2 0.6 Z",
] as const;

/** Twelve curated vivid single-color hues — zero washed-out pastels, all crisp against pure white ink. */
const SOLID_PALETTE: readonly Hsl[] = [
  [218, 82, 42], // Cobalt blue
  [152, 78, 30], // Emerald green
  [348, 80, 43], // Crimson rose
  [262, 76, 48], // Royal violet
  [196, 84, 34], // Ocean cyan
  [16, 84, 42], // Vermilion orange
  [292, 70, 42], // Orchid purple
  [174, 82, 29], // Deep teal
  [32, 86, 37], // Warm amber-copper
  [238, 76, 50], // Indigo
  [326, 76, 42], // Magenta berry
  [92, 68, 30], // Forest moss
];

const FALLBACK_SUFFIXES = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const WHITE_HSL: Hsl = [0, 0, 100];
/** Circle, octagon and arch dome have tighter corner diagonal clearance than squircle/leaf. */
const TIGHT_SHAPES = new Set([1, 3, 6]);
const EXTRA_WIDE_CHARS = new Set(["M", "W"]);
const WIDE_CHARS = new Set(["G", "O", "Q", "D", "H", "N", "U", "K", "A", "B", "R"]);
const NARROW_CHARS = new Set(["I", "J", "L", "1", "F", "T"]);

function fnv1a(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function hslToRgb([hue, saturation, lightness]: Hsl): readonly [number, number, number] {
  const h = ((hue % 360) + 360) % 360;
  const s = Math.max(0, Math.min(100, saturation)) / 100;
  const l = Math.max(0, Math.min(100, lightness)) / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

function relativeLuminance([r, g, b]: readonly [number, number, number]): number {
  const channel = (value: number) =>
    value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2.1 contrast ratio between two HSL colors (1..21). */
export function hslContrastRatio(a: Hsl, b: Hsl): number {
  const la = relativeLuminance(hslToRgb(a));
  const lb = relativeLuminance(hslToRgb(b));
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function formatHsl([hue, saturation, lightness]: Hsl): string {
  const h = ((Math.round(hue) % 360) + 360) % 360;
  return `hsl(${h}, ${Math.round(saturation)}%, ${Math.round(lightness)}%)`;
}

/** Extract a 0..359 hue angle from a CSS hex, hsl(), or rgb() color string. */
export function extractHueFromColor(color: string | null | undefined): number | null {
  if (!color) return null;
  const trimmed = color.trim();
  const hslMatch = /^hsla?\(\s*(-?\d+(?:\.\d+)?)/i.exec(trimmed);
  if (hslMatch) {
    const angle = Number(hslMatch[1]);
    return Number.isFinite(angle) ? ((Math.round(angle) % 360) + 360) % 360 : null;
  }

  let r: number;
  let g: number;
  let b: number;
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (hexMatch) {
    const raw = hexMatch[1];
    const full = raw.length === 3 ? `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}` : raw;
    r = parseInt(full.slice(0, 2), 16) / 255;
    g = parseInt(full.slice(2, 4), 16) / 255;
    b = parseInt(full.slice(4, 6), 16) / 255;
  } else {
    const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(trimmed);
    if (!rgbMatch) return null;
    r = Number(rgbMatch[1]) / 255;
    g = Number(rgbMatch[2]) / 255;
    b = Number(rgbMatch[3]) / 255;
  }

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) return 210;
  let hue: number;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return ((Math.round(hue * 60) % 360) + 360) % 360;
}

function splitNameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^a-zA-Z0-9çğıöşüÇĞİÖŞÜ]+/)
    .filter(Boolean);
}

function upperLetter(char: string): string {
  // Keep ASCII `i` -> `I` for repo identifiers while preserving Turkish letters like ş/ğ/ç/ö/ü.
  return char === "i" ? "I" : char.toLocaleUpperCase("en-US");
}

function monogramCandidates(name: string): readonly [string, string][] {
  const tokens = splitNameTokens(name);
  const candidates: [string, string][] = [];
  const push = (a: string, b: string) => {
    const pair: [string, string] = [upperLetter(a), b ? upperLetter(b) : ""];
    if (!candidates.some(([ca, cb]) => ca === pair[0] && cb === pair[1])) {
      candidates.push(pair);
    }
  };

  if (tokens.length >= 2) {
    push(tokens[0][0], tokens[1][0]);
    if (tokens.length >= 3) push(tokens[0][0], tokens[2][0]);
    for (let i = 1; i < tokens[1].length; i++) push(tokens[0][0], tokens[1][i]);
    for (let i = 1; i < tokens[0].length; i++) push(tokens[0][0], tokens[0][i]);
  } else if (tokens.length === 1) {
    const token = tokens[0];
    if (token.length >= 2) {
      push(token[0], token[1]);
      for (let i = 2; i < token.length; i++) push(token[0], token[i]);
    } else if (token.length === 1) {
      push(token[0], "");
    }
  }

  if (candidates.length === 0) {
    const fallbackChars = Array.from(name.trim());
    if (fallbackChars.length >= 2) push(fallbackChars[0], fallbackChars[1]);
    else if (fallbackChars.length === 1) push(fallbackChars[0], "");
    else push("P", "R");
  }
  return candidates;
}

function charWidthWeight(char: string): number {
  if (EXTRA_WIDE_CHARS.has(char)) return 1.35;
  if (WIDE_CHARS.has(char)) return 1.08;
  if (NARROW_CHARS.has(char)) return 0.78;
  return 1.0;
}

/** Width- and shape-aware font sizing so bold uppercase initials never brush or overflow the frame. */
function computeTextMetrics(
  firstChar: string,
  secondChar: string,
  shapeIndex: number,
): { fontSize: number; letterSpacing: string } {
  const tight = TIGHT_SHAPES.has(shapeIndex);
  if (!secondChar) {
    return { fontSize: tight ? 12.6 : 13.4, letterSpacing: "0" };
  }
  const totalWidth = charWidthWeight(firstChar) + charWidthWeight(secondChar);
  const targetSpan = tight ? 21.0 : 22.4;
  const fontSize = Math.max(8.4, Math.min(11.4, Number((targetSpan / totalWidth).toFixed(1))));
  const letterSpacing = totalWidth >= 2.3 ? "-0.7" : "-0.45";
  return { fontSize, letterSpacing };
}

/** Tune a solid fill color so pure white ink always satisfies WCAG AA+ (>= 5.2:1) without looking washed out. */
function solidFillFor(base: Hsl): {
  fill: string;
  ink: string;
  hue: number;
  contrastRatio: number;
} {
  const [hue, saturation, startLightness] = base;
  let lightness = startLightness;
  while (lightness > 20 && hslContrastRatio([hue, saturation, lightness], WHITE_HSL) < 5.2) {
    lightness -= 2;
  }
  const finalHsl: Hsl = [hue, saturation, lightness];
  return {
    fill: formatHsl(finalHsl),
    ink: formatHsl(WHITE_HSL),
    hue: ((Math.round(hue) % 360) + 360) % 360,
    contrastRatio: hslContrastRatio(finalHsl, WHITE_HSL),
  };
}

function buildMonogram(
  seed: string,
  firstChar: string,
  secondUpper: string,
  colorHsl: Hsl,
  shapeIndex: number,
): ProjectMonogram {
  const { fill, ink, hue, contrastRatio } = solidFillFor(colorHsl);
  const { fontSize, letterSpacing } = computeTextMetrics(firstChar, secondUpper, shapeIndex);
  return {
    seed,
    code: `${firstChar}${secondUpper}`,
    firstChar,
    secondChar: secondUpper,
    shapeIndex,
    shapePath: MONOGRAM_SILHOUETTES[shapeIndex],
    hue,
    fill,
    ink,
    fontSize,
    letterSpacing,
    contrastRatio,
  };
}

function normalizeSeed(name: string): string {
  return name.trim().toLowerCase() || "project";
}

type BaseAssignment = {
  seed: string;
  firstChar: string;
  secondChar: string;
  paletteIndex: number;
  shapeIndex: number;
};

function assignBaseSlots(names: readonly string[]): ReadonlyMap<string, BaseAssignment> {
  const usedCodes = new Set<string>();
  const usedPalette = new Set<number>();
  const usedShapes: number[] = [];
  const assigned = new Map<string, BaseAssignment>();

  for (const raw of names) {
    const seed = normalizeSeed(raw);
    if (assigned.has(seed)) continue;

    const hash = fnv1a(seed);
    const candidates = monogramCandidates(raw);
    let chosen = candidates.find(([a, b]) => !usedCodes.has(`${a}${b}`));
    if (!chosen) {
      const lead = candidates[0][0];
      for (const suffix of FALLBACK_SUFFIXES) {
        if (!usedCodes.has(`${lead}${suffix}`)) {
          chosen = [lead, suffix];
          break;
        }
      }
      chosen ??= candidates[0];
    }
    usedCodes.add(`${chosen[0]}${chosen[1]}`);

    let paletteIndex = hash % SOLID_PALETTE.length;
    if (usedPalette.size < SOLID_PALETTE.length) {
      for (let step = 0; step < SOLID_PALETTE.length; step++) {
        const candidate = (paletteIndex + step * 5) % SOLID_PALETTE.length;
        if (!usedPalette.has(candidate)) {
          paletteIndex = candidate;
          break;
        }
      }
    }
    usedPalette.add(paletteIndex);

    let shapeIndex = (hash >>> 4) % MONOGRAM_SILHOUETTES.length;
    const recentShapes = usedShapes.slice(-5);
    if (recentShapes.includes(shapeIndex)) {
      for (let offset = 1; offset < MONOGRAM_SILHOUETTES.length; offset++) {
        const candidate = (shapeIndex + offset) % MONOGRAM_SILHOUETTES.length;
        if (!recentShapes.includes(candidate)) {
          shapeIndex = candidate;
          break;
        }
      }
    }
    usedShapes.push(shapeIndex);

    assigned.set(seed, {
      seed,
      firstChar: chosen[0],
      secondChar: chosen[1],
      paletteIndex,
      shapeIndex,
    });
  }

  return assigned;
}

/**
 * Assign collision-free, vivid solid-color monograms across a list of project or group names.
 * No two distinct names receive the same letter code, palette color (within 12 slots), or adjacent silhouette.
 */
export function assignProjectMonograms(
  names: readonly string[],
): ReadonlyMap<string, ProjectMonogram> {
  const slots = assignBaseSlots(names);
  const out = new Map<string, ProjectMonogram>();
  for (const [seed, slot] of slots) {
    out.set(
      seed,
      buildMonogram(
        slot.seed,
        slot.firstChar,
        slot.secondChar,
        SOLID_PALETTE[slot.paletteIndex],
        slot.shapeIndex,
      ),
    );
  }
  return out;
}

let cachedPeerKey = "";
let cachedPeerSlots: ReadonlyMap<string, BaseAssignment> = new Map();

function currentPeerNames(): string[] {
  const names: string[] = [];
  try {
    const labels = loadTabGroupLabels();
    for (const path of knownProjectPaths()) {
      const fallback = projectName(path);
      const label = resolveTabGroupLabel(projectKey(path), labels, fallback);
      names.push(label);
      if (normalizeSeed(fallback) !== normalizeSeed(label)) names.push(fallback);
    }
    for (const group of loadProjectGroups()) {
      if (group.name.trim()) names.push(group.name);
    }
  } catch {
    // Environments without localStorage fall back to single-name deterministic assignment.
  }
  return names;
}

const EMPTY_SLOTS: ReadonlyMap<string, BaseAssignment> = new Map();

function cachedPeerBaseSlots(): ReadonlyMap<string, BaseAssignment> {
  const peers = currentPeerNames();
  const key = peers.join("\0");
  if (key !== cachedPeerKey) {
    cachedPeerKey = key;
    cachedPeerSlots = assignBaseSlots(peers);
  }
  return cachedPeerSlots;
}

export function useProjectMonogramSlots(): ReadonlyMap<string, BaseAssignment> {
  return useSyncExternalStore(
    subscribeProjectMonogramVariants,
    cachedPeerBaseSlots,
    () => EMPTY_SLOTS,
  );
}

const MONOGRAM_VARIANTS_KEY = "bycoda:project-monogram-variants";
const variantListeners = new Set<() => void>();
let cachedVariantsRaw: string | null | undefined = undefined;
let cachedVariants: Readonly<Record<string, number>> = {};

function notifyVariantListeners(): void {
  cachedVariantsRaw = undefined;
  for (const listener of variantListeners) listener();
}

export function loadProjectMonogramVariants(): Record<string, number> {
  try {
    const raw = localStorage.getItem(MONOGRAM_VARIANTS_KEY);
    if (raw === cachedVariantsRaw) return { ...cachedVariants };
    if (!raw) {
      cachedVariantsRaw = raw;
      cachedVariants = {};
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      cachedVariantsRaw = raw;
      cachedVariants = {};
      return {};
    }
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "number" && Number.isInteger(value) && value > 0) out[key] = value;
    }
    cachedVariantsRaw = raw;
    cachedVariants = out;
    return { ...out };
  } catch {
    return {};
  }
}

export function getProjectMonogramVariant(name: string): number {
  return loadProjectMonogramVariants()[normalizeSeed(name)] ?? 0;
}

/** Cycle to the next distinct silhouette and vivid solid color for a project or group. */
export function cycleProjectMonogramVariant(name: string): number {
  const seed = normalizeSeed(name);
  const current = loadProjectMonogramVariants();
  const next = (current[seed] ?? 0) + 1;
  current[seed] = next;
  try {
    localStorage.setItem(MONOGRAM_VARIANTS_KEY, JSON.stringify(current));
  } catch {
    // Storage unavailable; keep notifying listeners so the current session still reflects what it can.
  }
  notifyVariantListeners();
  return next;
}

export function subscribeProjectMonogramVariants(listener: () => void): () => void {
  variantListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === MONOGRAM_VARIANTS_KEY) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    variantListeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function useProjectMonogramVariant(name: string): number {
  const seed = normalizeSeed(name);
  return useSyncExternalStore(
    subscribeProjectMonogramVariants,
    () => loadProjectMonogramVariants()[seed] ?? 0,
    () => 0,
  );
}

let cachedExplicitPeersRef: readonly string[] | undefined;
let cachedExplicitPeersSlots: ReadonlyMap<string, BaseAssignment> = new Map();

/**
 * Pure monogram resolution from already-subscribed base slots and variant index.
 * Reads no storage or module `let` state so React Compiler compiles components calling it.
 */
export function resolveMonogramFromSlots(
  name: string,
  slots: ReadonlyMap<string, BaseAssignment>,
  variant: number,
  color?: string | null,
): ProjectMonogram {
  const seed = normalizeSeed(name);
  const slot = slots.get(seed) ?? assignBaseSlots([name]).get(seed)!;
  const clampedVariant = Math.max(0, Math.floor(variant));
  const shapeIndex = (slot.shapeIndex + clampedVariant) % MONOGRAM_SILHOUETTES.length;
  const overrideHue = extractHueFromColor(color);
  const colorHsl: Hsl =
    overrideHue !== null
      ? [overrideHue, 78, 42]
      : SOLID_PALETTE[(slot.paletteIndex + clampedVariant) % SOLID_PALETTE.length];

  return buildMonogram(slot.seed, slot.firstChar, slot.secondChar, colorHsl, shapeIndex);
}

/**
 * Resolve one project or group monogram, avoiding collisions with all known projects and groups.
 * When `color` is explicitly provided, its hue anchors the solid fill while keeping white ink readable.
 * When `variant` > 0 (or saved via `cycleProjectMonogramVariant`), shifts silhouette and solid color.
 */
export function resolveProjectMonogram(
  name: string,
  options?: { peers?: readonly string[]; color?: string | null; variant?: number },
): ProjectMonogram {
  const seed = normalizeSeed(name);
  let slot: BaseAssignment;
  if (options?.peers) {
    if (options.peers !== cachedExplicitPeersRef) {
      cachedExplicitPeersRef = options.peers;
      cachedExplicitPeersSlots = assignBaseSlots(options.peers);
    }
    slot =
      cachedExplicitPeersSlots.get(seed) ?? assignBaseSlots([...options.peers, name]).get(seed)!;
  } else {
    const hit = cachedPeerBaseSlots().get(seed);
    slot = hit ?? assignBaseSlots([...currentPeerNames(), name]).get(seed)!;
  }

  const variant = Math.max(0, Math.floor(options?.variant ?? getProjectMonogramVariant(seed)));
  const shapeIndex = (slot.shapeIndex + variant) % MONOGRAM_SILHOUETTES.length;
  const overrideHue = extractHueFromColor(options?.color);
  const colorHsl: Hsl =
    overrideHue !== null
      ? [overrideHue, 78, 42]
      : SOLID_PALETTE[(slot.paletteIndex + variant) % SOLID_PALETTE.length];

  return buildMonogram(slot.seed, slot.firstChar, slot.secondChar, colorHsl, shapeIndex);
}
