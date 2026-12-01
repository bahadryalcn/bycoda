// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { APPEARANCE_DEFAULTS } from "../../../model/appearancePreferences";
import {
  noteDisplayRefreshRate,
  saveDecorativeMotionEnabled,
} from "../../../model/decorativeMotion";
import { loadWorkspaceBackground } from "../../../model/workspaceBackground";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { BackgroundPreview } from "./BackgroundPreview";

vi.mock("../../LiveBackgroundCanvas", () => ({
  LiveBackgroundCanvas: ({ still }: { still: boolean }) =>
    createElement("span", { "data-still": String(still) }),
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
});
afterEach(() => {
  noteDisplayRefreshRate(null);
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("moves like the app on a fast display and stops when motion is off", async () => {
  noteDisplayRefreshRate(240);
  const host = document.createElement("div");
  const root = createRoot(host);
  const still = () => host.querySelector<HTMLElement>("[data-still]")?.dataset.still;
  await act(async () =>
    root.render(
      createElement(BackgroundPreview, {
        appearance: {
          chatBackgroundPath: null,
          preferences: APPEARANCE_DEFAULTS,
        } as AppearanceSettings,
        light: false,
        effect: "silk",
        intensity: 0.5,
        background: loadWorkspaceBackground(),
      }),
    ),
  );
  expect(still()).toBe("false");
  await act(async () => saveDecorativeMotionEnabled(false));
  expect(still()).toBe("true");
  await act(async () => root.unmount());
});
