import {
  APPEARANCE_SCHEMA_VERSION,
  SharedAppearancePayloadSchema,
  SharedAppearanceReadPayloadSchema,
  appearanceCategoriesOf,
  pickAppearanceCategories,
  type AppearanceCategory,
  type SharedAppearancePayload,
} from "@bycoda/account-contracts";
import { createStore } from "../../../shared/lib/store";
import { loadSessionListDisplay } from "../../sessions/public/sessionListDisplay";
import {
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_HUE_DEFAULT,
  THEME_PREFERENCE_DEFAULT,
  THEME_SATURATION_DEFAULT,
  loadBodyGlass,
  loadChatBackgroundBlur,
  loadChatBackgroundEmptyOpacity,
  loadChatBackgroundScope,
  loadChatBackgroundSessionOpacity,
  loadMainOpacity,
  loadNewThreadBackgroundEffect,
  loadSidebarBlur,
  loadSidebarOpacity,
  loadWindowGlass,
} from "./appearance";
import { LIVE_BACKGROUND_COLOR_DEFAULT } from "./liveBackground";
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

type Payload = SharedAppearancePayload;
type TerminalWeight = NonNullable<Payload["terminalWeight"]>;
type TerminalLineHeight = NonNullable<Payload["terminalLineHeight"]>;

/** What a shared look says about its background image: shared, explicitly none, or left out. */
export type SharedBackgroundMedia = NonNullable<NonNullable<Payload["background"]>["media"]>;

export type ShareAppearanceOptions = {
  /** Categories to keep; Colors & theme is always kept. Unset keeps every category. */
  categories?: readonly AppearanceCategory[];
  /** Background media marker; unset is `"omitted"`, so a recipient's image is never touched. */
  media?: SharedBackgroundMedia;
};

function definedEntries<T extends Record<string, unknown>>(value: T): Partial<T> | undefined {
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
  return entries.length ? (Object.fromEntries(entries) as Partial<T>) : undefined;
}

function terminalWeight(value: number): TerminalWeight | undefined {
  return (APPEARANCE_CHOICES.terminalWeight as readonly number[]).includes(value)
    ? (value as TerminalWeight)
    : undefined;
}

function terminalLineHeight(value: number): TerminalLineHeight | undefined {
  return (APPEARANCE_CHOICES.terminalLineHeight as readonly number[]).includes(value)
    ? (value as TerminalLineHeight)
    : undefined;
}

/**
 * Converts a local AppearanceSnapshot into a strict, portable SharedAppearancePayload covering
 * the six share categories (colors, background, typography, chat, interface, motion), then keeps
 * only `options.categories`. Local file paths, library ids, prompts, wheel zoom and the
 * reduced-motion choice are never included; the background image itself travels separately.
 */
export function toSharedAppearancePayload(
  look: AppearanceSnapshot,
  options: ShareAppearanceOptions = {},
): SharedAppearancePayload {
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

    const terminalFont =
      prefs.terminalFontSource === "custom" ? validFontFamily(prefs.terminalFont) : undefined;
    if (terminalFont) payload.terminalFont = terminalFont;
    payload.terminalFontSource = terminalFont ? "custom" : "code";
    payload.terminalSize = clampInt(
      prefs.terminalSize,
      13,
      APPEARANCE_RANGES.terminalSize.min,
      APPEARANCE_RANGES.terminalSize.max,
    );
    const weight = terminalWeight(prefs.terminalWeight);
    if (weight !== undefined) payload.terminalWeight = weight;
    const lineHeight = terminalLineHeight(prefs.terminalLineHeight);
    if (lineHeight !== undefined) payload.terminalLineHeight = lineHeight;

    payload.layout = {
      controlDensity: prefs.controlDensity,
      stripes: {
        projects: prefs.stripedProjects,
        groups: prefs.stripedGroups,
        sessions: prefs.stripedSessions,
        sessionFolders: prefs.stripedSessionFolders,
        tone: prefs.rowStripeTone,
      },
    };

    payload.transcript = {
      chatWidth: prefs.chatWidth,
      wordWrap: prefs.wordWrap,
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
      // Left out when it is the default, so the payload stays valid for older readers.
      ...(look.live.color === LIVE_BACKGROUND_COLOR_DEFAULT ? {} : { color: look.live.color }),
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
      sidebarBlur: clampInt(
        look.glass.sidebarBlur,
        24,
        APPEARANCE_RANGES.sidebarBlur.min,
        APPEARANCE_RANGES.sidebarBlur.max,
      ),
      bodyGlass: Boolean(look.glass.bodyGlass),
      windowGlass: Boolean(look.glass.windowGlass),
    };
  }

  if (look.uiScale !== undefined || look.sessionList) {
    payload.layout = { ...payload.layout };
    if (look.uiScale !== undefined) {
      payload.layout.uiScale = clampFloat(
        look.uiScale,
        1,
        APPEARANCE_RANGES.uiScale.min,
        APPEARANCE_RANGES.uiScale.max,
      );
    }
    if (look.sessionList) {
      payload.layout.sessionList = {
        density: look.sessionList.density,
        showModel: look.sessionList.showModel,
        showBranch: look.sessionList.showBranch,
      };
    }
  }

  const background: NonNullable<Payload["background"]> = { media: options.media ?? "omitted" };
  if (look.image) {
    const range = APPEARANCE_RANGES.chatBackgroundOpacity;
    background.scope = look.image.scope;
    background.emptyOpacity = clampFloat(look.image.emptyOpacity, 0.24, range.min, range.max);
    background.sessionOpacity = clampFloat(look.image.sessionOpacity, 0.24, range.min, range.max);
    background.blur = clampInt(
      look.image.blur,
      0,
      APPEARANCE_RANGES.chatBackgroundBlur.min,
      APPEARANCE_RANGES.chatBackgroundBlur.max,
    );
    background.effect = look.image.effect;
  }
  if (prefs) background.veil = prefs.chatBackgroundLayer;
  payload.background = background;

  // The reduced-motion choice is an accessibility setting of the recipient; never share it.
  const motion =
    look.motion &&
    definedEntries({
      crewTheme: look.motion.crewTheme,
      workingMascot: look.motion.workingMascot,
      showCrew: look.motion.showCrew,
      crewGrowth: look.motion.crewGrowth,
      tabAnimations: look.motion.tabAnimations,
    });
  if (motion) payload.motion = motion;

  const full = SharedAppearancePayloadSchema.parse(payload);
  return options.categories
    ? SharedAppearancePayloadSchema.parse(pickAppearanceCategories(full, options.categories))
    : full;
}

type LocalLayout = { uiScale: number; controlDensity: AppearancePreferences["controlDensity"] };

/** The scale and density a shared Interface category would change on this computer. */
export function sharedLayoutChanges(
  payload: SharedAppearancePayload,
  current: LocalLayout,
): {
  uiScale?: { from: number; to: number };
  controlDensity?: {
    from: LocalLayout["controlDensity"];
    to: LocalLayout["controlDensity"];
  };
} {
  const layout = SharedAppearanceReadPayloadSchema.parse(payload).layout;
  const changes: ReturnType<typeof sharedLayoutChanges> = {};
  if (layout?.uiScale !== undefined && Math.abs(layout.uiScale - current.uiScale) > 0.001)
    changes.uiScale = { from: current.uiScale, to: layout.uiScale };
  if (layout?.controlDensity !== undefined && layout.controlDensity !== current.controlDensity)
    changes.controlDensity = { from: current.controlDensity, to: layout.controlDensity };
  return changes;
}

/**
 * Categories ticked when an import opens: every category the look holds, except Interface &
 * layout when it would change this computer's scale or density (one click opts back in).
 */
export function defaultImportCategories(
  payload: SharedAppearancePayload,
  hasImage: boolean,
  current: LocalLayout,
): AppearanceCategory[] {
  const changes = sharedLayoutChanges(payload, current);
  const changesLayout = Boolean(changes.uiScale || changes.controlDensity);
  return appearanceCategoriesOf(payload, hasImage).filter(
    (category) => category !== "interface" || !changesLayout,
  );
}

/**
 * What applying the selected categories does to the recipient's chat background image:
 * `import` the shared image, `clear` the current one (the sharer explicitly had none), or `keep`.
 */
export function sharedBackgroundAction(
  payload: SharedAppearancePayload,
  categories: readonly AppearanceCategory[],
  hasImage: boolean,
): "import" | "clear" | "keep" {
  if (!categories.includes("background")) return "keep";
  if (hasImage) return "import";
  return SharedAppearanceReadPayloadSchema.parse(payload).background?.media === "none"
    ? "clear"
    : "keep";
}

/** The payload without its optional Colors & theme fields; the required scheme fields stay. */
function withoutColorFields(payload: SharedAppearancePayload): SharedAppearancePayload {
  const {
    canvasBackground: _canvasBackground,
    surfaceContrast: _surfaceContrast,
    contrast: _contrast,
    accentReadability: _accentReadability,
    interactionTint: _interactionTint,
    codeTheme: _codeTheme,
    diffPalette: _diffPalette,
    ...rest
  } = payload;
  return rest;
}

/**
 * Converts a validated SharedAppearancePayload into a local AppearanceSnapshot that overlays the
 * recipient's current appearance. Only `categories` (default: every category) are taken from the
 * payload; every other setting, and any field the payload leaves out, keeps the recipient's value.
 * Wheel zoom and the reduced-motion choice always stay local. The background image itself is not
 * part of the snapshot: see `sharedBackgroundAction`.
 */
export function sharedPayloadToSnapshot(
  payload: SharedAppearancePayload,
  currentPrefs: AppearancePreferences,
  categories?: readonly AppearanceCategory[],
): AppearanceSnapshot {
  const parsed = SharedAppearanceReadPayloadSchema.parse(payload);
  const colors = !categories || categories.includes("colors");
  const picked = categories ? pickAppearanceCategories(parsed, categories) : parsed;
  const safe = colors ? picked : withoutColorFields(picked);
  const { transcript, layout, background } = safe;
  const stripes = layout?.stripes;
  const terminalFontSource =
    safe.terminalFontSource ?? (safe.terminalFont !== undefined ? "custom" : undefined);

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
    ...(safe.terminalFont !== undefined ? { terminalFont: safe.terminalFont } : {}),
    ...(terminalFontSource !== undefined ? { terminalFontSource } : {}),
    ...(safe.terminalSize !== undefined ? { terminalSize: safe.terminalSize } : {}),
    ...(safe.terminalWeight !== undefined ? { terminalWeight: safe.terminalWeight } : {}),
    ...(safe.terminalLineHeight !== undefined
      ? { terminalLineHeight: safe.terminalLineHeight }
      : {}),
    ...(transcript?.chatWidth !== undefined ? { chatWidth: transcript.chatWidth } : {}),
    ...(transcript?.wordWrap !== undefined ? { wordWrap: transcript.wordWrap } : {}),
    ...(layout?.controlDensity !== undefined ? { controlDensity: layout.controlDensity } : {}),
    ...(stripes?.projects !== undefined ? { stripedProjects: stripes.projects } : {}),
    ...(stripes?.groups !== undefined ? { stripedGroups: stripes.groups } : {}),
    ...(stripes?.sessions !== undefined ? { stripedSessions: stripes.sessions } : {}),
    ...(stripes?.sessionFolders !== undefined
      ? { stripedSessionFolders: stripes.sessionFolders }
      : {}),
    ...(stripes?.tone !== undefined ? { rowStripeTone: stripes.tone } : {}),
    ...(background?.veil !== undefined ? { chatBackgroundLayer: background.veil } : {}),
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
    // Ctrl+wheel zoom is an input habit of this computer; a shared look never moves it.
    wheelZoom: currentPrefs.wheelZoom,
  });

  const snapshot: AppearanceSnapshot = colors
    ? {
        scheme: safe.scheme,
        hue: safe.hue,
        saturation: safe.saturation,
        darkLightness: safe.darkLightness,
        accent: safe.accent,
        preferences: mergedPreferences,
      }
    : { preferences: mergedPreferences };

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
      color: safe.live.color ?? LIVE_BACKGROUND_COLOR_DEFAULT,
    };
  }

  if (safe.panelBlur !== undefined) {
    snapshot.panelBlur = safe.panelBlur;
  }

  const glass = safe.glass && definedEntries(safe.glass);
  if (glass) {
    snapshot.glass = {
      sidebarOpacity: glass.sidebarOpacity ?? loadSidebarOpacity(),
      mainOpacity: glass.mainOpacity ?? loadMainOpacity(),
      sidebarBlur: glass.sidebarBlur ?? loadSidebarBlur(),
      bodyGlass: glass.bodyGlass ?? loadBodyGlass(),
      windowGlass: glass.windowGlass ?? loadWindowGlass(),
    };
  }

  if (layout?.uiScale !== undefined) snapshot.uiScale = layout.uiScale;

  const sessionList = layout?.sessionList && definedEntries(layout.sessionList);
  if (sessionList) {
    const display = loadSessionListDisplay();
    snapshot.sessionList = {
      density: sessionList.density ?? display.density,
      showModel: sessionList.showModel ?? display.showModel,
      showBranch: sessionList.showBranch ?? display.showBranch,
    };
  }

  const image =
    background &&
    definedEntries({
      scope: background.scope,
      emptyOpacity: background.emptyOpacity,
      sessionOpacity: background.sessionOpacity,
      blur: background.blur,
      effect: background.effect,
    });
  if (image) {
    snapshot.image = {
      scope: image.scope ?? loadChatBackgroundScope(),
      emptyOpacity: image.emptyOpacity ?? loadChatBackgroundEmptyOpacity(),
      sessionOpacity: image.sessionOpacity ?? loadChatBackgroundSessionOpacity(),
      blur: image.blur ?? loadChatBackgroundBlur(),
      effect: image.effect ?? loadNewThreadBackgroundEffect(),
    };
  }

  const motion = safe.motion && definedEntries(safe.motion);
  if (motion) snapshot.motion = motion;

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
