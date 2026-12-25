import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import {
  addBackgroundLibraryImage,
  saveCurrentLibraryImageId,
  type BackgroundLibraryMeta,
} from "../model/backgroundLibrary";
import { resetInteractionTint } from "../model/interactionTint";
import { resetWorkingIndicator } from "../model/workingIndicator";
import { errorText } from "../../../shared/lib/errors";
import { resetScrollbarStyle } from "../model/scrollbarStyle";
import {
  saveWorkspaceBackground,
  WORKSPACE_BACKGROUND_DEFAULT,
} from "../model/workspaceBackground";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { rememberBackground } from "../model/backgroundHistory";
import {
  readAppearanceSaveIssues,
  retryAppearanceSave,
  subscribeAppearanceSaveIssues,
} from "../model/appearancePersistence";
import {
  resetCrew,
  resetGroupDelay,
  resetMotion,
  resetSessionRows,
} from "./appearance/appearanceResets";
import { SettingsFeedback } from "../../../shared/ui/settings";
import { t, useLocale } from "../../../shared/i18n";
import {
  LIVE_BACKGROUND_DEFAULT,
  LIVE_BACKGROUND_INTENSITY_DEFAULT,
  saveLiveBackground,
  LIVE_BACKGROUND_COLOR_DEFAULT,
  saveLiveBackgroundColor,
  saveLiveBackgroundIntensity,
} from "../model/liveBackground";
import {
  APPEARANCE_DEFAULTS,
  APPEARANCE_PREFERENCES_EVENT,
  loadAppearancePreferences,
  appearancePreferencesReadUnavailable,
  normalizeAppearancePreferences,
  saveAppearancePreferences,
  type AppearancePreferences,
} from "../model/appearancePreferences";

import {
  applyChatBackground,
  applyChatBackgroundBlur,
  applyChatBackgroundEmptyOpacity,
  applyChatBackgroundSessionOpacity,
  applyChatBackgroundScope,
  applyDiffPalette,
  loadDiffPalette,
  saveDiffPalette,
  DIFF_PALETTE_DEFAULT,
  type DiffPalette,
  applyAccentColor,
  applyBodyGlass,
  applySidebarBlur,
  applySidebarOpacity,
  applyMainOpacity,
  applyThemeDarkLightness,
  applyThemePreference,
  applyThemeTint,
  BODY_GLASS_DEFAULT,
  WINDOW_GLASS_DEFAULT,
  ACCENT_COLOR_DEFAULT,
  CHAT_BACKGROUND_BLUR_DEFAULT,
  CHAT_BACKGROUND_EMPTY_OPACITY_DEFAULT,
  CHAT_BACKGROUND_SESSION_OPACITY_DEFAULT,
  CHAT_BACKGROUND_SCOPE_DEFAULT,
  THEME_PREFERENCE_DEFAULT,
  loadBodyGlass,
  loadWindowGlass,
  loadAccentColor,
  loadChatBackgroundBlur,
  loadChatBackgroundEmptyOpacity,
  loadChatBackgroundPath,
  loadChatBackgroundSessionOpacity,
  loadChatBackgroundScope,
  loadNewThreadBackgroundEffect,
  loadThemeDarkLightness,
  loadThemePreference,
  loadSidebarBlur,
  loadSidebarOpacity,
  loadMainOpacity,
  loadThemeHue,
  loadThemeSaturation,
  saveBodyGlass,
  saveWindowGlass,
  saveAccentColor,
  saveChatBackgroundBlur,
  saveChatBackgroundEmptyOpacity,
  saveChatBackgroundPath,
  saveChatBackgroundSessionOpacity,
  saveChatBackgroundScope,
  setNewThreadBackgroundEffect,
  saveThemeDarkLightness,
  saveThemePreference,
  saveSidebarBlur,
  saveSidebarOpacity,
  saveMainOpacity,
  saveThemeHue,
  saveThemeSaturation,
  subscribeThemeStorage,
  isLightScheme,
  syncNativeGlass,
  loadShowExcludedFiles,
  saveShowExcludedFiles,
  subscribeShowExcludedFiles,
  SIDEBAR_BLUR_DEFAULT,
  SIDEBAR_OPACITY_DEFAULT,
  MAIN_OPACITY_DEFAULT,
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_HUE_DEFAULT,
  THEME_SATURATION_DEFAULT,
  type ThemePreference,
  type ChatBackgroundScope,
  NEW_THREAD_BACKGROUND_EFFECT_DEFAULT,
  TRANSCRIPT_LAYOUT_DEFAULT,
  saveTranscriptLayout,
  type NewThreadBackgroundEffect,
} from "../model/appearance";
import {
  pickAndSaveChatBackground,
  saveChatBackgroundFrom,
  removeChatBackground,
  validateChatBackgroundMedia,
} from "../../projects/public/chatBackground";
import {
  applyUiScale,
  loadUiScale,
  saveUiScale,
  subscribeUiScale,
  UI_SCALE_DEFAULT,
} from "../model/uiScale";

import { IS_LINUX } from "../../../platform/tauri/platform";
import { generatorSession } from "./appearance/controls/themeGeneratorSession";

import {
  loadCollapsedProjectRailMode,
  subscribeCollapsedProjectRailMode,
  saveCollapsedProjectRailMode,
  COLLAPSED_PROJECT_RAIL_MODE_DEFAULT,
  saveStreamingTextMode,
  type CollapsedProjectRailMode,
} from "../model/settings";
import { saveGlassBlur } from "../model/glassBlur";
import { saveGlassOpacity } from "../model/glassOpacity";
import { DEFAULT_AGENT_DEFAULTS } from "../../tasks/public/agentDefaults";

function useThemeStorageState<T>(load: () => T) {
  return useStoredPreferenceState(load, subscribeThemeStorage);
}

export type AppearanceSettings = ReturnType<typeof useAppearanceSettings>;

export function useAppearanceSettings(
  controlledCollapsedProjectRailMode?: CollapsedProjectRailMode,
  onControlledCollapsedProjectRailModeChange?: (mode: CollapsedProjectRailMode) => void,
) {
  const [preferences, setPreferences] = useState(loadAppearancePreferences);
  const preferencesBase = useRef(preferences);
  const preferencesDraft = useRef<AppearancePreferences | null>(null);
  const [preferencesDirty, setPreferencesDirty] = useState(false);
  const [preferencesUnavailable, setPreferencesUnavailable] = useState(
    appearancePreferencesReadUnavailable,
  );
  const receivePreferences = useCallback((current: AppearancePreferences) => {
    const draft = preferencesDraft.current;
    const edits = draft
      ? Object.entries(draft).filter(
          ([key, value]) => value !== preferencesBase.current[key as keyof AppearancePreferences],
        )
      : [];
    const unresolved = edits.some(
      ([key, value]) => current[key as keyof AppearancePreferences] !== value,
    );
    const next = unresolved
      ? normalizeAppearancePreferences({
          ...current,
          ...Object.fromEntries(edits),
        })
      : current;
    preferencesDraft.current = unresolved ? next : null;
    preferencesBase.current = current;
    setPreferencesDirty(unresolved);
    setPreferences(next);
  }, []);
  const retryPreferenceRead = useCallback(() => {
    const current = loadAppearancePreferences();
    const unavailable = appearancePreferencesReadUnavailable();
    setPreferencesUnavailable(unavailable);
    if (!unavailable) receivePreferences(current);
  }, [receivePreferences]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to window appearance preference events so sibling changes stay in sync.
  useEffect(() => {
    const sync = () => {
      const current = loadAppearancePreferences();
      setPreferencesUnavailable(appearancePreferencesReadUnavailable());
      if (!appearancePreferencesReadUnavailable()) receivePreferences(current);
    };
    window.addEventListener(APPEARANCE_PREFERENCES_EVENT, sync);
    return () => window.removeEventListener(APPEARANCE_PREFERENCES_EVENT, sync);
  }, [receivePreferences]);
  const onPreferences = useCallback((next: AppearancePreferences) => {
    try {
      const saved = saveAppearancePreferences(next, preferencesBase.current);
      preferencesBase.current = saved;
      preferencesDraft.current = null;
      setPreferencesDirty(false);
      setPreferences(saved);
      setPreferencesUnavailable(false);
    } catch {
      // Keep the editable draft; the DOM keeps the last durably saved appearance.
      const draft = normalizeAppearancePreferences(next);
      preferencesDraft.current = draft;
      setPreferences(draft);
      setPreferencesDirty(true);
      setPreferencesUnavailable(appearancePreferencesReadUnavailable());
    }
  }, []);
  const [themePreference, setThemePreference] = useThemeStorageState(loadThemePreference);
  const [accentColor, setAccentColor] = useThemeStorageState(loadAccentColor);
  const [opacity, setOpacity] = useThemeStorageState(loadSidebarOpacity);
  const [mainOpacity, setMainOpacity] = useThemeStorageState(loadMainOpacity);
  const [blur, setBlur] = useThemeStorageState(loadSidebarBlur);
  const [themeHue, setThemeHue] = useThemeStorageState(loadThemeHue);
  const [themeSaturation, setThemeSaturation] = useThemeStorageState(loadThemeSaturation);
  const [themeDarkLightness, setThemeDarkLightness] = useThemeStorageState(loadThemeDarkLightness);
  const [bodyGlass, setBodyGlass] = useThemeStorageState(loadBodyGlass);
  const [windowGlass, setWindowGlass] = useThemeStorageState(loadWindowGlass);
  const [showExcludedFiles, setShowExcludedFiles] = useStoredPreferenceState(
    loadShowExcludedFiles,
    subscribeShowExcludedFiles,
  );
  const [chatBackgroundPath, setChatBackgroundPath] = useThemeStorageState(loadChatBackgroundPath);
  const [chatBackgroundEmptyOpacity, setChatBackgroundEmptyOpacity] = useThemeStorageState(
    loadChatBackgroundEmptyOpacity,
  );
  const [chatBackgroundSessionOpacity, setChatBackgroundSessionOpacity] = useThemeStorageState(
    loadChatBackgroundSessionOpacity,
  );
  const [chatBackgroundBlur, setChatBackgroundBlur] = useThemeStorageState(loadChatBackgroundBlur);
  const [diffPalette, setDiffPalette] = useThemeStorageState(loadDiffPalette);
  const [chatBackgroundScope, setChatBackgroundScope] =
    useThemeStorageState(loadChatBackgroundScope);
  const [newThreadBackgroundEffect, setBackgroundEffect] = useThemeStorageState(
    loadNewThreadBackgroundEffect,
  );
  const [chatBackgroundBusy, setChatBackgroundBusy] = useState(false);
  const [chatBackgroundOperation, setChatBackgroundOperation] = useState<
    "choose" | "remove" | null
  >(null);
  const chatBackgroundPending = useRef(false);
  const [chatBackgroundError, setChatBackgroundError] = useState<{
    operation: "choose" | "remove";
    detail: string;
  } | null>(null);
  const [uiScale, setUiScale] = useStoredPreferenceState(loadUiScale, subscribeUiScale);
  const [storedCollapsedProjectRailMode, setStoredCollapsedProjectRailMode] =
    useStoredPreferenceState(loadCollapsedProjectRailMode, subscribeCollapsedProjectRailMode);
  const collapsedProjectRailMode =
    controlledCollapsedProjectRailMode ?? storedCollapsedProjectRailMode;

  const onThemePreference = useCallback(
    (next: ThemePreference) => {
      applyThemePreference(next, { animate: true });
      saveThemePreference(next);
      setThemePreference(next);
    },
    [setThemePreference],
  );

  const onAccentColor = useCallback(
    (value: string | null) => {
      const next = applyAccentColor(value);
      saveAccentColor(next);
      setAccentColor(next);
    },
    [setAccentColor],
  );

  const onOpacity = useCallback(
    (percent: number) => {
      const next = applySidebarOpacity(percent / 100);
      saveSidebarOpacity(next);
      setOpacity(next);
    },
    [setOpacity],
  );

  const onMainOpacity = useCallback(
    (percent: number) => {
      const next = applyMainOpacity(percent / 100);
      saveMainOpacity(next);
      setMainOpacity(next);
    },
    [setMainOpacity],
  );

  const onBlur = useCallback(
    (radius: number) => {
      const next = applySidebarBlur(radius);
      saveSidebarBlur(next);
      setBlur(next);
    },
    [setBlur],
  );

  const onTint = useCallback(
    (hue: number, saturation: number) => {
      const next = applyThemeTint(hue, saturation);
      saveThemeHue(next.hue);
      saveThemeSaturation(next.saturation);
      setThemeHue(next.hue);
      setThemeSaturation(next.saturation);
    },
    [setThemeSaturation, setThemeHue],
  );

  const onDarkLightness = useCallback(
    (value: number) => {
      const next = applyThemeDarkLightness(value);
      saveThemeDarkLightness(next);
      setThemeDarkLightness(next);
    },
    [setThemeDarkLightness],
  );

  const onBodyGlass = useCallback(
    (next: boolean) => {
      applyBodyGlass(next);
      saveBodyGlass(next);
      setBodyGlass(next);
      if (IS_LINUX) syncNativeGlass(isLightScheme() ? "light" : "dark");
    },
    [setBodyGlass],
  );

  const onWindowGlass = useCallback(
    (next: boolean) => {
      saveWindowGlass(next);
      setWindowGlass(next);
      if (!IS_LINUX) syncNativeGlass(isLightScheme() ? "light" : "dark");
    },
    [setWindowGlass],
  );

  const onShowExcludedFiles = useCallback(
    (next: boolean) => {
      saveShowExcludedFiles(next);
      setShowExcludedFiles(loadShowExcludedFiles());
    },
    [setShowExcludedFiles],
  );

  /**
   * Picks an image, or takes a path the user dropped on the preview; the Host validates it.
   * Resolves to the stored image path, or `null` when nothing was applied (cancelled, busy or failed).
   * The image is kept in the background library: `meta` says how it came about, and `libraryId`
   * marks a path that already is a library image. Async owners may supply
   * `isCurrent` to discard a completed copy before it changes the active background.
   */
  const onChooseChatBackground = useCallback(
    async (
      droppedPath?: string,
      meta?: BackgroundLibraryMeta & { libraryId?: string; isCurrent?: () => boolean },
    ) => {
      if (chatBackgroundPending.current) return null;
      chatBackgroundPending.current = true;
      setChatBackgroundBusy(true);
      setChatBackgroundOperation("choose");
      setChatBackgroundError(null);
      try {
        const previous = loadChatBackgroundPath();
        const path = droppedPath
          ? await saveChatBackgroundFrom(droppedPath)
          : await pickAndSaveChatBackground();
        if (!path) return null;
        if (meta?.isCurrent && !meta.isCurrent()) return null;
        await validateChatBackgroundMedia(path);
        if (meta?.isCurrent && !meta.isCurrent()) return null;
        if (loadChatBackgroundPath() !== previous)
          throw new Error(t("Could not save changes. Your previous appearance remains active."));
        rememberBackground([path, loadChatBackgroundPath()]);
        if (saveChatBackgroundPath(path) === false)
          throw new Error(t("Could not save changes. Your previous appearance remains active."));
        applyChatBackground(path);
        setChatBackgroundPath(path);
        if (meta?.libraryId) saveCurrentLibraryImageId(meta.libraryId);
        else {
          saveCurrentLibraryImageId(null);
          // The library is a convenience; a failed copy never undoes the applied background.
          await addBackgroundLibraryImage(path, meta).then(
            (image) => saveCurrentLibraryImageId(image.id),
            () => undefined,
          );
        }
        return path;
      } catch (error) {
        setChatBackgroundError({ operation: "choose", detail: errorText(error) });
        return null;
      } finally {
        chatBackgroundPending.current = false;
        setChatBackgroundBusy(false);
        setChatBackgroundOperation(null);
      }
    },
    [setChatBackgroundPath],
  );

  const onClearChatBackground = useCallback(async () => {
    if (chatBackgroundPending.current) return;
    chatBackgroundPending.current = true;
    setChatBackgroundBusy(true);
    setChatBackgroundOperation("remove");
    setChatBackgroundError(null);
    try {
      const previous = loadChatBackgroundPath();
      rememberBackground([previous]);
      await removeChatBackground();
      if (loadChatBackgroundPath() !== previous)
        throw new Error(t("Could not save changes. Your previous appearance remains active."));
      if (saveChatBackgroundPath(null) === false)
        throw new Error(t("Could not save changes. Your previous appearance remains active."));
      saveCurrentLibraryImageId(null);
      applyChatBackground(null);
      setChatBackgroundPath(null);
    } catch (error) {
      setChatBackgroundError({ operation: "remove", detail: errorText(error) });
    } finally {
      chatBackgroundPending.current = false;
      setChatBackgroundBusy(false);
      setChatBackgroundOperation(null);
    }
  }, [setChatBackgroundPath]);

  const onChatBackgroundEmptyOpacity = useCallback(
    (percent: number) => {
      const next = applyChatBackgroundEmptyOpacity(percent / 100);
      saveChatBackgroundEmptyOpacity(next);
      setChatBackgroundEmptyOpacity(next);
    },
    [setChatBackgroundEmptyOpacity],
  );

  const onChatBackgroundSessionOpacity = useCallback(
    (percent: number) => {
      const next = applyChatBackgroundSessionOpacity(percent / 100);
      saveChatBackgroundSessionOpacity(next);
      setChatBackgroundSessionOpacity(next);
    },
    [setChatBackgroundSessionOpacity],
  );

  const onChatBackgroundBlur = useCallback(
    (radius: number) => {
      const next = applyChatBackgroundBlur(radius);
      saveChatBackgroundBlur(next);
      setChatBackgroundBlur(next);
    },
    [setChatBackgroundBlur],
  );

  const onDiffPalette = useCallback(
    (next: DiffPalette) => {
      applyDiffPalette(next);
      saveDiffPalette(next);
      setDiffPalette(next);
    },
    [setDiffPalette],
  );

  const onChatBackgroundScope = useCallback(
    (next: ChatBackgroundScope) => {
      applyChatBackgroundScope(next);
      saveChatBackgroundScope(next);
      setChatBackgroundScope(next);
    },
    [setChatBackgroundScope],
  );

  const onNewThreadBackgroundEffect = useCallback(
    (next: NewThreadBackgroundEffect) => {
      setNewThreadBackgroundEffect(next);
      setBackgroundEffect(next);
    },
    [setBackgroundEffect],
  );

  const onUiScale = useCallback(
    (percent: number) => {
      const next = saveUiScale(percent / 100);
      setUiScale(next);
      void applyUiScale(next);
    },
    [setUiScale],
  );

  const onCollapsedProjectRailMode = useCallback(
    (next: CollapsedProjectRailMode) => {
      saveCollapsedProjectRailMode(next);
      setStoredCollapsedProjectRailMode(next);
      onControlledCollapsedProjectRailModeChange?.(next);
    },
    [onControlledCollapsedProjectRailModeChange, setStoredCollapsedProjectRailMode],
  );

  const restoreDefaults = useCallback(async () => {
    generatorSession.invalidateImageIntent();
    saveWorkspaceBackground(WORKSPACE_BACKGROUND_DEFAULT, { replace: true });
    onPreferences({
      ...APPEARANCE_DEFAULTS,
      chatWidth: preferences.chatWidth,
      wordWrap: preferences.wordWrap,
    });
    onThemePreference(THEME_PREFERENCE_DEFAULT);
    onAccentColor(ACCENT_COLOR_DEFAULT);
    onOpacity(Math.round(SIDEBAR_OPACITY_DEFAULT * 100));
    onMainOpacity(Math.round(MAIN_OPACITY_DEFAULT * 100));
    onBlur(SIDEBAR_BLUR_DEFAULT);
    onTint(THEME_HUE_DEFAULT, THEME_SATURATION_DEFAULT);
    onDarkLightness(THEME_DARK_LIGHTNESS_DEFAULT);
    onBodyGlass(BODY_GLASS_DEFAULT);
    onWindowGlass(WINDOW_GLASS_DEFAULT);
    onChatBackgroundEmptyOpacity(Math.round(CHAT_BACKGROUND_EMPTY_OPACITY_DEFAULT * 100));
    onChatBackgroundSessionOpacity(Math.round(CHAT_BACKGROUND_SESSION_OPACITY_DEFAULT * 100));
    onChatBackgroundScope(CHAT_BACKGROUND_SCOPE_DEFAULT);
    onDiffPalette(DIFF_PALETTE_DEFAULT);
    onChatBackgroundBlur(CHAT_BACKGROUND_BLUR_DEFAULT);
    onNewThreadBackgroundEffect(NEW_THREAD_BACKGROUND_EFFECT_DEFAULT);
    saveLiveBackground(LIVE_BACKGROUND_DEFAULT);
    saveLiveBackgroundIntensity(LIVE_BACKGROUND_INTENSITY_DEFAULT);
    saveLiveBackgroundColor(LIVE_BACKGROUND_COLOR_DEFAULT);
    resetInteractionTint();
    resetWorkingIndicator();
    resetScrollbarStyle();
    resetCrew();
    resetMotion();
    resetSessionRows();
    resetGroupDelay();
    saveGlassBlur(null);
    saveGlassOpacity(null);
    saveTranscriptLayout(TRANSCRIPT_LAYOUT_DEFAULT);
    saveStreamingTextMode(DEFAULT_AGENT_DEFAULTS.streamingTextMode);
    // Saved themes and the image library are user data; only the current image is removed.
    if (chatBackgroundPath) await onClearChatBackground();
    else saveCurrentLibraryImageId(null);
    onUiScale(Math.round(UI_SCALE_DEFAULT * 100));
    onCollapsedProjectRailMode(COLLAPSED_PROJECT_RAIL_MODE_DEFAULT);
  }, [
    preferences.chatWidth,
    preferences.wordWrap,
    onPreferences,
    chatBackgroundPath,
    onBlur,
    onBodyGlass,
    onWindowGlass,
    onChatBackgroundEmptyOpacity,
    onChatBackgroundSessionOpacity,
    onChatBackgroundScope,
    onDiffPalette,
    onChatBackgroundBlur,
    onNewThreadBackgroundEffect,
    onClearChatBackground,
    onAccentColor,
    onThemePreference,
    onOpacity,
    onMainOpacity,
    onTint,
    onDarkLightness,
    onUiScale,
    onCollapsedProjectRailMode,
  ]);

  return {
    preferencesUnavailable,
    preferencesDirty,
    retryPreferenceRead,
    preferences,
    onPreferences,
    themePreference,
    accentColor,
    opacity,
    mainOpacity,
    blur,
    themeHue,
    themeSaturation,
    themeDarkLightness,
    bodyGlass,
    windowGlass,
    showExcludedFiles,
    chatBackgroundPath,
    chatBackgroundEmptyOpacity,
    chatBackgroundSessionOpacity,
    chatBackgroundScope,
    diffPalette,
    chatBackgroundBlur,
    newThreadBackgroundEffect,
    chatBackgroundBusy,
    chatBackgroundOperation,
    chatBackgroundError,
    uiScale,
    collapsedProjectRailMode,
    onThemePreference,
    onAccentColor,
    onOpacity,
    onMainOpacity,
    onBlur,
    onTint,
    onDarkLightness,
    onBodyGlass,
    onWindowGlass,
    onShowExcludedFiles,
    onChooseChatBackground,
    onClearChatBackground,
    onChatBackgroundEmptyOpacity,
    onChatBackgroundSessionOpacity,
    onChatBackgroundScope,
    onDiffPalette,
    onChatBackgroundBlur,
    onNewThreadBackgroundEffect,
    onUiScale,
    onCollapsedProjectRailMode,
    restoreDefaults,
  };
}

/** Feedback stays in the owning Appearance topic; each retry targets only failed writes there. */
export function AppearanceSaveFeedback({ settingIds }: { settingIds: readonly string[] }) {
  useLocale();
  const all = useSyncExternalStore(
    subscribeAppearanceSaveIssues,
    readAppearanceSaveIssues,
    readAppearanceSaveIssues,
  );
  const issues = all.filter((issue) => settingIds.includes(issue.settingId));
  if (!issues.length) return null;
  return (
    <SettingsFeedback
      state="error"
      action={{
        label: t("Retry save"),
        onClick: () => issues.forEach((issue) => retryAppearanceSave(issue.key)),
      }}
    >
      {issues.some((issue) => issue.applied)
        ? t("Applied in this window, but could not save. Retry before closing the app.")
        : t("Could not save changes. Your previous appearance remains active.")}
    </SettingsFeedback>
  );
}
