// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const render = vi.hoisted(() => ({
  supported: true,
  play: vi.fn<typeof import("./systemSpeechRender").playRenderedSpeech>(),
}));
vi.mock("./systemSpeechRender", () => ({
  shouldRenderSystemSpeech: () => render.supported,
  playRenderedSpeech: render.play,
}));
import { speakLocalLine } from "./voiceLocalLine";

const speak = vi.fn();
beforeEach(() => {
  render.supported = true;
  render.play.mockReset().mockResolvedValue({ ended: Promise.resolve() });
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => [{ localService: true, lang: "en-US" }],
    speak,
  });
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
});
afterEach(() => {
  speak.mockReset();
  vi.unstubAllGlobals();
});

it("plays on the routed output where the system voice can be rendered", async () => {
  expect(await speakLocalLine("Please repeat that.", "en-US")).toBe(true);
  expect(render.play).toHaveBeenCalledWith("Please repeat that.", "en", expect.anything());
  expect(speak).not.toHaveBeenCalled();
});

it("still speaks on the system default when the routed output fails", async () => {
  render.play.mockRejectedValueOnce(new Error("no output"));
  expect(await speakLocalLine("Please repeat that.", "en")).toBe(true);
  render.supported = false;
  expect(await speakLocalLine("Please repeat that.", "en")).toBe(true);
  expect(speak).toHaveBeenCalledTimes(2);
});

it("starts a paused system synthesizer before it speaks", async () => {
  render.supported = false;
  const resume = vi.fn();
  Object.assign(speechSynthesis, { paused: true, resume });
  expect(await speakLocalLine("Please repeat that.", "en")).toBe(true);
  expect(resume).toHaveBeenCalledBefore(speak);
});

it("says nothing when someone talks by the time it is ready, or without a local voice", async () => {
  render.play.mockResolvedValueOnce(undefined);
  expect(await speakLocalLine("Please repeat that.", "en", () => false)).toBe(false);
  expect(await speakLocalLine("Please repeat that.", "de")).toBe(false);
  expect(speak).not.toHaveBeenCalled();
});
