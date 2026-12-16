import { updateSessionListDisplay } from "../../../../sessions/public/sessionListDisplay";
import { backgroundGradientChange } from "../../../model/backgroundGradient";
import type { AppearancePreferences } from "../../../model/appearancePreferences";
import { FILE_TONE_FIELDS } from "../../../model/appearancePreferences";
import { saveGlassBlur } from "../../../model/glassBlur";
import { saveGlassOpacity } from "../../../model/glassOpacity";
import { saveTranscriptLayout } from "../../../model/appearance";
import {
  saveDecorativeMotionEnabled,
  saveFollowSystemMotionEnabled,
  savePauseBackgroundsUnfocused,
} from "../../../model/decorativeMotion";
import { loadInteractionTint, saveInteractionTint } from "../../../model/interactionTint";
import { saveLiveBackground, saveLiveBackgroundIntensity } from "../../../model/liveBackground";
import { loadScrollbarStyle, saveScrollbarStyle } from "../../../model/scrollbarStyle";
import {
  saveCrewGrowthEnabled,
  saveCrewSceneEnabled,
  saveCrewTheme,
  saveStreamingTextMode,
  saveTabAnimationsEnabled,
  saveWorkingMascot,
} from "../../../model/settings";
import { resolveImageTuning, resolveThemeTypography } from "../../../model/themeSuggestionFields";
import { ensureAccentContrast, type ThemeSuggestion } from "../../../model/themeSuggestions";
import { loadWorkingIndicator, saveWorkingIndicator } from "../../../model/workingIndicator";
import {
  loadWorkspaceBackground,
  saveWorkspaceBackground,
} from "../../../model/workspaceBackground";
import type { AppearanceSettings } from "../../useAppearanceSettings";

/** Preference fields a suggestion sets, merged into the record in one write. */
function preferenceChanges(
  suggestion: ThemeSuggestion,
  currentPreferences: AppearancePreferences,
  includeImageLayer: boolean,
): Partial<AppearancePreferences> {
  const { interface: ui } = suggestion;
  const type =
    suggestion.typography &&
    resolveThemeTypography(suggestion.typography, currentPreferences.codeSize);
  const changes: Partial<AppearancePreferences> = {
    ...(suggestion.canvas ? { canvasBackground: suggestion.canvas } : {}),
    ...(suggestion.interfaceFont ? { interfaceFont: suggestion.interfaceFont } : {}),
    ...(suggestion.codeFont ? { codeFont: suggestion.codeFont } : {}),
    ...(suggestion.codeTheme ? { codeTheme: suggestion.codeTheme } : {}),
    ...(suggestion.density ? { controlDensity: suggestion.density } : {}),
  };
  if (type?.interfaceTextSize !== undefined) changes.interfaceTextSize = type.interfaceTextSize;
  if (type?.textColorCustom !== undefined) {
    changes.textColorCustom = type.textColorCustom;
    changes.textColor = "custom";
  }
  if (type?.textColor) changes.textColor = type.textColor;
  if (type?.codeSize !== undefined) changes.codeSize = type.codeSize;
  if (type?.ligatures !== undefined) changes.codeLigatures = type.ligatures;
  if (type?.terminalFont !== undefined) {
    changes.terminalFont = type.terminalFont;
    changes.terminalFontSource = "custom";
  }
  if (type?.terminalFontSource) changes.terminalFontSource = type.terminalFontSource;
  if (type?.terminalSize !== undefined) changes.terminalSize = type.terminalSize;
  if (type?.terminalWeight !== undefined) changes.terminalWeight = type.terminalWeight;
  if (type?.terminalLineHeight !== undefined) changes.terminalLineHeight = type.terminalLineHeight;
  if (ui?.wheelZoom !== undefined) changes.wheelZoom = ui.wheelZoom;
  if (ui?.contrast !== undefined) changes.contrast = ui.contrast;
  if (ui?.passiveText !== undefined) changes.passiveText = ui.passiveText;
  if (ui?.surfaceContrast !== undefined) changes.surfaceContrast = ui.surfaceContrast;
  if (
    ui?.accentReadability &&
    !(currentPreferences.accentReadability === "strong" && ui.accentReadability === "auto")
  )
    changes.accentReadability = ui.accentReadability;
  if (ui?.stripedProjects !== undefined) changes.stripedProjects = ui.stripedProjects;
  if (ui?.stripedGroups !== undefined) changes.stripedGroups = ui.stripedGroups;
  if (ui?.stripedSessions !== undefined) changes.stripedSessions = ui.stripedSessions;
  if (ui?.stripedSessionFolders !== undefined)
    changes.stripedSessionFolders = ui.stripedSessionFolders;
  if (ui?.rowStripeTone) changes.rowStripeTone = ui.rowStripeTone;
  const chat = suggestion.chat;
  if (chat?.width) changes.chatWidth = chat.width;
  if (chat?.wordWrap !== undefined) changes.wordWrap = chat.wordWrap;
  if (chat?.surface) changes.transcriptSurface = chat.surface;
  if (chat?.surfaceOpacity !== undefined) changes.transcriptSurfaceOpacity = chat.surfaceOpacity;
  if (chat?.surfaceBlur !== undefined) changes.transcriptSurfaceBlur = chat.surfaceBlur;
  if (chat?.messageColor) changes.messageColor = chat.messageColor;
  if (chat?.userMessageOpacity !== undefined) changes.userMessageOpacity = chat.userMessageOpacity;
  if (chat?.bodyInk !== undefined) changes.transcriptBodyInk = chat.bodyInk;
  if (chat?.letterSpacing !== undefined) changes.transcriptLetterSpacing = chat.letterSpacing;
  if (chat?.lineSpacing !== undefined) changes.transcriptLineSpacing = chat.lineSpacing;
  if (chat?.chromeInk !== undefined) changes.transcriptChromeInk = chat.chromeInk;
  if (chat?.cards) changes.transcriptCards = chat.cards;
  if (chat?.actions) changes.transcriptActions = chat.actions;
  if (chat?.fileRefs) changes.transcriptFileRefs = chat.fileRefs;
  for (const field of Object.values(FILE_TONE_FIELDS)) {
    const tone = chat?.[field];
    if (tone) changes[field] = tone;
  }
  if (includeImageLayer && suggestion.image?.layer !== undefined)
    changes.chatBackgroundLayer = suggestion.image.layer;
  return changes;
}

function applyInterface(
  appearance: AppearanceSettings,
  ui: NonNullable<ThemeSuggestion["interface"]>,
) {
  if (ui.uiScale !== undefined) appearance.onUiScale(ui.uiScale);
  if (ui.diffPalette) appearance.onDiffPalette(ui.diffPalette);
  if (ui.glassBlur !== undefined) saveGlassBlur(ui.glassBlur === "theme" ? null : ui.glassBlur);
  if (ui.glassOpacity !== undefined)
    saveGlassOpacity(ui.glassOpacity === "theme" ? null : ui.glassOpacity);
  if (ui.collapsedProjectRail) appearance.onCollapsedProjectRailMode(ui.collapsedProjectRail);
  const row = {
    ...(ui.groupDelayMs !== undefined ? { groupDelayMs: ui.groupDelayMs } : {}),
    ...(ui.rowDensity ? { density: ui.rowDensity } : {}),
    ...(ui.showModel !== undefined ? { showModel: ui.showModel } : {}),
    ...(ui.showBranch !== undefined ? { showBranch: ui.showBranch } : {}),
  };
  if (Object.keys(row).length > 0) updateSessionListDisplay(row);
  const scrollbar = {
    ...(ui.scrollbarColor ? { color: ui.scrollbarColor } : {}),
    ...(ui.scrollbarCustomColor ? { customColor: ui.scrollbarCustomColor } : {}),
    ...(ui.scrollbarSize ? { size: ui.scrollbarSize } : {}),
    ...(ui.scrollbarVisibility ? { visibility: ui.scrollbarVisibility } : {}),
    ...(ui.scrollbarStrength !== undefined ? { strength: ui.scrollbarStrength } : {}),
  };
  if (Object.keys(scrollbar).length > 0)
    saveScrollbarStyle({ ...loadScrollbarStyle(), ...scrollbar });
  const tint = {
    ...(ui.tintSource ? { source: ui.tintSource } : {}),
    ...(ui.tintColor ? { customColor: ui.tintColor } : {}),
    ...(ui.interactionStrength !== undefined ? { strength: ui.interactionStrength } : {}),
  };
  if (Object.keys(tint).length > 0) saveInteractionTint({ ...loadInteractionTint(), ...tint });
  const working = {
    ...(ui.workingColor ? { color: ui.workingColor } : {}),
    ...(ui.workingCustomColor ? { customColor: ui.workingCustomColor } : {}),
    ...(ui.workingStyle ? { style: ui.workingStyle } : {}),
    ...(ui.workingStrength !== undefined ? { strength: ui.workingStrength } : {}),
  };
  if (Object.keys(working).length > 0)
    saveWorkingIndicator({ ...loadWorkingIndicator(), ...working });
}

function applyBackground(
  appearance: AppearanceSettings,
  background: NonNullable<ThemeSuggestion["background"]>,
  suppressLiveScene = false,
) {
  if (background.sidebarOpacity !== undefined) appearance.onOpacity(background.sidebarOpacity);
  if (background.mainOpacity !== undefined) appearance.onMainOpacity(background.mainOpacity);
  if (background.sidebarBlur !== undefined) appearance.onBlur(background.sidebarBlur);
  if (background.bodyGlass !== undefined) appearance.onBodyGlass(background.bodyGlass);
  if (background.windowGlass !== undefined) appearance.onWindowGlass(background.windowGlass);
  if (suppressLiveScene) saveLiveBackground("none");
  else {
    if (background.liveScene) saveLiveBackground(background.liveScene);
    if (background.liveIntensity !== undefined)
      saveLiveBackgroundIntensity(background.liveIntensity / 100);
  }
  if (background.newThreadEffect)
    appearance.onNewThreadBackgroundEffect(background.newThreadEffect);
}

/** Scope, opacity per view, blur and readability veil of the chat background image. */
export function applyImageTuning(
  appearance: AppearanceSettings,
  image: NonNullable<ThemeSuggestion["image"]>,
) {
  if (image.scope) appearance.onChatBackgroundScope(image.scope);
  if (image.emptyOpacity !== undefined) appearance.onChatBackgroundEmptyOpacity(image.emptyOpacity);
  if (image.sessionOpacity !== undefined)
    appearance.onChatBackgroundSessionOpacity(image.sessionOpacity);
  if (image.blur !== undefined) appearance.onChatBackgroundBlur(image.blur);
  if (image.layer !== undefined && appearance.preferences)
    appearance.onPreferences({ ...appearance.preferences, chatBackgroundLayer: image.layer });
}

/** Applied after a drawn image is in place: disables live scenes and tunes image readability. */
export function applyDrawnImageTuning(appearance: AppearanceSettings, suggestion: ThemeSuggestion) {
  saveLiveBackground("none");
  applyImageTuning(appearance, resolveImageTuning(suggestion.image));
}

/**
 * Applies a suggestion through the existing setters: tint and accent always (the accent always
 * passes contrast), every optional field only when the model chose it, and a missing gradient
 * switches the old one off. Preference fields share one `onPreferences` write. Background images
 * and live scenes are kept mutually exclusive.
 */
export function applyThemeSuggestion(
  appearance: AppearanceSettings,
  suggestion: ThemeSuggestion,
  { deferImageTuning = false, hasBackgroundImage = false, clearChatBackground = true } = {},
) {
  if (suggestion.scheme) appearance.onThemePreference(suggestion.scheme);
  appearance.onTint(suggestion.hue, suggestion.saturation);
  appearance.onAccentColor(ensureAccentContrast(suggestion.accent));
  if (suggestion.darkLightness !== undefined) appearance.onDarkLightness(suggestion.darkLightness);
  const preferences = preferenceChanges(suggestion, appearance.preferences, !deferImageTuning);
  if (Object.keys(preferences).length > 0)
    appearance.onPreferences({ ...appearance.preferences, ...preferences });
  // A suggestion is a whole new look: without its own gradient, the previous look's gradient
  // (tinted for other colours) is switched off instead of left behind.
  const background = loadWorkspaceBackground();
  const change = {
    ...(suggestion.gradient ? backgroundGradientChange(suggestion.gradient) : {}),
    enabled: suggestion.background?.workspaceArtworkEnabled ?? Boolean(suggestion.gradient),
    ...(suggestion.background?.workspaceArtworkStrength !== undefined
      ? { strength: suggestion.background.workspaceArtworkStrength }
      : {}),
  };
  if (
    suggestion.gradient ||
    change.enabled !== background.enabled ||
    change.strength !== undefined
  ) {
    saveWorkspaceBackground(
      { ...background, ...change },
      {
        base: background,
        fields: Object.keys(change) as (keyof typeof change)[],
      },
    );
  }
  if (suggestion.interface) applyInterface(appearance, suggestion.interface);
  if (suggestion.chat?.layout) saveTranscriptLayout(suggestion.chat.layout);
  if (suggestion.chat?.streaming) saveStreamingTextMode(suggestion.chat.streaming);
  const usesImage = hasBackgroundImage || Boolean(suggestion.imagePrompt);
  const usesLiveScene =
    !usesImage &&
    Boolean(suggestion.background?.liveScene && suggestion.background.liveScene !== "none");
  if (suggestion.background) applyBackground(appearance, suggestion.background, usesImage);
  else if (usesImage) saveLiveBackground("none");
  if (usesLiveScene && clearChatBackground && appearance.chatBackgroundPath) {
    void appearance.onClearChatBackground?.().catch(console.error);
  }
  // The layer was already merged with typography and chat in the single preferences write.
  if (suggestion.image && !deferImageTuning)
    applyImageTuning(appearance, { ...suggestion.image, layer: undefined });
  const motion = suggestion.motion;
  if (motion?.crewTheme) saveCrewTheme(motion.crewTheme);
  if (motion?.workingMascot) saveWorkingMascot(motion.workingMascot);
  if (motion?.showCrew !== undefined) saveCrewSceneEnabled(motion.showCrew);
  if (motion?.crewGrowth !== undefined) saveCrewGrowthEnabled(motion.crewGrowth);
  if (motion?.decorative !== undefined) saveDecorativeMotionEnabled(motion.decorative);
  if (motion?.followSystemMotion !== undefined)
    saveFollowSystemMotionEnabled(motion.followSystemMotion);
  if (motion?.pauseBackgroundsUnfocused !== undefined)
    savePauseBackgroundsUnfocused(motion.pauseBackgroundsUnfocused);
  if (motion?.tabAnimations !== undefined) saveTabAnimationsEnabled(motion.tabAnimations);
}
