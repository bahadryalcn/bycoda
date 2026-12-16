// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSessionListDisplay } from "../../../../sessions/model/sessionListDisplay";
import { APPEARANCE_DEFAULTS } from "../../../model/appearancePreferences";
import { loadTranscriptLayout } from "../../../model/appearance";
import {
  loadDecorativeMotionEnabled,
  saveDecorativeMotionEnabled,
  saveFollowSystemMotionEnabled,
  savePauseBackgroundsUnfocused,
  loadFollowSystemMotionEnabled,
  loadPauseBackgroundsUnfocused,
} from "../../../model/decorativeMotion";
import { loadGlassBlur } from "../../../model/glassBlur";
import { loadGlassOpacity } from "../../../model/glassOpacity";
import { loadInteractionTint } from "../../../model/interactionTint";
import {
  loadLiveBackground,
  loadLiveBackgroundIntensity,
  saveLiveBackground,
} from "../../../model/liveBackground";
import { loadScrollbarStyle } from "../../../model/scrollbarStyle";
import {
  loadCrewTheme,
  loadCrewSceneEnabled,
  loadTabAnimationsEnabled,
  saveTabAnimationsEnabled,
  loadWorkingMascot,
} from "../../../model/settings";
import { THEME_FIELD_GROUPS, THEME_FIELD_SPECS } from "../../../model/themeSuggestionFields";
import { normalizeThemeSuggestion } from "../../../model/themeSuggestions";
import { loadWorkingIndicator } from "../../../model/workingIndicator";
import { loadWorkspaceBackground } from "../../../model/workspaceBackground";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { applyDrawnImageTuning, applyThemeSuggestion } from "./applyThemeSuggestion";

// Streaming mode is a Host-acknowledged agent default; the test checks the request only.
const streaming = vi.hoisted(() => vi.fn());
vi.mock("../../../model/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../model/settings")>()),
  saveStreamingTextMode: streaming,
}));

function mockAppearance(chatBackgroundPath: string | null = null) {
  const fns = {
    onCollapsedProjectRailMode: vi.fn(),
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
    onClearChatBackground: vi.fn(async () => {}),
  };
  const appearance = {
    ...fns,
    chatBackgroundPath,
    preferences: { ...APPEARANCE_DEFAULTS },
  } as unknown as AppearanceSettings;
  return { appearance, fns };
}

const base = { name: "Kiln", hue: 20, saturation: 30, accent: "#c2410c" };
const suggest = (extra: Record<string, unknown>) =>
  normalizeThemeSuggestion({ ...base, ...extra })!;

beforeEach(() => localStorage.clear());

describe("applyThemeSuggestion", () => {
  it("consumes every grouped field offered to the theme model", () => {
    const { appearance } = mockAppearance();
    const missing = new Set<string>();
    for (const group of THEME_FIELD_GROUPS) {
      const fields = Object.fromEntries(
        Object.entries(THEME_FIELD_SPECS[group]).map(([key, spec]) => {
          missing.add(group + "." + key);
          const value =
            spec.kind === "flag"
              ? false
              : spec.kind === "choice"
                ? spec.values[0]
                : spec.kind === "color"
                  ? "#123456"
                  : spec.kind === "font"
                    ? "Consolas"
                    : spec.min;
          return [key, value];
        }),
      );
      const suggestion = suggest({ [group]: fields });
      const kept = suggestion[group]!;
      expect(Object.keys(kept).sort()).toEqual(Object.keys(fields).sort());
      applyThemeSuggestion(appearance, {
        ...suggestion,
        [group]: new Proxy(kept, {
          get(target, key) {
            missing.delete(group + "." + String(key));
            return Reflect.get(target, key);
          },
        }),
      });
    }
    expect([...missing]).toEqual([]);
  });
  it("applies the remaining layout controls without losing false values", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(
      appearance,
      suggest({
        interface: { wheelZoom: false, collapsedProjectRail: "hidden", groupDelayMs: 950 },
      }),
    );
    expect(fns.onPreferences).toHaveBeenCalledWith(expect.objectContaining({ wheelZoom: false }));
    expect(fns.onCollapsedProjectRailMode).toHaveBeenCalledWith("hidden");
    expect(loadSessionListDisplay().groupDelayMs).toBe(950);
  });

  it("keeps the top-level design fields together with the same preferences update", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(
      appearance,
      suggest({
        scheme: "light",
        canvas: "pure",
        darkLightness: 9,
        interfaceFont: "Segoe UI",
        codeFont: "Consolas",
        codeTheme: "dracula",
        density: "touch",
        gradient: {
          name: "Fog",
          type: "linear",
          angle: 80,
          stops: ["#112233", "#334455", "#667788"],
        },
      }),
    );
    expect(fns.onThemePreference).toHaveBeenCalledWith("light");
    expect(fns.onTint).toHaveBeenCalledWith(base.hue, base.saturation);
    expect(fns.onDarkLightness).toHaveBeenCalledWith(9);
    expect(fns.onAccentColor).toHaveBeenCalledOnce();
    expect(fns.onPreferences).toHaveBeenCalledWith(
      expect.objectContaining({
        canvasBackground: "pure",
        interfaceFont: "Segoe UI",
        codeFont: "Consolas",
        codeTheme: "dracula",
        controlDensity: "touch",
      }),
    );
    expect(loadWorkspaceBackground()).toMatchObject({
      enabled: true,
      style: "linear",
      angle: 80,
      colors: ["#112233", "#334455", "#667788"],
    });
  });
  it("merges image readability with the other requested preferences exactly once", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(
      appearance,
      suggest({
        image: { layer: false },
        interface: { passiveText: 80 },
        chat: { lineSpacing: 2 },
      }),
    );
    expect(fns.onPreferences).toHaveBeenCalledOnce();
    expect(fns.onPreferences).toHaveBeenCalledWith(
      expect.objectContaining({
        chatBackgroundLayer: false,
        passiveText: 80,
        transcriptLineSpacing: 2,
      }),
    );
  });
  it("switches the previous gradient off when the new look has none, and replaces it otherwise", () => {
    const { appearance } = mockAppearance();
    applyThemeSuggestion(
      appearance,
      suggest({
        gradient: { name: "Glow", type: "linear", angle: 90, stops: ["#101820", "#203040"] },
      }),
    );
    expect(loadWorkspaceBackground()).toMatchObject({ enabled: true, style: "linear" });
    applyThemeSuggestion(appearance, suggest({}));
    expect(loadWorkspaceBackground().enabled).toBe(false);
  });

  it("keeps generated terminal text close to the effective code size", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(appearance, suggest({ typography: { terminalSize: 40 } }));
    expect(fns.onPreferences.mock.calls[0]![0].terminalSize).toBe(15);
  });

  it("applies only tint and accent when nothing else is set", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(appearance, suggest({}));
    expect(fns.onTint).toHaveBeenCalledWith(20, 30);
    expect(fns.onAccentColor).toHaveBeenCalledOnce();
    expect(fns.onPreferences).not.toHaveBeenCalled();
    expect(fns.onUiScale).not.toHaveBeenCalled();
    expect(fns.onOpacity).not.toHaveBeenCalled();
  });

  it("merges typography, contrast and accent readability into one preferences write", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(
      appearance,
      suggest({
        codeFont: "JetBrains Mono",
        typography: {
          interfaceTextSize: 15,
          textColor: "custom",
          textColorCustom: "#22c55e",
          codeSize: 15,
          ligatures: false,
          terminalFont: "JetBrains Mono",
          terminalSize: 14,
          terminalWeight: 500,
          terminalLineHeight: 1.15,
        },
        interface: {
          contrast: 120,
          passiveText: 78,
          surfaceContrast: 130,
          accentReadability: "strong",
        },
      }),
    );
    expect(fns.onPreferences).toHaveBeenCalledOnce();
    expect(fns.onPreferences.mock.calls[0]![0]).toMatchObject({
      interfaceTextSize: 15,
      textColor: "custom",
      textColorCustom: "#22c55e",
      codeFont: "JetBrains Mono",
      codeSize: 15,
      codeLigatures: false,
      terminalFont: "JetBrains Mono",
      terminalFontSource: "custom",
      terminalSize: 14,
      terminalWeight: 500,
      terminalLineHeight: 1.15,
      contrast: 120,
      passiveText: 78,
      surfaceContrast: 130,
      accentReadability: "strong",
    });
  });

  it("switches textColor to custom when a suggestion sets only textColorCustom", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(
      appearance,
      suggest({
        typography: { textColorCustom: "#38bdf8" },
      }),
    );
    expect(fns.onPreferences).toHaveBeenCalledOnce();
    expect(fns.onPreferences.mock.calls[0]![0]).toMatchObject({
      textColor: "custom",
      textColorCustom: "#38bdf8",
    });
  });

  it("applies the interface group through setters and stores", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(
      appearance,
      suggest({
        interface: {
          uiScale: 110,
          diffPalette: "colorblind",
          rowDensity: "detailed",
          showModel: false,
          scrollbarSize: "large",
          scrollbarVisibility: "always",
          tintSource: "accent",
          interactionStrength: 150,
          scrollbarStrength: 140,
          workingColor: "theme",
          workingStyle: "steady",
          workingStrength: 200,
        },
      }),
    );
    expect(fns.onUiScale).toHaveBeenCalledWith(110);
    expect(fns.onDiffPalette).toHaveBeenCalledWith("colorblind");
    expect(loadSessionListDisplay()).toMatchObject({
      density: "detailed",
      showModel: false,
    });
    expect(loadScrollbarStyle()).toMatchObject({
      size: "large",
      visibility: "always",
      strength: 140,
    });
    expect(loadInteractionTint()).toMatchObject({ source: "accent", strength: 150 });
    expect(loadWorkingIndicator()).toMatchObject({
      color: "theme",
      style: "steady",
      strength: 200,
    });
  });

  it("applies the chat group to the transcript preferences, layout and streaming", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(
      appearance,
      suggest({
        chat: {
          layout: "full",
          width: "wide",
          streaming: "paced",
          surface: "column",
          surfaceOpacity: 60,
          surfaceBlur: 12,
          messageColor: "neutral",
          userMessageOpacity: 30,
          bodyInk: 96,
          chromeInk: 70,
          cards: "outline",
          actions: "hover",
          fileRefs: "plain",
        },
      }),
    );
    expect(fns.onPreferences).toHaveBeenCalledOnce();
    expect(fns.onPreferences.mock.calls[0]![0]).toMatchObject({
      chatWidth: "wide",
      transcriptSurface: "column",
      transcriptSurfaceOpacity: 60,
      transcriptSurfaceBlur: 12,
      messageColor: "neutral",
      userMessageOpacity: 30,
      transcriptBodyInk: 96,
      transcriptChromeInk: 70,
      transcriptCards: "outline",
      transcriptActions: "hover",
      transcriptFileRefs: "plain",
    });
    expect(loadTranscriptLayout()).toBe("full");
    expect(streaming).toHaveBeenCalledWith("paced");
  });

  it.each([true, false])(
    "keeps the owner's motion switches (%s) even for cached AI results",
    (enabled) => {
      const { appearance } = mockAppearance();
      saveDecorativeMotionEnabled(enabled);
      saveFollowSystemMotionEnabled(enabled);
      savePauseBackgroundsUnfocused(enabled);
      saveTabAnimationsEnabled(enabled);
      const oldResult = {
        ...base,
        motion: {
          decorative: !enabled,
          tabAnimations: !enabled,
          followSystemMotion: !enabled,
          pauseBackgroundsUnfocused: !enabled,
          showCrew: true,
        },
      };
      applyThemeSuggestion(appearance, oldResult);
      expect(loadDecorativeMotionEnabled()).toBe(enabled);
      expect(loadTabAnimationsEnabled()).toBe(enabled);
      expect(loadFollowSystemMotionEnabled()).toBe(enabled);
      expect(loadPauseBackgroundsUnfocused()).toBe(enabled);
      expect(loadCrewSceneEnabled()).toBe(true);
    },
  );

  it("applies the background group, with intensity as a fraction", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(
      appearance,
      suggest({
        background: {
          sidebarOpacity: 85,
          mainOpacity: 90,
          sidebarBlur: 30,
          bodyGlass: true,
          windowGlass: false,
          liveScene: "silk",
          liveIntensity: 50,
          newThreadEffect: "halftone",
        },
      }),
    );
    expect(fns.onOpacity).toHaveBeenCalledWith(85);
    expect(fns.onMainOpacity).toHaveBeenCalledWith(90);
    expect(fns.onBlur).toHaveBeenCalledWith(30);
    expect(fns.onBodyGlass).toHaveBeenCalledWith(true);
    expect(fns.onWindowGlass).toHaveBeenCalledWith(false);
    expect(fns.onNewThreadBackgroundEffect).toHaveBeenCalledWith("halftone");
    expect(loadLiveBackground()).toBe("silk");
    expect(loadLiveBackgroundIntensity()).toBeCloseTo(0.5);
  });

  it("applies image tuning only when the model gave it, and the motion group", () => {
    const { appearance, fns } = mockAppearance();
    applyThemeSuggestion(appearance, suggest({}));
    expect(fns.onChatBackgroundScope).not.toHaveBeenCalled();
    applyThemeSuggestion(
      appearance,
      suggest({
        image: {
          scope: "empty",
          emptyOpacity: 50,
          sessionOpacity: 10,
          blur: 8,
        },
        motion: { crewTheme: "lotr", showCrew: false },
      }),
    );
    expect(fns.onChatBackgroundScope).toHaveBeenCalledWith("empty");
    expect(fns.onChatBackgroundEmptyOpacity).toHaveBeenCalledWith(50);
    expect(fns.onChatBackgroundSessionOpacity).toHaveBeenCalledWith(10);
    expect(fns.onChatBackgroundBlur).toHaveBeenCalledWith(8);
    expect(loadCrewTheme()).toBe("lotr");
    expect(loadCrewSceneEnabled()).toBe(false);
  });

  it("applies custom scrollbar color, theme glass blur, working mascot and preserves stronger accent readability", () => {
    const { appearance, fns } = mockAppearance();
    appearance.preferences = { ...APPEARANCE_DEFAULTS, accentReadability: "strong" };
    applyThemeSuggestion(
      appearance,
      suggest({
        interface: {
          accentReadability: "auto",
          glassBlur: "theme",
          glassOpacity: 100,
          scrollbarColor: "custom",
          scrollbarCustomColor: "#38bdf8",
        },
        motion: { workingMascot: "star-wars" },
      }),
    );
    expect(fns.onPreferences).not.toHaveBeenCalled();
    expect(loadGlassBlur()).toBeNull();
    expect(loadGlassOpacity()).toBe(100);
    expect(loadScrollbarStyle()).toMatchObject({ color: "custom", customColor: "#38bdf8" });
    expect(loadWorkingMascot()).toBe("star-wars");
  });
});

describe("applyDrawnImageTuning", () => {
  it("clamps extreme image tuning values to slider bounds", () => {
    const { appearance, fns } = mockAppearance();
    applyDrawnImageTuning(
      appearance,
      suggest({ image: { emptyOpacity: 0, sessionOpacity: 0, blur: 99, layer: false } }),
    );
    expect(fns.onChatBackgroundEmptyOpacity).toHaveBeenCalledWith(5);
    expect(fns.onChatBackgroundSessionOpacity).toHaveBeenCalledWith(5);
    expect(fns.onChatBackgroundBlur).toHaveBeenCalledWith(40);
    expect(fns.onPreferences).toHaveBeenCalledWith(
      expect.objectContaining({ chatBackgroundLayer: false }),
    );
  });

  it("shows a drawn image in every thread with readable defaults", () => {
    const { appearance, fns } = mockAppearance();
    applyDrawnImageTuning(appearance, suggest({}));
    expect(fns.onChatBackgroundScope).toHaveBeenCalledWith("all");
    expect(fns.onChatBackgroundEmptyOpacity).toHaveBeenCalledWith(40);
    expect(fns.onChatBackgroundSessionOpacity).toHaveBeenCalledWith(18);
    expect(fns.onChatBackgroundBlur).toHaveBeenCalledWith(6);
  });

  it("prefers the model's values and switches off any live background", () => {
    const { appearance, fns } = mockAppearance();
    saveLiveBackground("silk");
    applyDrawnImageTuning(appearance, suggest({ image: { scope: "empty", blur: 0 } }));
    expect(fns.onChatBackgroundScope).toHaveBeenCalledWith("empty");
    expect(fns.onChatBackgroundBlur).toHaveBeenCalledWith(0);
    expect(loadLiveBackground()).toBe("none");
  });

  it("keeps live background and chat background image mutually exclusive on apply", () => {
    const { appearance, fns } = mockAppearance("/existing.png");
    saveLiveBackground("silk");
    applyThemeSuggestion(appearance, suggest({ imagePrompt: "Mist over mountains" }));
    expect(loadLiveBackground()).toBe("none");
    expect(fns.onClearChatBackground).not.toHaveBeenCalled();

    applyThemeSuggestion(appearance, suggest({ background: { liveScene: "threads" } }));
    expect(loadLiveBackground()).toBe("threads");
    expect(fns.onClearChatBackground).toHaveBeenCalledOnce();
  });
});
