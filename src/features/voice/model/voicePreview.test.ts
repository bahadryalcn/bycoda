// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SPEAKERS } from "./voiceSpeakers";
import type { VoiceSettings } from "./voiceSettings";
const mock = vi.hoisted(() => ({
  callbacks: null as any,
  connect: vi.fn(async () => {}),
  close: vi.fn(),
  speak: vi.fn(),
  secret: vi.fn(async () => ({})),
  start: vi.fn(async () => ({ lease: "preview" })),
  release: vi.fn(async () => {}),
  speech: vi.fn(async () => ({ id: "speech" })),
  next: vi.fn(),
  cancel: vi.fn(async () => {}),
}));
vi.mock("./realtimeVoice", () => ({
  RealtimeVoice: class {
    constructor(...args: any[]) {
      mock.callbacks = args[1];
    }
    connect = mock.connect;
    close = mock.close;
    speak = mock.speak;
  },
}));
vi.mock("./realtimeVoiceClient", () => ({ realtimeSecret: mock.secret }));
vi.mock("./localVoiceClient", () => ({
  localVoiceBackend: {
    start: mock.start,
    release: mock.release,
    speak: mock.speech,
    speechNext: mock.next,
    speechCancel: mock.cancel,
  },
}));
import { previewVoice } from "./voicePreview";
import { toast } from "../../../shared/ui/ToastRegion";
import * as systemSpeech from "./systemSpeechRender";
import {
  VOICE_OUTPUT_NOTICES,
  VOICE_OUTPUT_PROBLEMS,
  VOICE_OUTPUT_SWITCH_MS,
} from "./voiceOutputDevice";
import { loadVoiceSettings, saveVoiceSettings } from "./voiceSettings";
const settings = { mode: "openai", speakers: DEFAULT_SPEAKERS, natural: true } as VoiceSettings;
afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it("waits for response completion and actual speaker end, with no microphone or tool grant", async () => {
  const abort = new AbortController(),
    played = vi.fn();
  let completed = false;
  const result = previewVoice(
    settings,
    "tr-TR",
    "Emir",
    abort.signal,
    played,
    "Briefing",
    undefined,
    { complete: true },
  ).then(() => {
    completed = true;
  });
  await vi.waitFor(() => expect(mock.speak).toHaveBeenCalled());
  expect(mock.connect.mock.calls[0][2]).toEqual({ microphone: false });
  mock.callbacks.playback(true);
  await Promise.resolve();
  expect(completed).toBe(false);
  mock.callbacks.replyDone();
  await Promise.resolve();
  expect(completed).toBe(false);
  mock.callbacks.playback(false);
  await result;
  expect(played).toHaveBeenCalledOnce();
  expect(mock.close).toHaveBeenCalled();
  expect(await mock.callbacks.tool("anything", { approved: true })).toEqual({
    error: "Tools are disabled during voice preview.",
  });
});
it("reports a speaker that fails while a short cloud sample plays", async () => {
  const result = previewVoice(settings, "tr-TR", "Emir", new AbortController().signal, vi.fn());
  await vi.waitFor(() => expect(mock.speak).toHaveBeenCalled());
  mock.callbacks.playback(true);
  mock.callbacks.error(VOICE_OUTPUT_PROBLEMS.suspended, false);
  await expect(result).rejects.toThrow(VOICE_OUTPUT_PROBLEMS.suspended);
});
it("starts a paused synthesizer and reports a system sample that fails while it plays", async () => {
  let utterance: any;
  const resume = vi.fn();
  vi.stubGlobal("speechSynthesis", {
    paused: true,
    resume,
    getVoices: () => [{ localService: true, lang: "tr-TR" }],
    speak: (value: any) => {
      utterance = value;
    },
  });
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
  const result = previewVoice(
    { ...settings, mode: "local", natural: false },
    "tr-TR",
    "Emir",
    new AbortController().signal,
    vi.fn(),
  );
  expect(resume).toHaveBeenCalledOnce();
  utterance.onstart();
  utterance.onerror();
  await expect(result).rejects.toThrow("Voice playback failed.");
});
it("says that a natural preview stopped, also when its old output never closes", async () => {
  vi.useFakeTimers();
  const start = vi.fn();
  const close = vi.fn(() => new Promise<void>(() => {}));
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
      currentTime = 0;
      destination = {};
      addEventListener = () => {};
      createGain = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } });
      createAnalyser = () => ({});
      setSinkId = () => new Promise(() => {});
      resume = async () => {};
      close = close;
      createBuffer = (_channels: number, length: number) => ({
        duration: 60,
        getChannelData: () => new Float32Array(length),
      });
      createBufferSource = () => ({ connect: vi.fn(), disconnect: vi.fn(), start });
    },
  );
  mock.next.mockResolvedValueOnce({ audio: btoa("\0\0\0\0"), sampleRate: 24000, done: true });
  const result = previewVoice(
    { ...loadVoiceSettings(), mode: "local", natural: true },
    "tr-TR",
    "Emir",
    new AbortController().signal,
    vi.fn(),
  );
  const failed = expect(result).rejects.toThrow("so the preview stopped");
  await vi.advanceTimersByTimeAsync(10);
  expect(start).toHaveBeenCalledOnce();
  saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "desk-speaker" });
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS + 3_000);
  await failed;
  expect(close).toHaveBeenCalledOnce();
  expect(mock.release).toHaveBeenCalledWith("preview");
});
it("refuses unknown Auto briefing language rather than silently choosing English", async () => {
  await expect(
    previewVoice(
      settings,
      "auto",
      "Emir",
      new AbortController().signal,
      vi.fn(),
      "Actual briefing",
      undefined,
      { complete: true },
    ),
  ).rejects.toThrow("Speak once or choose a language");
  expect(mock.secret).not.toHaveBeenCalled();
});
it("shows a speaker notice and goes on, but fails when it cannot be heard", async () => {
  const show = vi.spyOn(toast, "show");
  const result = previewVoice(
    settings,
    "tr-TR",
    "Emir",
    new AbortController().signal,
    vi.fn(),
    "Briefing",
    undefined,
    { complete: true },
  );
  await vi.waitFor(() => expect(mock.speak).toHaveBeenCalled());
  mock.callbacks.speakerNotice(VOICE_OUTPUT_NOTICES.selected, "");
  expect(show).toHaveBeenCalledWith(
    expect.objectContaining({ tone: "warning", title: VOICE_OUTPUT_NOTICES.selected }),
  );
  expect(mock.close).not.toHaveBeenCalled();
  mock.callbacks.error(VOICE_OUTPUT_PROBLEMS.default, false);
  await expect(result).rejects.toThrow(VOICE_OUTPUT_PROBLEMS.default);
  expect(mock.close).toHaveBeenCalled();
  mock.callbacks.speakerNotice("", "");
  show.mockRestore();
});
it("takes a speaker notice away when the choice changes", async () => {
  const dismiss = vi.spyOn(toast, "dismiss");
  const abort = new AbortController();
  const result = previewVoice(settings, "tr-TR", "Emir", abort.signal, vi.fn());
  await vi.waitFor(() => expect(mock.speak).toHaveBeenCalled());
  saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "desk-speaker" });
  mock.callbacks.speakerNotice(VOICE_OUTPUT_NOTICES.selected, "desk-speaker");
  expect(dismiss).not.toHaveBeenCalled();
  saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "" });
  expect(dismiss).toHaveBeenCalledOnce();
  abort.abort();
  await result;
  dismiss.mockRestore();
});
it.each([
  ["its reply was cut off", () => mock.callbacks.replyCutOff(), "so the preview stopped"],
  [
    "it cannot be heard",
    () => mock.callbacks.error(VOICE_OUTPUT_PROBLEMS.default, false),
    VOICE_OUTPUT_PROBLEMS.default,
  ],
])("fails a cloud preview when %s, although closing ends the playback", async (_n, stop, says) => {
  const result = previewVoice(settings, "tr-TR", "Emir", new AbortController().signal, vi.fn());
  await vi.waitFor(() => expect(mock.speak).toHaveBeenCalled());
  mock.close.mockImplementationOnce(() => mock.callbacks.playback(false));
  mock.callbacks.playback(true);
  mock.callbacks.replyDone();
  stop();
  await expect(result).rejects.toThrow(says);
  expect(mock.close).toHaveBeenCalled();
});
it("plays a rendered system voice on the routed output and waits for its end", async () => {
  const speak = vi.fn();
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => [{ localService: true, lang: "tr-TR" }],
    speak,
  });
  let end = () => {};
  const supported = vi.spyOn(systemSpeech, "shouldRenderSystemSpeech").mockReturnValue(true);
  const render = vi.spyOn(systemSpeech, "playRenderedSpeech").mockResolvedValue({
    ended: new Promise((resolve) => {
      end = resolve;
    }),
  });
  const playback = vi.fn();
  const played = vi.fn();
  const result = previewVoice(
    { ...settings, mode: "local", natural: false },
    "tr-TR",
    "Emir",
    new AbortController().signal,
    played,
    "Günaydın",
    playback,
    { complete: true },
  );
  await vi.waitFor(() => expect(playback.mock.calls).toEqual([[true]]));
  expect(played).toHaveBeenCalledOnce();
  end();
  await result;
  expect(playback.mock.calls).toEqual([[true], [false]]);
  expect(speak).not.toHaveBeenCalled();
  supported.mockRestore();
  render.mockRestore();
});
it("accepts exact 6000-character briefing content and rejects silent truncation", async () => {
  const abort = new AbortController();
  const result = previewVoice(
    settings,
    "auto",
    "Emir",
    abort.signal,
    vi.fn(),
    "x".repeat(6000),
    undefined,
    { complete: true, languageHint: "tr-TR" },
  );
  await vi.waitFor(() => expect(mock.speak).toHaveBeenCalled());
  expect(mock.speak.mock.calls[0][0]).toContain("x".repeat(6000));
  abort.abort();
  await result;
  await expect(
    previewVoice(
      settings,
      "tr-TR",
      "Emir",
      new AbortController().signal,
      vi.fn(),
      "x".repeat(6001),
      undefined,
      { complete: true },
    ),
  ).rejects.toThrow("too long");
});
it("system-voice completion waits for onend and cancellation cleans up without microphone capture", async () => {
  let utterance: any;
  const cancel = vi.fn();
  vi.stubGlobal("speechSynthesis", {
    cancel,
    getVoices: () => [{ localService: true, lang: "tr-TR" }],
    speak: (value: any) => {
      utterance = value;
    },
  });
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      constructor(public text: string) {}
    },
  );
  let done = false;
  const result = previewVoice(
    { ...settings, mode: "local", natural: false },
    "tr-TR",
    "Emir",
    new AbortController().signal,
    vi.fn(),
    "Günaydın",
    undefined,
    { complete: true },
  ).then(() => {
    done = true;
  });
  utterance.onstart();
  await Promise.resolve();
  expect(done).toBe(false);
  utterance.onend();
  await result;
  expect(done).toBe(true);
  expect(cancel).not.toHaveBeenCalled();
});
it("natural completion waits for queued playback to end and releases its existing Host lease", async () => {
  let source: any;
  const close = vi.fn(async () => {});
  vi.stubGlobal(
    "AudioContext",
    class {
      currentTime = 0;
      destination = {};
      addEventListener = () => {};
      createGain = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } });
      createAnalyser = () => ({});
      resume = async () => {};
      close = close;
      createBuffer = (_channels: number, length: number, _rate: number) => ({
        duration: 1,
        getChannelData: () => new Float32Array(length),
      });
      createBufferSource = () =>
        (source = {
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          onended: null,
          buffer: null,
        });
    },
  );
  mock.next.mockResolvedValueOnce({ audio: btoa("\0\0\0\0"), sampleRate: 24000, done: true });
  const config = {
    ...settings,
    mode: "local",
    engine: "supertonic",
    device: "auto",
    python: "",
    whisperPath: "",
    ttsPath: "",
    elevenVoice: "",
  } as VoiceSettings;
  let done = false;
  const result = previewVoice(
    config,
    "tr-TR",
    "Emir",
    new AbortController().signal,
    vi.fn(),
    "Günaydın",
    undefined,
    { complete: true },
  ).then(() => {
    done = true;
  });
  await vi.waitFor(() => expect(source?.start).toHaveBeenCalled());
  expect(done).toBe(false);
  source.onended();
  await result;
  expect(done).toBe(true);
  expect(mock.release).toHaveBeenCalledWith("preview");
  expect(close).toHaveBeenCalled();
});
