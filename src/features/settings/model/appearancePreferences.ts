import {
  acceptAppearanceStorageChange,
  registerAppearanceSaveFailure,
  writeAppearanceValue,
} from "./appearancePersistence";
import {
  ACCENT_READABILITY_DEFAULT,
  isAccentReadability,
  type AccentReadability,
} from "./accentContrast";
import {
  normalizeFontPreference,
  resolveFontFamily,
  sanitizeCustomFontName,
} from "./fontPreference";
import { preloadBundledFont } from "./bundledFonts";
import {
  FILE_REF_KINDS,
  FILE_REF_TONES,
  FILE_REF_TONE_DEFAULTS,
  type FileRefKind,
  type FileRefTone,
} from "../../../shared/lib/fileReferenceKind";
import { APPEARANCE_CHOICES, APPEARANCE_RANGES } from "./themeRanges";
import {
  TEXT_COLOR_CUSTOM_DEFAULT,
  TEXT_COLOR_DEFAULT,
  TEXT_COLOR_SOURCES,
  deriveThemeTextSurfaces,
  normalizeTextColorCustom,
  resolveTextInk,
  type TextColorSource,
} from "./textInk";

export { TEXT_COLOR_CUSTOM_DEFAULT, TEXT_COLOR_DEFAULT, TEXT_COLOR_SOURCES, type TextColorSource };

export const APPEARANCE_PREFERENCES_EVENT = "bycoda.appearancePreferencesChanged";
const KEY = "bycoda.appearancePreferences.v1";
/** Terminal text uses the code font unless the owner picks a separate one. */
export const TERMINAL_FONT_SOURCES = ["code", "custom"] as const;
export type TerminalFontSource = (typeof TERMINAL_FONT_SOURCES)[number];
/**
 * The main canvas tone. "pure" paints the shared canvas pure black in dark mode and pure white in
 * light mode for every theme palette; "tinted" keeps the palette's own tinted canvas. Owner
 * decision 2026-10-31 (V3-039): Pure is the default, including for records saved before it existed.
 */
export const CANVAS_BACKGROUNDS = ["pure", "tinted"] as const;
export type CanvasBackground = (typeof CANVAS_BACKGROUNDS)[number];
export const CANVAS_BACKGROUND_DEFAULT: CanvasBackground = "pure";
/** Reading surface behind assistant replies: a column of the reply, the whole column, or none. */
export const TRANSCRIPT_SURFACES = APPEARANCE_CHOICES.transcriptSurface;
export type TranscriptSurface = (typeof TRANSCRIPT_SURFACES)[number];
export const TRANSCRIPT_CARDS = APPEARANCE_CHOICES.transcriptCards;
export type TranscriptCards = (typeof TRANSCRIPT_CARDS)[number];
/** "hover" reveals the message actions on hover or focus; the latest turn always shows them. */
export const TRANSCRIPT_ACTIONS = APPEARANCE_CHOICES.transcriptActions;
export type TranscriptActions = (typeof TRANSCRIPT_ACTIONS)[number];
/** "plain" draws file references in the link tone; "colored" tints their ink by kind. */
export const FILE_REF_STYLES = APPEARANCE_CHOICES.fileRefStyle;
export type FileRefStyle = (typeof FILE_REF_STYLES)[number];
/** Alternating sidebar row stripe tint strength. */
export const ROW_STRIPE_TONES = APPEARANCE_CHOICES.rowStripeTone;
export type RowStripeTone = (typeof ROW_STRIPE_TONES)[number];
/** Stored field of each kind's tone: `fileToneCode`, `fileToneDocs`, ... */
export type FileToneField = `fileTone${Capitalize<FileRefKind>}`;
export const FILE_TONE_FIELDS = Object.fromEntries(
  FILE_REF_KINDS.map((kind) => [kind, `fileTone${kind[0]!.toUpperCase()}${kind.slice(1)}`]),
) as Record<FileRefKind, FileToneField>;
const FILE_TONE_DEFAULTS = Object.fromEntries(
  FILE_REF_KINDS.map((kind) => [FILE_TONE_FIELDS[kind], FILE_REF_TONE_DEFAULTS[kind]]),
) as Record<FileToneField, FileRefTone>;
/**
 * CSS custom properties that hand each kind's chosen tone to file-references.css. A tone is one
 * of the fixed theme hues, never a free colour.
 */
export function fileRefToneColor(tone: FileRefTone): string {
  return `var(--color-${tone === "neutral" ? "content" : tone})`;
}
export function fileRefHueVars(
  value: Pick<AppearancePreferences, FileToneField>,
): Record<string, string> {
  return Object.fromEntries(
    FILE_REF_KINDS.map((kind) => [
      `--file-ref-hue-${kind}`,
      fileRefToneColor(value[FILE_TONE_FIELDS[kind]]),
    ]),
  );
}
export const APPEARANCE_DEFAULTS = {
  ...FILE_TONE_DEFAULTS,
  transcriptFileRefs: "plain" as FileRefStyle,
  interfaceFont: "Inter",
  interfaceTextSize: APPEARANCE_RANGES.interfaceTextSize.default,
  textColor: TEXT_COLOR_DEFAULT,
  textColorCustom: TEXT_COLOR_CUSTOM_DEFAULT,
  codeFont: "System",
  codeSize: 13,
  codeTheme: "github",
  codeLigatures: true,
  terminalFont: "",
  terminalFontSource: "code",
  terminalSize: 13,
  terminalWeight: 400,
  terminalLineHeight: 1,
  contrast: 100,
  passiveText: 70,
  surfaceContrast: 100,
  accentReadability: ACCENT_READABILITY_DEFAULT,
  canvasBackground: CANVAS_BACKGROUND_DEFAULT,
  controlDensity: "comfortable",
  chatWidth: "comfortable",
  /** Messages sit directly on the pane: no user bubble and no reading surface. */
  userMessageOpacity: 0,
  transcriptSurface: "off",
  transcriptSurfaceOpacity: 90,
  transcriptSurfaceBlur: 0,
  transcriptBodyInk: 92,
  transcriptLetterSpacing: 0,
  transcriptLineSpacing: 0,
  transcriptChromeInk: 78,
  transcriptCards: "inset",
  transcriptActions: "hover",
  messageColor: "theme",
  wordWrap: false,
  wheelZoom: true,
  chatBackgroundLayer: true,
  stripedProjects: false,
  stripedGroups: false,
  stripedSessions: false,
  stripedSessionFolders: false,
  rowStripeTone: "subtle" as RowStripeTone,
} as const;
export type AppearancePreferences = Record<FileToneField, FileRefTone> & {
  interfaceFont: string;
  /** Base interface body size in px (13-16, default 14); scales `--ui-font-*` via `--ui-type-scale`. */
  interfaceTextSize: number;
  /** Primary UI text ink source: follow the theme, force neutral ink, or tint from a custom hue. */
  textColor: TextColorSource;
  /** Saved `#rrggbb` seed for custom text ink; lightness and contrast stay scheme-owned. */
  textColorCustom: string;
  codeFont: string;
  codeSize: number;
  codeTheme: "github" | "dracula";
  /** Programming ligatures (=> != >=) in code and editor text. */
  codeLigatures: boolean;
  /** Empty inherits the application's monospace font. */
  terminalFont: string;
  /** "code" follows the code font; "custom" uses `terminalFont`. */
  terminalFontSource: TerminalFontSource;
  terminalSize: number;
  terminalWeight: number;
  terminalLineHeight: number;
  contrast: number;
  /** Ink percentage for resting navigation entries. */
  passiveText: number;
  /** Percent (50-200) of how strongly cards, fields and dialogs lift off the canvas. */
  surfaceContrast: number;
  /** Contrast level the accent fill, its ink and text selection must reach. */
  accentReadability: AccentReadability;
  /** Main canvas tone; custom surface colors keep their own tinted canvas (see appearance.ts). */
  canvasBackground: CanvasBackground;
  controlDensity: "compact" | "comfortable" | "touch";
  chatWidth: "comfortable" | "wide" | "full";
  userMessageOpacity: number;
  /** Percent (0-100) of the reading surface fill behind assistant replies. */
  transcriptSurface: TranscriptSurface;
  transcriptSurfaceOpacity: number;
  /** Blur of the reading surface in px (0-24); applies only over a background image. */
  transcriptSurfaceBlur: number;
  /** Percent (80-100) of the reply text ink, scaled by Contrast. */
  transcriptBodyInk: number;
  /** Tracking in hundredths of an em and extra line spacing in CSS pixels. */
  transcriptLetterSpacing: number;
  transcriptLineSpacing: number;
  /** Percent (50-100) of the tool and action ink, relative to the reply text ink. */
  transcriptChromeInk: number;
  transcriptCards: TranscriptCards;
  transcriptActions: TranscriptActions;
  /** How file references in replies are tinted; each kind's hue is its `fileTone*` field. */
  transcriptFileRefs: FileRefStyle;
  messageColor: "theme" | "neutral";
  wordWrap: boolean;
  /** Ctrl+wheel outside self-zooming viewers changes the interface scale. */
  wheelZoom: boolean;
  /** Readability veil over chat images; off shows artwork without attenuation. */
  chatBackgroundLayer: boolean;
  /** Alternating row shading for project and crew rows in the left rail. */
  stripedProjects: boolean;
  /** Alternating row shading for project groups and grouped project rows. */
  stripedGroups: boolean;
  /** Alternating row shading for session rows in the sidebar. */
  stripedSessions: boolean;
  /** Alternating row shading for session folder rows in the sidebar. */
  stripedSessionFolders: boolean;
  /** Tint strength used by alternating sidebar rows. */
  rowStripeTone: RowStripeTone;
};
function bounded(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback;
}
function inRange(range: keyof typeof APPEARANCE_RANGES, value: unknown, fallback: number) {
  return bounded(value, fallback, APPEARANCE_RANGES[range].min, APPEARANCE_RANGES[range].max);
}
function oneOf<T extends string>(options: readonly T[], value: unknown, fallback: T): T {
  return options.find((option) => option === value) ?? fallback;
}
/**
 * The assistant opacity this record used to store becomes the reading surface. A stored 0 meant
 * "no fill", which is the `off` surface; any other value is the opacity of a column surface. Transcript fields
 * already stored always win over the leftover value.
 */
function transcriptFieldsFromLegacy(
  value: Partial<AppearancePreferences> & { assistantMessageOpacity?: unknown },
): Partial<AppearancePreferences> {
  const legacy = value.assistantMessageOpacity;
  if (
    value.transcriptSurfaceOpacity !== undefined ||
    typeof legacy !== "number" ||
    !Number.isFinite(legacy)
  )
    return {};
  const surface = value.transcriptSurface ?? (legacy > 0 ? "column" : "off");
  return legacy > 0
    ? { transcriptSurface: surface, transcriptSurfaceOpacity: legacy }
    : { transcriptSurface: surface };
}
export function normalizeAppearancePreferences(
  input: Partial<AppearancePreferences> & { assistantMessageOpacity?: unknown },
): AppearancePreferences {
  const value = { ...input, ...transcriptFieldsFromLegacy(input) };
  return {
    interfaceFont:
      typeof value.interfaceFont !== "string" || !value.interfaceFont.trim()
        ? APPEARANCE_DEFAULTS.interfaceFont
        : normalizeFontPreference(value.interfaceFont) === "System" &&
            value.interfaceFont.trim().toLowerCase() !== "system"
          ? APPEARANCE_DEFAULTS.interfaceFont
          : normalizeFontPreference(value.interfaceFont),
    interfaceTextSize: inRange(
      "interfaceTextSize",
      value.interfaceTextSize,
      APPEARANCE_DEFAULTS.interfaceTextSize,
    ),
    textColor: oneOf(TEXT_COLOR_SOURCES, value.textColor, APPEARANCE_DEFAULTS.textColor),
    textColorCustom: normalizeTextColorCustom(
      value.textColorCustom,
      APPEARANCE_DEFAULTS.textColorCustom,
    ),
    codeFont: normalizeFontPreference(value.codeFont),
    codeSize: bounded(
      value.codeSize,
      13,
      APPEARANCE_RANGES.codeSize.min,
      APPEARANCE_RANGES.codeSize.max,
    ),
    codeTheme: value.codeTheme === "dracula" ? "dracula" : "github",
    codeLigatures: value.codeLigatures !== false,
    terminalFont: sanitizeCustomFontName(value.terminalFont),
    // Records saved before the source choice existed keep a custom terminal font when one was set.
    terminalFontSource:
      value.terminalFontSource === "custom" ||
      (value.terminalFontSource !== "code" &&
        typeof value.terminalFont === "string" &&
        value.terminalFont.trim() !== "")
        ? "custom"
        : "code",
    // Existing installations used the editor size until terminal preferences existed.
    terminalSize: bounded(
      value.terminalSize,
      bounded(value.codeSize, 13, APPEARANCE_RANGES.codeSize.min, APPEARANCE_RANGES.codeSize.max),
      APPEARANCE_RANGES.terminalSize.min,
      APPEARANCE_RANGES.terminalSize.max,
    ),
    terminalWeight: [300, 400, 500, 600, 700].includes(value.terminalWeight ?? 0)
      ? value.terminalWeight!
      : 400,
    terminalLineHeight: [1, 1.15, 1.35, 1.5].includes(value.terminalLineHeight ?? 0)
      ? value.terminalLineHeight!
      : 1,
    contrast: bounded(
      value.contrast,
      100,
      APPEARANCE_RANGES.contrast.min,
      APPEARANCE_RANGES.contrast.max,
    ),
    passiveText: inRange("passiveText", value.passiveText, APPEARANCE_DEFAULTS.passiveText),
    surfaceContrast: bounded(
      value.surfaceContrast,
      100,
      APPEARANCE_RANGES.surfaceContrast.min,
      APPEARANCE_RANGES.surfaceContrast.max,
    ),
    // Records saved before this preference existed have no value: they resolve to "auto".
    accentReadability: isAccentReadability(value.accentReadability)
      ? value.accentReadability
      : ACCENT_READABILITY_DEFAULT,
    // A saved tone is kept as chosen; only missing or unknown values take the default.
    canvasBackground:
      value.canvasBackground === "pure" || value.canvasBackground === "tinted"
        ? value.canvasBackground
        : CANVAS_BACKGROUND_DEFAULT,
    controlDensity:
      value.controlDensity === "compact" || value.controlDensity === "touch"
        ? value.controlDensity
        : APPEARANCE_DEFAULTS.controlDensity,
    chatWidth:
      value.chatWidth === "wide" || value.chatWidth === "full" ? value.chatWidth : "comfortable",
    userMessageOpacity: inRange(
      "userMessageOpacity",
      value.userMessageOpacity,
      APPEARANCE_DEFAULTS.userMessageOpacity,
    ),
    transcriptSurface: oneOf(
      TRANSCRIPT_SURFACES,
      value.transcriptSurface,
      APPEARANCE_DEFAULTS.transcriptSurface,
    ),
    transcriptSurfaceOpacity: inRange(
      "transcriptSurfaceOpacity",
      value.transcriptSurfaceOpacity,
      APPEARANCE_DEFAULTS.transcriptSurfaceOpacity,
    ),
    transcriptSurfaceBlur: inRange("transcriptSurfaceBlur", value.transcriptSurfaceBlur, 0),
    transcriptBodyInk: inRange("transcriptBodyInk", value.transcriptBodyInk, 92),
    transcriptLetterSpacing: inRange("transcriptLetterSpacing", value.transcriptLetterSpacing, 0),
    transcriptLineSpacing: inRange("transcriptLineSpacing", value.transcriptLineSpacing, 0),
    transcriptChromeInk: inRange("transcriptChromeInk", value.transcriptChromeInk, 78),
    transcriptCards: oneOf(TRANSCRIPT_CARDS, value.transcriptCards, "inset"),
    transcriptActions: oneOf(TRANSCRIPT_ACTIONS, value.transcriptActions, "hover"),
    transcriptFileRefs: oneOf(FILE_REF_STYLES, value.transcriptFileRefs, "plain"),
    ...(Object.fromEntries(
      FILE_REF_KINDS.map((kind) => {
        const field = FILE_TONE_FIELDS[kind];
        return [field, oneOf(FILE_REF_TONES, value[field], FILE_REF_TONE_DEFAULTS[kind])];
      }),
    ) as Record<FileToneField, FileRefTone>),
    messageColor: value.messageColor === "neutral" ? "neutral" : "theme",
    wordWrap: value.wordWrap === true,
    wheelZoom: value.wheelZoom !== false,
    chatBackgroundLayer: value.chatBackgroundLayer !== false,
    stripedProjects: value.stripedProjects === true,
    stripedGroups: value.stripedGroups === true,
    stripedSessions: value.stripedSessions === true,
    stripedSessionFolders: value.stripedSessionFolders === true,
    rowStripeTone: oneOf(ROW_STRIPE_TONES, value.rowStripeTone, APPEARANCE_DEFAULTS.rowStripeTone),
  };
}
let lastKnownPreferences: AppearancePreferences | null = null;
let cachedPreferenceRaw: string | null | undefined;
let invalidPreferenceRaw: string | undefined;
let preferenceReadUnavailable = false;
export function appearancePreferencesReadUnavailable() {
  return preferenceReadUnavailable;
}

export function loadAppearancePreferences(): AppearancePreferences {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === cachedPreferenceRaw && lastKnownPreferences) {
      preferenceReadUnavailable = false;
      return lastKnownPreferences;
    }
    if (raw !== null && raw === invalidPreferenceRaw) {
      preferenceReadUnavailable = true;
      return lastKnownPreferences ?? { ...APPEARANCE_DEFAULTS };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw ?? "{}");
    } catch (error) {
      invalidPreferenceRaw = raw ?? undefined;
      throw error;
    }
    const value = normalizeAppearancePreferences(parsed ?? {});
    lastKnownPreferences = value;
    cachedPreferenceRaw = raw;
    invalidPreferenceRaw = undefined;
    preferenceReadUnavailable = false;
    return value;
  } catch {
    preferenceReadUnavailable = true;
    return lastKnownPreferences ?? { ...APPEARANCE_DEFAULTS };
  }
}
/** CSS family the terminal uses when it has its own font; "" follows the code font. */
export function terminalFontFamily(
  value: Pick<AppearancePreferences, "terminalFontSource" | "terminalFont">,
): string {
  if (value.terminalFontSource !== "custom") return "";
  return resolveFontFamily(value.terminalFont) ?? "";
}

const TEXT_INK_PROPERTIES = ["--ui-text-ink", "--ui-text-ink-dark", "--ui-text-ink-light"] as const;

function readRootNumber(root: HTMLElement, property: string, fallback: number): number {
  const raw = root.style.getPropertyValue(property);
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Resolves and publishes contrast-safe primary text ink variables (`--ui-text-ink`,
 * `--ui-text-ink-dark`, `--ui-text-ink-light`) without touching `--color-content`.
 */
export function applyTextInk(
  value: Pick<
    AppearancePreferences,
    "textColor" | "textColorCustom" | "canvasBackground" | "contrast" | "surfaceContrast"
  >,
) {
  const root = document.documentElement;
  root.dataset.textColor = value.textColor;
  if (value.textColor === "custom") {
    root.dataset.textColorCustom = value.textColorCustom;
  } else {
    delete root.dataset.textColorCustom;
  }
  if (value.textColor === "theme") {
    for (const property of TEXT_INK_PROPERTIES) root.style.removeProperty(property);
    return null;
  }
  const scheme: "dark" | "light" = root.classList.contains("theme-light") ? "light" : "dark";
  const surfaces = deriveThemeTextSurfaces({
    hue: readRootNumber(root, "--theme-hue", 216),
    saturation: readRootNumber(root, "--theme-saturation", 24),
    darkLightness: readRootNumber(root, "--theme-dark-lightness", 4),
    canvasBackground: value.canvasBackground,
    surfaceContrast: value.surfaceContrast,
  });
  const darkInk = resolveTextInk({
    source: value.textColor,
    customColor: value.textColorCustom,
    scheme: "dark",
    canvasHex: surfaces.dark.canvasHex,
    cardHex: surfaces.dark.cardHex,
    contrast: value.contrast,
  });
  const lightInk = resolveTextInk({
    source: value.textColor,
    customColor: value.textColorCustom,
    scheme: "light",
    canvasHex: surfaces.light.canvasHex,
    cardHex: surfaces.light.cardHex,
    contrast: value.contrast,
  });
  const active = scheme === "light" ? lightInk : darkInk;
  if (!active || !darkInk || !lightInk) {
    for (const property of TEXT_INK_PROPERTIES) root.style.removeProperty(property);
    return null;
  }
  root.style.setProperty("--ui-text-ink", active.hex);
  root.style.setProperty("--ui-text-ink-dark", darkInk.hex);
  root.style.setProperty("--ui-text-ink-light", lightInk.hex);
  return active;
}

/** Re-resolves the active text ink when theme scheme, tint, dark lightness, or canvas tone changes. */
export function refreshTextInk() {
  const root = document.documentElement;
  const saved = loadAppearancePreferences();
  const liveSource = root.dataset.textColor;
  const textColor: TextColorSource =
    liveSource === "theme" || liveSource === "neutral" || liveSource === "custom"
      ? liveSource
      : saved.textColor;
  const liveCustom = root.dataset.textColorCustom;
  const textColorCustom =
    typeof liveCustom === "string"
      ? normalizeTextColorCustom(liveCustom, saved.textColorCustom)
      : saved.textColorCustom;
  const liveCanvas = root.dataset.canvasBackgroundPreference;
  const canvasBackground: CanvasBackground =
    liveCanvas === "pure" || liveCanvas === "tinted" ? liveCanvas : saved.canvasBackground;
  return applyTextInk({
    textColor,
    textColorCustom,
    canvasBackground,
    contrast: saved.contrast,
    surfaceContrast: saved.surfaceContrast,
  });
}

export function applyPassiveText(percent: number) {
  document.documentElement.style.setProperty("--ui-passive-text-strength", `${percent}%`);
}

export function applyAppearancePreferences(value: AppearancePreferences) {
  applyPassiveText(value.passiveText);
  const root = document.documentElement;
  root.classList.toggle("chat-background-layer-off", value.chatBackgroundLayer === false);
  root.dataset.controlDensity = value.controlDensity;
  root.dataset.codeTheme = value.codeTheme;
  root.dataset.accentReadability = value.accentReadability;
  root.dataset.chatMessageColor = value.messageColor;
  root.toggleAttribute("data-chat-user-surface-off", value.userMessageOpacity === 0);
  root.style.setProperty("--appearance-user-message-opacity", `${value.userMessageOpacity}%`);
  root.dataset.transcriptSurface = value.transcriptSurface;
  root.dataset.transcriptCards = value.transcriptCards;
  root.dataset.transcriptActions = value.transcriptActions;
  root.dataset.fileRefs = value.transcriptFileRefs;
  for (const [name, hue] of Object.entries(fileRefHueVars(value)))
    root.style.setProperty(name, hue);
  // The backdrop layer only exists while a blur is asked for (blur 0 opens none).
  root.toggleAttribute("data-transcript-blur", value.transcriptSurfaceBlur > 0);
  root.style.setProperty(
    "--appearance-transcript-surface-opacity",
    `${value.transcriptSurfaceOpacity}%`,
  );
  root.style.setProperty(
    "--appearance-transcript-surface-blur",
    `${value.transcriptSurfaceBlur}px`,
  );
  root.style.setProperty("--appearance-transcript-body-ink", `${value.transcriptBodyInk}%`);
  root.style.setProperty("--reply-tracking", `${value.transcriptLetterSpacing / 100}em`);
  root.style.setProperty("--reply-line-gap", `${value.transcriptLineSpacing}px`);
  root.style.setProperty("--appearance-transcript-chrome-ink", `${value.transcriptChromeInk}%`);
  // Unitless multiplier the transcript ink reads; Contrast 100 leaves it at 1.
  root.style.setProperty("--appearance-contrast-scale", String(value.contrast / 100));
  // The chosen tone; appearance.ts resolves the effective `data-canvas-background` from it.
  root.dataset.canvasBackgroundPreference = value.canvasBackground;
  for (const [property, font, fallback] of [
    ["--font-sans", value.interfaceFont, "sans-serif"],
    ["--font-mono", value.codeFont, "monospace"],
  ] as const) {
    const family = resolveFontFamily(font);
    if (family === undefined) root.style.removeProperty(property);
    else root.style.setProperty(property, `"${family}", ${fallback}`);
  }
  preloadBundledFont(resolveFontFamily(value.interfaceFont));
  preloadBundledFont(resolveFontFamily(value.codeFont));
  preloadBundledFont(terminalFontFamily(value));
  // Unitless multiplier the `--ui-font-*` tokens read; default 14px leaves the property unset.
  if (value.interfaceTextSize === APPEARANCE_DEFAULTS.interfaceTextSize)
    root.style.removeProperty("--ui-type-scale");
  else
    root.style.setProperty(
      "--ui-type-scale",
      String(value.interfaceTextSize / APPEARANCE_DEFAULTS.interfaceTextSize),
    );
  root.dataset.codeLigatures = value.codeLigatures ? "on" : "off";
  root.style.setProperty("--appearance-code-size", `${value.codeSize}px`);
  root.style.setProperty("--appearance-stroke-strength", `${(7 * value.contrast) / 100}%`);
  root.style.setProperty(
    "--appearance-secondary-strength",
    `${Math.min(100, (85 * value.contrast) / 100)}%`,
  );
  // Unitless multiplier the layer tokens read; the default leaves the property unset.
  if (value.surfaceContrast === APPEARANCE_DEFAULTS.surfaceContrast)
    root.style.removeProperty("--appearance-layer-strength");
  else root.style.setProperty("--appearance-layer-strength", String(value.surfaceContrast / 100));
  root.style.setProperty(
    "--appearance-chat-width",
    value.chatWidth === "full" ? "100%" : value.chatWidth === "wide" ? "76rem" : "52rem",
  );
  root.classList.toggle("appearance-word-wrap", value.wordWrap);
  root.toggleAttribute("data-stripe-projects", value.stripedProjects);
  root.toggleAttribute("data-stripe-groups", value.stripedGroups);
  root.toggleAttribute("data-stripe-sessions", value.stripedSessions);
  root.toggleAttribute("data-stripe-session-folders", value.stripedSessionFolders);
  root.dataset.rowStripeTone = value.rowStripeTone;
  applyTextInk(value);
}
export function saveAppearancePreferences(
  value: AppearancePreferences,
  base = lastKnownPreferences,
) {
  const retry = () => {
    try {
      saveAppearancePreferences(value, base);
      return true;
    } catch {
      return false;
    }
  };
  let readSucceeded = false;
  try {
    // Read the whole record before replacing it; merge only fields edited from the known base.
    const current = normalizeAppearancePreferences(
      JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {},
    );
    readSucceeded = true;
    const edits = Object.fromEntries(
      Object.entries(value).filter(
        ([key, next]) => !base || next !== base[key as keyof AppearancePreferences],
      ),
    );
    const next = normalizeAppearancePreferences({ ...current, ...edits });
    preferenceReadUnavailable = false;
    const notify = () => {
      lastKnownPreferences = next;
      cachedPreferenceRaw = undefined;
      applyAppearancePreferences(next);
      window.dispatchEvent(new Event(APPEARANCE_PREFERENCES_EVENT));
    };
    if (
      !writeAppearanceValue(
        KEY,
        JSON.stringify(next),
        "appearance-preferences",
        notify,
        false,
        retry,
      )
    )
      throw new Error("Could not save appearance preferences.");
    return next;
  } catch (error) {
    if (!readSucceeded) preferenceReadUnavailable = true;
    registerAppearanceSaveFailure({
      key: KEY,
      value: null,
      settingId: "appearance-preferences",
      applied: false,
      notify: () => {},
      retry,
    });
    throw error;
  }
}
export function initAppearancePreferences() {
  applyAppearancePreferences(loadAppearancePreferences());
  window.addEventListener("storage", (event) => {
    if (event.key === KEY || event.key === null) {
      acceptAppearanceStorageChange(event.key);
      applyAppearancePreferences(loadAppearancePreferences());
      window.dispatchEvent(new Event(APPEARANCE_PREFERENCES_EVENT));
    }
  });
}
