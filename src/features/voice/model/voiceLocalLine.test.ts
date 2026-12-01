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
const cancel = vi.fn();
const open = new AbortController().signal;
beforeEach(() => {
  render.supported = true;
  render.play.mockReset().mockResolvedValue({ ended: Promise.resolve() });
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => [{ localService: true, lang: "en-US" }],
    speak,
    cancel,
  });
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
});
afterEach(() => {
  speak.mockReset();
  cancel.mockReset();
  vi.unstubAllGlobals();
});

it("plays on the routed output where the system voice can be rendered", async () => {
  expect(await speakLocalLine("Please repeat that.", "en-US", open)).toBe(true);
  expect(render.play).toHaveBeenCalledWith("Please repeat that.", "en", expect.anything());
  expect(speak).not.toHaveBeenCalled();
});

it("still speaks on the system default when the routed output fails", async () => {
  render.play.mockRejectedValueOnce(new Error("no output"));
  expect(await speakLocalLine("Please repeat that.", "en", open)).toBe(true);
  render.supported = false;
  expect(await speakLocalLine("Please repeat that.", "en", open)).toBe(true);
  expect(speak).toHaveBeenCalledTimes(2);
});

it("starts a paused system synthesizer before it speaks", async () => {
  render.supported = false;
  const resume = vi.fn();
  Object.assign(speechSynthesis, { paused: true, resume });
  expect(await speakLocalLine("Please repeat that.", "en", open)).toBe(true);
  expect(resume).toHaveBeenCalledBefore(speak);
});

it("stops for its signal, before and while it speaks, but leaves later speech alone", async () => {
  const rendered = new AbortController();
  render.play.mockImplementationOnce(async (_text, _language, { signal }) => {
    expect(signal).toBe(rendered.signal);
    rendered.abort();
    return undefined;
  });
  expect(await speakLocalLine("Please repeat that.", "en", rendered.signal)).toBe(false);
  expect(speak).not.toHaveBeenCalled();

  render.supported = false;
  const speaking = new AbortController();
  await speakLocalLine("Please repeat that.", "en", speaking.signal);
  speaking.abort();
  expect(cancel).toHaveBeenCalledOnce();

  const ended = new AbortController();
  await speakLocalLine("Please repeat that.", "en", ended.signal);
  speak.mock.lastCall![0].onend();
  ended.abort();
  expect(cancel).toHaveBeenCalledOnce();
});

it("says nothing when someone talks by the time it is ready, or without a local voice", async () => {
  render.play.mockResolvedValueOnce(undefined);
  expect(await speakLocalLine("Please repeat that.", "en", open, () => false)).toBe(false);
  expect(await speakLocalLine("Please repeat that.", "de", open)).toBe(false);
  expect(speak).not.toHaveBeenCalled();
});
