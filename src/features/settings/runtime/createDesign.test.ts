// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { noteDisplayRefreshRate } from "../model/decorativeMotion";
import { designLook } from "../model/designs";
import { designDraftFromResult } from "./createDesign";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
vi.mock("../../projects/public/chatBackground", () => ({
  saveChatBackgroundFrom: vi.fn(),
  validateChatBackgroundMedia: vi.fn(),
}));

const params = { kind: "motion" as const, prompt: "Soft waves" };
const preset = (extra: object) =>
  designDraftFromResult(params, {
    kind: "motion",
    name: "Waves",
    motion: { name: "Waves", hue: 200, saturation: 20, accent: "#336699", ...extra },
  } as Parameters<typeof designDraftFromResult>[1]);

beforeEach(() => localStorage.clear());
afterEach(() => noteDisplayRefreshRate(null));

it("keeps a generated preset's live scene and lets it move on a fast display", async () => {
  noteDisplayRefreshRate(240);
  const draft = await preset({ background: { liveScene: "silk", liveIntensity: 40 } });
  expect(draft.look.live).toEqual({ scene: "silk", intensity: 0.4, color: "accent" });
  expect(draft.look.motion).toBeUndefined();
  expect(designLook("motion", draft.look).live?.scene).toBe("silk");
});

it("keeps animated effects without importing device playback switches", async () => {
  const switches = {
    decorative: false,
    tabAnimations: false,
    followSystemMotion: false,
    pauseBackgroundsUnfocused: false,
  };
  const draft = await preset({
    motion: { ...switches, showCrew: true },
    interface: { workingStyle: "pulse" },
  });
  expect(draft.look.motion).toEqual({ showCrew: true });
  expect(draft.look.working?.style).toBe("pulse");
  await expect(preset({ motion: switches })).rejects.toThrow("no motion preset");
});

it("rejects a reply with neither motion settings nor a scene", async () => {
  await expect(preset({})).rejects.toThrow("no motion preset");
});

it("keeps a working project effect without taking any crew or theme settings", async () => {
  const draft = await preset({ interface: { workingStyle: "beacon", workingStrength: 180 } });
  expect(designLook("motion", draft.look)).toEqual({
    working: { style: "beacon", strength: 180, color: "auto", customColor: null },
    motion: undefined,
    live: undefined,
  });
});
