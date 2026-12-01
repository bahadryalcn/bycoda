// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { noteDisplayRefreshRate, saveDecorativeMotionEnabled } from "../model/decorativeMotion";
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
  expect(draft.look.live).toEqual({ scene: "silk", intensity: 0.4 });
  expect(draft.look.motion).not.toHaveProperty("motionChoice");
  expect(designLook("motion", draft.look).live?.scene).toBe("silk");
});

it("stores only a motion switch the preset asks for, never the owner's current one", async () => {
  for (const decorative of [false, true])
    expect((await preset({ motion: { decorative } })).look.motion?.motionChoice).toBe(decorative);
  saveDecorativeMotionEnabled(false);
  expect((await preset({ motion: { showCrew: true } })).look.motion).not.toHaveProperty(
    "motionChoice",
  );
});

it("rejects a reply with neither motion settings nor a scene", async () => {
  await expect(preset({})).rejects.toThrow("no motion preset");
});
