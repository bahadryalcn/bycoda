/**
 * Tone limits shared by the Theme model and the Host suggestion check. Kept free of UI and
 * storage imports so the Host can validate suggestions without loading the appearance model.
 */
export const THEME_HUE_MIN = 0;
export const THEME_HUE_MAX = 360;
export const THEME_SATURATION_MIN = 0;
export const THEME_SATURATION_MAX = 100;

/**
 * Numeric limits of the appearance settings a generated theme may set. The settings models read
 * their bounds from here, so the Host check, the client check and the sliders cannot drift.
 */
export const APPEARANCE_RANGES = {
  darkLightness: { min: 0, max: 30 },
  sidebarOpacity: { min: 0.15, max: 1 },
  mainOpacity: { min: 0.15, max: 1 },
  sidebarBlur: { min: 1, max: 64 },
  chatBackgroundOpacity: { min: 0.05, max: 0.65 },
  chatBackgroundBlur: { min: 0, max: 40 },
  groupDelayMs: { min: 300, max: 1500 },
  glassBlur: { min: 0, max: 24 },
  glassOpacity: { min: 55, max: 100 },
  uiScale: { min: 0.5, max: 2 },
  liveIntensity: { min: 0.05, max: 0.8 },
  codeSize: { min: 11, max: 18 },
  interfaceTextSize: { min: 11, max: 20, default: 14 },
  terminalSize: { min: 8, max: 40 },
  contrast: { min: 75, max: 150 },
  passiveText: { min: 52, max: 92 },
  surfaceContrast: { min: 50, max: 200 },
  interactionStrength: { min: 50, max: 200 },
  scrollbarStrength: { min: 50, max: 200 },
  workingStrength: { min: 50, max: 250 },
  transcriptSurfaceOpacity: { min: 0, max: 100 },
  transcriptSurfaceBlur: { min: 0, max: 24 },
  userMessageOpacity: { min: 0, max: 100 },
  transcriptBodyInk: { min: 80, max: 100 },
  transcriptLetterSpacing: { min: -3, max: 12 },
  transcriptLineSpacing: { min: -4, max: 12 },
  transcriptChromeInk: { min: 50, max: 100 },
} as const;

export const EDGE_SCENES = [
  "trace",
  "contour",
  "flux",
  "orbit",
  "hive",
  "helix",
  "starmap",
  "spectrum",
  "ripples",
  "bloom",
  "cubes",
  "meteor",
  "tide",
  "eclipse",
  "skyline",
  "peaks",
  "pines",
  "flock",
  "crosses",
  "halftone",
  "facets",
] as const;

/** Enumerated choices a generated theme may set; drift tests check each against its normalizer. */
export const APPEARANCE_CHOICES = {
  diffPalette: ["default", "colorblind", "high-contrast"],
  chatBackgroundScope: ["empty", "all"],
  newThreadEffect: ["none", "dither", "ascii", "halftone", "scanlines", "gradient-blur"],
  liveScene: [
    "none",
    "threads",
    "silk",
    "dark-veil",
    "soft-aurora",
    "floating-lines",
    "neural-tree",
    "latent-face",
    "code-visage",
    "serene-face",
    "dot-mask",
    "thought-weaver",
    "ascii-mask",
    "dot-grid",
    "code-rain",
    ...EDGE_SCENES,
  ],
  crewTheme: ["classic", "star-wars", "lotr", "matrix"],
  workingMascot: ["follow-crew", "off", "classic", "star-wars", "lotr", "matrix"],
  rowDensity: ["compact", "standard", "detailed"],
  terminalWeight: [300, 400, 500, 600, 700],
  terminalLineHeight: [1, 1.15, 1.35, 1.5],
  scrollbarColor: ["auto", "neutral", "theme", "custom"],
  scrollbarSize: ["extra-thin", "thin", "medium", "large", "xlarge"],
  scrollbarVisibility: ["hover", "always"],
  tintSource: ["neutral", "theme", "accent"],
  workingColor: ["auto", "theme"],
  workingStyle: ["pulse", "sweep", "glow", "ripple", "beacon", "steady", "off"],
  transcriptLayout: ["full", "chat"],
  chatWidth: ["comfortable", "wide", "full"],
  streamingTextMode: ["paced", "adaptive", "instant"],
  transcriptSurface: ["reply", "column", "off"],
  transcriptCards: ["inset", "outline", "solid"],
  transcriptActions: ["always", "hover"],
  messageColor: ["theme", "neutral"],
  textColor: ["theme", "neutral", "custom"],
  fileRefStyle: ["colored", "plain"],
  rowStripeTone: ["subtle", "medium", "accent"],
} as const;
