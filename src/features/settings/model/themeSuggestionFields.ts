import { sanitizeCustomFontName } from "./fontPreference";
import { FILE_REF_TONES } from "../../../shared/lib/fileReferenceKind";
import { APPEARANCE_CHOICES as CHOICES, APPEARANCE_RANGES as RANGES } from "./themeRanges";

/**
 * The Appearance settings beyond tint, accent, scheme, canvas and fonts that a generated theme may
 * set, grouped like the Appearance tabs. Each spec reads its bounds and choices from
 * `themeRanges.ts`, the same source the settings models use. This file stays free of UI and storage
 * imports so the Host can validate and describe the fields.
 */
type NumberSpec = { kind: "number"; min: number; max: number };
type ChoiceSpec<T extends string | number> = {
  kind: "choice";
  values: readonly T[];
};
type NumberOrChoiceSpec<T extends string> = {
  kind: "number-or-choice";
  min: number;
  max: number;
  values: readonly T[];
};
type FlagSpec = { kind: "flag" };
type FontSpec = { kind: "font" };
type ColorSpec = { kind: "color" };
type FieldSpec =
  | NumberSpec
  | ChoiceSpec<string | number>
  | NumberOrChoiceSpec<string>
  | FlagSpec
  | FontSpec
  | ColorSpec;

type FieldValue<S> = S extends NumberSpec
  ? number
  : S extends FlagSpec
    ? boolean
    : S extends FontSpec | ColorSpec
      ? string
      : S extends ChoiceSpec<infer T>
        ? T
        : S extends NumberOrChoiceSpec<infer T>
          ? number | T
          : never;
type GroupValues<G> = { [K in keyof G]?: FieldValue<G[K]> };

const number = (min: number, max: number): NumberSpec => ({
  kind: "number",
  min,
  max,
});
const choice = <T extends string | number>(values: readonly T[]): ChoiceSpec<T> => ({
  kind: "choice",
  values,
});
const numberOrChoice = <T extends string>(
  min: number,
  max: number,
  values: readonly T[],
): NumberOrChoiceSpec<T> => ({
  kind: "number-or-choice",
  min,
  max,
  values,
});
const flag: FlagSpec = { kind: "flag" };
const font: FontSpec = { kind: "font" };
const color: ColorSpec = { kind: "color" };
const percent = (range: { min: number; max: number }, floor = 0, cap = 1) =>
  number(Math.round(Math.max(range.min, floor) * 100), Math.round(Math.min(range.max, cap) * 100));

export const THEME_BACKGROUND_MODES = ["auto", "image", "live", "none"] as const;
export type ThemeBackgroundMode = (typeof THEME_BACKGROUND_MODES)[number];

export function isThemeBackgroundMode(value: unknown): value is ThemeBackgroundMode {
  return typeof value === "string" && (THEME_BACKGROUND_MODES as readonly string[]).includes(value);
}

const LIVE_BACKGROUND_SCENES = CHOICES.liveScene.filter(
  (scene): scene is Exclude<(typeof CHOICES.liveScene)[number], "none"> => scene !== "none",
);

export const DEFAULT_LIVE_BACKGROUND_SCENE: (typeof LIVE_BACKGROUND_SCENES)[number] = "soft-aurora";

/** Cycles through built-in live background scenes (excluding `"none"`). */
export function nextLiveBackgroundScene(current?: string): (typeof LIVE_BACKGROUND_SCENES)[number] {
  const index = current
    ? LIVE_BACKGROUND_SCENES.indexOf(current as (typeof LIVE_BACKGROUND_SCENES)[number])
    : -1;
  return LIVE_BACKGROUND_SCENES[(index + 1) % LIVE_BACKGROUND_SCENES.length]!;
}

/** Limits a generated theme keeps tighter than the sliders, so no theme makes the app unreadable. */
export const THEME_SUGGESTION_GUARDS = {
  // Generated themes keep pane borders visible: contrast also scales the stroke ink (7% * contrast).
  contrastMin: 115,
  paneOpacityMin: 0.7,
  uiScaleMin: 0.8,
  uiScaleMax: 1.5,
  terminalSizeGap: 2,
} as const;

export const THEME_FIELD_SPECS = {
  typography: {
    interfaceTextSize: number(RANGES.interfaceTextSize.min, RANGES.interfaceTextSize.max),
    textColor: choice(CHOICES.textColor),
    textColorCustom: color,
    codeSize: number(RANGES.codeSize.min, RANGES.codeSize.max),
    ligatures: flag,
    terminalFont: font,
    terminalFontSource: choice(["code", "custom"] as const),
    terminalSize: number(RANGES.codeSize.min, RANGES.codeSize.max),
    terminalWeight: choice(CHOICES.terminalWeight),
    terminalLineHeight: choice(CHOICES.terminalLineHeight),
  },
  interface: {
    uiScale: percent(
      RANGES.uiScale,
      THEME_SUGGESTION_GUARDS.uiScaleMin,
      THEME_SUGGESTION_GUARDS.uiScaleMax,
    ),
    contrast: number(
      Math.max(RANGES.contrast.min, THEME_SUGGESTION_GUARDS.contrastMin),
      RANGES.contrast.max,
    ),
    passiveText: number(RANGES.passiveText.min, RANGES.passiveText.max),
    surfaceContrast: number(RANGES.surfaceContrast.min, RANGES.surfaceContrast.max),
    // Generated themes can choose auto or strong; applying preserves a stronger stored choice.
    accentReadability: choice(["auto", "strong"] as const),
    glassBlur: numberOrChoice(RANGES.glassBlur.min, RANGES.glassBlur.max, ["theme"] as const),
    glassOpacity: numberOrChoice(RANGES.glassOpacity.min, RANGES.glassOpacity.max, [
      "theme",
    ] as const),
    diffPalette: choice(CHOICES.diffPalette),
    wheelZoom: flag,
    collapsedProjectRail: choice(["compact", "hidden"] as const),
    groupDelayMs: number(RANGES.groupDelayMs.min, RANGES.groupDelayMs.max),
    rowDensity: choice(CHOICES.rowDensity),
    showModel: flag,
    showBranch: flag,
    scrollbarColor: choice(CHOICES.scrollbarColor),
    scrollbarCustomColor: color,
    scrollbarSize: choice(CHOICES.scrollbarSize),
    scrollbarVisibility: choice(CHOICES.scrollbarVisibility),
    tintSource: choice([...CHOICES.tintSource, "custom"] as const),
    tintColor: color,
    interactionStrength: number(RANGES.interactionStrength.min, RANGES.interactionStrength.max),
    scrollbarStrength: number(RANGES.scrollbarStrength.min, RANGES.scrollbarStrength.max),
    workingColor: choice([...CHOICES.workingColor, "custom"] as const),
    workingCustomColor: color,
    workingStyle: choice(CHOICES.workingStyle),
    workingStrength: number(RANGES.workingStrength.min, RANGES.workingStrength.max),
    stripedProjects: flag,
    stripedGroups: flag,
    stripedSessions: flag,
    stripedSessionFolders: flag,
    rowStripeTone: choice(CHOICES.rowStripeTone),
  },
  chat: {
    layout: choice(CHOICES.transcriptLayout),
    width: choice(CHOICES.chatWidth),
    streaming: choice(CHOICES.streamingTextMode),
    wordWrap: flag,
    surface: choice(CHOICES.transcriptSurface),
    surfaceOpacity: number(
      RANGES.transcriptSurfaceOpacity.min,
      RANGES.transcriptSurfaceOpacity.max,
    ),
    surfaceBlur: number(RANGES.transcriptSurfaceBlur.min, RANGES.transcriptSurfaceBlur.max),
    messageColor: choice(CHOICES.messageColor),
    userMessageOpacity: number(RANGES.userMessageOpacity.min, RANGES.userMessageOpacity.max),
    bodyInk: number(RANGES.transcriptBodyInk.min, RANGES.transcriptBodyInk.max),
    letterSpacing: number(RANGES.transcriptLetterSpacing.min, RANGES.transcriptLetterSpacing.max),
    lineSpacing: number(RANGES.transcriptLineSpacing.min, RANGES.transcriptLineSpacing.max),
    chromeInk: number(RANGES.transcriptChromeInk.min, RANGES.transcriptChromeInk.max),
    cards: choice(CHOICES.transcriptCards),
    actions: choice(CHOICES.transcriptActions),
    fileRefs: choice(CHOICES.fileRefStyle),
    fileToneCode: choice(FILE_REF_TONES),
    fileToneMarkup: choice(FILE_REF_TONES),
    fileToneDocs: choice(FILE_REF_TONES),
    fileToneData: choice(FILE_REF_TONES),
    fileToneMedia: choice(FILE_REF_TONES),
    fileToneArchive: choice(FILE_REF_TONES),
    fileToneFolder: choice(FILE_REF_TONES),
    fileToneOther: choice(FILE_REF_TONES),
  },
  background: {
    sidebarOpacity: percent(RANGES.sidebarOpacity, THEME_SUGGESTION_GUARDS.paneOpacityMin),
    mainOpacity: percent(RANGES.mainOpacity, THEME_SUGGESTION_GUARDS.paneOpacityMin),
    sidebarBlur: number(RANGES.sidebarBlur.min, RANGES.sidebarBlur.max),
    bodyGlass: flag,
    windowGlass: flag,
    liveScene: choice(CHOICES.liveScene),
    liveIntensity: percent(RANGES.liveIntensity),
    liveColor: choice(CHOICES.tintSource),
    newThreadEffect: choice(CHOICES.newThreadEffect),
    workspaceArtworkEnabled: flag,
    workspaceArtworkStrength: number(0, 100),
  },
  image: {
    scope: choice(CHOICES.chatBackgroundScope),
    emptyOpacity: percent(RANGES.chatBackgroundOpacity),
    sessionOpacity: percent(RANGES.chatBackgroundOpacity),
    blur: number(RANGES.chatBackgroundBlur.min, RANGES.chatBackgroundBlur.max),
    layer: flag,
  },
  // Global playback switches belong to explicit preferences.patch reviews, never a design.
  motion: {
    crewTheme: choice(CHOICES.crewTheme),
    workingMascot: choice(CHOICES.workingMascot),
    showCrew: flag,
    crewGrowth: flag,
  },
} as const;

export type ThemeFieldGroup = keyof typeof THEME_FIELD_SPECS;
export const THEME_FIELD_GROUPS = Object.keys(THEME_FIELD_SPECS) as ThemeFieldGroup[];
export type ThemeTypography = GroupValues<typeof THEME_FIELD_SPECS.typography>;
export type ThemeInterface = GroupValues<typeof THEME_FIELD_SPECS.interface>;
export type ThemeBackground = GroupValues<typeof THEME_FIELD_SPECS.background>;
export type ThemeImage = GroupValues<typeof THEME_FIELD_SPECS.image>;
export type ThemeChat = GroupValues<typeof THEME_FIELD_SPECS.chat>;
export type ThemeMotion = GroupValues<typeof THEME_FIELD_SPECS.motion>;

/** Generated code and terminal text share one scale; manual preferences keep their full range. */
export function resolveThemeTypography(
  typography: ThemeTypography,
  currentCodeSize: number,
): ThemeTypography {
  if (typography.terminalSize === undefined) return typography;
  const reference = typography.codeSize ?? currentCodeSize;
  const gap = THEME_SUGGESTION_GUARDS.terminalSizeGap;
  return {
    ...typography,
    terminalSize: Math.min(reference + gap, Math.max(reference - gap, typography.terminalSize)),
  };
}

function sanitizeField(spec: FieldSpec, value: unknown): string | number | boolean | undefined {
  switch (spec.kind) {
    case "number":
      return typeof value === "number" && Number.isFinite(value)
        ? Math.min(spec.max, Math.max(spec.min, Math.round(value)))
        : undefined;
    case "choice":
      return (spec.values as readonly unknown[]).includes(value)
        ? (value as string | number)
        : undefined;
    case "number-or-choice":
      if (typeof value === "number" && Number.isFinite(value))
        return Math.min(spec.max, Math.max(spec.min, Math.round(value)));
      return (spec.values as readonly unknown[]).includes(value) ? (value as string) : undefined;
    case "flag":
      return typeof value === "boolean" ? value : undefined;
    case "font":
      return sanitizeCustomFontName(value) || undefined;
    case "color":
      return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
        ? value.toLowerCase()
        : undefined;
  }
}

/** Keeps the valid fields of one group, drops the rest field by field; `undefined` when none remain. */
export function sanitizeThemeGroup<G extends ThemeFieldGroup>(
  group: G,
  input: unknown,
): GroupValues<(typeof THEME_FIELD_SPECS)[G]> | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const specs = THEME_FIELD_SPECS[group] as Record<string, FieldSpec>;
  const kept: Record<string, string | number | boolean> = {};
  for (const [key, spec] of Object.entries(specs)) {
    const value = sanitizeField(spec, (input as Record<string, unknown>)[key]);
    if (value !== undefined) kept[key] = value;
  }
  return Object.keys(kept).length > 0
    ? (kept as GroupValues<(typeof THEME_FIELD_SPECS)[G]>)
    : undefined;
}

function describeSpec(spec: FieldSpec): string {
  switch (spec.kind) {
    case "number":
      return `${spec.min}-${spec.max}`;
    case "choice":
      return spec.values.map((value) => JSON.stringify(value)).join("|");
    case "number-or-choice":
      return `${spec.min}-${spec.max}|${spec.values.map((value) => JSON.stringify(value)).join("|")}`;
    case "flag":
      return "true|false";
    case "font":
      return "a codeFont value";
    case "color":
      return '"#rrggbb"';
  }
}

/** One compact line per group for the model prompt, for example `"image": {"scope": "empty"|"all"}`. */
export function describeThemeFieldGroups(
  include: (group: (typeof THEME_FIELD_GROUPS)[number], field: string) => boolean = () => true,
): string[] {
  return THEME_FIELD_GROUPS.flatMap((group) => {
    const fields = Object.entries(THEME_FIELD_SPECS[group] as Record<string, FieldSpec>)
      .filter(([key]) => include(group, key))
      .map(([key, spec]) => `"${key}": ${describeSpec(spec)}`)
      .join(", ");
    return fields ? [`"${group}": {${fields}}`] : [];
  });
}

/**
 * How a drawn background image is tuned when the model gave no `image` values: visible in new
 * threads, quieter and softened behind chat text, and shown in every thread.
 */
export const THEME_IMAGE_DEFAULTS = {
  scope: "all",
  emptyOpacity: 40,
  sessionOpacity: 18,
  blur: 6,
} as const satisfies Required<Omit<ThemeImage, "layer">>;

export function resolveImageTuning(
  image: ThemeImage | undefined,
): Required<Omit<ThemeImage, "layer">> & ThemeImage {
  return { ...THEME_IMAGE_DEFAULTS, ...sanitizeThemeGroup("image", image) };
}
