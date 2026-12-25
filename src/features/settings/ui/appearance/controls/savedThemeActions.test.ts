// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSessionListDisplay } from "../../../../sessions/model/sessionListDisplay";
import { APPEARANCE_DEFAULTS } from "../../../model/appearancePreferences";
import {
  captureAppearanceSnapshot,
  normalizeAppearanceSnapshot,
  type AppearanceSnapshot,
} from "../../../model/appearanceSnapshot";
import {
  backgroundPlaybackEnabled,
  decorativeMotionEnabled,
  noteDisplayRefreshRate,
  saveDecorativeMotionEnabled,
  savedMotionChoice,
} from "../../../model/decorativeMotion";
import { loadGlassBlur, saveGlassBlur } from "../../../model/glassBlur";
import { loadInteractionTint, saveInteractionTint } from "../../../model/interactionTint";
import {
  loadLiveBackground,
  loadLiveBackgroundIntensity,
  saveLiveBackground,
  saveLiveBackgroundIntensity,
} from "../../../model/liveBackground";
import { loadScrollbarStyle } from "../../../model/scrollbarStyle";
import { loadCrewTheme, saveCrewTheme } from "../../../model/settings";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { applyAppearanceSnapshot, applySavedTheme } from "./savedThemeActions";
import { loadWorkingIndicator, saveWorkingIndicator } from "../../../model/workingIndicator";
import { generatorSession } from "./themeGeneratorSession";

function mockAppearance() {
  const fns = {
    onThemePreference: vi.fn(),
    onTint: vi.fn(),
    onAccentColor: vi.fn(),
    onDarkLightness: vi.fn(),
    onPreferences: vi.fn(),
    onUiScale: vi.fn(),
    onDiffPalette: vi.fn(),
    onOpacity: vi.fn(),
    onMainOpacity: vi.fn(),
    onBlur: vi.fn(),
    onBodyGlass: vi.fn(),
    onWindowGlass: vi.fn(),
    onNewThreadBackgroundEffect: vi.fn(),
    onChatBackgroundScope: vi.fn(),
    onChatBackgroundEmptyOpacity: vi.fn(),
    onChatBackgroundSessionOpacity: vi.fn(),
    onChatBackgroundBlur: vi.fn(),
  };
  const appearance = {
    ...fns,
    preferences: { ...APPEARANCE_DEFAULTS, wordWrap: true },
  } as unknown as AppearanceSettings;
  return { appearance, fns };
}

beforeEach(() => localStorage.clear());

describe("motion on a 240 Hz display", () => {
  beforeEach(() => noteDisplayRefreshRate(240));
  afterEach(() => noteDisplayRefreshRate(null));
  /** Saves and loads the look as storage does, then applies it as a preset or a whole look. */
  const apply = async (look: AppearanceSnapshot, preset = true) =>
    applySavedTheme(mockAppearance().appearance, {
      id: "calm",
      name: "Calm",
      look: normalizeAppearanceSnapshot(JSON.parse(JSON.stringify(look))),
      createdAt: 1,
      updatedAt: 1,
      ...(preset ? { creation: { kind: "motion" as const, prompt: "" } } : {}),
    });
  const captured = () => {
    const { motion, live } = captureAppearanceSnapshot();
    return { motion, live };
  };

  it.each([true, false])("keeps the automatic value automatic (preset: %s)", async (preset) => {
    await apply(captured(), preset);
    expect(savedMotionChoice()).toBeUndefined();
    // Neither frozen backgrounds nor uncapped CSS animations.
    expect(backgroundPlaybackEnabled()).toBe(true);
    expect(decorativeMotionEnabled()).toBe(false);
    expect(document.documentElement.dataset.workingRowMotion).toBe("on");
  });

  it.each([true, false])("restores an explicit choice (%s)", async (choice) => {
    saveDecorativeMotionEnabled(choice);
    const look = captured();
    for (const preset of [true, false]) {
      saveDecorativeMotionEnabled(!choice);
      await apply(look, preset);
      expect(savedMotionChoice()).toBe(choice);
      expect(document.documentElement.dataset.workingRowMotion).toBe(choice ? "on" : "off");
    }
  });

  it("ignores the old field, which mixed automatic and chosen values", async () => {
    const { motion } = captured();
    await apply({ motion: { ...motion!, decorative: false } } as AppearanceSnapshot);
    expect(savedMotionChoice()).toBeUndefined();
  });
});

describe("applyAppearanceSnapshot", () => {
  it("combines a saved theme-only entry with active media and a separately saved motion preset", async () => {
    const { appearance, fns } = mockAppearance();
    const onClearChatBackground = vi.fn();
    const activeAppearance = {
      ...appearance,
      chatBackgroundPath: "/asset/lantern-relay.html",
      onClearChatBackground,
    };
    const entry = { id: "one", name: "One", createdAt: 1, updatedAt: 1 };
    const working = { ...loadWorkingIndicator(), style: "sweep" as const };
    await applySavedTheme(activeAppearance, {
      ...entry,
      creation: { kind: "motion", prompt: "Sweep" },
      look: normalizeAppearanceSnapshot({
        working,
        live: { scene: "silk", intensity: 0.45, color: "theme" },
        motion: { tabAnimations: true },
      }),
    });
    await applySavedTheme(activeAppearance, {
      ...entry,
      look: normalizeAppearanceSnapshot({ themeOnly: true, hue: 120, saturation: 10 }),
    });
    expect(fns.onTint).toHaveBeenCalledWith(120, 10);
    expect(onClearChatBackground).not.toHaveBeenCalled();
    expect(loadWorkingIndicator()).toEqual(working);
    expect(loadLiveBackground()).toBe("silk");
    expect(loadCrewTheme()).toBe("classic");
    saveWorkingIndicator({ ...working, style: "pulse" });
  });
  it("revokes pending generated image intent before applying a saved look", async () => {
    const { appearance } = mockAppearance();
    generatorSession.select(2);
    await applySavedTheme(appearance, {
      id: "night",
      name: "Night",
      look: {},
      createdAt: 1,
      updatedAt: 1,
    });
    expect(generatorSession.selected()).toBeNull();
  });
  it("restores every captured setting exactly, without contrast guards", () => {
    saveLiveBackground("silk");
    saveLiveBackgroundIntensity(0.5);
    saveCrewTheme("matrix");
    saveInteractionTint({ ...loadInteractionTint(), source: "accent" });
    const saved = captureAppearanceSnapshot();
    const look = {
      ...saved,
      hue: 77,
      saturation: 12,
      accent: "#101010",
      glass: {
        sidebarOpacity: 0.3,
        mainOpacity: 0.4,
        sidebarBlur: 20,
        bodyGlass: true,
        windowGlass: false,
      },
      uiScale: 1.25,
      scrollbar: { ...loadScrollbarStyle(), size: "large" as const },
      sessionList: { density: "compact" as const, showModel: false, showBranch: false },
    };
    // Change the live state, then restore it from the snapshot.
    saveLiveBackground("none");
    saveCrewTheme("classic");
    saveInteractionTint({ ...loadInteractionTint(), source: "neutral" });
    const { appearance, fns } = mockAppearance();
    applyAppearanceSnapshot(appearance, look);

    expect(fns.onTint).toHaveBeenCalledWith(77, 12);
    expect(fns.onAccentColor).toHaveBeenCalledWith("#101010");
    expect(fns.onOpacity).toHaveBeenCalledWith(30);
    expect(fns.onMainOpacity).toHaveBeenCalledWith(40);
    expect(fns.onBlur).toHaveBeenCalledWith(20);
    expect(fns.onBodyGlass).toHaveBeenCalledWith(true);
    expect(fns.onWindowGlass).toHaveBeenCalledWith(false);
    expect(fns.onUiScale).toHaveBeenCalledWith(125);
    expect(fns.onChatBackgroundBlur).toHaveBeenCalledWith(look.image!.blur);
    expect(loadLiveBackground()).toBe("silk");
    expect(loadLiveBackgroundIntensity()).toBe(0.5);
    expect(loadCrewTheme()).toBe("matrix");
    expect(loadInteractionTint().source).toBe("accent");
    expect(loadScrollbarStyle().size).toBe("large");
    expect(loadSessionListDisplay()).toMatchObject({
      density: "compact",
      showModel: false,
      showBranch: false,
    });
  });

  it("captures and restores the panel and menu blur with saved looks", () => {
    saveGlassBlur(0);
    const solid = captureAppearanceSnapshot();
    expect(solid.panelBlur).toBe(0);
    saveGlassBlur(null);
    const themed = captureAppearanceSnapshot();
    expect(themed.panelBlur).toBeNull();
    const { appearance } = mockAppearance();
    applyAppearanceSnapshot(appearance, solid);
    expect(loadGlassBlur()).toBe(0);
    applyAppearanceSnapshot(appearance, themed);
    expect(loadGlassBlur()).toBeNull();
    // A look saved before the blur was captured leaves the current blur alone.
    saveGlassBlur(20);
    applyAppearanceSnapshot(appearance, normalizeAppearanceSnapshot({ hue: 10 }));
    expect(loadGlassBlur()).toBe(20);
    expect(normalizeAppearanceSnapshot({ panelBlur: 500 }).panelBlur).toBeLessThanOrEqual(60);
  });

  it("captures and restores the chat image layer with saved looks", () => {
    const { appearance, fns } = mockAppearance();
    applyAppearanceSnapshot(appearance, {
      preferences: { ...APPEARANCE_DEFAULTS, chatBackgroundLayer: false },
    });
    expect(fns.onPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ chatBackgroundLayer: false }),
    );
    expect(captureAppearanceSnapshot().preferences?.chatBackgroundLayer).toBe(true);
  });

  it("captures and restores surface contrast with the preferences record", () => {
    const { appearance, fns } = mockAppearance();
    applyAppearanceSnapshot(appearance, {
      preferences: { ...APPEARANCE_DEFAULTS, surfaceContrast: 135 },
    });
    expect(fns.onPreferences.mock.calls[0]![0]).toMatchObject({ surfaceContrast: 135 });
    expect(captureAppearanceSnapshot().preferences?.surfaceContrast).toBe(100);
  });

  it("captures and restores sent and AI message appearance with saved looks", () => {
    const { appearance, fns } = mockAppearance();
    const captured = captureAppearanceSnapshot();
    expect(captured.preferences).toMatchObject({
      userMessageOpacity: 0,
      transcriptSurface: "off",
      transcriptSurfaceOpacity: 90,
      messageColor: "theme",
    });
    applyAppearanceSnapshot(appearance, {
      preferences: {
        ...APPEARANCE_DEFAULTS,
        userMessageOpacity: 80,
        transcriptSurface: "column",
        transcriptSurfaceOpacity: 0,
        messageColor: "neutral",
      },
    });
    expect(fns.onPreferences).toHaveBeenCalledWith(
      expect.objectContaining({
        userMessageOpacity: 80,
        transcriptSurface: "column",
        transcriptSurfaceOpacity: 0,
        messageColor: "neutral",
      }),
    );
  });

  it("keeps word wrap and chat width and skips settings the snapshot does not hold", () => {
    const { appearance, fns } = mockAppearance();
    applyAppearanceSnapshot(appearance, {
      preferences: { ...APPEARANCE_DEFAULTS, wordWrap: false, chatWidth: "full", codeSize: 16 },
    });
    expect(fns.onPreferences.mock.calls[0]![0]).toMatchObject({
      codeSize: 16,
      wordWrap: true,
      chatWidth: "comfortable",
    });
    expect(fns.onTint).not.toHaveBeenCalled();
    expect(fns.onOpacity).not.toHaveBeenCalled();
    expect(fns.onAccentColor).not.toHaveBeenCalled();
  });
});
