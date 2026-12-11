import { useSyncExternalStore } from "react";
import { projectKey, projectName } from "../../../shared/lib/paths";
import { loadTabGroupLabels, resolveTabGroupLabel } from "../../workspace/public/tabGroups";
import { loadProjectGroups } from "./projectGroups";
import { knownProjectPaths } from "./recents";

export const MONOGRAM_GRID = 22;

/** The one badge silhouette: a rounded square filling the 22x22 canvas. */
export const MONOGRAM_SHAPE_PATH =
  "M5.4 0.6 H16.6 A4.8 4.8 0 0 1 21.4 5.4 V16.6 A4.8 4.8 0 0 1 16.6 21.4 H5.4 A4.8 4.8 0 0 1 0.6 16.6 V5.4 A4.8 4.8 0 0 1 5.4 0.6 Z";

/** One crisp typography treatment for every badge so 1-2 characters read the same at 18-20px. */
export const MONOGRAM_TYPOGRAPHY = {
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: "0.2",
} as const;

/** Adjacent badges in rail order never sit closer than this many hue degrees. */
export const MONOGRAM_MIN_ADJACENT_HUE_GAP = 48;
/** The badge two places away keeps at least this much hue separation. */
const MONOGRAM_MIN_SECOND_HUE_GAP = 24;

export type ProjectMonogram = {
  /** Normalized lookup seed. */
  seed: string;
  /** Always-uppercase two-character code (or one character for single-letter names). */
  code: string;
  /** First displayed character (uppercase). */
  firstChar: string;
  /** Second displayed character (always uppercase). */
  secondChar: string;
  /** SVG path string for the badge frame on the 22x22 canvas (always the same rounded square). */
  shapePath: string;
  /** Primary hue angle in degrees (0..359). */
  hue: number;
  /** Solid vivid single-color background fill (WCAG-readable against pure white ink). */
  fill: string;
  /** Pure white text ink color. */
  ink: string;
  /** Font size on the 22x22 canvas; identical for every badge. */
  fontSize: number;
  /** Letter spacing on the 22x22 canvas; identical for every badge. */
  letterSpacing: string;
  /** Verified WCAG 2.1 contrast ratio between `fill` and `ink`. */
  contrastRatio: number;
};

/** A name in visible rail order; `color` is the user's explicit pick, `variant` cycles auto hues. */
export type MonogramPeer = string | { name: string; color?: string | null; variant?: number };

type Hsl = readonly [number, number, number];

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
const EXPLICIT_SATURATION = 78;
const EXPLICIT_LIGHTNESS = 42;

/** Shortest angular distance between two hues, 0..180. */
export function hueDistance(a: number, b: number): number {
  const diff = Math.abs((((a - b) % 360) + 360) % 360);
  return diff > 180 ? 360 - diff : diff;
}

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
): ProjectMonogram {
  const { fill, ink, hue, contrastRatio } = solidFillFor(colorHsl);
  return {
    seed,
    code: `${firstChar}${secondUpper}`,
    firstChar,
    secondChar: secondUpper,
    shapePath: MONOGRAM_SHAPE_PATH,
    hue,
    fill,
    ink,
    fontSize: MONOGRAM_TYPOGRAPHY.fontSize,
    letterSpacing: MONOGRAM_TYPOGRAPHY.letterSpacing,
    contrastRatio,
  };
}

function normalizeSeed(name: string): string {
  return name.trim().toLowerCase() || "project";
}

type NormalizedPeer = { name: string; seed: string; explicitHue: number | null; variant: number };

function normalizePeer(
  peer: MonogramPeer,
  variants: Readonly<Record<string, number>>,
): NormalizedPeer {
  const name = typeof peer === "string" ? peer : peer.name;
  const seed = normalizeSeed(name);
  const color = typeof peer === "string" ? null : (peer.color ?? null);
  const variant = typeof peer === "string" ? undefined : peer.variant;
  return {
    name,
    seed,
    explicitHue: extractHueFromColor(color),
    variant: Math.max(0, Math.floor(variant ?? variants[seed] ?? 0)),
  };
}

/**
 * Assign collision-free vivid solid-color monograms across names listed in visible rail order.
 * Every badge shares one shape and one typography treatment. Letter codes stay unique, palette
 * colors spread evenly, and consecutive entries never receive the same or a close hue, also next
 * to an explicit user-chosen color, which is kept as given.
 */
export function assignProjectMonograms(
  peers: readonly MonogramPeer[],
  variants: Readonly<Record<string, number>> = {},
): ReadonlyMap<string, ProjectMonogram> {
  const normalized: NormalizedPeer[] = [];
  const queued = new Set<string>();
  for (const peer of peers) {
    const next = normalizePeer(peer, variants);
    if (queued.has(next.seed)) continue;
    queued.add(next.seed);
    normalized.push(next);
  }

  const usedCodes = new Set<string>();
  const paletteUse = new Array<number>(SOLID_PALETTE.length).fill(0);
  const out = new Map<string, ProjectMonogram>();
  let previous: number | null = null;
  let beforePrevious: number | null = null;

  for (let index = 0; index < normalized.length; index++) {
    const peer = normalized[index];
    const candidates = monogramCandidates(peer.name);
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

    let colorHsl: Hsl;
    let hue: number;
    if (peer.explicitHue !== null) {
      hue = peer.explicitHue;
      colorHsl = [hue, EXPLICIT_SATURATION, EXPLICIT_LIGHTNESS];
    } else {
      const next = normalized[index + 1]?.explicitHue ?? null;
      const hash = fnv1a(peer.seed);
      const order = SOLID_PALETTE.map((_, slot) => slot).sort(
        (a, b) =>
          paletteUse[a] - paletteUse[b] ||
          ((a - hash + SOLID_PALETTE.length) % SOLID_PALETTE.length) -
            ((b - hash + SOLID_PALETTE.length) % SOLID_PALETTE.length),
      );
      const gap = (slot: number, other: number | null, floor: number) =>
        other === null || hueDistance(SOLID_PALETTE[slot][0], other) >= floor;
      let valid = order.filter(
        (slot) =>
          gap(slot, previous, MONOGRAM_MIN_ADJACENT_HUE_GAP) &&
          gap(slot, next, MONOGRAM_MIN_ADJACENT_HUE_GAP) &&
          gap(slot, beforePrevious, MONOGRAM_MIN_SECOND_HUE_GAP),
      );
      if (valid.length === 0) {
        valid = order.filter(
          (slot) =>
            gap(slot, previous, MONOGRAM_MIN_ADJACENT_HUE_GAP) &&
            gap(slot, next, MONOGRAM_MIN_ADJACENT_HUE_GAP),
        );
      }
      if (valid.length === 0) {
        // Crowded by explicit neighbors on both sides: take the hue farthest from the previous one.
        valid = [...order].sort(
          (a, b) =>
            hueDistance(SOLID_PALETTE[b][0], previous ?? 0) -
            hueDistance(SOLID_PALETTE[a][0], previous ?? 0),
        );
      }
      const slot = valid[peer.variant % valid.length];
      paletteUse[slot] += 1;
      colorHsl = SOLID_PALETTE[slot];
      hue = colorHsl[0];
    }

    beforePrevious = previous;
    previous = hue;
    out.set(peer.seed, buildMonogram(peer.seed, chosen[0], chosen[1], colorHsl));
  }
  return out;
}

export type MonogramSlots = ReadonlyMap<string, ProjectMonogram>;

const EMPTY_SLOTS: MonogramSlots = new Map();
const MONOGRAM_VARIANTS_KEY = "bycoda:project-monogram-variants";
const monogramListeners = new Set<() => void>();
let cachedVariantsRaw: string | null | undefined = undefined;
let cachedVariants: Readonly<Record<string, number>> = {};
let railPeers: readonly MonogramPeer[] = [];
let railPeersKey = "";

function notifyMonogramListeners(): void {
  for (const listener of monogramListeners) listener();
}

function peerKey(peer: MonogramPeer): string {
  return typeof peer === "string"
    ? peer
    : `${peer.name}\u0001${peer.color ?? ""}\u0001${peer.variant ?? ""}`;
}

/**
 * Publish the names the project rail shows, top to bottom, with their explicit colors, so
 * neighboring badges are assigned well-separated hues in the order people actually see them.
 */
export function publishMonogramRailOrder(peers: readonly MonogramPeer[]): void {
  const key = peers.map(peerKey).join("\0");
  if (key === railPeersKey) return;
  railPeersKey = key;
  railPeers = peers;
  notifyMonogramListeners();
}

function currentPeers(): MonogramPeer[] {
  const peers: MonogramPeer[] = [...railPeers];
  const listed = new Set(
    railPeers.map((peer) => normalizeSeed(typeof peer === "string" ? peer : peer.name)),
  );
  const append = (name: string) => {
    const seed = normalizeSeed(name);
    if (listed.has(seed)) return;
    listed.add(seed);
    peers.push(name);
  };
  try {
    const labels = loadTabGroupLabels();
    for (const path of knownProjectPaths()) {
      const fallback = projectName(path);
      const label = resolveTabGroupLabel(projectKey(path), labels, fallback);
      append(label);
      if (normalizeSeed(fallback) !== normalizeSeed(label)) append(fallback);
    }
    for (const group of loadProjectGroups()) {
      if (group.name.trim()) append(group.name);
    }
  } catch {
    // Environments without localStorage fall back to single-name deterministic assignment.
  }
  return peers;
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

let cachedSlotsKey = "";
let cachedSlots: MonogramSlots = EMPTY_SLOTS;

function currentSlots(): MonogramSlots {
  const peers = currentPeers();
  const variants = loadProjectMonogramVariants();
  const key = `${peers.map(peerKey).join("\0")}\u0002${JSON.stringify(variants)}`;
  if (key !== cachedSlotsKey) {
    cachedSlotsKey = key;
    cachedSlots = assignProjectMonograms(peers, variants);
  }
  return cachedSlots;
}

/** Monograms for every name in the rail, kept current as rail order, colors and variants change. */
export function useProjectMonogramSlots(): MonogramSlots {
  return useSyncExternalStore(subscribeProjectMonogramVariants, currentSlots, () => EMPTY_SLOTS);
}

export function useProjectMonogramVariant(name: string): number {
  const seed = normalizeSeed(name);
  return useSyncExternalStore(
    subscribeProjectMonogramVariants,
    () => loadProjectMonogramVariants()[seed] ?? 0,
    () => 0,
  );
}

/** Cycle to the next well-separated solid hue for a project or group. */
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
  cachedVariantsRaw = undefined;
  notifyMonogramListeners();
  return next;
}

export function subscribeProjectMonogramVariants(listener: () => void): () => void {
  monogramListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === MONOGRAM_VARIANTS_KEY) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    monogramListeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/**
 * Pure monogram resolution from already-subscribed slots.
 * Reads no storage or module `let` state so React Compiler compiles components calling it.
 * An explicit `color` re-anchors the fill hue while the shape and typography stay unified.
 */
export function resolveMonogramFromSlots(
  name: string,
  slots: MonogramSlots,
  color?: string | null,
  variant = 0,
): ProjectMonogram {
  const seed = normalizeSeed(name);
  // A name outside the rail order still honors its saved Change cycle.
  const slot = slots.get(seed) ?? assignProjectMonograms([{ name, variant }]).get(seed)!;
  const overrideHue = extractHueFromColor(color);
  if (overrideHue === null || overrideHue === slot.hue) return slot;
  return buildMonogram(slot.seed, slot.firstChar, slot.secondChar, [
    overrideHue,
    EXPLICIT_SATURATION,
    EXPLICIT_LIGHTNESS,
  ]);
}

let cachedExplicitKey = "";
let cachedExplicitSlots: MonogramSlots = EMPTY_SLOTS;

/**
 * Resolve one project or group monogram, spacing its hue from the neighbors in `peers` (visible
 * rail order; defaults to the published rail order). An explicit `color` anchors the fill hue, and
 * `variant` > 0 (or the saved Change cycle) moves to the next well-separated hue.
 */
export function resolveProjectMonogram(
  name: string,
  options?: { peers?: readonly MonogramPeer[]; color?: string | null; variant?: number },
): ProjectMonogram {
  const seed = normalizeSeed(name);
  const base = options?.peers ?? currentPeers();
  const variants = loadProjectMonogramVariants();
  const override = { name, color: options?.color ?? null, variant: options?.variant };
  const hasOverride = options?.color !== undefined || options?.variant !== undefined;
  const peers: MonogramPeer[] = base.map((peer) =>
    hasOverride && normalizeSeed(typeof peer === "string" ? peer : peer.name) === seed
      ? {
          ...(typeof peer === "string" ? { name: peer } : peer),
          ...(options?.color !== undefined ? { color: override.color } : {}),
          ...(options?.variant !== undefined ? { variant: override.variant } : {}),
        }
      : peer,
  );
  if (!peers.some((peer) => normalizeSeed(typeof peer === "string" ? peer : peer.name) === seed)) {
    peers.push(override);
  }
  const key = `${seed}\u0002${peers.map(peerKey).join("\0")}\u0002${JSON.stringify(variants)}`;
  if (key !== cachedExplicitKey) {
    cachedExplicitKey = key;
    cachedExplicitSlots = assignProjectMonograms(peers, variants);
  }
  return cachedExplicitSlots.get(seed)!;
}
