import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { themePalette } from "../../../shared/theme/palette";
import { ACCENT_CONTRAST_TARGET, solidAccentPair } from "./accentContrast";
import {
  sanitizeBackgroundGradient,
  type BackgroundGradientSuggestion,
} from "./backgroundGradient";
import { sanitizeCustomFontName } from "./fontPreference";
import {
  DEFAULT_LIVE_BACKGROUND_SCENE,
  THEME_FIELD_GROUPS,
  sanitizeThemeGroup,
  resolveThemeTypography,
  type ThemeBackground,
  type ThemeBackgroundMode,
  type ThemeChat,
  type ThemeImage,
  type ThemeInterface,
  type ThemeMotion,
  type ThemeTypography,
} from "./themeSuggestionFields";
import {
  APPEARANCE_RANGES,
  THEME_HUE_MAX,
  THEME_HUE_MIN,
  THEME_SATURATION_MAX,
  THEME_SATURATION_MIN,
} from "./themeRanges";

export const THEME_SUGGESTION_SCHEMES = ["system", "light", "dark"] as const;
export const THEME_SUGGESTION_CANVASES = ["pure", "tinted"] as const;
export const THEME_SUGGESTION_CODE_THEMES = ["github", "dracula"] as const;
export const THEME_SUGGESTION_DENSITIES = ["compact", "comfortable", "touch"] as const;
/** Same range as the dark-lightness slider (THEME_DARK_LIGHTNESS_MIN/MAX in appearance.ts). */
export const THEME_SUGGESTION_DARK_LIGHTNESS_MAX = APPEARANCE_RANGES.darkLightness.max;
export const THEME_SUGGESTION_IMAGE_PROMPT_MAX = 400;

/**
 * One generated theme: the surface tint (hue, saturation) and the accent it pairs with. The other
 * fields are optional Appearance changes; a missing field leaves that setting as it is.
 */
export type ThemeSuggestion = {
  name: string;
  hue: number;
  saturation: number;
  accent: string;
  scheme?: (typeof THEME_SUGGESTION_SCHEMES)[number];
  darkLightness?: number;
  canvas?: (typeof THEME_SUGGESTION_CANVASES)[number];
  gradient?: BackgroundGradientSuggestion;
  interfaceFont?: string;
  codeFont?: string;
  codeTheme?: (typeof THEME_SUGGESTION_CODE_THEMES)[number];
  density?: (typeof THEME_SUGGESTION_DENSITIES)[number];
  /** Code size, ligatures and the terminal's font, size, weight and line height. */
  typography?: ThemeTypography;
  /** Interface scale, contrast, diff colors, row display, scrollbars, hover tint, working rows. */
  interface?: ThemeInterface;
  /** Transcript layout, width, streaming animation, reading surface, ink, cards and actions. */
  chat?: ThemeChat;
  /** Pane opacity and blur, glass, live scene and the new-thread effect. */
  background?: ThemeBackground;
  /** How a background image is shown: scope, opacity per view and blur. */
  image?: ThemeImage;
  /** Agent crew appearance and working mascot. Playback preferences stay device-owned. */
  motion?: ThemeMotion;
  /** Scene description for a matching background image; only used when the owner asks for one. */
  imagePrompt?: string;
};

function oneOf<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return typeof value === "string" && (values as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

/** Optional fields that pass validation; invalid ones are dropped instead of failing the theme. */
function optionalThemeFields(value: Record<string, unknown>): Partial<ThemeSuggestion> {
  const fields: Partial<ThemeSuggestion> = {
    scheme: oneOf(THEME_SUGGESTION_SCHEMES, value.scheme),
    canvas: oneOf(THEME_SUGGESTION_CANVASES, value.canvas),
    codeTheme: oneOf(THEME_SUGGESTION_CODE_THEMES, value.codeTheme),
    density: oneOf(THEME_SUGGESTION_DENSITIES, value.density),
  };
  if (typeof value.darkLightness === "number" && Number.isFinite(value.darkLightness))
    fields.darkLightness = clamp(
      Math.round(value.darkLightness),
      APPEARANCE_RANGES.darkLightness.min,
      THEME_SUGGESTION_DARK_LIGHTNESS_MAX,
    );
  const gradient = value.gradient === undefined ? null : sanitizeBackgroundGradient(value.gradient);
  if (gradient) fields.gradient = gradient;
  const interfaceFont = sanitizeCustomFontName(value.interfaceFont);
  if (interfaceFont) fields.interfaceFont = interfaceFont;
  const codeFont = sanitizeCustomFontName(value.codeFont);
  if (codeFont) fields.codeFont = codeFont;
  for (const group of THEME_FIELD_GROUPS) {
    const kept = sanitizeThemeGroup(group, value[group]);
    if (kept) Object.assign(fields, { [group]: kept });
  }
  if (fields.typography?.codeSize !== undefined)
    fields.typography = resolveThemeTypography(fields.typography, fields.typography.codeSize);
  const imagePrompt =
    typeof value.imagePrompt === "string" ? value.imagePrompt.replace(/\s+/g, " ").trim() : "";
  if (imagePrompt)
    fields.imagePrompt = truncateGraphemes(imagePrompt, THEME_SUGGESTION_IMAGE_PROMPT_MAX);
  return Object.fromEntries(
    Object.entries(fields).filter(([, entry]) => entry !== undefined),
  ) as Partial<ThemeSuggestion>;
}

export const THEME_SUGGESTION_COUNT = 3;
/** Generated tints share the slider's full saturation range; calibration protects readability. */
export const THEME_SUGGESTION_SATURATION_MAX = THEME_SATURATION_MAX;
export const THEME_SUGGESTION_NAME_MAX = 40;
const ACCENT_PATTERN = /^#[0-9a-f]{6}$/i;

/** The colour family a shuffled look's name is drawn from, so the name matches its palette. */
export type LookNameFamily = "cool" | "warm" | "violet" | "green" | "rose" | "neutral";

/** Proper names (not translated), 25 per family; one roll never repeats a name. */
export const RANDOM_LOOK_NAMES: Record<LookNameFamily, readonly string[]> = {
  cool: [
    "Tide",
    "Harbor",
    "Lagoon",
    "Glacier",
    "Fjord",
    "Cove",
    "Riptide",
    "Undertow",
    "Mariner",
    "Seaglass",
    "Cobalt Hour",
    "Bluebell",
    "Kingfisher",
    "North Sea",
    "Ice Shelf",
    "Deepwater",
    "Estuary",
    "Monsoon",
    "Rain Lantern",
    "Tidepool",
    "Azure Room",
    "Blue Ledger",
    "Coldwater",
    "Breakwater",
    "Polar Night",
  ],
  warm: [
    "Ember",
    "Saffron",
    "Ochre",
    "Copper",
    "Kiln",
    "Marigold",
    "Amber Study",
    "Terracotta",
    "Rust",
    "Cinder",
    "Hearth",
    "Brass Lamp",
    "Clay Court",
    "Sienna",
    "Tobacco",
    "Harvest",
    "Caramel",
    "Desert Bloom",
    "Sunforge",
    "Foundry",
    "Honeycomb",
    "Late Ember",
    "Paprika",
    "Tangerine Dusk",
    "Lantern",
  ],
  violet: [
    "Plum",
    "Orchid",
    "Heather",
    "Nocturne",
    "Aubergine",
    "Amethyst",
    "Lilac Ink",
    "Wisteria",
    "Iris",
    "Mulberry",
    "Twilight",
    "Velvet",
    "Nightshade",
    "Lavender Smoke",
    "Damson",
    "Thistle",
    "Ultraviolet",
    "Opal Night",
    "Grape Must",
    "Starling",
    "Mauve Study",
    "Indigo Dream",
    "Sloe",
    "Dusk Choir",
    "Violet Lamp",
  ],
  green: [
    "Fern",
    "Moss",
    "Lichen",
    "Juniper",
    "Kelp",
    "Pine",
    "Cypress",
    "Olive Grove",
    "Verdigris",
    "Eucalyptus",
    "Basil",
    "Bamboo",
    "Clover",
    "Laurel",
    "Thicket",
    "Hemlock",
    "Greenhouse",
    "Jade",
    "Mint Leaf",
    "Spruce",
    "Fiddlehead",
    "Meadow",
    "Canopy",
    "Rainforest",
    "Sage Room",
  ],
  rose: [
    "Coral",
    "Bloom",
    "Rosewood",
    "Peony",
    "Camellia",
    "Flamingo",
    "Blush",
    "Ruby",
    "Garnet",
    "Hibiscus",
    "Grapefruit",
    "Rose Quartz",
    "Cherry Ink",
    "Petal",
    "Sunset Pier",
    "Salmon Run",
    "Pomegranate",
    "Carmine",
    "Madder",
    "Raspberry",
    "Cinnabar",
    "Dahlia",
    "Fuchsia Night",
    "Rouge",
    "Strawberry Moon",
  ],
  neutral: [
    "Slate",
    "Ash",
    "Basalt",
    "Ink",
    "Pewter",
    "Quartz",
    "Graphite",
    "Inkwell",
    "Newsprint",
    "Chalk",
    "Porcelain",
    "Linen",
    "Flint",
    "Charcoal",
    "Monograph",
    "Vellum",
    "Parchment",
    "Smoke",
    "Concrete",
    "Pumice",
    "Bone",
    "Typeset",
    "Granite",
    "Driftwood",
    "Silverpoint",
  ],
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function rgbOf(hex: string): [number, number, number] {
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
}

/** HSL (degrees, percent, percent) to a lowercase `#rrggbb`. */
export function hslToHex(hue: number, saturation: number, lightness: number): string {
  const h = ((hue % 360) + 360) % 360;
  const s = clamp(saturation, 0, 100) / 100;
  const l = clamp(lightness, 0, 100) / 100;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const value = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** The accent that pairs with a tint: a vivid mid-tone of the same hue. */
export function accentForHue(hue: number): string {
  return hslToHex(hue, 80, 58);
}

/**
 * Keeps the accent's hue and saturation and moves only its lightness until the solid action pair
 * meets the existing accent contrast target. Returns the first passing shade, nearest the input.
 */
export function ensureAccentContrast(accent: string): string {
  const target = ACCENT_CONTRAST_TARGET.auto;
  if (solidAccentPair(accent, "auto").ratio >= target) return accent;
  const { hue, saturation, lightness } = hslOf(accent);
  for (let step = 1; step <= 100; step++) {
    for (const candidate of [lightness + step, lightness - step]) {
      if (candidate < 0 || candidate > 100) continue;
      const next = hslToHex(hue, saturation, candidate);
      if (solidAccentPair(next, "auto").ratio >= target) return next;
    }
  }
  const ink = themePalette.solidInk;
  return solidAccentPair(ink, "auto").ratio >= target ? ink : themePalette.scrim;
}

/** `#rrggbb` to HSL (degrees, percent, percent). */
function hslOf(hex: string): {
  hue: number;
  saturation: number;
  lightness: number;
} {
  const [r, g, b] = rgbOf(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = ((max + min) / 2) * 100;
  const d = max - min;
  if (d === 0) return { hue: 0, saturation: 0, lightness };
  const saturation = (d / (1 - Math.abs(2 * (lightness / 100) - 1))) * 100;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { hue: (h * 60 + 360) % 360, saturation, lightness };
}

function withoutLiveScene(background: ThemeBackground | undefined): ThemeBackground {
  const { liveIntensity: _liveIntensity, ...rest } = background ?? {};
  return { ...rest, liveScene: "none" };
}

function withoutImage(suggestion: ThemeSuggestion): ThemeSuggestion {
  const { imagePrompt: _imagePrompt, image: _image, ...rest } = suggestion;
  return rest;
}

/**
 * Enforces the chosen background mode and mutual exclusion so a look never combines a background
 * image with an animated live scene.
 */
export function enforceThemeBackgroundMode(
  suggestion: ThemeSuggestion,
  mode: ThemeBackgroundMode = "auto",
): ThemeSuggestion {
  switch (mode) {
    case "image":
      return { ...suggestion, background: withoutLiveScene(suggestion.background) };
    case "live": {
      const cleaned = withoutImage(suggestion);
      const scene =
        cleaned.background?.liveScene && cleaned.background.liveScene !== "none"
          ? cleaned.background.liveScene
          : DEFAULT_LIVE_BACKGROUND_SCENE;
      return {
        ...cleaned,
        background: { ...cleaned.background, liveScene: scene },
      };
    }
    case "none": {
      const cleaned = withoutImage(suggestion);
      return { ...cleaned, background: withoutLiveScene(cleaned.background) };
    }
    case "auto":
      if (suggestion.imagePrompt) {
        return { ...suggestion, background: withoutLiveScene(suggestion.background) };
      }
      return suggestion;
  }
}

/** Validates one model or client entry; `null` drops it. Numbers are clamped, text is cut. */
export function normalizeThemeSuggestion(
  input: unknown,
  backgroundMode?: ThemeBackgroundMode,
): ThemeSuggestion | null {
  if (!input || typeof input !== "object") return null;
  const value = input as Record<string, unknown>;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const { hue, saturation, accent } = value;
  if (!name || typeof hue !== "number" || !Number.isFinite(hue)) return null;
  if (typeof saturation !== "number" || !Number.isFinite(saturation)) return null;
  if (typeof accent !== "string" || !ACCENT_PATTERN.test(accent)) return null;
  const suggestion: ThemeSuggestion = {
    name: truncateGraphemes(name, THEME_SUGGESTION_NAME_MAX),
    hue: clamp(Math.round(hue), THEME_HUE_MIN, THEME_HUE_MAX),
    saturation: clamp(
      Math.round(saturation),
      THEME_SATURATION_MIN,
      THEME_SUGGESTION_SATURATION_MAX,
    ),
    accent: accent.toLowerCase(),
    ...optionalThemeFields(value),
  };
  return enforceThemeBackgroundMode(suggestion, backgroundMode ?? "auto");
}

/** Accepts `[...]` or `{ "suggestions": [...] }`, keeps valid entries, at most three. */
export function parseThemeSuggestions(
  input: unknown,
  motionOnly = false,
  backgroundMode?: ThemeBackgroundMode,
): ThemeSuggestion[] {
  const list = Array.isArray(input)
    ? input
    : input &&
        typeof input === "object" &&
        Array.isArray((input as { suggestions?: unknown }).suggestions)
      ? (input as { suggestions: unknown[] }).suggestions
      : [];
  return list
    .map((entry) =>
      normalizeThemeSuggestion(
        motionOnly && entry && typeof entry === "object"
          ? { ...entry, hue: 0, saturation: 0, accent: themePalette.accent }
          : entry,
        motionOnly ? undefined : backgroundMode,
      ),
    )
    .filter((entry): entry is ThemeSuggestion => entry !== null)
    .filter((entry) => !motionOnly || hasMotionSuggestion(entry))
    .slice(0, THEME_SUGGESTION_COUNT);
}

/** Only project working-indicator fields belong in a motion preset. */
export function suggestedWorkingIndicator(ui: ThemeSuggestion["interface"]) {
  return {
    ...(ui?.workingStyle ? { style: ui.workingStyle } : {}),
    ...(ui?.workingColor ? { color: ui.workingColor } : {}),
    ...(ui?.workingCustomColor ? { customColor: ui.workingCustomColor } : {}),
    ...(ui?.workingStrength !== undefined ? { strength: ui.workingStrength } : {}),
  };
}

export function hasMotionSuggestion(suggestion: ThemeSuggestion): boolean {
  return (
    Object.keys(suggestion.motion ?? {}).length > 0 ||
    suggestion.background?.liveScene !== undefined ||
    suggestion.background?.liveIntensity !== undefined ||
    Object.keys(suggestedWorkingIndicator(suggestion.interface)).length > 0
  );
}

export const RANDOM_LOOK_COUNT = 6;
/** Every roll holds this many dark and this many light looks. */
export const RANDOM_LOOKS_PER_SCHEME = RANDOM_LOOK_COUNT / 2;

/**
 * Accent hue offsets from the tint: same hue, analogous, square, triad, split complement and
 * complement. Each archetype draws from the subset that gives it its character.
 */
export const ACCENT_HARMONIES = [
  0, 30, -30, 60, -60, 90, -90, 120, -120, 150, 165, 180, 195, 210,
] as const;

type Range = readonly [number, number];
type LookScheme = "light" | "dark";

/**
 * One family of shuffled looks: which schemes it suits, how strongly the canvas is tinted, how
 * deep a dark canvas is, and how the accent relates to the tint.
 */
type LookArchetype = {
  id: string;
  schemes: readonly LookScheme[];
  /** Tint saturation. */
  tint: Range;
  /** Dark canvas depth (darkLightness); light looks ignore it. */
  depth: Range;
  canvas: "pure" | "tinted" | "either";
  /** A fixed window for the tint hue; otherwise the roll spreads hues about the wheel. */
  hue?: Range;
  harmonies: readonly (typeof ACCENT_HARMONIES)[number][];
  accentSaturation: Range;
  accentLightness: Range;
  /** Names come from the ink and paper family whatever the hue. */
  neutral?: boolean;
};

const BOTH: readonly LookScheme[] = ["dark", "light"];

export const RANDOM_LOOK_ARCHETYPES: readonly LookArchetype[] = [
  {
    id: "mono-ink",
    schemes: BOTH,
    tint: [0, 8],
    depth: [2, 6],
    canvas: "pure",
    harmonies: [0],
    accentSaturation: [10, 24],
    accentLightness: [55, 70],
    neutral: true,
  },
  {
    id: "muted-editorial",
    schemes: BOTH,
    tint: [6, 18],
    depth: [4, 9],
    canvas: "either",
    harmonies: [0, 30, -30, 180],
    accentSaturation: [35, 55],
    accentLightness: [48, 60],
  },
  {
    id: "jewel-tone",
    schemes: BOTH,
    tint: [25, 45],
    depth: [3, 8],
    canvas: "tinted",
    harmonies: [0, 90, -90, 150, 180, 210],
    accentSaturation: [65, 85],
    accentLightness: [45, 58],
  },
  {
    id: "neon-obsidian",
    schemes: ["dark"],
    tint: [10, 30],
    depth: [0, 3],
    canvas: "pure",
    harmonies: [90, -90, 120, -120, 150, 180, 210],
    accentSaturation: [85, 100],
    accentLightness: [58, 68],
  },
  {
    id: "soft-charcoal",
    schemes: ["dark"],
    tint: [3, 10],
    depth: [10, 16],
    canvas: "tinted",
    harmonies: [0, 30, -30, 60, -60],
    accentSaturation: [40, 60],
    accentLightness: [58, 68],
    neutral: true,
  },
  {
    id: "warm-earth",
    schemes: BOTH,
    hue: [15, 45],
    tint: [18, 38],
    depth: [4, 10],
    canvas: "tinted",
    harmonies: [0, 30, -30, 165, 180, 195],
    accentSaturation: [55, 75],
    accentLightness: [46, 58],
  },
  {
    id: "duotone-complement",
    schemes: BOTH,
    tint: [20, 40],
    depth: [3, 9],
    canvas: "either",
    harmonies: [165, 180, 195],
    accentSaturation: [65, 85],
    accentLightness: [50, 60],
  },
  {
    id: "analogous-calm",
    schemes: BOTH,
    tint: [12, 30],
    depth: [3, 10],
    canvas: "either",
    harmonies: [30, -30, 60, -60],
    accentSaturation: [45, 65],
    accentLightness: [50, 62],
  },
  {
    id: "triad-pop",
    schemes: BOTH,
    tint: [15, 35],
    depth: [3, 8],
    canvas: "either",
    harmonies: [120, -120],
    accentSaturation: [70, 90],
    accentLightness: [50, 60],
  },
  {
    id: "pastel-paper",
    schemes: ["light"],
    tint: [20, 40],
    depth: [4, 4],
    canvas: "tinted",
    harmonies: [0, 30, -30, 60, -60, 180],
    accentSaturation: [45, 65],
    accentLightness: [40, 50],
  },
  {
    id: "warm-linen-paper",
    schemes: ["light"],
    hue: [28, 45],
    tint: [18, 35],
    depth: [4, 4],
    canvas: "tinted",
    harmonies: [0, -30, 165, 180, 195],
    accentSaturation: [55, 75],
    accentLightness: [35, 45],
  },
  {
    id: "porcelain-white",
    schemes: ["light"],
    tint: [0, 8],
    depth: [4, 4],
    canvas: "pure",
    harmonies: [0, 90, -90, 120, -120, 150, 180, 210],
    accentSaturation: [70, 90],
    accentLightness: [40, 50],
  },
];

/** The name family for an accent hue; ink-and-paper archetypes always use the neutral family. */
export function lookNameFamily(accentHue: number, neutral = false): LookNameFamily {
  if (neutral) return "neutral";
  const hue = ((accentHue % 360) + 360) % 360;
  if (hue >= 330 || hue < 15) return "rose";
  if (hue < 60) return "warm";
  if (hue < 170) return "green";
  if (hue < 255) return "cool";
  return "violet";
}

/** A shuffled look with the archetype it came from. */
export type RandomLook = { archetype: string; suggestion: ThemeSuggestion };

/** Chance that a shuffled look also carries a subtle gradient or a matching code theme. */
const EXTRA_CHANCE = 0.2;

/** Draws one item and removes it, so a roll never repeats it. */
function draw<T>(items: T[], random: () => number): T | undefined {
  return items.splice(Math.floor(random() * items.length), 1)[0];
}

/**
 * Six looks from six distinct archetypes, three dark and three light; the `current` scheme's
 * three come first (dark first when unknown). Hues spread about the wheel with jitter unless the
 * archetype owns a hue window, names come from the family of the accent hue, and a fifth of the
 * looks add a subtle gradient or a matching code theme. Fonts are left alone because they depend
 * on what this device has installed. `random` is injectable so the spread is testable.
 */
export function randomThemeLooks(
  random: () => number = Math.random,
  current?: LookScheme,
): RandomLook[] {
  const between = ([min, max]: Range) => min + random() * (max - min);
  const pool = [...RANDOM_LOOK_ARCHETYPES];
  const pickFor = (scheme: LookScheme) => {
    const fitting = pool.filter((entry) => entry.schemes.includes(scheme));
    const chosen = fitting[Math.floor(random() * fitting.length)] ?? fitting[0]!;
    pool.splice(pool.indexOf(chosen), 1);
    return chosen;
  };
  const first: LookScheme = current ?? "dark";
  const second: LookScheme = first === "dark" ? "light" : "dark";
  // Nine archetypes suit dark and ten suit light, so light still finds three after dark took its.
  const picks: { scheme: LookScheme; archetype: LookArchetype }[] = [];
  for (const scheme of ["dark", "light"] as const)
    for (let index = 0; index < RANDOM_LOOKS_PER_SCHEME; index++)
      picks.push({ scheme, archetype: pickFor(scheme) });
  const ordered = [
    ...picks.filter((entry) => entry.scheme === first),
    ...picks.filter((entry) => entry.scheme === second),
  ];
  const names = Object.fromEntries(
    Object.entries(RANDOM_LOOK_NAMES).map(([family, list]) => [family, [...list]]),
  ) as Record<LookNameFamily, string[]>;
  const base = random() * 360;
  const step = 360 / RANDOM_LOOK_COUNT;
  return ordered.map(({ scheme, archetype }, index) => {
    const spread = base + index * step + (random() - 0.5) * step * 0.5;
    const hue = Math.round((archetype.hue ? between(archetype.hue) : spread) + 360) % 360;
    const harmony = archetype.harmonies[Math.floor(random() * archetype.harmonies.length)] ?? 0;
    const accentHue = (hue + harmony + 360) % 360;
    const saturation = Math.round(between(archetype.tint));
    const accent = ensureAccentContrast(
      hslToHex(accentHue, between(archetype.accentSaturation), between(archetype.accentLightness)),
    );
    const family = lookNameFamily(accentHue, archetype.neutral);
    const name =
      draw(names[family], random) ?? draw(names.neutral, random) ?? RANDOM_LOOK_NAMES.neutral[0]!;
    const canvas =
      archetype.canvas === "either" ? (random() < 0.5 ? "pure" : "tinted") : archetype.canvas;
    const suggestion: ThemeSuggestion = {
      name,
      scheme,
      canvas,
      hue,
      saturation,
      ...(scheme === "dark"
        ? {
            darkLightness: clamp(
              Math.round(between(archetype.depth)),
              APPEARANCE_RANGES.darkLightness.min,
              THEME_SUGGESTION_DARK_LIGHTNESS_MAX,
            ),
          }
        : {}),
      accent,
    };
    if (random() < EXTRA_CHANCE) {
      const [ground] = suggestionSwatches(suggestion);
      const glow =
        scheme === "light"
          ? hslToHex(accentHue, Math.max(saturation, 20) * 0.6, 92)
          : hslToHex(
              accentHue,
              Math.max(saturation, 20) * 0.8,
              (suggestion.darkLightness ?? 4) + 6,
            );
      const gradient = sanitizeBackgroundGradient({
        name,
        type: random() < 0.5 ? "linear" : "radial",
        angle: Math.floor(random() * 360),
        stops: [ground, glow, ground],
      });
      if (gradient) suggestion.gradient = gradient;
    }
    if (random() < EXTRA_CHANCE) suggestion.codeTheme = scheme === "light" ? "github" : "dracula";
    return { archetype: archetype.id, suggestion };
  });
}

/** {@link randomThemeLooks} without the archetype names. */
export function randomThemeSuggestions(
  random: () => number = Math.random,
  current?: LookScheme,
): ThemeSuggestion[] {
  return randomThemeLooks(random, current).map((entry) => entry.suggestion);
}

/**
 * The four swatch colours a suggestion previews: canvas, surface, line and accent. A light look
 * previews on light paper; every other look on a dark canvas of its own depth.
 */
export function suggestionSwatches(suggestion: ThemeSuggestion): [string, string, string, string] {
  const s = suggestion.saturation;
  if (suggestion.scheme === "light") {
    const paper = suggestion.canvas === "pure" ? 99 : 97;
    return [
      hslToHex(suggestion.hue, s * 0.5, paper),
      hslToHex(suggestion.hue, s * 0.55, paper - 5),
      hslToHex(suggestion.hue, s * 0.5, paper - 15),
      suggestion.accent,
    ];
  }
  const depth = suggestion.darkLightness ?? 4;
  return [
    hslToHex(suggestion.hue, s * 0.6, depth),
    hslToHex(suggestion.hue, s * 0.7, depth + 5),
    hslToHex(suggestion.hue, s * 0.7, depth + 14),
    suggestion.accent,
  ];
}

/** The Appearance tabs a suggestion changes, in tab order; tint and accent always change Theme. */
export type ThemeSuggestionArea =
  | "theme"
  | "background"
  | "interface"
  | "chat"
  | "typography"
  | "motion";

/**
 * Drops font families that are not installed on this desktop so missing fonts do not silently
 * fall back to the platform default. `"System"` is always valid.
 */
export function filterSuggestionInstalledFonts(
  suggestion: ThemeSuggestion,
  installed: { all: readonly string[]; monospace: readonly string[] } | undefined,
): ThemeSuggestion {
  if (!installed || (installed.all.length === 0 && installed.monospace.length === 0))
    return suggestion;
  const all = new Set(["system", ...installed.all.map((family) => family.toLowerCase())]);
  const mono = new Set(["system", ...installed.monospace.map((family) => family.toLowerCase())]);
  const keepAll = (name: string | undefined) =>
    name && all.has(name.toLowerCase()) ? name : undefined;
  const keepMono = (name: string | undefined) =>
    name && mono.has(name.toLowerCase()) ? name : undefined;
  let next: ThemeSuggestion = suggestion;
  const interfaceFont = keepAll(suggestion.interfaceFont);
  const codeFont = keepMono(suggestion.codeFont);
  if (interfaceFont !== suggestion.interfaceFont || codeFont !== suggestion.codeFont) {
    const { interfaceFont: _i, codeFont: _c, ...rest } = next;
    next = {
      ...rest,
      ...(interfaceFont ? { interfaceFont } : {}),
      ...(codeFont ? { codeFont } : {}),
    };
  }
  if (next.typography?.terminalFont !== undefined) {
    const terminalFont = keepMono(next.typography.terminalFont);
    if (terminalFont !== next.typography.terminalFont) {
      const { terminalFont: _t, ...restType } = next.typography;
      const typography = terminalFont ? { ...restType, terminalFont } : restType;
      const { typography: _old, ...rest } = next;
      next = Object.keys(typography).length > 0 ? { ...rest, typography } : rest;
    }
  }
  return next;
}

export function suggestionAreas(suggestion: ThemeSuggestion): ThemeSuggestionArea[] {
  const areas: ThemeSuggestionArea[] = ["theme"];
  if (suggestion.gradient || suggestion.background || suggestion.image) areas.push("background");
  if (suggestion.density || suggestion.interface) areas.push("interface");
  if (suggestion.chat) areas.push("chat");
  if (
    suggestion.interfaceFont ||
    suggestion.codeFont ||
    suggestion.codeTheme ||
    suggestion.typography
  )
    areas.push("typography");
  if (suggestion.motion) areas.push("motion");
  return areas;
}
