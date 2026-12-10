import {
  APPEARANCE_SCHEMA_VERSION,
  SharedAppearancePayloadSchema,
  SharedAppearanceReadPayloadSchema,
  type SharedAppearancePayload,
} from "@bycoda/account-contracts";
import { createStore } from "../../../shared/lib/store";
import {
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_HUE_DEFAULT,
  THEME_PREFERENCE_DEFAULT,
  THEME_SATURATION_DEFAULT,
  loadBodyGlass,
  loadMainOpacity,
  loadSidebarBlur,
  loadSidebarOpacity,
  loadWindowGlass,
} from "./appearance";
import {
  normalizeAppearancePreferences,
  type AppearancePreferences,
} from "./appearancePreferences";
import type { AppearanceSnapshot } from "./appearanceSnapshot";
import { normalizeInteractionTint } from "./interactionTint";
import { normalizeScrollbarStyle } from "./scrollbarStyle";
import {
  APPEARANCE_CHOICES,
  APPEARANCE_RANGES,
  THEME_HUE_MAX,
  THEME_HUE_MIN,
  THEME_SATURATION_MAX,
  THEME_SATURATION_MIN,
} from "./themeRanges";
import { normalizeWorkingIndicator } from "./workingIndicator";
import { WORKSPACE_BACKGROUND_DEFAULT, normalizeWorkspaceBackground } from "./workspaceBackground";

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const FONT_FAMILY_RE = /^[a-zA-Z0-9 _,'"-]{1,64}$/;
const SHARE_CODE_RE = /^[A-Za-z0-9_-]{1,128}$/;

const communityChanges = createStore();

/** Notify open Community views to refresh owned/saved lists after a dialog mutation. */
export function notifyCommunityAppearancesChanged(): void {
  communityChanges.notify();
}

export function subscribeCommunityAppearancesChanged(listener: () => void): () => void {
  return communityChanges.subscribe(listener);
}

function validHex(value: unknown): string | null {
  return typeof value === "string" && HEX_COLOR_RE.test(value) ? value.toLowerCase() : null;
}

function validFontFamily(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && FONT_FAMILY_RE.test(trimmed) ? trimmed : undefined;
}

function clampFloat(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  return Math.round(clampFloat(value, fallback, min, max));
}

function isBuiltInLiveScene(
  scene: unknown,
): scene is (typeof APPEARANCE_CHOICES.liveScene)[number] {
  return (
    typeof scene === "string" && (APPEARANCE_CHOICES.liveScene as readonly string[]).includes(scene)
  );
}

function stopsToThreeColors(
  stops: readonly { color: string; position: number }[],
): [string, string, string] {
  const sorted = [...stops].sort((a, b) => a.position - b.position);
  const first = validHex(sorted[0]?.color) ?? WORKSPACE_BACKGROUND_DEFAULT.colors[0];
  const last = validHex(sorted[sorted.length - 1]?.color) ?? first;
  if (sorted.length <= 1) return [first, first, first];
  if (sorted.length === 2) return [first, last, last];
  const mid = validHex(sorted[Math.floor((sorted.length - 1) / 2)]?.color) ?? first;
  return [first, mid, last];
}

/**
 * Converts a local AppearanceSnapshot into a strict, portable v1 SharedAppearancePayload.
 * Explicitly allowlists visual fields only; local media, scale, density, motion, session list,
 * word wrap, chat width and OS window glass are never included.
 */
export function toSharedAppearancePayload(look: AppearanceSnapshot): SharedAppearancePayload {
  const payload: SharedAppearancePayload = {
    schema: APPEARANCE_SCHEMA_VERSION,
    scheme: look.scheme ?? THEME_PREFERENCE_DEFAULT,
    hue: clampFloat(look.hue, THEME_HUE_DEFAULT, THEME_HUE_MIN, THEME_HUE_MAX),
    saturation: clampFloat(
      look.saturation,
      THEME_SATURATION_DEFAULT,
      THEME_SATURATION_MIN,
      THEME_SATURATION_MAX,
    ),
    darkLightness: clampFloat(
      look.darkLightness,
      THEME_DARK_LIGHTNESS_DEFAULT,
      APPEARANCE_RANGES.darkLightness.min,
      APPEARANCE_RANGES.darkLightness.max,
    ),
    accent: look.accent == null ? null : validHex(look.accent),
  };

  const prefs = look.preferences;
  if (prefs) {
    payload.canvasBackground = prefs.canvasBackground;
    payload.surfaceContrast = clampInt(
      prefs.surfaceContrast,
      100,
      APPEARANCE_RANGES.surfaceContrast.min,
      APPEARANCE_RANGES.surfaceContrast.max,
    );
    payload.contrast = clampInt(
      prefs.contrast,
      100,
      APPEARANCE_RANGES.contrast.min,
      APPEARANCE_RANGES.contrast.max,
    );
    payload.accentReadability = prefs.accentReadability;
    payload.textColor = {
      source: prefs.textColor,
      customColor: prefs.textColor === "custom" ? validHex(prefs.textColorCustom) : null,
    };

    const interfaceFont = validFontFamily(prefs.interfaceFont);
    if (interfaceFont) payload.interfaceFont = interfaceFont;
    payload.interfaceTextSize = clampInt(
      prefs.interfaceTextSize,
      APPEARANCE_RANGES.interfaceTextSize.default,
      APPEARANCE_RANGES.interfaceTextSize.min,
      APPEARANCE_RANGES.interfaceTextSize.max,
    );

    const codeFont = validFontFamily(prefs.codeFont);
    if (codeFont) payload.codeFont = codeFont;
    payload.codeSize = clampInt(
      prefs.codeSize,
      13,
      APPEARANCE_RANGES.codeSize.min,
      APPEARANCE_RANGES.codeSize.max,
    );
    payload.codeTheme = prefs.codeTheme;
    payload.codeLigatures = Boolean(prefs.codeLigatures);

    if (prefs.terminalFontSource === "custom") {
      const terminalFont = validFontFamily(prefs.terminalFont);
      if (terminalFont) payload.terminalFont = terminalFont;
    }
    payload.terminalSize = clampInt(
      prefs.terminalSize,
      13,
      APPEARANCE_RANGES.terminalSize.min,
      APPEARANCE_RANGES.terminalSize.max,
    );

    payload.transcript = {
      transcriptSurface: prefs.transcriptSurface,
      transcriptSurfaceOpacity: clampInt(
        prefs.transcriptSurfaceOpacity,
        90,
        APPEARANCE_RANGES.transcriptSurfaceOpacity.min,
        APPEARANCE_RANGES.transcriptSurfaceOpacity.max,
      ),
      transcriptSurfaceBlur: clampInt(
        prefs.transcriptSurfaceBlur,
        0,
        APPEARANCE_RANGES.transcriptSurfaceBlur.min,
        APPEARANCE_RANGES.transcriptSurfaceBlur.max,
      ),
      transcriptBodyInk: clampInt(
        prefs.transcriptBodyInk,
        92,
        APPEARANCE_RANGES.transcriptBodyInk.min,
        APPEARANCE_RANGES.transcriptBodyInk.max,
      ),
      transcriptChromeInk: clampInt(
        prefs.transcriptChromeInk,
        61,
        APPEARANCE_RANGES.transcriptChromeInk.min,
        APPEARANCE_RANGES.transcriptChromeInk.max,
      ),
      transcriptCards: prefs.transcriptCards,
      transcriptActions: prefs.transcriptActions,
      transcriptFileRefs: prefs.transcriptFileRefs,
      userMessageOpacity: clampInt(
        prefs.userMessageOpacity,
        42,
        APPEARANCE_RANGES.userMessageOpacity.min,
        APPEARANCE_RANGES.userMessageOpacity.max,
      ),
      messageColor: prefs.messageColor,
      fileToneCode: prefs.fileToneCode,
      fileToneMarkup: prefs.fileToneMarkup,
      fileToneDocs: prefs.fileToneDocs,
      fileToneData: prefs.fileToneData,
      fileToneMedia: prefs.fileToneMedia,
      fileToneArchive: prefs.fileToneArchive,
      fileToneFolder: prefs.fileToneFolder,
      fileToneOther: prefs.fileToneOther,
    };
  }

  if (look.tint) {
    const tint = normalizeInteractionTint(look.tint);
    payload.interactionTint = {
      source: tint.source,
      customColor: tint.source === "custom" ? tint.customColor : null,
      strength: clampInt(
        tint.strength,
        100,
        APPEARANCE_RANGES.interactionStrength.min,
        APPEARANCE_RANGES.interactionStrength.max,
      ),
    };
  }

  if (look.diffPalette) {
    payload.diffPalette = look.diffPalette;
  }

  if (look.scrollbar) {
    const scrollbar = normalizeScrollbarStyle(look.scrollbar);
    payload.scrollbar = {
      color: scrollbar.color,
      customColor: scrollbar.color === "custom" ? scrollbar.customColor : null,
      size: scrollbar.size,
      visibility: scrollbar.visibility,
      strength: clampInt(
        scrollbar.strength,
        100,
        APPEARANCE_RANGES.scrollbarStrength.min,
        APPEARANCE_RANGES.scrollbarStrength.max,
      ),
    };
  }

  if (look.working) {
    const working = normalizeWorkingIndicator(look.working);
    payload.working = {
      color: working.color,
      customColor: working.color === "custom" ? working.customColor : null,
      style: working.style,
      strength: clampInt(
        working.strength,
        100,
        APPEARANCE_RANGES.workingStrength.min,
        APPEARANCE_RANGES.workingStrength.max,
      ),
    };
  }

  if (look.gradient) {
    const gradient = normalizeWorkspaceBackground(look.gradient);
    payload.gradient = {
      enabled: gradient.enabled,
      style: gradient.style,
      angle: clampInt(gradient.angle, WORKSPACE_BACKGROUND_DEFAULT.angle, 0, 360),
      stops: [
        { color: gradient.colors[0], position: 0 },
        { color: gradient.colors[1], position: 50 },
        { color: gradient.colors[2], position: 100 },
      ],
      strength: clampInt(gradient.strength, WORKSPACE_BACKGROUND_DEFAULT.strength, 0, 100),
    };
  }

  if (look.live && isBuiltInLiveScene(look.live.scene)) {
    payload.live = {
      scene: look.live.scene,
      intensity: clampFloat(
        look.live.intensity,
        0.35,
        APPEARANCE_RANGES.liveIntensity.min,
        APPEARANCE_RANGES.liveIntensity.max,
      ),
    };
  }

  if (look.panelBlur === null) {
    payload.panelBlur = null;
  } else if (typeof look.panelBlur === "number" && Number.isFinite(look.panelBlur)) {
    payload.panelBlur = clampInt(
      look.panelBlur,
      0,
      APPEARANCE_RANGES.glassBlur.min,
      APPEARANCE_RANGES.glassBlur.max,
    );
  }

  if (look.glass) {
    payload.glass = {
      sidebarOpacity: clampFloat(
        look.glass.sidebarOpacity,
        1,
        APPEARANCE_RANGES.sidebarOpacity.min,
        APPEARANCE_RANGES.sidebarOpacity.max,
      ),
      mainOpacity: clampFloat(
        look.glass.mainOpacity,
        1,
        APPEARANCE_RANGES.mainOpacity.min,
        APPEARANCE_RANGES.mainOpacity.max,
      ),
    };
  }

  return SharedAppearancePayloadSchema.parse(payload);
}

/**
 * Converts a validated SharedAppearancePayload into a local AppearanceSnapshot.
 * Preserves local-only preferences (wordWrap, chatWidth, controlDensity, uiScale, sessionList,
 * motion, windowGlass, bodyGlass, sidebarBlur) and never clears or sets local background media.
 */
export function sharedPayloadToSnapshot(
  payload: SharedAppearancePayload,
  currentPrefs: AppearancePreferences,
): AppearanceSnapshot {
  const safe = SharedAppearanceReadPayloadSchema.parse(payload);
  const transcript = safe.transcript;

  const mergedPreferences = normalizeAppearancePreferences({
    ...currentPrefs,
    ...(safe.canvasBackground !== undefined ? { canvasBackground: safe.canvasBackground } : {}),
    ...(safe.surfaceContrast !== undefined ? { surfaceContrast: safe.surfaceContrast } : {}),
    ...(safe.contrast !== undefined ? { contrast: safe.contrast } : {}),
    ...(safe.accentReadability !== undefined ? { accentReadability: safe.accentReadability } : {}),
    ...(safe.textColor !== undefined
      ? {
          textColor: safe.textColor.source,
          ...(safe.textColor.source === "custom" && safe.textColor.customColor
            ? { textColorCustom: safe.textColor.customColor }
            : {}),
        }
      : {}),
    ...(safe.interfaceFont !== undefined ? { interfaceFont: safe.interfaceFont } : {}),
    ...(safe.interfaceTextSize !== undefined ? { interfaceTextSize: safe.interfaceTextSize } : {}),
    ...(safe.codeFont !== undefined ? { codeFont: safe.codeFont } : {}),
    ...(safe.codeSize !== undefined ? { codeSize: safe.codeSize } : {}),
    ...(safe.codeTheme !== undefined ? { codeTheme: safe.codeTheme } : {}),
    ...(safe.codeLigatures !== undefined ? { codeLigatures: safe.codeLigatures } : {}),
    ...(safe.terminalFont !== undefined
      ? { terminalFont: safe.terminalFont, terminalFontSource: "custom" as const }
      : {}),
    ...(safe.terminalSize !== undefined ? { terminalSize: safe.terminalSize } : {}),
    ...(transcript?.transcriptSurface !== undefined
      ? { transcriptSurface: transcript.transcriptSurface }
      : {}),
    ...(transcript?.transcriptSurfaceOpacity !== undefined
      ? { transcriptSurfaceOpacity: transcript.transcriptSurfaceOpacity }
      : {}),
    ...(transcript?.transcriptSurfaceBlur !== undefined
      ? { transcriptSurfaceBlur: transcript.transcriptSurfaceBlur }
      : {}),
    ...(transcript?.transcriptBodyInk !== undefined
      ? { transcriptBodyInk: transcript.transcriptBodyInk }
      : {}),
    ...(transcript?.transcriptChromeInk !== undefined
      ? { transcriptChromeInk: transcript.transcriptChromeInk }
      : {}),
    ...(transcript?.transcriptCards !== undefined
      ? { transcriptCards: transcript.transcriptCards }
      : {}),
    ...(transcript?.transcriptActions !== undefined
      ? { transcriptActions: transcript.transcriptActions }
      : {}),
    ...(transcript?.transcriptFileRefs !== undefined
      ? { transcriptFileRefs: transcript.transcriptFileRefs }
      : {}),
    ...(transcript?.userMessageOpacity !== undefined
      ? { userMessageOpacity: transcript.userMessageOpacity }
      : {}),
    ...(transcript?.messageColor !== undefined ? { messageColor: transcript.messageColor } : {}),
    ...(transcript?.fileToneCode !== undefined ? { fileToneCode: transcript.fileToneCode } : {}),
    ...(transcript?.fileToneMarkup !== undefined
      ? { fileToneMarkup: transcript.fileToneMarkup }
      : {}),
    ...(transcript?.fileToneDocs !== undefined ? { fileToneDocs: transcript.fileToneDocs } : {}),
    ...(transcript?.fileToneData !== undefined ? { fileToneData: transcript.fileToneData } : {}),
    ...(transcript?.fileToneMedia !== undefined ? { fileToneMedia: transcript.fileToneMedia } : {}),
    ...(transcript?.fileToneArchive !== undefined
      ? { fileToneArchive: transcript.fileToneArchive }
      : {}),
    ...(transcript?.fileToneFolder !== undefined
      ? { fileToneFolder: transcript.fileToneFolder }
      : {}),
    ...(transcript?.fileToneOther !== undefined ? { fileToneOther: transcript.fileToneOther } : {}),
    // Always preserve owner-local ergonomics and layout preferences.
    wordWrap: currentPrefs.wordWrap,
    chatWidth: currentPrefs.chatWidth,
    controlDensity: currentPrefs.controlDensity,
    wheelZoom: currentPrefs.wheelZoom,
    chatBackgroundLayer: currentPrefs.chatBackgroundLayer,
    stripedProjects: currentPrefs.stripedProjects,
    stripedGroups: currentPrefs.stripedGroups,
    stripedSessions: currentPrefs.stripedSessions,
    stripedSessionFolders: currentPrefs.stripedSessionFolders,
    rowStripeTone: currentPrefs.rowStripeTone,
    terminalWeight: currentPrefs.terminalWeight,
    terminalLineHeight: currentPrefs.terminalLineHeight,
  });

  const snapshot: AppearanceSnapshot = {
    scheme: safe.scheme,
    hue: safe.hue,
    saturation: safe.saturation,
    darkLightness: safe.darkLightness,
    accent: safe.accent,
    preferences: mergedPreferences,
  };

  if (safe.diffPalette !== undefined) {
    snapshot.diffPalette = safe.diffPalette;
  }

  if (safe.scrollbar !== undefined) {
    snapshot.scrollbar = normalizeScrollbarStyle(safe.scrollbar);
  }

  if (safe.interactionTint !== undefined) {
    snapshot.tint = normalizeInteractionTint(safe.interactionTint);
  }

  if (safe.working !== undefined) {
    snapshot.working = normalizeWorkingIndicator(safe.working);
  }

  if (safe.gradient !== undefined) {
    snapshot.gradient = normalizeWorkspaceBackground({
      enabled: safe.gradient.enabled !== false,
      style: safe.gradient.style,
      colors: stopsToThreeColors(safe.gradient.stops),
      angle: safe.gradient.angle,
      strength: safe.gradient.strength,
    });
  }

  if (safe.live !== undefined && isBuiltInLiveScene(safe.live.scene)) {
    snapshot.live = {
      scene: safe.live.scene,
      intensity: safe.live.intensity,
    };
  }

  if (safe.panelBlur !== undefined) {
    snapshot.panelBlur = safe.panelBlur;
  }

  if (
    safe.glass !== undefined &&
    (safe.glass.sidebarOpacity !== undefined || safe.glass.mainOpacity !== undefined)
  ) {
    snapshot.glass = {
      sidebarOpacity: safe.glass.sidebarOpacity ?? loadSidebarOpacity(),
      mainOpacity: safe.glass.mainOpacity ?? loadMainOpacity(),
      sidebarBlur: loadSidebarBlur(),
      bodyGlass: loadBodyGlass(),
      windowGlass: loadWindowGlass(),
    };
  }

  return snapshot;
}

/**
 * Extracts a valid share code from a pasted portal URL (`https://account.bycoda.codes/appearances/<code>?lang=tr`),
 * a path (`/appearances/<code>`), or a bare share code (`<code>`). Returns `null` for invalid input.
 */
export function parseShareCodeInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (SHARE_CODE_RE.test(trimmed)) return trimmed;

  let pathname: string | null = null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      return null;
    }
  } else if (trimmed.startsWith("/") || trimmed.startsWith("appearances/")) {
    try {
      const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
      pathname = new URL(path, "https://bycoda.invalid").pathname;
    } catch {
      return null;
    }
  }

  if (!pathname) return null;
  const match = /^\/appearances\/([^/]+)\/?$/.exec(pathname);
  if (!match?.[1]) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return SHARE_CODE_RE.test(decoded) ? decoded : null;
}
