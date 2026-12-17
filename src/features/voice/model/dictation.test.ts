// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
const backend = vi.hoisted(() => ({
  start: vi.fn(async () => ({ lease: "dictation", model: "large-v3-turbo", device: "cuda" })),
  release: vi.fn(async () => {}),
  transcribe: vi.fn(),
  keepAlive: vi.fn(async () => ({ ready: true })),
  cloudTranscribe: vi.fn(),
  processDictation: vi.fn(),
  cancelDictationCleanup: vi.fn(async () => {}),
}));
vi.mock("./localVoiceClient", () => ({ localVoiceBackend: backend }));
import { Dictation } from "./dictation";
import type { TranscriptUtterance } from "./liveTranscript";
import { stopMicrophone } from "./microphoneAccess";
/** A voiced (150 Hz) speech-like frame: the VAD requires pitch, not just level. */
const voicedFrame = () =>
  Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 16000)),
  );

const track = { stop: vi.fn() };
const stream = { getTracks: () => [track] } as unknown as MediaStream;
type CapturePort = {
  onmessage: ((event: { data: ArrayBuffer | null }) => void) | null;
  postMessage: (message: string) => void;
};
let port: CapturePort;
function setup() {
  const node = () => {
    const value: { connect: unknown; disconnect: unknown; port: CapturePort } = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      // The real worklet answers a flush with its last block and then an empty message.
      port: { onmessage: null, postMessage: () => value.port.onmessage?.({ data: null }) },
    };
    return value;
  };
  vi.stubGlobal(
    "AudioContext",
    class {
      sampleRate = 16000;
      state = "running";
      destination = {};
      audioWorklet = { addModule: vi.fn(async () => {}) };
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {
        this.state = "closed";
      });
      createMediaStreamSource = vi.fn(node);
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      constructor() {
        const value = node();
        port = value.port;
        return value;
      }
    },
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => stream) },
  });
  const text = vi.fn<(text: string, final: boolean) => void>();
  return {
    text,
    utterance: vi.fn((utterance: TranscriptUtterance) => text(utterance.text, utterance.final)),
    state: vi.fn(),
    error: vi.fn(),
  };
}
const speak = (frames = 5) => {
  for (let i = 0; i < frames; i++) port.onmessage!({ data: voicedFrame().buffer });
};
const pause = () => {
  for (let i = 0; i < 10; i++) port.onmessage!({ data: new Int16Array(1024).buffer });
};
afterEach(() => {
  stopMicrophone(stream);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  // A test that needs fewer answers must not hand the rest to the next one.
  for (const mock of [
    backend.start,
    backend.transcribe,
    backend.cloudTranscribe,
    backend.processDictation,
  ])
    mock.mockReset();
});

it("starts recognition only and inserts phrases in spoken order with the app language", async () => {
  const events = setup();
  let finishFirst!: (value: unknown) => void;
  backend.transcribe
    .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
    .mockResolvedValueOnce({ text: "ikinci cümle", language: "tr", inferenceMs: 90 });
  const dictation = new Dictation(events, "tr", { natural: true });
  await dictation.start();
  // `true`: the Host shares the recognizer without loading natural speech.
  expect(backend.start).toHaveBeenCalledWith({ natural: true }, true);
  expect(events.state).toHaveBeenLastCalledWith("listening");
  speak();
  pause();
  speak();
  pause();
  // Both phrases are recognized concurrently; the first still arrives first.
  await vi.waitFor(() => expect(backend.transcribe).toHaveBeenCalledTimes(2));
  expect(backend.transcribe).toHaveBeenCalledWith("dictation", expect.any(String), "tr");
  finishFirst({ text: " Merhaba dünya ", language: "tr", inferenceMs: 120 });
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledTimes(2));
  expect(events.text.mock.calls).toEqual([
    ["Merhaba dünya", true],
    ["ikinci cümle", true],
  ]);
});

it("transcribes the unfinished phrase on stop, then releases the microphone and lease", async () => {
  const events = setup();
  backend.transcribe.mockResolvedValueOnce({ text: "son kelime", language: "tr", inferenceMs: 80 });
  const dictation = new Dictation(events, "tr");
  await dictation.start();
  speak();
  await dictation.stop();
  expect(events.state).toHaveBeenCalledWith("finishing");
  expect(events.text).toHaveBeenCalledWith("son kelime", true);
  expect(track.stop).toHaveBeenCalled();
  expect(backend.release).toHaveBeenCalledWith("dictation");
  expect(events.state).toHaveBeenLastCalledWith("idle");
});

it("uses the spoken language for filler removal when recognition omits language metadata", async () => {
  const events = setup();
  backend.transcribe.mockResolvedValueOnce({
    text: "Hello um please open settings.",
    language: "",
  });
  const dictation = new Dictation(events, "tr", undefined, undefined, "local", undefined, {
    removeFillers: true,
  });
  await dictation.start();
  speak();
  await dictation.stop();
  expect(events.text).toHaveBeenCalledWith("Hello please open settings.", true);
});

it("captures the selected input used by the microphone permission check", async () => {
  const events = setup();
  const dictation = new Dictation(events, "tr", { natural: false }, "selected-mic");
  await dictation.start();
  expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      deviceId: { exact: "selected-mic" },
    },
    video: false,
  });
  dictation.cancel();
  expect(track.stop).toHaveBeenCalled();
});

it("reports a start failure and leaves nothing running", async () => {
  const events = setup();
  backend.start.mockRejectedValueOnce("Voice setup is incomplete: Whisper model.");
  await new Dictation(events, "tr").start();
  expect(events.error).toHaveBeenCalledWith("Voice setup is incomplete: Whisper model.");
  expect(events.state).toHaveBeenLastCalledWith("idle");
  expect(events.error).toHaveBeenCalledOnce();
  expect(backend.release).not.toHaveBeenCalled();
  // The microphone opened alongside the recognizer is closed again.
  expect(track.stop).toHaveBeenCalled();
});

it("buffers speech while the recognizer loads and reports listening once it is ready", async () => {
  const events = setup();
  let ready!: (value: { lease: string; model: string; device: string }) => void;
  backend.start.mockImplementationOnce(() => new Promise((resolve) => (ready = resolve)));
  backend.transcribe
    .mockResolvedValueOnce({ text: "bir", language: "tr", inferenceMs: 90 })
    .mockResolvedValueOnce({ text: "iki", language: "tr", inferenceMs: 90 })
    .mockResolvedValueOnce({ text: "üç", language: "tr", inferenceMs: 90 });
  const dictation = new Dictation(events, "tr");
  await dictation.start();
  // The button keeps showing preparation instead of a listening state that types nothing.
  expect(events.state).toHaveBeenLastCalledWith("starting");
  for (let i = 0; i < 3; i++) {
    speak();
    pause();
  }
  await Promise.resolve();
  expect(backend.transcribe).not.toHaveBeenCalled();
  ready({ lease: "dictation", model: "large-v3-turbo", device: "cuda" });
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledTimes(3));
  expect(events.state).toHaveBeenCalledWith("listening");
  expect(events.text.mock.calls).toEqual([
    ["bir", true],
    ["iki", true],
    ["üç", true],
  ]);
  expect(events.error).not.toHaveBeenCalled();
});

it("keeps at most two recognitions in flight", async () => {
  const events = setup();
  const finish: ((value: unknown) => void)[] = [];
  backend.transcribe.mockImplementation(() => new Promise((resolve) => finish.push(resolve)));
  const dictation = new Dictation(events, "tr");
  await dictation.start();
  for (let i = 0; i < 3; i++) {
    speak();
    pause();
  }
  await vi.waitFor(() => expect(backend.transcribe).toHaveBeenCalledTimes(2));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(backend.transcribe).toHaveBeenCalledTimes(2);
  finish[0]({ text: "bir", language: "tr", inferenceMs: 1 });
  await vi.waitFor(() => expect(backend.transcribe).toHaveBeenCalledTimes(3));
  backend.transcribe.mockReset();
  dictation.cancel();
});

it("releases a lease that arrives after dictation was cancelled while loading", async () => {
  const events = setup();
  let ready!: (value: { lease: string; model: string; device: string }) => void;
  backend.start.mockImplementationOnce(() => new Promise((resolve) => (ready = resolve)));
  const dictation = new Dictation(events, "tr");
  await dictation.start();
  dictation.cancel();
  expect(track.stop).toHaveBeenCalled();
  ready({ lease: "late", model: "small", device: "cpu" });
  await vi.waitFor(() => expect(backend.release).toHaveBeenCalledWith("late"));
  expect(events.error).not.toHaveBeenCalled();
  expect(events.state).toHaveBeenLastCalledWith("idle");
});

it("reports real microphone level, silence and zero on stop without accepting stale audio", async () => {
  const events = { ...setup(), level: vi.fn() };
  const dictation = new Dictation(events, "tr");
  await dictation.start();
  const captured = port.onmessage!;
  captured({ data: voicedFrame().buffer });
  expect(events.level.mock.lastCall?.[0]).toBeGreaterThan(0.05);
  expect(events.level.mock.lastCall?.[0]).toBeLessThan(1);
  captured({ data: new Int16Array(1024).buffer });
  expect(events.level).toHaveBeenLastCalledWith(0);
  dictation.cancel();
  expect(events.level).toHaveBeenLastCalledWith(0);
  events.level.mockClear();
  captured({ data: voicedFrame().buffer });
  expect(events.level).not.toHaveBeenCalled();
});

it("keeps the lease alive while stop drains and clears the heartbeat afterwards", async () => {
  vi.useFakeTimers();
  try {
    const events = setup();
    let finish!: (value: unknown) => void;
    backend.transcribe.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const dictation = new Dictation(events, "tr");
    await dictation.start();
    await vi.advanceTimersByTimeAsync(0);
    speak();
    pause();
    const stopped = dictation.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(backend.keepAlive).toHaveBeenCalledWith("dictation");
    finish({ text: "tamam", language: "tr", inferenceMs: 1 });
    await stopped;
    expect(vi.getTimerCount()).toBe(0);
    backend.keepAlive.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(backend.keepAlive).not.toHaveBeenCalled();
    expect(backend.release).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("reports a dropped lease instead of stopping silently, releasing once", async () => {
  vi.useFakeTimers();
  try {
    const events = setup();
    const dictation = new Dictation(events, "tr");
    await dictation.start();
    await vi.advanceTimersByTimeAsync(0);
    backend.keepAlive.mockRejectedValueOnce(new Error("Voice lease expired."));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(events.error).toHaveBeenCalledExactlyOnceWith("Voice lease expired.");
    expect(events.state).toHaveBeenLastCalledWith("idle");
    expect(track.stop).toHaveBeenCalled();
    expect(backend.release).toHaveBeenCalledExactlyOnceWith("dictation");
    expect(vi.getTimerCount()).toBe(0);
    dictation.cancel();
    expect(backend.release).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("previews the phrase in progress and replaces it with the final text at the pause", async () => {
  const events = setup();
  let finishPreview!: (value: unknown) => void;
  backend.transcribe
    .mockResolvedValueOnce({ text: " Merhaba ", language: "tr", inferenceMs: 40 })
    .mockImplementationOnce(() => new Promise((resolve) => (finishPreview = resolve)))
    .mockResolvedValueOnce({ text: "Merhaba dünya", language: "tr", inferenceMs: 60 });
  const dictation = new Dictation(events, "tr");
  await dictation.start();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
  // About one second of continuous speech without a pause.
  speak(15);
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("Merhaba", false));
  speak(15);
  await vi.waitFor(() => expect(backend.transcribe).toHaveBeenCalledTimes(2));
  pause();
  await vi.waitFor(() => expect(events.text).toHaveBeenLastCalledWith("Merhaba dünya", true));
  // A preview that returns after its phrase ended never overwrites the final text.
  finishPreview({ text: "Merhaba dü", language: "tr", inferenceMs: 40 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(events.text.mock.calls).toEqual([
    ["Merhaba", false],
    ["Merhaba dünya", true],
  ]);
  dictation.cancel();
});

it("scales local preview spacing on long phrases and caps live previews past 25 seconds", async () => {
  const events = setup();
  backend.transcribe.mockResolvedValue({ text: "uzun", language: "tr", inferenceMs: 40 });
  const dictation = new Dictation(events, "tr", undefined, undefined, "local", undefined, {
    silenceFilter: false,
  });
  await dictation.start();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
  // Push ~14 seconds of speech without flushing: at 16 kHz / 1024 samples per frame, ~220 frames.
  // Flush raw triggers at 19s (297 frames). Check 18s (280 frames): linear 0.9s would preview ~20 times;
  // scaled 10% step previews fewer times (<= 16).
  for (let i = 0; i < 280; i++) {
    speak(1);
    await Promise.resolve();
  }
  const callsAt18s = backend.transcribe.mock.calls.length;
  expect(callsAt18s).toBeGreaterThan(0);
  expect(callsAt18s).toBeLessThanOrEqual(16);
  dictation.cancel();
});

it("uses cloud recognition when no local recognizer is installed and reports provider errors", async () => {
  const events = setup();
  backend.start.mockRejectedValueOnce(new Error("Voice setup is incomplete"));
  backend.cloudTranscribe
    .mockResolvedValueOnce({ text: "bulut cümlesi" })
    .mockRejectedValueOnce(new Error("OpenAI is not signed in."));
  const dictation = new Dictation(
    events,
    "tr",
    { natural: true },
    undefined,
    "openai",
    "gpt-4o-transcribe",
  );
  await dictation.start();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
  expect(backend.start).toHaveBeenCalledExactlyOnceWith({ natural: true }, true);
  speak();
  pause();
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("bulut cümlesi", true));
  expect(backend.cloudTranscribe).toHaveBeenCalledWith(
    "openai",
    expect.any(String),
    "tr",
    "gpt-4o-transcribe",
  );
  speak();
  pause();
  await vi.waitFor(() => expect(events.error).toHaveBeenCalledWith("OpenAI is not signed in."));
  await dictation.stop();
  expect(backend.release).not.toHaveBeenCalled();
  expect(backend.transcribe).not.toHaveBeenCalled();
});
it("uploads a long cloud phrase once at its pause instead of previewing it", async () => {
  const events = setup();
  backend.cloudTranscribe.mockResolvedValue({ text: "uzun bulut cümlesi" });
  const dictation = new Dictation(events, "tr", undefined, undefined, "openai");
  await dictation.start();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
  // About four seconds of continuous speech: several preview steps for a local engine.
  speak(60);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(backend.cloudTranscribe).not.toHaveBeenCalled();
  expect(events.text).not.toHaveBeenCalled();
  pause();
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("uzun bulut cümlesi", true));
  expect(backend.cloudTranscribe).toHaveBeenCalledTimes(1);
  expect(events.text.mock.calls).toEqual([["uzun bulut cümlesi", true]]);
  dictation.cancel();
});

it("previews a cloud phrase on this computer and bills the provider once", async () => {
  const events = setup();
  backend.transcribe.mockResolvedValue({ text: "open the shop", language: "en" });
  backend.cloudTranscribe.mockResolvedValueOnce({ text: "Open the shop now." });
  const dictation = new Dictation(events, "en", { natural: false }, undefined, "xai");
  await dictation.start();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
  speak(20);
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("open the shop", false));
  expect(backend.cloudTranscribe).not.toHaveBeenCalled();
  pause();
  await vi.waitFor(() => expect(events.text).toHaveBeenLastCalledWith("Open the shop now.", true));
  expect(backend.cloudTranscribe).toHaveBeenCalledOnce();
  // The final text replaces the preview of the same utterance.
  expect(new Set(events.utterance.mock.calls.map(([{ id }]) => id)).size).toBe(1);
  await dictation.stop();
  expect(backend.release).toHaveBeenCalledWith("dictation");
});

it("finalizes phrases locally after the cloud provider rejects its quota", async () => {
  const events = setup();
  backend.cloudTranscribe.mockRejectedValue(
    "Host rejected request: OpenAI speech recognition quota is exhausted. Check billing.",
  );
  backend.transcribe.mockResolvedValue({ text: "Local words", language: "en" });
  const dictation = new Dictation(events, "en", { natural: false }, undefined, "openai");
  await dictation.start();
  speak();
  pause();
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("Local words", true));
  speak();
  pause();
  await vi.waitFor(() => expect(events.text.mock.calls.filter((call) => call[1])).toHaveLength(2));
  expect(backend.cloudTranscribe).toHaveBeenCalledOnce();
  expect(events.error).not.toHaveBeenCalled();
  await dictation.stop();
});

it("keeps the quota error when local recognition is unavailable", async () => {
  const events = setup();
  const quota = "OpenAI speech recognition quota is exhausted. Check billing.";
  backend.cloudTranscribe.mockRejectedValue(new Error(quota));
  backend.start.mockRejectedValue(new Error("Voice setup is incomplete"));
  const dictation = new Dictation(events, "en", { natural: false }, undefined, "openai");
  await dictation.start();
  speak();
  await dictation.stop();
  expect(events.error).toHaveBeenCalledWith(quota);
  expect(backend.transcribe).not.toHaveBeenCalled();
});

it("tries local recognition again after its first start failed and keeps the words shown", async () => {
  const events = setup();
  backend.cloudTranscribe.mockRejectedValue(
    new Error("OpenAI speech recognition quota is exhausted. Check billing."),
  );
  const info = { lease: "dictation", model: "large-v3-turbo", device: "cuda" };
  // The live words start first, then the two attempts to finish a phrase locally.
  backend.start
    .mockResolvedValueOnce(info)
    .mockRejectedValueOnce(new Error("Voice is busy"))
    .mockResolvedValueOnce(info);
  backend.transcribe
    .mockResolvedValueOnce({ text: "first phrase", language: "en" })
    .mockResolvedValue({ text: "second phrase", language: "en" });
  const dictation = new Dictation(events, "en", { natural: false }, undefined, "openai");
  await dictation.start();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
  speak(20);
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("first phrase", false));
  pause();
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("first phrase", true));
  speak();
  pause();
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("second phrase", true));
  await dictation.stop();
});

it("waits for running live words before the first phrase is finished locally", async () => {
  const events = setup();
  backend.cloudTranscribe.mockRejectedValue(
    new Error("OpenAI speech recognition quota is exhausted. Check billing."),
  );
  let finishPreview!: (value: unknown) => void;
  backend.transcribe
    .mockImplementationOnce(() => new Promise((resolve) => (finishPreview = resolve)))
    .mockResolvedValue({ text: "final words", language: "en" });
  const dictation = new Dictation(events, "en", { natural: false }, undefined, "openai");
  await dictation.start();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
  speak(20);
  expect(backend.transcribe).toHaveBeenCalledOnce();
  pause();
  await vi.waitFor(() => expect(backend.start).toHaveBeenCalledTimes(2));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(backend.transcribe).toHaveBeenCalledOnce();
  finishPreview({ text: "late words", language: "en" });
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("final words", true));
  expect(events.text).not.toHaveBeenCalledWith("late words", expect.anything());
  await dictation.stop();
});

it("passes the recognized text beside the processed one", async () => {
  const events = setup();
  backend.transcribe.mockResolvedValueOnce({ text: "Hello um please", language: "en" });
  const dictation = new Dictation(events, "en", undefined, undefined, "local", undefined, {
    removeFillers: true,
  });
  await dictation.start();
  speak();
  await dictation.stop();
  expect(events.utterance).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: "Hello please", raw: "Hello um please", final: true }),
  );
});

it("tells a waiting message whether it has all the words", async () => {
  const start = async () => {
    const dictation = new Dictation(setup(), "en");
    await dictation.start();
    speak();
    return dictation;
  };
  backend.transcribe.mockResolvedValueOnce({ text: "open the shop", language: "en" });
  expect(await (await start()).finishForSend()).toEqual({ complete: true, problem: undefined });

  backend.transcribe.mockRejectedValueOnce(new Error("worker failed"));
  expect(await (await start()).finishForSend()).toEqual({
    complete: true,
    problem: "Speech recognition failed. Please try again.",
  });

  backend.transcribe.mockResolvedValueOnce({ text: "open", language: "en" });
  const cancelled = await start();
  const result = cancelled.finishForSend();
  cancelled.cancel();
  expect(await result).toMatchObject({ complete: false });
});

it("stops after a gap in the audio, because the computer slept", async () => {
  const events = setup();
  const dictation = new Dictation(events, "en");
  await dictation.start();
  const now = vi.spyOn(Date, "now");
  now.mockReturnValue(1_000_000);
  pause();
  now.mockReturnValue(1_009_000);
  pause();
  expect(track.stop).not.toHaveBeenCalled();
  now.mockReturnValue(1_030_000);
  pause();
  expect(track.stop).toHaveBeenCalled();
  now.mockRestore();
  await dictation.stop();
});

it("retains quiet recording when silence filtering is disabled", async () => {
  const events = setup();
  backend.transcribe.mockResolvedValueOnce({
    text: "quiet speech",
    language: "en",
    inferenceMs: 80,
  });
  const dictation = new Dictation(events, "en", undefined, undefined, "local", undefined, {
    silenceFilter: false,
  });
  await dictation.start();
  pause();
  await dictation.stop();
  expect(events.text).toHaveBeenCalledWith("quiet speech", true);
});

it("keeps recognized speech when optional cleanup fails", async () => {
  const events = setup();
  backend.transcribe.mockResolvedValueOnce({
    text: "original words",
    language: "en",
    inferenceMs: 1,
  });
  backend.processDictation.mockRejectedValueOnce(new Error("provider unavailable"));
  const dictation = new Dictation(events, "en", undefined, undefined, "local", undefined, {
    cleanup: {
      enabled: true,
      model: "",
      instructions: "",
      correctionCue: "",
      translateToEnglish: false,
    },
  });
  await dictation.start();
  speak();
  await dictation.stop();
  expect(events.text).toHaveBeenCalledWith("original words", true);
  expect(events.error).toHaveBeenCalled();
});

it("discards a cleanup result arriving after cancellation", async () => {
  const events = setup();
  let complete!: (value: { text: string }) => void;
  backend.transcribe.mockResolvedValueOnce({ text: "original", language: "en", inferenceMs: 1 });
  backend.processDictation.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const dictation = new Dictation(events, "en", undefined, undefined, "local", undefined, {
    cleanup: {
      enabled: true,
      model: "",
      instructions: "",
      correctionCue: "",
      translateToEnglish: false,
    },
  });
  await dictation.start();
  speak();
  const stopping = dictation.stop();
  await vi.waitFor(() => expect(backend.processDictation).toHaveBeenCalled());
  expect(events.text).toHaveBeenCalledWith("original", false);
  const runId = backend.processDictation.mock.calls[0][0].runId;
  dictation.cancel();
  expect(backend.cancelDictationCleanup).toHaveBeenCalledWith(runId);
  complete({ text: "late" });
  await stopping;
  expect(events.text).not.toHaveBeenCalledWith("late", true);
});
it("does not dispatch queued cloud audio after cancellation", async () => {
  const events = setup();
  const complete: Array<(value: { text: string }) => void> = [];
  backend.cloudTranscribe.mockImplementation(
    () => new Promise((resolve) => complete.push(resolve)),
  );
  const dictation = new Dictation(events, "en", undefined, undefined, "openai");
  await dictation.start();
  speak();
  pause();
  speak();
  pause();
  speak();
  pause();
  await vi.waitFor(() => expect(backend.cloudTranscribe).toHaveBeenCalledTimes(2));
  dictation.cancel();
  complete.forEach((resolve) => resolve({ text: "old" }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(backend.cloudTranscribe).toHaveBeenCalledTimes(2);
  expect(events.text).not.toHaveBeenCalled();
});

it("gives the partial and final text of a phrase one id, and the next phrase another", async () => {
  const events = setup();
  backend.transcribe
    .mockResolvedValueOnce({ text: "open", language: "en", inferenceMs: 1 })
    .mockResolvedValueOnce({ text: "Open the shop", language: "en", inferenceMs: 1 })
    .mockResolvedValueOnce({ text: "Thanks", language: "en", inferenceMs: 1 });
  const dictation = new Dictation(events, "en");
  await dictation.start();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
  speak(15);
  await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("open", false));
  pause();
  await vi.waitFor(() => expect(events.text).toHaveBeenLastCalledWith("Open the shop", true));
  speak();
  await dictation.stop();
  const heard = events.utterance.mock.calls.map(([utterance]) => utterance);
  expect(heard.map((utterance) => utterance.text)).toEqual(["open", "Open the shop", "Thanks"]);
  expect(heard[1].id).toBe(heard[0].id);
  expect(heard[2].id).not.toBe(heard[0].id);
  expect(heard.every((utterance) => utterance.source === "microphone")).toBe(true);
});

it("keeps the words on screen as final when recognition fails or dictation is cancelled", async () => {
  for (const end of ["failure", "cancel"] as const) {
    const events = setup();
    backend.transcribe.mockResolvedValueOnce({ text: "open the", language: "en", inferenceMs: 1 });
    const dictation = new Dictation(events, "en");
    await dictation.start();
    await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
    speak(15);
    await vi.waitFor(() => expect(events.text).toHaveBeenCalledWith("open the", false));
    if (end === "cancel") dictation.cancel();
    else {
      backend.transcribe.mockRejectedValueOnce(new Error("Synthetic failure"));
      await dictation.stop();
      expect(events.error).toHaveBeenCalledOnce();
    }
    expect(events.text).toHaveBeenLastCalledWith("open the", true);
    stopMicrophone(stream);
  }
});

it("closes the microphone first and still transcribes the last captured block", async () => {
  const events = setup();
  backend.transcribe.mockResolvedValueOnce({ text: "last word", language: "en", inferenceMs: 1 });
  const dictation = new Dictation(events, "en");
  await dictation.start();
  speak(2);
  port.postMessage = () => {
    expect(track.stop).toHaveBeenCalled();
    speak(3);
    port.onmessage!({ data: null });
  };
  const first = dictation.stop();
  expect(dictation.stop()).toBe(first);
  await first;
  expect(events.text).toHaveBeenCalledExactlyOnceWith("last word", true);
  expect(events.state).toHaveBeenLastCalledWith("idle");
});

it("reports no failure when dictation stops while the microphone is opening", async () => {
  const events = setup();
  let open!: (value: MediaStream) => void;
  navigator.mediaDevices.getUserMedia = vi.fn(
    () => new Promise<MediaStream>((resolve) => (open = resolve)),
  );
  const dictation = new Dictation(events, "en");
  const started = dictation.start();
  await vi.waitFor(() => expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalled());
  await dictation.stop();
  open(stream);
  await started;
  expect(track.stop).toHaveBeenCalled();
  expect(events.error).not.toHaveBeenCalled();
  expect(events.state).toHaveBeenLastCalledWith("idle");
});

it("stops after two minutes without words, so a forgotten microphone closes", async () => {
  const events = setup();
  const dictation = new Dictation(events, "en");
  await dictation.start();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
  for (let seconds = 0; seconds < 119; seconds++)
    port.onmessage!({ data: new Int16Array(16000).buffer });
  expect(track.stop).not.toHaveBeenCalled();
  port.onmessage!({ data: new Int16Array(16000).buffer });
  expect(track.stop).toHaveBeenCalled();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("idle"));
  expect(events.error).toHaveBeenCalledExactlyOnceWith(
    "Dictation stopped after 2 minutes without speech.",
  );
});

it("finishes the phrase and explains when the microphone is unplugged", async () => {
  const events = setup();
  const ended = new EventTarget();
  const unplugged = Object.assign(ended, { stop: vi.fn(), readyState: "ended" });
  navigator.mediaDevices.getUserMedia = vi.fn(
    async () => ({ getTracks: () => [unplugged] }) as unknown as MediaStream,
  );
  backend.transcribe.mockResolvedValueOnce({ text: "half a", language: "en", inferenceMs: 1 });
  const dictation = new Dictation(events, "en");
  await dictation.start();
  speak();
  ended.dispatchEvent(new Event("ended"));
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("idle"));
  expect(events.text).toHaveBeenCalledExactlyOnceWith("half a", true);
  expect(events.error).toHaveBeenCalledExactlyOnceWith(
    "The microphone was disconnected. Dictation stopped.",
  );
});

it("stops after two minutes without words when the silence filter is off", async () => {
  const events = setup();
  backend.cloudTranscribe.mockResolvedValue({ text: "" });
  // Words that a live preview invents from silence do not count.
  backend.transcribe.mockResolvedValue({ text: "thank you" });
  const dictation = new Dictation(events, "en", { natural: false }, undefined, "xai", undefined, {
    silenceFilter: false,
  });
  await dictation.start();
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("listening"));
  let seconds = 0;
  for (; seconds < 150 && !track.stop.mock.calls.length; seconds++) {
    port.onmessage!({ data: new Int16Array(16000).buffer });
    await new Promise((resolve) => setTimeout(resolve));
  }
  // Every 19 s the audio is sent, and the count only pauses while that is transcribed.
  expect(backend.cloudTranscribe.mock.calls.length).toBeGreaterThan(3);
  expect(seconds).toBeGreaterThanOrEqual(120);
  expect(seconds).toBeLessThan(140);
  await vi.waitFor(() => expect(events.state).toHaveBeenLastCalledWith("idle"));
  expect(events.error).toHaveBeenCalledExactlyOnceWith(
    "Dictation stopped after 2 minutes without speech.",
  );
  backend.cloudTranscribe.mockReset();
  backend.transcribe.mockReset();
});
