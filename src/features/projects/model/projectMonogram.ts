import { useSyncExternalStore } from "react";
import { projectKey, projectName } from "../../../shared/lib/paths";
import {
  loadTabGroupLabels,
  resolveTabGroupLabel,
  subscribeTabGroupLabels,
} from "../../workspace/public/tabGroups";
import { loadProjectGroups } from "./projectGroups";
import { knownProjectPaths, subscribeProjectPathsChanged } from "./recents";

export const MONOGRAM_GRID = 22;

export type MonogramSurfaceMode = "deep" | "bright" | "framed";
export type MonogramPatternKind = 0 | 1 | 2 | 3;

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
  /** Subtle internal graphic accent clipped to `shapePath`. */
  pattern: MonogramPatternKind;
  /** Surface contrast mode from the A+B combined system. */
  mode: MonogramSurfaceMode;
  /** Primary hue angle in degrees (0..359). */
  hue: number;
  /** Gradient start color for the fill. */
  bgStart: string;
  /** Gradient end color for the fill. */
  bgEnd: string;
  /** Outer frame stroke color. */
  borderColor: string;
  /** Outer frame stroke opacity. */
  borderOpacity: number;
  /** Outer frame stroke width. */
  borderWidth: number;
  /** Subtle internal accent fill/stroke color. */
  accentColor: string;
  /** Subtle internal accent opacity. */
  accentOpacity: number;
  /** First character ink color (WCAG AAA >= 7:1 against fill). */
  inkPrimary: string;
  /** Second character ink color (WCAG AAA >= 7:1 against fill). */
  inkSecondary: string;
  /** Verified minimum WCAG 2.1 contrast ratio across both characters. */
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

const SURFACE_MODES: readonly MonogramSurfaceMode[] = ["deep", "bright", "framed"];
const FALLBACK_SUFFIXES = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const WHITE_HSL: Hsl = [0, 0, 100];

function fnv1a(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function circularHueDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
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

function buildContrastColors(hue: number, mode: MonogramSurfaceMode) {
  const hue2 = (hue + 34) % 360;
  if (mode === "deep") {
    let bgL = 34;
    const ink: Hsl = [hue, 20, 99];
    let ink2L = 88;
    while (
      bgL > 14 &&
      (hslContrastRatio([hue, 76, bgL], ink) < 7.5 ||
        hslContrastRatio([hue, 76, bgL], [hue2, 85, ink2L]) < 7.0)
    ) {
      bgL -= 2;
      ink2L = Math.min(96, ink2L + 1);
    }
    const bg: Hsl = [hue, 76, bgL];
    const bg2: Hsl = [hue2, 78, Math.max(11, bgL - 8)];
    const border: Hsl = [hue, 84, Math.min(72, bgL + 26)];
    const ink2: Hsl = [hue2, 85, ink2L];
    return {
      bgStart: formatHsl(bg),
      bgEnd: formatHsl(bg2),
      borderColor: formatHsl(border),
      borderOpacity: 0.5,
      borderWidth: 0.95,
      accentColor: formatHsl(border),
      accentOpacity: 0.2,
      inkPrimary: formatHsl(ink),
      inkSecondary: formatHsl(ink2),
      contrastRatio: Math.min(
        hslContrastRatio(bg, ink),
        hslContrastRatio(bg, ink2),
        hslContrastRatio(bg2, ink),
        hslContrastRatio(bg2, ink2),
      ),
    };
  }

  if (mode === "bright") {
    let bgL = 80;
    const ink: Hsl = [hue, 68, 10];
    let ink2L = 18;
    while (
      bgL < 92 &&
      (hslContrastRatio([hue, 80, bgL], ink) < 7.5 ||
        hslContrastRatio([hue, 80, bgL], [hue2, 75, ink2L]) < 7.0 ||
        hslContrastRatio([hue2, 76, Math.max(68, bgL - 8)], [hue2, 75, ink2L]) < 7.0)
    ) {
      bgL += 2;
      ink2L = Math.max(9, ink2L - 1);
    }
    const bg: Hsl = [hue, 80, bgL];
    const bg2: Hsl = [hue2, 76, Math.max(68, bgL - 8)];
    const border: Hsl = [hue, 72, Math.max(44, bgL - 24)];
    const ink2: Hsl = [hue2, 75, ink2L];
    return {
      bgStart: formatHsl(bg),
      bgEnd: formatHsl(bg2),
      borderColor: formatHsl(border),
      borderOpacity: 0.55,
      borderWidth: 0.95,
      accentColor: formatHsl(WHITE_HSL),
      accentOpacity: 0.34,
      inkPrimary: formatHsl(ink),
      inkSecondary: formatHsl(ink2),
      contrastRatio: Math.min(
        hslContrastRatio(bg, ink),
        hslContrastRatio(bg, ink2),
        hslContrastRatio(bg2, ink),
        hslContrastRatio(bg2, ink2),
      ),
    };
  }

  // "framed": Deep dark-tinted interior + vivid colored silhouette frame + luminous duotone ink.
  const bg: Hsl = [hue, 44, 14];
  const bg2: Hsl = [hue2, 48, 10];
  const border: Hsl = [hue, 84, 58];
  const ink: Hsl = [hue, 18, 97];
  let ink2L = 76;
  while (ink2L < 94 && hslContrastRatio(bg, [hue, 90, ink2L]) < 7.2) {
    ink2L += 2;
  }
  const ink2: Hsl = [hue, 90, ink2L];
  return {
    bgStart: formatHsl(bg),
    bgEnd: formatHsl(bg2),
    borderColor: formatHsl(border),
    borderOpacity: 0.92,
    borderWidth: 1.55,
    accentColor: formatHsl(border),
    accentOpacity: 0.16,
    inkPrimary: formatHsl(ink),
    inkSecondary: formatHsl(ink2),
    contrastRatio: Math.min(
      hslContrastRatio(bg, ink),
      hslContrastRatio(bg, ink2),
      hslContrastRatio(bg2, ink),
      hslContrastRatio(bg2, ink2),
    ),
  };
}

function buildMonogram(
  seed: string,
  firstChar: string,
  secondUpper: string,
  hue: number,
  shapeIndex: number,
  mode: MonogramSurfaceMode,
  pattern: MonogramPatternKind,
): ProjectMonogram {
  const colors = buildContrastColors(hue, mode);
  return {
    seed,
    code: `${firstChar}${secondUpper}`,
    firstChar,
    secondChar: secondUpper,
    shapeIndex,
    shapePath: MONOGRAM_SILHOUETTES[shapeIndex],
    pattern,
    mode,
    hue,
    ...colors,
  };
}

function normalizeSeed(name: string): string {
  return name.trim().toLowerCase() || "project";
}

/**
 * Assign collision-free, WCAG AAA (>= 7:1) monograms across a list of project or group names.
 * No two distinct names receive the same letter code, hue slot, or adjacent silhouette.
 */
export function assignProjectMonograms(
  names: readonly string[],
): ReadonlyMap<string, ProjectMonogram> {
  const usedCodes = new Set<string>();
  const usedHues: number[] = [];
  const usedShapes: number[] = [];
  const assigned = new Map<string, ProjectMonogram>();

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

    const preferredHue = (hash >>> 5) % 360;
    let hue = preferredHue;
    if (usedHues.length > 0) {
      const minPreferred = Math.min(
        ...usedHues.map((existing) => circularHueDistance(preferredHue, existing)),
      );
      if (minPreferred < 26) {
        let bestHue = preferredHue;
        let bestDist = -1;
        for (let step = 0; step < 36; step++) {
          const candidate = (preferredHue + step * 10) % 360;
          const dist = Math.min(
            ...usedHues.map((existing) => circularHueDistance(candidate, existing)),
          );
          if (dist > bestDist) {
            bestDist = dist;
            bestHue = candidate;
          }
        }
        hue = bestHue;
      }
    }
    usedHues.push(hue);

    let shapeIndex = hash % MONOGRAM_SILHOUETTES.length;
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

    const mode = SURFACE_MODES[assigned.size % SURFACE_MODES.length];
    const pattern = ((hash >>> 13) % 4) as MonogramPatternKind;
    assigned.set(seed, buildMonogram(seed, chosen[0], chosen[1], hue, shapeIndex, mode, pattern));
  }

  return assigned;
}

type PeerMonograms = {
  key: string;
  names: readonly string[];
  assignments: ReadonlyMap<string, ProjectMonogram>;
};
const emptyPeers: PeerMonograms = { key: "", names: [], assignments: new Map() };
let cachedPeers = emptyPeers;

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

function peerMonograms(): PeerMonograms {
  const names = currentPeerNames();
  const key = names.join("\0");
  if (key !== cachedPeers.key)
    cachedPeers = { key, names, assignments: assignProjectMonograms(names) };
  return cachedPeers;
}

function subscribePeers(notify: () => void): () => void {
  const stopPaths = subscribeProjectPathsChanged(notify);
  const stopLabels = subscribeTabGroupLabels(notify);
  return () => {
    stopPaths();
    stopLabels();
  };
}

const MONOGRAM_VARIANTS_KEY = "bycoda:project-monogram-variants";
const variantListeners = new Set<() => void>();

function notifyVariantListeners(): void {
  for (const listener of variantListeners) listener();
}

export function loadProjectMonogramVariants(): Record<string, number> {
  try {
    const raw = localStorage.getItem(MONOGRAM_VARIANTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "number" && Number.isInteger(value) && value > 0) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function getProjectMonogramVariant(name: string): number {
  return loadProjectMonogramVariants()[normalizeSeed(name)] ?? 0;
}

/** Cycle to the next distinct silhouette, surface mode, pattern, and hue for a project or group. */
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

export function useProjectMonogram(
  name: string,
  color?: string,
  enabled = true,
): ProjectMonogram | undefined {
  const seed = normalizeSeed(name);
  const variant = useSyncExternalStore(
    subscribeProjectMonogramVariants,
    () => loadProjectMonogramVariants()[seed] ?? 0,
    () => 0,
  );
  const peers = useSyncExternalStore(subscribePeers, peerMonograms, () => emptyPeers);
  return enabled ? styleMonogram(baseMonogram(name, seed, peers), color, variant) : undefined;
}

function baseMonogram(name: string, seed: string, peers: PeerMonograms): ProjectMonogram {
  return peers.assignments.get(seed) ?? assignProjectMonograms([...peers.names, name]).get(seed)!;
}

/**
 * Resolve one project or group monogram, avoiding collisions with all known projects and groups.
 * When `color` is explicitly provided, its hue anchors the palette while preserving WCAG >= 7:1.
 * When `variant` > 0 (or saved via `cycleProjectMonogramVariant`), shifts silhouette, surface mode,
 * internal accent, and hue to offer a fresh look on every click.
 */
export function resolveProjectMonogram(
  name: string,
  options?: { peers?: readonly string[]; color?: string | null; variant?: number },
): ProjectMonogram {
  const seed = normalizeSeed(name);
  const base = options?.peers
    ? assignProjectMonograms([...options.peers, name]).get(seed)!
    : baseMonogram(name, seed, peerMonograms());
  return styleMonogram(base, options?.color, options?.variant ?? getProjectMonogramVariant(seed));
}

function styleMonogram(
  base: ProjectMonogram,
  color: string | null | undefined,
  requestedVariant: number,
): ProjectMonogram {
  const variant = Math.max(0, Math.floor(requestedVariant));
  const overrideHue = extractHueFromColor(color);
  if (variant === 0 && (overrideHue === null || overrideHue === base.hue)) return base;

  const shapeIndex = (base.shapeIndex + variant) % MONOGRAM_SILHOUETTES.length;
  const modeIndex = (SURFACE_MODES.indexOf(base.mode) + variant) % SURFACE_MODES.length;
  const mode = SURFACE_MODES[modeIndex];
  const pattern = ((base.pattern + variant) % 4) as MonogramPatternKind;
  const hue = overrideHue ?? (base.hue + variant * 137) % 360;
  const secondUpper = base.code.slice(base.firstChar.length);
  return buildMonogram(base.seed, base.firstChar, secondUpper, hue, shapeIndex, mode, pattern);
}
