import { truncateGraphemes } from "../../../../../shared/lib/text/truncate";
import { isLightScheme, loadTranscriptLayout } from "../../../model/appearance";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import {
  loadFollowSystemMotionEnabled,
  loadPauseBackgroundsUnfocused,
  prefersReducedMotion,
} from "../../../model/decorativeMotion";
import { loadGlassBlur } from "../../../model/glassBlur";
import { loadGlassOpacity } from "../../../model/glassOpacity";
import { loadCollapsedProjectRailMode, loadStreamingTextMode } from "../../../model/settings";
import { loadSessionListDisplay } from "../../../../sessions/public/sessionListDisplay";
import type { ThemeBackgroundMode } from "../../../model/themeSuggestionFields";

export type BackgroundImageProvider = "codex" | "gemini";

export const THEME_SUGGESTION_FAILURE_DETAIL_MAX = 160;

/** Send only appearance values. Artwork source, conversation content and project data stay local. */
export function currentAppearanceForModel(backgroundMode?: ThemeBackgroundMode): string {
  return JSON.stringify({
    ...captureAppearanceSnapshot(),
    effectiveScheme: isLightScheme() ? "light" : "dark",
    transcriptLayout: loadTranscriptLayout(),
    streaming: loadStreamingTextMode(),
    panelBlur: loadGlassBlur(),
    panelOpacity: loadGlassOpacity(),
    collapsedProjectRail: loadCollapsedProjectRailMode(),
    groupDelayMs: loadSessionListDisplay().groupDelayMs,
    followSystemMotion: loadFollowSystemMotionEnabled(),
    reducedMotion: prefersReducedMotion(),
    pauseBackgroundsUnfocused: loadPauseBackgroundsUnfocused(),
    ...(backgroundMode ? { backgroundMode } : {}),
  });
}

/**
 * The short reason shown under a failed generation: the Host's or transport's message as one
 * trimmed line, or "" when the failure carried none. Errors are text, never rendered as markup.
 */
export function themeSuggestionFailureDetail(error: unknown): string {
  const message =
    typeof error === "string"
      ? error
      : error && typeof error === "object" && "message" in error
        ? String((error as { message?: unknown }).message ?? "")
        : "";
  const line = message.replace(/\s+/g, " ").trim();
  return line ? truncateGraphemes(line, THEME_SUGGESTION_FAILURE_DETAIL_MAX) : "";
}
