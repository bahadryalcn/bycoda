// @vitest-environment happy-dom
import {
  APPEARANCE_CATEGORIES,
  APPEARANCE_SCHEMA_VERSION,
  SharedAppearancePayloadSchema,
  appearanceCategoriesOf,
  type SharedAppearancePayload,
} from "@bycoda/account-contracts";
import { beforeEach, describe, expect, it } from "vitest";
import {
  APPEARANCE_DEFAULTS,
  normalizeAppearancePreferences,
  type AppearancePreferences,
} from "./appearancePreferences";
import { saveBodyGlass, saveSidebarBlur, saveWindowGlass } from "./appearance";
import type { AppearanceSnapshot } from "./appearanceSnapshot";
import {
  defaultImportCategories,
  parseShareCodeInput,
  sharedBackgroundAction,
  sharedLayoutChanges,
  sharedPayloadToSnapshot,
  toSharedAppearancePayload,
} from "./sharedAppearance";
import {
  APPEARANCE_CHOICES,
  APPEARANCE_RANGES,
  THEME_HUE_MAX,
  THEME_HUE_MIN,
  THEME_SATURATION_MAX,
  THEME_SATURATION_MIN,
} from "./themeRanges";

const BASE_PAYLOAD: SharedAppearancePayload = {
  schema: APPEARANCE_SCHEMA_VERSION,
  scheme: "dark",
  hue: 220,
  saturation: 32,
  darkLightness: 8,
  accent: "#60a5fa",
};

function fullSnapshot(): AppearanceSnapshot {
  const preferences: AppearancePreferences = normalizeAppearancePreferences({
    ...APPEARANCE_DEFAULTS,
    canvasBackground: "tinted",
    surfaceContrast: 140,
    contrast: 120,
    accentReadability: "strong",
    textColor: "custom",
    textColorCustom: "#38bdf8",
    interfaceFont: "Inter",
    interfaceTextSize: 15,
    codeFont: "JetBrains Mono",
    codeSize: 14,
    codeTheme: "dracula",
    codeLigatures: false,
    terminalFontSource: "custom",
    terminalFont: "Fira Code",
    terminalSize: 15,
    terminalWeight: 500,
    terminalLineHeight: 1.15,
    transcriptSurface: "column",
    transcriptSurfaceOpacity: 72,
    transcriptSurfaceBlur: 8,
    transcriptBodyInk: 94,
    transcriptChromeInk: 70,
    transcriptCards: "outline",
    transcriptActions: "always",
    transcriptFileRefs: "colored",
    userMessageOpacity: 60,
    messageColor: "neutral",
    fileToneCode: "teal",
    fileToneMarkup: "danger",
    fileToneDocs: "accent",
    fileToneData: "warning",
    fileToneMedia: "info",
    fileToneArchive: "success",
    fileToneFolder: "feature",
    fileToneOther: "orchestration",
    controlDensity: "touch",
    wordWrap: true,
    chatWidth: "full",
    stripedProjects: true,
    rowStripeTone: "accent",
    chatBackgroundLayer: false,
    // Local input habit that must never leak into the shared payload:
    wheelZoom: false,
  });

  return {
    scheme: "dark",
    hue: 230,
    saturation: 48,
    darkLightness: 12,
    accent: "#a78bfa",
    preferences,
    gradient: {
      enabled: true,
      style: "mesh",
      colors: ["#1e3a8a", "#6d28d9", "#0f766e"],
      angle: 145,
      strength: 62,
    },
    uiScale: 1.5,
    diffPalette: "colorblind",
    sessionList: {
      density: "detailed",
      showModel: true,
      showBranch: false,
    },
    scrollbar: {
      color: "custom",
      customColor: "#34d399",
      size: "medium",
      visibility: "always",
      strength: 160,
    },
    tint: {
      source: "custom",
      customColor: "#f472b6",
      strength: 130,
    },
    working: {
      color: "custom",
      customColor: "#f59e0b",
      style: "glow",
      strength: 180,
    },
    glass: {
      sidebarOpacity: 0.75,
      mainOpacity: 0.85,
      sidebarBlur: 32,
      bodyGlass: true,
      windowGlass: true,
    },
    panelBlur: 14,
    live: {
      scene: "soft-aurora",
      intensity: 0.45,
      color: "theme",
    },
    image: {
      scope: "all",
      emptyOpacity: 0.4,
      sessionOpacity: 0.25,
      blur: 10,
      effect: "dither",
    },
    motion: {
      crewTheme: "matrix",
      workingMascot: "off",
      showCrew: false,
      crewGrowth: false,
      motionChoice: false,
      tabAnimations: false,
    },
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe("toSharedAppearancePayload", () => {
  it("converts all six categories and excludes local paths, wheel zoom and the motion choice", () => {
    const snapshot = fullSnapshot();
    const extra = {
      ...snapshot,
      imageId: "0123456789abcdef01234567",
      backgroundPaths: ["/Users/alice/wallpaper.png"],
      creation: { kind: "image", prompt: "secret prompt" },
    } as AppearanceSnapshot;

    const payload = toSharedAppearancePayload(extra);
    expect(SharedAppearancePayloadSchema.safeParse(payload).success).toBe(true);

    // Local keys never appear at the top level, and never anywhere in the serialized payload.
    const raw = payload as Record<string, unknown>;
    for (const forbidden of [
      "imageId",
      "backgroundPaths",
      "creation",
      "uiScale",
      "controlDensity",
      "sessionList",
      "image",
      "themeOnly",
    ]) {
      expect(raw[forbidden]).toBeUndefined();
    }
    const serialized = JSON.stringify(payload);
    for (const leak of ["wheelZoom", "motionChoice", "/Users/alice", "secret prompt", "imageId"]) {
      expect(serialized).not.toContain(leak);
    }

    expect(payload.glass).toEqual({
      sidebarOpacity: 0.75,
      mainOpacity: 0.85,
      sidebarBlur: 32,
      bodyGlass: true,
      windowGlass: true,
    });
    expect(payload.layout).toEqual({
      uiScale: 1.5,
      controlDensity: "touch",
      sessionList: { density: "detailed", showModel: true, showBranch: false },
      stripes: {
        projects: true,
        groups: false,
        sessions: false,
        sessionFolders: false,
        tone: "accent",
      },
    });
    expect(payload.background).toEqual({
      media: "omitted",
      scope: "all",
      emptyOpacity: 0.4,
      sessionOpacity: 0.25,
      blur: 10,
      effect: "dither",
      veil: false,
    });
    expect(payload.motion).toEqual({
      crewTheme: "matrix",
      workingMascot: "off",
      showCrew: false,
      crewGrowth: false,
      tabAnimations: false,
    });
    expect(payload.transcript?.chatWidth).toBe("full");
    expect(payload.transcript?.wordWrap).toBe(true);
    expect(payload.terminalFontSource).toBe("custom");
    expect(payload.terminalWeight).toBe(500);
    expect(payload.terminalLineHeight).toBe(1.15);
    expect(payload.working).toEqual({
      color: "custom",
      customColor: "#f59e0b",
      style: "glow",
      strength: 180,
    });

    // Included visual fields match.
    expect(payload.scheme).toBe("dark");
    expect(payload.hue).toBe(230);
    expect(payload.saturation).toBe(48);
    expect(payload.darkLightness).toBe(12);
    expect(payload.accent).toBe("#a78bfa");
    expect(payload.canvasBackground).toBe("tinted");
    expect(payload.surfaceContrast).toBe(140);
    expect(payload.contrast).toBe(120);
    expect(payload.accentReadability).toBe("strong");
    expect(payload.textColor).toEqual({ source: "custom", customColor: "#38bdf8" });
    expect(payload.interfaceFont).toBe("Inter");
    expect(payload.interfaceTextSize).toBe(15);
    expect(payload.codeFont).toBe("JetBrains Mono");
    expect(payload.codeSize).toBe(14);
    expect(payload.codeTheme).toBe("dracula");
    expect(payload.codeLigatures).toBe(false);
    expect(payload.terminalFont).toBe("Fira Code");
    expect(payload.terminalSize).toBe(15);
    expect(payload.diffPalette).toBe("colorblind");
    expect(payload.gradient).toEqual({
      enabled: true,
      style: "mesh",
      angle: 145,
      stops: [
        { color: "#1e3a8a", position: 0 },
        { color: "#6d28d9", position: 50 },
        { color: "#0f766e", position: 100 },
      ],
      strength: 62,
    });
    expect(payload.live).toEqual({ scene: "soft-aurora", intensity: 0.45, color: "theme" });
    expect(payload.panelBlur).toBe(14);
  });

  it("drops non-built-in live scenes and invalid custom font names", () => {
    const snapshot = fullSnapshot();
    snapshot.live = {
      scene: "custom-html-scene" as unknown as NonNullable<AppearanceSnapshot["live"]>["scene"],
      intensity: 0.5,
      color: "accent",
    };
    snapshot.preferences = normalizeAppearancePreferences({
      ...snapshot.preferences,
      interfaceFont: "Bad;Font\\Name",
      codeFont: "a".repeat(80),
      terminalFontSource: "code",
      terminalFont: "Ignored Font",
    });

    const payload = toSharedAppearancePayload(snapshot);
    expect(payload.live).toBeUndefined();
    expect(payload.terminalFont).toBeUndefined();
    expect(payload.codeFont).toBeUndefined();
    expect(SharedAppearancePayloadSchema.safeParse(payload).success).toBe(true);
  });

  it("keeps only the selected categories and marks the background media", () => {
    const payload = toSharedAppearancePayload(fullSnapshot(), {
      categories: ["colors", "typography"],
    });
    expect(appearanceCategoriesOf(payload)).toEqual(["colors", "typography"]);
    expect(payload.background).toBeUndefined();
    expect(payload.gradient).toBeUndefined();
    expect(payload.transcript).toBeUndefined();
    expect(payload.layout).toBeUndefined();
    expect(payload.motion).toBeUndefined();
    expect(payload.working).toBeUndefined();
    expect(payload.accent).toBe("#a78bfa");
    expect(payload.codeTheme).toBe("dracula");
    expect(payload.interfaceFont).toBe("Inter");

    for (const media of ["image", "none", "omitted"] as const) {
      const withBackground = toSharedAppearancePayload(fullSnapshot(), {
        categories: ["colors", "background"],
        media,
      });
      expect(withBackground.background?.media).toBe(media);
      expect(withBackground.gradient?.style).toBe("mesh");
      expect(withBackground.live?.scene).toBe("soft-aurora");
    }
  });
});

describe("sharedPayloadToSnapshot", () => {
  it("round-trips all six categories while keeping wheel zoom and the motion choice local", () => {
    saveSidebarBlur(42);
    saveBodyGlass(false);
    saveWindowGlass(false);

    const original = fullSnapshot();
    const payload = toSharedAppearancePayload(original);

    const localPrefs = normalizeAppearancePreferences({
      ...APPEARANCE_DEFAULTS,
      wordWrap: true,
      chatWidth: "wide",
      controlDensity: "comfortable",
      wheelZoom: false,
      stripedProjects: true,
      terminalWeight: 600,
      terminalLineHeight: 1.35,
    });

    const restored = sharedPayloadToSnapshot(payload, localPrefs);

    expect(restored.themeOnly).toBeUndefined();
    expect(restored.scheme).toBe(original.scheme);
    expect(restored.hue).toBe(original.hue);
    expect(restored.saturation).toBe(original.saturation);
    expect(restored.darkLightness).toBe(original.darkLightness);
    expect(restored.accent).toBe(original.accent);
    expect(restored.diffPalette).toBe(original.diffPalette);
    expect(restored.gradient).toEqual(original.gradient);
    expect(restored.scrollbar).toEqual(original.scrollbar);
    expect(restored.tint).toEqual(original.tint);
    expect(restored.working).toEqual(original.working);
    expect(restored.live).toEqual(original.live);
    expect(restored.panelBlur).toBe(original.panelBlur);

    // Visual preferences round-trip:
    expect(restored.preferences?.canvasBackground).toBe("tinted");
    expect(restored.preferences?.surfaceContrast).toBe(140);
    expect(restored.preferences?.contrast).toBe(120);
    expect(restored.preferences?.accentReadability).toBe("strong");
    expect(restored.preferences?.textColor).toBe("custom");
    expect(restored.preferences?.textColorCustom).toBe("#38bdf8");
    expect(restored.preferences?.interfaceFont).toBe("Inter");
    expect(restored.preferences?.interfaceTextSize).toBe(15);
    expect(restored.preferences?.codeFont).toBe("JetBrains Mono");
    expect(restored.preferences?.codeSize).toBe(14);
    expect(restored.preferences?.codeTheme).toBe("dracula");
    expect(restored.preferences?.codeLigatures).toBe(false);
    expect(restored.preferences?.terminalFontSource).toBe("custom");
    expect(restored.preferences?.terminalFont).toBe("Fira Code");
    expect(restored.preferences?.terminalSize).toBe(15);
    expect(restored.preferences?.transcriptSurface).toBe("column");
    expect(restored.preferences?.transcriptSurfaceOpacity).toBe(72);
    expect(restored.preferences?.transcriptSurfaceBlur).toBe(8);
    expect(restored.preferences?.transcriptBodyInk).toBe(94);
    expect(restored.preferences?.transcriptChromeInk).toBe(70);
    expect(restored.preferences?.transcriptCards).toBe("outline");
    expect(restored.preferences?.transcriptActions).toBe("always");
    expect(restored.preferences?.transcriptFileRefs).toBe("colored");
    expect(restored.preferences?.userMessageOpacity).toBe(60);
    expect(restored.preferences?.messageColor).toBe("neutral");
    expect(restored.preferences?.fileToneCode).toBe("teal");

    // Every shared category applies, including chat layout, interface layout and motion:
    expect(restored.preferences?.wordWrap).toBe(true);
    expect(restored.preferences?.chatWidth).toBe("full");
    expect(restored.preferences?.controlDensity).toBe("touch");
    expect(restored.preferences?.rowStripeTone).toBe("accent");
    expect(restored.preferences?.chatBackgroundLayer).toBe(false);
    expect(restored.preferences?.terminalWeight).toBe(500);
    expect(restored.preferences?.terminalLineHeight).toBe(1.15);
    expect(restored.glass).toEqual(original.glass);
    expect(restored.uiScale).toBe(1.5);
    expect(restored.sessionList).toEqual(original.sessionList);
    expect(restored.image).toEqual(original.image);
    expect(restored.motion).toEqual({
      crewTheme: "matrix",
      workingMascot: "off",
      showCrew: false,
      crewGrowth: false,
      tabAnimations: false,
    });

    // Wheel zoom is a local input habit and the reduced-motion choice is never shared:
    expect(restored.preferences?.wheelZoom).toBe(false);
    expect(restored.motion?.motionChoice).toBeUndefined();
  });

  it("overlays only the selected categories and keeps every other local value", () => {
    saveSidebarBlur(42);
    const payload = toSharedAppearancePayload(fullSnapshot());
    const localPrefs = normalizeAppearancePreferences({
      ...APPEARANCE_DEFAULTS,
      wordWrap: false,
      chatWidth: "wide",
      controlDensity: "comfortable",
      interfaceFont: "Georgia",
      contrast: 90,
      chatBackgroundLayer: true,
    });

    const chatOnly = sharedPayloadToSnapshot(payload, localPrefs, ["chat"]);
    expect(chatOnly.scheme).toBeUndefined();
    expect(chatOnly.accent).toBeUndefined();
    expect(chatOnly.diffPalette).toBeUndefined();
    expect(chatOnly.preferences?.contrast).toBe(90);
    expect(chatOnly.preferences?.chatWidth).toBe("full");
    expect(chatOnly.preferences?.wordWrap).toBe(true);
    expect(chatOnly.preferences?.transcriptSurface).toBe("column");
    expect(chatOnly.preferences?.interfaceFont).toBe("Georgia");
    expect(chatOnly.preferences?.controlDensity).toBe("comfortable");
    expect(chatOnly.preferences?.chatBackgroundLayer).toBe(true);
    for (const key of ["gradient", "live", "image", "uiScale", "glass", "motion", "working"]) {
      expect(chatOnly[key as keyof typeof chatOnly], key).toBeUndefined();
    }

    const colorsOnly = sharedPayloadToSnapshot(payload, localPrefs, ["colors"]);
    expect(colorsOnly.scheme).toBe("dark");
    expect(colorsOnly.preferences?.contrast).toBe(120);
    expect(colorsOnly.preferences?.chatWidth).toBe("wide");
    expect(colorsOnly.preferences?.wordWrap).toBe(false);
    expect(colorsOnly.preferences?.transcriptSurface).toBe(APPEARANCE_DEFAULTS.transcriptSurface);

    const backgroundOnly = sharedPayloadToSnapshot(payload, localPrefs, ["background"]);
    expect(backgroundOnly.gradient?.style).toBe("mesh");
    expect(backgroundOnly.image?.effect).toBe("dither");
    expect(backgroundOnly.preferences?.chatBackgroundLayer).toBe(false);
  });

  it("keeps local layout, motion and media when an older payload leaves them out", () => {
    saveSidebarBlur(42);
    saveBodyGlass(false);
    saveWindowGlass(false);
    const legacy: SharedAppearancePayload = {
      ...BASE_PAYLOAD,
      glass: { sidebarOpacity: 0.75, mainOpacity: 0.85 },
      transcript: { transcriptSurface: "reply" },
    };
    const localPrefs = normalizeAppearancePreferences({
      ...APPEARANCE_DEFAULTS,
      wordWrap: true,
      chatWidth: "wide",
      controlDensity: "comfortable",
      terminalWeight: 600,
    });

    const restored = sharedPayloadToSnapshot(legacy, localPrefs);
    expect(restored.preferences?.wordWrap).toBe(true);
    expect(restored.preferences?.chatWidth).toBe("wide");
    expect(restored.preferences?.controlDensity).toBe("comfortable");
    expect(restored.preferences?.terminalWeight).toBe(600);
    expect(restored.glass).toEqual({
      sidebarOpacity: 0.75,
      mainOpacity: 0.85,
      sidebarBlur: 42,
      bodyGlass: false,
      windowGlass: false,
    });
    expect(restored.uiScale).toBeUndefined();
    expect(restored.sessionList).toBeUndefined();
    expect(restored.image).toBeUndefined();
    expect(restored.motion).toBeUndefined();
  });
});

describe("import category defaults", () => {
  const payload = toSharedAppearancePayload(fullSnapshot());

  it("unticks Interface & layout only when it would change scale or density", () => {
    expect(
      defaultImportCategories(payload, false, { uiScale: 1.5, controlDensity: "touch" }),
    ).toEqual([...APPEARANCE_CATEGORIES]);
    expect(
      defaultImportCategories(payload, false, { uiScale: 1, controlDensity: "touch" }),
    ).not.toContain("interface");
    expect(
      defaultImportCategories(payload, false, { uiScale: 1.5, controlDensity: "compact" }),
    ).not.toContain("interface");
    expect(sharedLayoutChanges(payload, { uiScale: 1, controlDensity: "compact" })).toEqual({
      uiScale: { from: 1, to: 1.5 },
      controlDensity: { from: "compact", to: "touch" },
    });
    expect(
      defaultImportCategories(BASE_PAYLOAD, true, { uiScale: 1, controlDensity: "compact" }),
    ).toEqual(["colors", "background"]);
  });

  it("imports, clears or keeps the background image by category and media", () => {
    const none = toSharedAppearancePayload(fullSnapshot(), { media: "none" });
    const omitted = toSharedAppearancePayload(fullSnapshot(), { media: "omitted" });
    expect(sharedBackgroundAction(omitted, ["colors", "background"], true)).toBe("import");
    expect(sharedBackgroundAction(none, ["colors", "background"], false)).toBe("clear");
    expect(sharedBackgroundAction(omitted, ["colors", "background"], false)).toBe("keep");
    expect(sharedBackgroundAction(none, ["colors"], false)).toBe("keep");
    expect(sharedBackgroundAction(omitted, ["colors"], true)).toBe("keep");
  });
});

describe("parseShareCodeInput", () => {
  it("extracts valid codes from full URLs, paths and bare codes", () => {
    expect(parseShareCodeInput("abc123_XYZ-9")).toBe("abc123_XYZ-9");
    expect(parseShareCodeInput("  abc123_XYZ-9  ")).toBe("abc123_XYZ-9");
    expect(parseShareCodeInput("https://account.bycoda.codes/appearances/abc123")).toBe("abc123");
    expect(parseShareCodeInput("https://account.bycoda.codes/appearances/abc123?lang=tr")).toBe(
      "abc123",
    );
    expect(
      parseShareCodeInput("https://account.bycoda.codes/appearances/abc_123/?lang=en#preview"),
    ).toBe("abc_123");
    expect(parseShareCodeInput("http://127.0.0.1:5000/appearances/local_1")).toBe("local_1");
    expect(parseShareCodeInput("/appearances/path-code-1")).toBe("path-code-1");
    expect(parseShareCodeInput("/appearances/path-code-2?lang=de")).toBe("path-code-2");
    expect(parseShareCodeInput("appearances/rel_code")).toBe("rel_code");
  });

  it("rejects empty, malformed or unrelated inputs", () => {
    for (const bad of [
      "",
      "   ",
      "not a valid code!",
      "https://account.bycoda.codes/appearances/",
      "https://account.bycoda.codes/appearances/abc/extra",
      "https://account.bycoda.codes/security",
      "javascript:alert(1)",
      "file:///appearances/abc123",
      "a".repeat(129),
    ]) {
      expect(parseShareCodeInput(bad), bad).toBeNull();
    }
  });
});

describe("SharedAppearancePayloadSchema range drift", () => {
  const numericBounds: Array<{
    name: string;
    min: number;
    max: number;
    step: number;
    build: (value: number) => unknown;
  }> = [
    {
      name: "hue",
      min: THEME_HUE_MIN,
      max: THEME_HUE_MAX,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, hue: v }),
    },
    {
      name: "saturation",
      min: THEME_SATURATION_MIN,
      max: THEME_SATURATION_MAX,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, saturation: v }),
    },
    {
      name: "darkLightness",
      min: APPEARANCE_RANGES.darkLightness.min,
      max: APPEARANCE_RANGES.darkLightness.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, darkLightness: v }),
    },
    {
      name: "surfaceContrast",
      min: APPEARANCE_RANGES.surfaceContrast.min,
      max: APPEARANCE_RANGES.surfaceContrast.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, surfaceContrast: v }),
    },
    {
      name: "contrast",
      min: APPEARANCE_RANGES.contrast.min,
      max: APPEARANCE_RANGES.contrast.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, contrast: v }),
    },
    {
      name: "interactionTint.strength",
      min: APPEARANCE_RANGES.interactionStrength.min,
      max: APPEARANCE_RANGES.interactionStrength.max,
      step: 1,
      build: (v) => ({
        ...BASE_PAYLOAD,
        interactionTint: { source: "theme", customColor: null, strength: v },
      }),
    },
    {
      name: "interfaceTextSize",
      min: APPEARANCE_RANGES.interfaceTextSize.min,
      max: APPEARANCE_RANGES.interfaceTextSize.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, interfaceTextSize: v }),
    },
    {
      name: "codeSize",
      min: APPEARANCE_RANGES.codeSize.min,
      max: APPEARANCE_RANGES.codeSize.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, codeSize: v }),
    },
    {
      name: "terminalSize",
      min: APPEARANCE_RANGES.terminalSize.min,
      max: APPEARANCE_RANGES.terminalSize.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, terminalSize: v }),
    },
    {
      name: "scrollbar.strength",
      min: APPEARANCE_RANGES.scrollbarStrength.min,
      max: APPEARANCE_RANGES.scrollbarStrength.max,
      step: 1,
      build: (v) => ({
        ...BASE_PAYLOAD,
        scrollbar: {
          color: "auto",
          customColor: null,
          size: "thin",
          visibility: "hover",
          strength: v,
        },
      }),
    },
    {
      name: "working.strength",
      min: APPEARANCE_RANGES.workingStrength.min,
      max: APPEARANCE_RANGES.workingStrength.max,
      step: 1,
      build: (v) => ({
        ...BASE_PAYLOAD,
        working: { color: "auto", customColor: null, style: "pulse", strength: v },
      }),
    },
    {
      name: "live.intensity",
      min: APPEARANCE_RANGES.liveIntensity.min,
      max: APPEARANCE_RANGES.liveIntensity.max,
      step: 0.01,
      build: (v) => ({ ...BASE_PAYLOAD, live: { scene: "threads", intensity: v } }),
    },
    {
      name: "panelBlur",
      min: APPEARANCE_RANGES.glassBlur.min,
      max: APPEARANCE_RANGES.glassBlur.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, panelBlur: v }),
    },
    {
      name: "glass.sidebarOpacity",
      min: APPEARANCE_RANGES.sidebarOpacity.min,
      max: APPEARANCE_RANGES.sidebarOpacity.max,
      step: 0.01,
      build: (v) => ({ ...BASE_PAYLOAD, glass: { sidebarOpacity: v } }),
    },
    {
      name: "glass.mainOpacity",
      min: APPEARANCE_RANGES.mainOpacity.min,
      max: APPEARANCE_RANGES.mainOpacity.max,
      step: 0.01,
      build: (v) => ({ ...BASE_PAYLOAD, glass: { mainOpacity: v } }),
    },
    {
      name: "glass.sidebarBlur",
      min: APPEARANCE_RANGES.sidebarBlur.min,
      max: APPEARANCE_RANGES.sidebarBlur.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, glass: { sidebarBlur: v } }),
    },
    {
      name: "layout.uiScale",
      min: APPEARANCE_RANGES.uiScale.min,
      max: APPEARANCE_RANGES.uiScale.max,
      step: 0.01,
      build: (v) => ({ ...BASE_PAYLOAD, layout: { uiScale: v } }),
    },
    {
      name: "background.emptyOpacity",
      min: APPEARANCE_RANGES.chatBackgroundOpacity.min,
      max: APPEARANCE_RANGES.chatBackgroundOpacity.max,
      step: 0.01,
      build: (v) => ({ ...BASE_PAYLOAD, background: { emptyOpacity: v } }),
    },
    {
      name: "background.sessionOpacity",
      min: APPEARANCE_RANGES.chatBackgroundOpacity.min,
      max: APPEARANCE_RANGES.chatBackgroundOpacity.max,
      step: 0.01,
      build: (v) => ({ ...BASE_PAYLOAD, background: { sessionOpacity: v } }),
    },
    {
      name: "background.blur",
      min: APPEARANCE_RANGES.chatBackgroundBlur.min,
      max: APPEARANCE_RANGES.chatBackgroundBlur.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, background: { blur: v } }),
    },
    {
      name: "transcript.transcriptSurfaceOpacity",
      min: APPEARANCE_RANGES.transcriptSurfaceOpacity.min,
      max: APPEARANCE_RANGES.transcriptSurfaceOpacity.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, transcript: { transcriptSurfaceOpacity: v } }),
    },
    {
      name: "transcript.transcriptSurfaceBlur",
      min: APPEARANCE_RANGES.transcriptSurfaceBlur.min,
      max: APPEARANCE_RANGES.transcriptSurfaceBlur.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, transcript: { transcriptSurfaceBlur: v } }),
    },
    {
      name: "transcript.transcriptBodyInk",
      min: APPEARANCE_RANGES.transcriptBodyInk.min,
      max: APPEARANCE_RANGES.transcriptBodyInk.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, transcript: { transcriptBodyInk: v } }),
    },
    {
      name: "transcript.transcriptChromeInk",
      min: APPEARANCE_RANGES.transcriptChromeInk.min,
      max: APPEARANCE_RANGES.transcriptChromeInk.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, transcript: { transcriptChromeInk: v } }),
    },
    {
      name: "transcript.userMessageOpacity",
      min: APPEARANCE_RANGES.userMessageOpacity.min,
      max: APPEARANCE_RANGES.userMessageOpacity.max,
      step: 1,
      build: (v) => ({ ...BASE_PAYLOAD, transcript: { userMessageOpacity: v } }),
    },
  ];

  it("matches every numeric bound in APPEARANCE_RANGES", () => {
    for (const bound of numericBounds) {
      expect(
        SharedAppearancePayloadSchema.safeParse(bound.build(bound.min)).success,
        `${bound.name} min (${bound.min}) should pass`,
      ).toBe(true);
      expect(
        SharedAppearancePayloadSchema.safeParse(bound.build(bound.max)).success,
        `${bound.name} max (${bound.max}) should pass`,
      ).toBe(true);
      expect(
        SharedAppearancePayloadSchema.safeParse(bound.build(bound.min - bound.step)).success,
        `${bound.name} below min (${bound.min - bound.step}) should fail`,
      ).toBe(false);
      expect(
        SharedAppearancePayloadSchema.safeParse(bound.build(bound.max + bound.step)).success,
        `${bound.name} above max (${bound.max + bound.step}) should fail`,
      ).toBe(false);
    }
  });

  it("accepts every terminal weight and line height choice and nothing else", () => {
    for (const weight of APPEARANCE_CHOICES.terminalWeight)
      expect(
        SharedAppearancePayloadSchema.safeParse({ ...BASE_PAYLOAD, terminalWeight: weight })
          .success,
      ).toBe(true);
    for (const lineHeight of APPEARANCE_CHOICES.terminalLineHeight)
      expect(
        SharedAppearancePayloadSchema.safeParse({ ...BASE_PAYLOAD, terminalLineHeight: lineHeight })
          .success,
      ).toBe(true);
    expect(
      SharedAppearancePayloadSchema.safeParse({ ...BASE_PAYLOAD, terminalWeight: 450 }).success,
    ).toBe(false);
    expect(
      SharedAppearancePayloadSchema.safeParse({ ...BASE_PAYLOAD, terminalLineHeight: 1.2 }).success,
    ).toBe(false);
  });
});
