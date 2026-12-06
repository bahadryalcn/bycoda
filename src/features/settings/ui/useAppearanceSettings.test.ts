// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  initAppearance,
  saveSidebarOpacity,
  saveChatBackgroundPath,
  loadChatBackgroundPath,
  loadTranscriptLayout,
  saveTranscriptLayout,
} from "../model/appearance";
import { loadGlassBlur, saveGlassBlur } from "../model/glassBlur";
import { applyUiScale, loadUiScale, saveUiScale, zoomInUiScale } from "../model/uiScale";
import {
  CREW_GROWTH_ENABLED_DEFAULT,
  CREW_SCENE_ENABLED_DEFAULT,
  TAB_ANIMATIONS_ENABLED_DEFAULT,
  loadCrewGrowthEnabled,
  loadCrewSceneEnabled,
  loadCrewTheme,
  loadStreamingTextMode,
  loadTabAnimationsEnabled,
  saveStreamingTextMode,
  saveCrewGrowthEnabled,
  saveCrewSceneEnabled,
  saveCrewTheme,
  saveTabAnimationsEnabled,
} from "../model/settings";
import {
  DECORATIVE_MOTION_DEFAULT,
  FOLLOW_SYSTEM_MOTION_DEFAULT,
  loadDecorativeMotionEnabled,
  loadFollowSystemMotionEnabled,
  saveDecorativeMotionEnabled,
  saveFollowSystemMotionEnabled,
} from "../model/decorativeMotion";
import {
  DEFAULT_SESSION_LIST_DISPLAY,
  loadSessionListDisplay,
  saveSessionListDisplay,
} from "../../sessions/model/sessionListDisplay";
import {
  INTERACTION_TINT_DEFAULT,
  loadInteractionTint,
  saveInteractionTint,
} from "../model/interactionTint";
import {
  SCROLLBAR_STYLE_DEFAULT,
  loadScrollbarStyle,
  saveScrollbarStyle,
} from "../model/scrollbarStyle";
import {
  WORKING_INDICATOR_DEFAULT,
  loadWorkingIndicator,
  saveWorkingIndicator,
} from "../model/workingIndicator";
import { useAppearanceSettings, type AppearanceSettings } from "./useAppearanceSettings";
import { generatorSession } from "./appearance/controls/themeGeneratorSession";

const mocks = vi.hoisted(() => ({
  zoom: vi.fn().mockResolvedValue(undefined),
  invoke: vi.fn().mockResolvedValue(undefined),
  background: vi.fn().mockResolvedValue(undefined),
  clear: vi.fn(),
  copy: vi.fn(),
  validate: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ setZoom: mocks.zoom }) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  convertFileSrc: (path: string) => `asset:${path}`,
}));
// Native window blur is a macOS-only effect, so the native assertions need the macOS flag on any host OS.
vi.mock("../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/platform")>()),
  IS_MAC: true,
}));
vi.mock("../model/newThreadBackgroundEffects", () => ({
  applyPreparedNewThreadBackground: mocks.background,
  clearPreparedNewThreadBackground: mocks.clear,
}));
vi.mock("../../projects/model/chatBackground", () => ({
  pickAndSaveChatBackground: vi.fn(),
  saveChatBackgroundFrom: mocks.copy,
  removeChatBackground: vi.fn(),
}));
vi.mock("../../projects/runtime/backgroundMedia", () => ({
  validateChatBackgroundMedia: mocks.validate,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let states: AppearanceSettings[];
function Probe({ index }: { index: number }) {
  states[index] = useAppearanceSettings();
  return createElement("output", null, `${states[index].uiScale}/${states[index].opacity}`);
}
async function storage(key: string | null, value?: string) {
  await act(async () => {
    if (key === null) localStorage.clear();
    else if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
  });
}
beforeEach(async () => {
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.style.cssText = "";
  vi.clearAllMocks();
  mocks.zoom.mockResolvedValue(undefined);
  initAppearance();
  states = [];
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      createElement(
        "div",
        null,
        createElement(Probe, { index: 0 }),
        createElement(Probe, { index: 1 }),
      ),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
});

describe("mounted shared appearance preferences", () => {
  it("discards a delayed image copy when its generator intent was revoked", async () => {
    let finish!: (path: string) => void;
    mocks.copy.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );
    const intent = generatorSession.imageIntent();
    let pending!: Promise<string | null>;
    act(() => {
      pending = states[0].onChooseChatBackground("/generated.png", {
        libraryId: "generated",
        isCurrent: () => intent === generatorSession.imageIntent(),
      });
    });
    await act(async () => {
      generatorSession.invalidateImageIntent();
      saveChatBackgroundPath("/manual.png");
      finish("/copied-generated.png");
      expect(await pending).toBeNull();
    });
    expect(loadChatBackgroundPath()).toBe("/manual.png");
    expect(states[0].chatBackgroundPath).toBe("/manual.png");
    expect(states[0].chatBackgroundBusy).toBe(false);
    expect(states[0].chatBackgroundError).toBeNull();
  });

  it.each([true, undefined])(
    "keeps image copies when the optional current guard is %s",
    async (current) => {
      mocks.copy.mockResolvedValueOnce("/copied.png");
      await act(async () => {
        expect(
          await states[0].onChooseChatBackground("/source.png", {
            libraryId: "manual-or-current",
            ...(current === undefined ? {} : { isCurrent: () => current }),
          }),
        ).toBe("/copied.png");
      });
      expect(loadChatBackgroundPath()).toBe("/copied.png");
      expect(mocks.validate).toHaveBeenCalledWith("/copied.png");
      expect(states[0].chatBackgroundBusy).toBe(false);
    },
  );
  it("revokes generated-image intent before a page reset", async () => {
    generatorSession.select(1);
    await act(async () => states[0].restoreDefaults());
    expect(generatorSession.selected()).toBeNull();
  });
  it("keeps the usable selection when the WebView rejects a copied media file", async () => {
    await act(async () => saveChatBackgroundPath("/current.png"));
    mocks.copy.mockResolvedValueOnce("/unsupported.mp4");
    mocks.validate.mockRejectedValueOnce(new Error("Unsupported codec"));
    await act(async () => {
      expect(await states[0].onChooseChatBackground("/source.mp4")).toBeNull();
    });
    expect(loadChatBackgroundPath()).toBe("/current.png");
    expect(states[0].chatBackgroundError).toMatchObject({
      operation: "choose",
      detail: expect.stringContaining("Unsupported codec"),
    });
    expect(states[0].chatBackgroundBusy).toBe(false);
  });
  it("applies sibling native scale, consecutive shortcuts, removal and reset without writing back", async () => {
    const writes = vi.spyOn(localStorage, "setItem");
    await storage("bycoda.uiScale", "1.5");
    expect(mocks.zoom).toHaveBeenLastCalledWith(1.5);
    expect(states.map((s) => s.uiScale)).toEqual([1.5, 1.5]);
    await act(async () => {
      await applyUiScale(saveUiScale(zoomInUiScale()));
      await applyUiScale(saveUiScale(zoomInUiScale()));
    });
    expect(mocks.zoom).toHaveBeenLastCalledWith(1.7);
    expect(states.map((s) => s.uiScale)).toEqual([1.7, 1.7]);
    await storage("bycoda.uiScale");
    expect(mocks.zoom).toHaveBeenLastCalledWith(1);
    await storage("bycoda.uiScale", "1.8");
    await storage(null);
    expect(loadUiScale()).toBe(1);
    expect(states[0].uiScale).toBe(1);
    expect(writes.mock.calls.filter(([key]) => key === "bycoda.uiScale")).toHaveLength(4);
    writes.mockRestore();
  });

  it("uses CSS zoom when native zoom is unavailable and ignores stale completion", async () => {
    mocks.zoom.mockRejectedValue(new Error("browser"));
    await storage("bycoda.uiScale", "1.4");
    expect(document.documentElement.style.getPropertyValue("zoom")).toBe("1.4");
    let rejectOld!: (error: Error) => void;
    mocks.zoom.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectOld = reject;
        }),
    );
    const older = applyUiScale(1.2);
    await applyUiScale(1.6);
    rejectOld(new Error("old browser result"));
    await older;
    expect(document.documentElement.style.getPropertyValue("zoom")).toBe("1.6");
  });

  it("refreshes all mounted controls, CSS/native effects and resets while keeping layout local", async () => {
    await storage("bycoda.sidebarOpacity", "0.7");
    await storage("bycoda.mainOpacity", "0.8");
    await storage("bycoda.sidebarBlur", "31");
    await storage("bycoda.bodyGlass", "1");
    await storage("bycoda.chatBackgroundPath", "wallpaper.png");
    await storage("bycoda.chatBackgroundEmptyOpacity", "0.3");
    await storage("bycoda.chatBackgroundSessionOpacity", "0.4");
    await storage("bycoda.chatBackgroundScope", "empty");
    await storage("bycoda.chatBackgroundBlur", "8");
    await storage("bycoda.diffPalette", "colorblind");
    await storage("bycoda.newThreadBackgroundEffect", "ascii");
    await storage("bycoda.colorScheme", "light");
    expect(states[1]).toMatchObject({
      opacity: 0.7,
      mainOpacity: 0.8,
      blur: 31,
      bodyGlass: true,
      chatBackgroundPath: "wallpaper.png",
      chatBackgroundEmptyOpacity: 0.3,
      chatBackgroundSessionOpacity: 0.4,
      chatBackgroundScope: "empty",
      chatBackgroundBlur: 8,
      diffPalette: "colorblind",
      newThreadBackgroundEffect: "ascii",
      themePreference: "light",
    });
    expect(document.documentElement.style.getPropertyValue("--sidebar-opacity")).toBe("0.7");
    expect(document.documentElement.style.getPropertyValue("--main-opacity")).toBe("0.8");
    expect(document.documentElement.style.getPropertyValue("--chat-background-blur")).toBe("8px");
    expect(mocks.invoke).toHaveBeenCalledWith("set_window_background_blur", { radius: 31 });
    expect(mocks.background).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(String),
      "ascii",
      true,
    );
    await storage("bycoda.colorScheme", "dark");
    expect(mocks.background).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(String),
      "ascii",
      false,
    );
    await storage("bycoda.chatBackgroundPath");
    expect(states[0].chatBackgroundPath).toBeNull();
    expect(mocks.clear).toHaveBeenCalled();
    expect(document.documentElement.classList.contains("has-chat-background")).toBe(false);
    await act(async () => saveSidebarOpacity(0.6));
    expect(states.map((s) => s.opacity)).toEqual([0.6, 0.6]);
    const calls = mocks.invoke.mock.calls.length;
    await storage("bycoda.projectRailWidth", "90");
    expect(mocks.invoke).toHaveBeenCalledTimes(calls);
    await storage(null);
    expect(states[1]).toMatchObject({
      opacity: 1,
      mainOpacity: 1,
      blur: 24,
      bodyGlass: false,
      chatBackgroundPath: null,
      diffPalette: "default",
      newThreadBackgroundEffect: "none",
    });
    expect(document.documentElement.classList.contains("diff-palette-colorblind")).toBe(false);
  });

  it("page-level restore resets every Appearance store that has its own row reset", async () => {
    await act(async () => {
      saveCrewSceneEnabled(!CREW_SCENE_ENABLED_DEFAULT);
      saveCrewGrowthEnabled(!CREW_GROWTH_ENABLED_DEFAULT);
      saveCrewTheme("matrix");
      saveTabAnimationsEnabled(!TAB_ANIMATIONS_ENABLED_DEFAULT);
      saveDecorativeMotionEnabled(!DECORATIVE_MOTION_DEFAULT);
      saveFollowSystemMotionEnabled(!FOLLOW_SYSTEM_MOTION_DEFAULT);
      saveSessionListDisplay({
        density: "detailed",
        showModel: false,
        showBranch: false,
        groupDelayMs: 1200,
      });
      saveInteractionTint({ ...INTERACTION_TINT_DEFAULT, strength: 150 });
      saveScrollbarStyle({ ...SCROLLBAR_STYLE_DEFAULT, size: "large" });
      saveWorkingIndicator({ ...WORKING_INDICATOR_DEFAULT, style: "off" });
      saveGlassBlur(0);
      saveTranscriptLayout("full");
      saveStreamingTextMode("instant");
      states[0].onPreferences({
        ...states[0].preferences,
        wheelZoom: false,
        codeSize: 18,
        surfaceContrast: 150,
      });
      states[0].onUiScale(150);
    });
    await act(async () => states[0].restoreDefaults());
    expect(loadCrewSceneEnabled()).toBe(CREW_SCENE_ENABLED_DEFAULT);
    expect(loadCrewGrowthEnabled()).toBe(CREW_GROWTH_ENABLED_DEFAULT);
    expect(loadCrewTheme()).toBe("classic");
    expect(loadTabAnimationsEnabled()).toBe(TAB_ANIMATIONS_ENABLED_DEFAULT);
    expect(loadDecorativeMotionEnabled()).toBe(DECORATIVE_MOTION_DEFAULT);
    expect(loadFollowSystemMotionEnabled()).toBe(FOLLOW_SYSTEM_MOTION_DEFAULT);
    expect(loadSessionListDisplay()).toEqual(DEFAULT_SESSION_LIST_DISPLAY);
    expect(loadInteractionTint()).toEqual(INTERACTION_TINT_DEFAULT);
    expect(loadScrollbarStyle()).toEqual(SCROLLBAR_STYLE_DEFAULT);
    expect(loadWorkingIndicator()).toEqual(WORKING_INDICATOR_DEFAULT);
    expect(loadGlassBlur()).toBeNull();
    expect(loadTranscriptLayout()).toBe("chat");
    expect(loadStreamingTextMode()).toBe("paced");
    expect(states[0].preferences).toMatchObject({
      wheelZoom: true,
      codeSize: 13,
      surfaceContrast: 100,
    });
    expect(states[0].uiScale).toBe(1);
  });
});
