import { APPEARANCE_CHOICES as choices, APPEARANCE_RANGES as ranges } from "./themeRanges";
import { FILE_REF_TONES } from "../../../shared/lib/fileReferenceKind";
import {
  FILE_TONE_FIELDS,
  TERMINAL_FONT_SOURCES,
  CANVAS_BACKGROUNDS,
  type FileToneField,
} from "./appearancePreferences";
import { ACCENT_READABILITY_OPTIONS } from "./accentContrast";
import {
  THEME_SUGGESTION_DENSITIES,
  THEME_SUGGESTION_CODE_THEMES,
  THEME_SUGGESTION_SCHEMES,
} from "./themeSuggestions";
import type { readAppearanceControl } from "./appearanceControl";

type Options<T> = {
  [K in keyof T]-?: NonNullable<T[K]> extends readonly unknown[]
    ? string
    : NonNullable<T[K]> extends object
      ? Options<NonNullable<T[K]>>
      : | string
        | readonly (number | string)[]
        | { min: number; max: number; step?: number; reset?: null };
};
const flag = "boolean";
const color = "#rrggbb";
const nullableColor = "#rrggbb or null";
const font = "installed font family or System";

/** Same keys as the reviewed patch. Use the manual ranges, including fractional native values. */
export const appearanceOptions = {
  scheme: THEME_SUGGESTION_SCHEMES,
  hue: { min: 0, max: 360 },
  saturation: { min: 0, max: 100 },
  darkLightness: ranges.darkLightness,
  accent: nullableColor,
  preferences: {
    interfaceFont: font,
    interfaceTextSize: ranges.interfaceTextSize,
    textColor: choices.textColor,
    textColorCustom: color,
    codeFont: font,
    codeSize: ranges.codeSize,
    codeTheme: THEME_SUGGESTION_CODE_THEMES,
    codeLigatures: flag,
    terminalFont: "installed monospace font or empty",
    terminalFontSource: TERMINAL_FONT_SOURCES,
    terminalSize: ranges.terminalSize,
    terminalWeight: choices.terminalWeight,
    terminalLineHeight: choices.terminalLineHeight,
    contrast: ranges.contrast,
    passiveText: ranges.passiveText,
    surfaceContrast: ranges.surfaceContrast,
    accentReadability: ACCENT_READABILITY_OPTIONS,
    canvasBackground: CANVAS_BACKGROUNDS,
    controlDensity: THEME_SUGGESTION_DENSITIES,
    chatWidth: choices.chatWidth,
    userMessageOpacity: ranges.userMessageOpacity,
    transcriptSurface: choices.transcriptSurface,
    transcriptSurfaceOpacity: ranges.transcriptSurfaceOpacity,
    transcriptSurfaceBlur: ranges.transcriptSurfaceBlur,
    transcriptBodyInk: ranges.transcriptBodyInk,
    transcriptLetterSpacing: ranges.transcriptLetterSpacing,
    transcriptLineSpacing: ranges.transcriptLineSpacing,
    transcriptChromeInk: ranges.transcriptChromeInk,
    transcriptCards: choices.transcriptCards,
    transcriptActions: choices.transcriptActions,
    transcriptFileRefs: choices.fileRefStyle,
    ...(Object.fromEntries(
      Object.values(FILE_TONE_FIELDS).map((key) => [key, FILE_REF_TONES]),
    ) as Record<FileToneField, typeof FILE_REF_TONES>),
    messageColor: choices.messageColor,
    wordWrap: flag,
    wheelZoom: flag,
    chatBackgroundLayer: flag,
    stripedProjects: flag,
    stripedGroups: flag,
    stripedSessions: flag,
    stripedSessionFolders: flag,
    rowStripeTone: choices.rowStripeTone,
  },
  gradient: {
    enabled: flag,
    style: ["linear", "radial", "mesh", "solid"],
    colors: "three #rrggbb strings",
    angle: { min: 0, max: 360 },
    strength: { min: 0, max: 100 },
  },
  uiScale: { ...ranges.uiScale, step: 0.1 },
  diffPalette: choices.diffPalette,
  sessionList: { density: choices.rowDensity, showModel: flag, showBranch: flag },
  scrollbar: {
    size: choices.scrollbarSize,
    visibility: choices.scrollbarVisibility,
    color: choices.scrollbarColor,
    customColor: nullableColor,
    strength: ranges.scrollbarStrength,
  },
  tint: {
    source: [...choices.tintSource, "custom"],
    customColor: nullableColor,
    strength: ranges.interactionStrength,
  },
  working: {
    color: [...choices.workingColor, "custom"],
    customColor: nullableColor,
    style: choices.workingStyle,
    strength: ranges.workingStrength,
  },
  glass: {
    sidebarOpacity: ranges.sidebarOpacity,
    mainOpacity: ranges.mainOpacity,
    sidebarBlur: ranges.sidebarBlur,
    bodyGlass: flag,
    windowGlass: flag,
  },
  panelBlur: { ...ranges.glassBlur, reset: null },
  panelOpacity: { ...ranges.glassOpacity, reset: null },
  live: { scene: choices.liveScene, intensity: ranges.liveIntensity, color: choices.tintSource },
  image: {
    scope: choices.chatBackgroundScope,
    emptyOpacity: ranges.chatBackgroundOpacity,
    sessionOpacity: ranges.chatBackgroundOpacity,
    blur: ranges.chatBackgroundBlur,
    effect: choices.newThreadEffect,
  },
  motion: {
    crewTheme: choices.crewTheme,
    workingMascot: choices.workingMascot,
    showCrew: flag,
    crewGrowth: flag,
    motionChoice: flag,
    tabAnimations: flag,
    followSystemMotion: flag,
    pauseBackgroundsUnfocused: flag,
  },
  transcriptLayout: choices.transcriptLayout,
  streaming: choices.streamingTextMode,
  collapsedProjectRail: ["compact", "hidden"],
  groupDelayMs: ranges.groupDelayMs,
} satisfies Options<Omit<ReturnType<typeof readAppearanceControl>, "themeOnly">>;
