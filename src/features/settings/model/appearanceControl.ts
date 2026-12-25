import * as appearance from "./appearance";
import {
  captureAppearanceSnapshot,
  normalizeAppearanceSnapshot,
  type AppearanceSnapshot,
} from "./appearanceSnapshot";
import { saveAppearancePreferences } from "./appearancePreferences";
import { saveGlassBlur } from "./glassBlur";
import { saveGlassOpacity } from "./glassOpacity";
import { saveInteractionTint } from "./interactionTint";
import {
  saveLiveBackground,
  saveLiveBackgroundColor,
  saveLiveBackgroundIntensity,
} from "./liveBackground";
import { saveScrollbarStyle } from "./scrollbarStyle";
import { saveWorkingIndicator } from "./workingIndicator";
import { saveWorkspaceBackground } from "./workspaceBackground";
import { applyUiScale, normalizeUiScale, saveUiScale } from "./uiScale";
import { APPEARANCE_CHOICES } from "./themeRanges";
import {
  GROUP_DELAY_MAX_MS,
  GROUP_DELAY_MIN_MS,
  loadSessionListDisplay,
  updateSessionListDisplay,
} from "../../sessions/public/sessionListDisplay";
import {
  loadMotionChoice,
  saveDecorativeMotionEnabled,
  saveFollowSystemMotionEnabled,
  savePauseBackgroundsUnfocused,
} from "./decorativeMotion";
import {
  loadCollapsedProjectRailMode,
  loadStreamingTextMode,
  saveCollapsedProjectRailMode,
  saveCrewGrowthEnabled,
  saveCrewSceneEnabled,
  saveCrewTheme,
  saveTabAnimationsEnabled,
  saveWorkingMascot,
} from "./settings";

/** Only local visual values. Never include media paths, uploads or library actions. */
export function readAppearanceControl() {
  const snapshot = captureAppearanceSnapshot();
  return {
    ...snapshot,
    motion: { ...snapshot.motion, motionChoice: loadMotionChoice() },
    transcriptLayout: appearance.loadTranscriptLayout(),
    streaming: loadStreamingTextMode(),
    collapsedProjectRail: loadCollapsedProjectRailMode(),
    groupDelayMs: loadSessionListDisplay().groupDelayMs,
  };
}

type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Match only explicitly reviewed leaves. Gradient colors are a single ordered tuple. */
export function matchesAppearancePatch(current: unknown, patch: unknown): boolean {
  if (Array.isArray(patch))
    return (
      Array.isArray(current) &&
      patch.length === current.length &&
      patch.every((v, i) => v === current[i])
    );
  if (!record(patch)) return current === patch;
  return (
    record(current) &&
    Object.keys(patch).length > 0 &&
    Object.entries(patch).every(
      ([key, item]) =>
        Object.prototype.hasOwnProperty.call(current, key) &&
        matchesAppearancePatch(current[key], item),
    )
  );
}

function validatedAppearance(value: Fields, before: ReturnType<typeof readAppearanceControl>) {
  const merged: Fields = { ...before };
  for (const [key, part] of Object.entries(value)) {
    if (!Object.prototype.hasOwnProperty.call(before, key))
      throw new Error("Unknown appearance setting.");
    const previous = merged[key];
    if (record(previous) && !record(part)) throw new Error("Expected an appearance group.");
    merged[key] = record(previous) && record(part) ? { ...previous, ...part } : part;
  }
  const next = normalizeAppearanceSnapshot(merged);
  if (next.uiScale !== undefined) next.uiScale = normalizeUiScale(next.uiScale);
  if (next.accent) next.accent = next.accent.toLowerCase();
  if (next.glass) next.glass.sidebarBlur = Math.round(next.glass.sidebarBlur);
  if (next.image) next.image.blur = Math.round(next.image.blur);
  const delay = merged.groupDelayMs;
  const candidate = {
    ...next,
    transcriptLayout: APPEARANCE_CHOICES.transcriptLayout.find(
      (v) => v === merged.transcriptLayout,
    ),
    streaming: APPEARANCE_CHOICES.streamingTextMode.find((v) => v === merged.streaming),
    collapsedProjectRail: (["compact", "hidden"] as const).find(
      (v) => v === merged.collapsedProjectRail,
    ),
    groupDelayMs:
      typeof delay === "number" &&
      Number.isInteger(delay) &&
      delay >= GROUP_DELAY_MIN_MS &&
      delay <= GROUP_DELAY_MAX_MS
        ? delay
        : undefined,
  };
  if (!matchesAppearancePatch(candidate, value))
    throw new Error("Invalid appearance setting or value.");
  for (const key of ["hue", "saturation", "darkLightness"]) {
    if (key in value && !Number.isInteger(value[key])) throw new Error("Expected a whole number.");
  }
  return candidate;
}

function applyGlass(glass: NonNullable<AppearanceSnapshot["glass"]>, fields: Fields) {
  if ("sidebarOpacity" in fields)
    appearance.saveSidebarOpacity(appearance.applySidebarOpacity(glass.sidebarOpacity));
  if ("mainOpacity" in fields)
    appearance.saveMainOpacity(appearance.applyMainOpacity(glass.mainOpacity));
  if ("sidebarBlur" in fields)
    appearance.saveSidebarBlur(appearance.applySidebarBlur(glass.sidebarBlur));
  if ("bodyGlass" in fields) {
    appearance.saveBodyGlass(glass.bodyGlass);
    appearance.applyBodyGlass(glass.bodyGlass);
  }
  if ("windowGlass" in fields) appearance.saveWindowGlass(glass.windowGlass);
  if ("bodyGlass" in fields || "windowGlass" in fields)
    appearance.syncNativeGlass(appearance.isLightScheme() ? "light" : "dark");
}

function applyImage(image: NonNullable<AppearanceSnapshot["image"]>, fields: Fields) {
  if ("scope" in fields) {
    appearance.saveChatBackgroundScope(image.scope);
    appearance.applyChatBackgroundScope(image.scope);
  }
  if ("emptyOpacity" in fields)
    appearance.saveChatBackgroundEmptyOpacity(
      appearance.applyChatBackgroundEmptyOpacity(image.emptyOpacity),
    );
  if ("sessionOpacity" in fields)
    appearance.saveChatBackgroundSessionOpacity(
      appearance.applyChatBackgroundSessionOpacity(image.sessionOpacity),
    );
  if ("blur" in fields)
    appearance.saveChatBackgroundBlur(appearance.applyChatBackgroundBlur(image.blur));
  if ("effect" in fields) appearance.setNewThreadBackgroundEffect(image.effect);
}

/** The desktop owner has approved this revision. Validate the entire patch before the first write. */
export async function applyAppearanceControl(value: unknown, valid: () => boolean) {
  if (!record(value)) throw new Error("Expected appearance settings.");
  const before = readAppearanceControl();
  const next = validatedAppearance(value, before);
  if (next.streaming && next.streaming !== before.streaming) {
    const { saveAgentDefaultConfirmed } = await import("./agentDefaults");
    if (
      !valid() ||
      !(await saveAgentDefaultConfirmed("streamingTextMode", next.streaming, { silent: true }))
    )
      throw new Error("Host did not confirm the streaming preference.");
    if (
      !valid() ||
      JSON.stringify(readAppearanceControl()) !==
        JSON.stringify({ ...before, streaming: next.streaming })
    )
      throw new Error("Appearance changed during Host confirmation.");
  }
  if (value.scheme && next.scheme) {
    appearance.saveThemePreference(next.scheme);
    appearance.applyThemePreference(next.scheme);
  }
  if (
    ("hue" in value || "saturation" in value) &&
    next.hue !== undefined &&
    next.saturation !== undefined
  ) {
    appearance.applyThemeTint(next.hue, next.saturation);
    if ("hue" in value) appearance.saveThemeHue(next.hue);
    if ("saturation" in value) appearance.saveThemeSaturation(next.saturation);
  }
  if ("darkLightness" in value && next.darkLightness !== undefined)
    appearance.saveThemeDarkLightness(appearance.applyThemeDarkLightness(next.darkLightness));
  if ("accent" in value && next.accent !== undefined)
    appearance.saveAccentColor(appearance.applyAccentColor(next.accent));
  if (value.preferences && next.preferences)
    saveAppearancePreferences(next.preferences, before.preferences);
  if (value.gradient && next.gradient)
    saveWorkspaceBackground(next.gradient, {
      base: before.gradient,
      fields: Object.keys(value.gradient) as (keyof typeof next.gradient)[],
    });
  if (value.diffPalette && next.diffPalette)
    appearance.saveDiffPalette(appearance.applyDiffPalette(next.diffPalette));
  if (value.sessionList || value.groupDelayMs)
    updateSessionListDisplay({ ...next.sessionList, groupDelayMs: next.groupDelayMs });
  if (value.scrollbar && next.scrollbar) saveScrollbarStyle(next.scrollbar);
  if (value.tint && next.tint) saveInteractionTint(next.tint);
  if (value.working && next.working) saveWorkingIndicator(next.working);
  if (record(value.glass) && next.glass) applyGlass(next.glass, value.glass);
  if ("panelBlur" in value && next.panelBlur !== undefined) saveGlassBlur(next.panelBlur);
  if ("panelOpacity" in value && next.panelOpacity !== undefined)
    saveGlassOpacity(next.panelOpacity);
  if (record(value.live) && next.live) {
    if ("scene" in value.live) saveLiveBackground(next.live.scene);
    if ("intensity" in value.live) saveLiveBackgroundIntensity(next.live.intensity);
    if ("color" in value.live) saveLiveBackgroundColor(next.live.color);
  }
  if (record(value.image) && next.image) applyImage(next.image, value.image);
  if (record(value.motion) && next.motion) {
    const motion = next.motion;
    if ("followSystemMotion" in value.motion && motion.followSystemMotion !== undefined)
      saveFollowSystemMotionEnabled(motion.followSystemMotion);
    if (
      "pauseBackgroundsUnfocused" in value.motion &&
      motion.pauseBackgroundsUnfocused !== undefined
    )
      savePauseBackgroundsUnfocused(motion.pauseBackgroundsUnfocused);
    if ("showCrew" in value.motion && motion.showCrew !== undefined)
      saveCrewSceneEnabled(motion.showCrew);
    if ("crewGrowth" in value.motion && motion.crewGrowth !== undefined)
      saveCrewGrowthEnabled(motion.crewGrowth);
    if ("crewTheme" in value.motion && motion.crewTheme) saveCrewTheme(motion.crewTheme);
    if ("workingMascot" in value.motion && motion.workingMascot)
      saveWorkingMascot(motion.workingMascot);
    if ("motionChoice" in value.motion && motion.motionChoice !== undefined)
      saveDecorativeMotionEnabled(motion.motionChoice);
    if ("tabAnimations" in value.motion && motion.tabAnimations !== undefined)
      saveTabAnimationsEnabled(motion.tabAnimations);
  }
  if (value.transcriptLayout && next.transcriptLayout)
    appearance.saveTranscriptLayout(next.transcriptLayout);
  if (value.collapsedProjectRail && next.collapsedProjectRail)
    saveCollapsedProjectRailMode(next.collapsedProjectRail);
  if (value.uiScale && next.uiScale) await applyUiScale(saveUiScale(next.uiScale));
}
