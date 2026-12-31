// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
const backend = vi.hoisted(() => ({
  start: vi.fn(async () => ({ lease: "local", model: "small", device: "cuda" })),
  release: vi.fn(async () => {}),
  transcribe: vi.fn(async () => ({ text: "Ne durumdasın?", language: "tr", inferenceMs: 150 })),
  keepAlive: vi.fn(async () => ({ ready: true })),
  endpoint: vi.fn(async (): Promise<any> => ({ complete: false })),
  speak: vi.fn(async () => ({ id: "speech" })),
  speechNext: vi.fn(async (): Promise<any> => ({ done: true })),
  speechCancel: vi.fn(async () => ({})),
}));
vi.mock("./localVoiceClient", () => ({ localVoiceBackend: backend }));
import { LocalVoice } from "./localVoice";
import { stopMicrophone } from "./microphoneAccess";
import * as systemSpeech from "./systemSpeechRender";
import { MICROPHONE_KEPT_NOTICE } from "./microphoneSwap";
import { VOICE_MICROPHONE_STEP_MS } from "./voiceConnectionStep";
import { loadVoiceSettings, saveVoiceSettings } from "./voiceSettings";
import {
  VOICE_OUTPUT_NOTICES,
  VOICE_OUTPUT_PROBLEMS,
  VOICE_OUTPUT_SWITCH_MS,
} from "./voiceOutputDevice";
/** A voiced (150 Hz) speech-like frame: the VAD requires pitch, not just level. */
const voicedFrame = () =>
  Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 16000)),
  );
const track = { stop: vi.fn(), enabled: true };
const stream = {
  getTracks: () => [track],
  getAudioTracks: () => [track],
} as unknown as MediaStream;
const nodes: any[] = [];
const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), port: { onmessage: null as any } });
const contexts: any[] = [];
const playback: any[] = [];
function setup() {
  Reflect.set(track, "readyState", "live");
  track.stop.mockImplementation(() => {
    Reflect.set(track, "readyState", "ended");
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      sampleRate = 16000;
      state = "running";
      destination = {};
      addEventListener = vi.fn();
      createAnalyser = vi.fn(node);
      createGain = vi.fn(() => ({ ...node(), gain: { value: 1 } }));
      currentTime = 0;
      createBuffer = vi.fn((_channels: number, length: number, sampleRate: number) => ({
        duration: length / sampleRate,
        getChannelData: () => new Float32Array(length),
      }));
      createBufferSource = vi.fn(() => {
        const source = {
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          buffer: null,
          onended: null,
        };
        playback.push(source);
        return source;
      });
      audioWorklet = { addModule: vi.fn(async () => {}) };
      decodeAudioData = vi.fn(async () => ({
        duration: 0.1,
        getChannelData: () => new Float32Array(1600),
      }));
      suspend = vi.fn(async () => {
        if (this.state !== "closed") this.state = "suspended";
      });
      resume = vi.fn(async () => {
        if (this.state !== "closed") this.state = "running";
      });
      close = vi.fn(async () => {
        this.state = "closed";
      });
      createMediaStreamSource = vi.fn(node);
      constructor() {
        contexts.push(this);
      }
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      constructor() {
        const value = node();
        nodes.push(value);
        return value;
      }
    },
  );
  const getUserMedia = vi.fn(async () => stream);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  vi.stubGlobal("speechSynthesis", {
    speaking: false,
    pending: false,
    paused: false,
    cancel: vi.fn(),
    pause: vi.fn(function (this: { paused: boolean }) {
      this.paused = true;
    }),
    resume: vi.fn(function (this: { paused: boolean }) {
      this.paused = false;
    }),
    speak: vi.fn(),
    getVoices: () => [{ localService: false, lang: "tr-TR" }],
  });
  return getUserMedia;
}
afterEach(() => {
  stopMicrophone(stream);
  vi.useRealTimers();
  nodes.length = 0;
  contexts.length = 0;
  playback.length = 0;
  track.enabled = true;
  track.stop.mockClear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
function callbacks() {
  return {
    start: vi.fn(() => ({ sessionId: "a", sequence: 1 })),
    transcript: vi.fn(),
    state: vi.fn(),
    error: vi.fn(),
    playback: vi.fn(),
  };
}

it("ignores an in-flight heartbeat failure after the owner closes the call", async () => {
  vi.useFakeTimers();
  setup();
  const beat = Promise.withResolvers<{ ready: boolean }>();
  backend.keepAlive.mockReturnValueOnce(beat.promise);
  const cb = callbacks();
  const voice = new LocalVoice(cb, "tr");
  await voice.connect();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(backend.keepAlive).toHaveBeenCalledOnce();
  voice.close();
  beat.reject(new Error("Voice connection expired."));
  await Promise.resolve();
  expect(cb.error).not.toHaveBeenCalled();
});

it("does not send a final transcription after disconnect while it waits for a preview", async () => {
  setup();
  const preview = Promise.withResolvers<{ text: string; language: string; inferenceMs: number }>();
  backend.transcribe.mockReturnValueOnce(preview.promise);
  const voice = new LocalVoice({ ...callbacks(), partial: vi.fn() }, "en", undefined, undefined, {
    languageLock: "tr",
  });
  await voice.connect();
  const push = (frame: Int16Array) => nodes[0].port.onmessage({ data: frame.buffer });
  for (const samples of [18, 6]) {
    for (let index = 0; index < samples; index++) push(voicedFrame());
    for (let index = 0; index < 20; index++) push(new Int16Array(1024));
  }
  expect(backend.transcribe).toHaveBeenCalledTimes(2);
  expect(backend.transcribe).toHaveBeenNthCalledWith(1, "local", expect.any(String), "en", "tr");
  expect(backend.transcribe).toHaveBeenNthCalledWith(2, "local", expect.any(String), "en", "tr");
  voice.close();
  preview.resolve({ text: "done", language: "en", inferenceMs: 1 });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(backend.transcribe).toHaveBeenCalledTimes(2);
});

it("retirement waits actual local backend lease release", async () => {
  setup();
  const voice = new LocalVoice(callbacks(), "tr");
  await voice.connect();
  const released = Promise.withResolvers<void>();
  backend.release.mockImplementationOnce(() => released.promise);
  Object.defineProperty(track, "readyState", { configurable: true, value: "live", writable: true });
  track.stop.mockImplementation(() => {
    Reflect.set(track, "readyState", "ended");
  });
  let retired = false;
  const retirement = voice.retire().then(() => {
    retired = true;
  });
  try {
    await Promise.resolve();
    expect(retired).toBe(false);
    expect(backend.release).toHaveBeenCalledWith("local");
    released.resolve();
    await retirement;
    expect(retired).toBe(true);
  } finally {
    released.resolve();
    await retirement;
    track.stop.mockReset();
    Reflect.deleteProperty(track, "readyState");
  }
});

it("cannot certify retirement while native speech still reports pending output", async () => {
  vi.useFakeTimers();
  setup();
  const voice = new LocalVoice(callbacks(), "tr");
  await voice.connect();
  Reflect.set(globalThis.speechSynthesis, "speaking", true);
  let retired = false;
  const retirement = voice.retire().then(() => {
    retired = true;
  });
  try {
    await vi.advanceTimersByTimeAsync(40);
    expect(retired).toBe(false);
    Reflect.set(globalThis.speechSynthesis, "speaking", false);
    await vi.advanceTimersByTimeAsync(20);
    await retirement;
    expect(retired).toBe(true);
  } finally {
    Reflect.set(globalThis.speechSynthesis, "speaking", false);
    await vi.advanceTimersByTimeAsync(20);
    await retirement;
  }
});

it("push-to-talk commits on release and accepts delayed recognition with capture paused", async () => {
  const getUserMedia = setup(),
    events = callbacks(),
    voice = new LocalVoice(events, "tr");
  expect(voice.beginPushToTalk()).toBe(false);
  await voice.connect();
  voice.mute(true);
  let finish!: (value: any) => void;
  backend.transcribe.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  expect(voice.beginPushToTalk()).toBe(true);
  for (let i = 0; i < 6; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
  for (let i = 0; i < 35; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
  expect(backend.transcribe).not.toHaveBeenCalled();
  voice.endPushToTalk();
  expect(backend.transcribe).toHaveBeenCalledOnce();
  expect(track.enabled).toBe(false);
  expect(voice.level.current).toBe(0);
  // A fresh key gesture without admitted words must not invalidate the first response.
  expect(voice.beginPushToTalk()).toBe(true);
  voice.endPushToTalk();
  finish({ text: "İşi göster", language: "tr", inferenceMs: 1 });
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  expect(events.transcript.mock.calls[0][1]).toEqual({ sessionId: "a", sequence: 1 });
  expect(getUserMedia).toHaveBeenCalledOnce();
  voice.close();
  expect(voice.beginPushToTalk()).toBe(false);
});

it("explicit mute still cancels pending push-to-talk recognition", async () => {
  setup();
  const events = callbacks(),
    voice = new LocalVoice(events, "tr");
  await voice.connect();
  voice.mute(true);
  let finish!: (value: any) => void;
  backend.transcribe.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  voice.beginPushToTalk();
  for (let i = 0; i < 6; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
  voice.endPushToTalk();
  voice.mute(true);
  finish({ text: "İşi başlat", language: "tr", inferenceMs: 1 });
  await settleSpeech();
  expect(events.transcript).not.toHaveBeenCalled();
  voice.close();
});
it("keeps Smart Turn and ASR idle in manual mode until explicit Finish turn", async () => {
  setup();
  backend.start.mockResolvedValueOnce({
    lease: "local",
    model: "small",
    device: "cuda",
    turn: true,
  } as any);
  const events = callbacks(),
    voice = new LocalVoice(events, "tr", undefined, undefined, { manualTurnEnd: true });
  await voice.connect();
  const push = (frame: Int16Array) => nodes[0].port.onmessage({ data: frame.buffer });
  for (let n = 0; n < 6; n++) push(voicedFrame());
  for (let n = 0; n < 1000; n++) push(new Int16Array(1024));
  expect(backend.endpoint).not.toHaveBeenCalled();
  expect(backend.transcribe).not.toHaveBeenCalled();
  voice.finishTurn();
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  voice.close();
});

it.each(["", "[cough]", "(boğaz temizleme)"])(
  "keeps playback and the pending reply intact for rejected recognition %j",
  async (text) => {
    setup();
    const events = { ...callbacks(), accept: vi.fn((binding) => binding) };
    backend.transcribe.mockResolvedValueOnce({ text, language: "tr", inferenceMs: 1 });
    const voice = new LocalVoice(events, "tr");
    await voice.connect();
    const cancel = vi.mocked(speechSynthesis.cancel);
    cancel.mockClear();
    for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
    expect(events.start).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
    for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
    await Promise.resolve();
    await Promise.resolve();
    expect(events.accept).not.toHaveBeenCalled();
    expect(events.transcript).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    voice.close();
  },
);

it.each(["", "[cough]", "(boğaz temizleme)"])(
  "retains pending real speech across a later rejected candidate %j",
  async (noise) => {
    setup();
    let finish!: (result: any) => void;
    let rejectNoise!: (result: any) => void;
    backend.transcribe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    backend.transcribe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          rejectNoise = resolve;
        }),
    );
    const events = { ...callbacks(), accept: vi.fn((binding) => ({ ...binding, sequence: 2 })) };
    const voice = new LocalVoice(events, "tr");
    await voice.connect();
    const speech = () => {
      for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
    };
    const end = () => {
      for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
    };
    speech();
    end();
    speech(); // A second acoustic onset must not invalidate the first ASR.
    vi.mocked(speechSynthesis.cancel).mockClear();
    finish({ text: "evet", language: "tr", inferenceMs: 1 });
    await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
    end();
    rejectNoise({ text: noise, language: "tr", inferenceMs: 1 });
    await Promise.resolve();
    await Promise.resolve();
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: "evet" }),
      { sessionId: "a", sequence: 2 },
    );
    expect(events.accept).toHaveBeenCalledOnce();
    expect(speechSynthesis.cancel).toHaveBeenCalledOnce();
    voice.close();
  },
);

it.each(["older-first", "newer-first", "cancelled"])(
  "orders overlapping real recognitions without bypassing cancellation: %s",
  async (order) => {
    setup();
    const finish: ((result: any) => void)[] = [];
    for (let i = 0; i < 2; i++)
      backend.transcribe.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish.push(resolve);
          }),
      );
    let sequence = 1;
    const events = {
      ...callbacks(),
      start: vi.fn(() => ({ sessionId: "a", sequence })),
      accept: vi.fn((binding) =>
        binding.sequence === sequence ? { ...binding, sequence: ++sequence } : undefined,
      ),
    };
    const voice = new LocalVoice(events, "tr");
    await voice.connect();
    for (let turn = 0; turn < 2; turn++) {
      for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
      for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
    }
    const resolve = async (index: number) => {
      finish[index]({ text: index ? "hayır" : "evet", language: "tr", inferenceMs: 1 });
      await Promise.resolve();
      await Promise.resolve();
    };
    if (order === "cancelled") sequence++; // An external close/retarget is not our promotion.
    await resolve(order === "newer-first" ? 1 : 0);
    await resolve(order === "newer-first" ? 0 : 1);
    const words = events.transcript.mock.calls.map(([result]) => result.text);
    expect(words).toEqual(
      order === "cancelled" ? [] : order === "newer-first" ? ["hayır"] : ["evet", "hayır"],
    );
    voice.close();
  },
);

it("shows the words so far without admitting them, and settles them once", async () => {
  setup();
  const events = { ...callbacks(), partial: vi.fn() };
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  const say = () => nodes[0].port.onmessage({ data: voicedFrame().buffer });
  backend.transcribe.mockResolvedValueOnce({ text: "Ne", language: "tr", inferenceMs: 1 });
  for (let i = 0; i < 20; i++) say();
  await vi.waitFor(() =>
    expect(events.partial).toHaveBeenLastCalledWith({
      id: expect.any(String),
      source: "microphone",
      text: "Ne",
      final: false,
    }),
  );
  expect(events.transcript).not.toHaveBeenCalled();
  expect(backend.transcribe).toHaveBeenCalledOnce();
  for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(events.partial).toHaveBeenLastCalledWith(undefined));
  voice.close();
});

it("binds a live preview to the same Local voice candidate and revokes it on mute", async () => {
  setup();
  const events = { ...callbacks(), partial: vi.fn(), start: () => ({ sequence: 1 }) };
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  backend.transcribe.mockResolvedValueOnce({
    text: "Takvim'i aç ve",
    language: "tr",
    inferenceMs: 1,
  });
  pushFrames(voicedFrame, 20);
  await vi.waitFor(() =>
    expect(events.partial).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Takvim'i aç ve" }),
    ),
  );
  voice.mute(true);
  expect(events.partial).toHaveBeenLastCalledWith(undefined);
  expect(events.transcript).not.toHaveBeenCalled();
  voice.close();
});

it("drops a preview that arrives after mute", async () => {
  setup();
  let finish!: (result: any) => void;
  backend.transcribe.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const events = { ...callbacks(), partial: vi.fn() };
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
  expect(backend.transcribe).toHaveBeenCalledOnce();
  voice.mute(true);
  finish({ text: "Ne durumdasın?", language: "tr", inferenceMs: 1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(events.partial.mock.calls.every(([utterance]) => utterance === undefined)).toBe(true);
  expect(events.transcript).not.toHaveBeenCalled();
  voice.close();
});

it("invalidates pending recognition across mute and resume", async () => {
  setup();
  let finish!: (result: any) => void;
  backend.transcribe.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const events = { ...callbacks(), accept: vi.fn((binding) => binding) };
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
  for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
  voice.mute(true);
  voice.mute(false);
  finish({ text: "stop", language: "en", inferenceMs: 1 });
  await Promise.resolve();
  await Promise.resolve();
  expect(events.accept).not.toHaveBeenCalled();
  expect(events.transcript).not.toHaveBeenCalled();
  voice.close();
});

it("interrupts only after accepted words and retains the onset target", async () => {
  setup();
  const events = { ...callbacks(), accept: vi.fn((binding) => ({ ...binding, sequence: 2 })) };
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  vi.mocked(speechSynthesis.cancel).mockClear();
  for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
  expect(speechSynthesis.cancel).not.toHaveBeenCalled();
  for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
  await Promise.resolve();
  await Promise.resolve();
  expect(events.accept).toHaveBeenCalledWith({ sessionId: "a", sequence: 1 });
  expect(speechSynthesis.cancel).toHaveBeenCalledOnce();
  expect(events.transcript).toHaveBeenCalledWith(expect.anything(), {
    sessionId: "a",
    sequence: 2,
  });
  voice.close();
});

it.each(["evet", "hayır", "dur", "yes", "no", "stop"])(
  "admits recognized short speech %j without a word-count or length gate",
  async (text) => {
    setup();
    backend.transcribe.mockResolvedValueOnce({ text, language: "tr", inferenceMs: 1 });
    const events = callbacks();
    const voice = new LocalVoice(events, "tr");
    await voice.connect();
    for (let i = 0; i < 2; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
    for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
    await Promise.resolve();
    await Promise.resolve();
    expect(events.transcript).toHaveBeenCalledWith(
      expect.objectContaining({ text }),
      expect.anything(),
    );
    voice.close();
  },
);

it("keeps playback on an empty endpoint result and drops speech accepted after mute", async () => {
  setup();
  backend.start.mockResolvedValueOnce({
    lease: "local",
    model: "small",
    device: "cuda",
    turn: true,
  } as any);
  backend.endpoint.mockResolvedValueOnce({
    text: "",
    language: "tr",
    inferenceMs: 1,
    complete: true,
  });
  const events = { ...callbacks(), accept: vi.fn((binding) => binding) };
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  vi.mocked(speechSynthesis.cancel).mockClear();
  for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
  for (let i = 0; i < 4; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
  await Promise.resolve();
  await Promise.resolve();
  expect(events.accept).not.toHaveBeenCalled();
  expect(speechSynthesis.cancel).not.toHaveBeenCalled();
  let finish!: (result: any) => void;
  backend.endpoint.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
  for (let i = 0; i < 4; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
  voice.mute(true);
  finish({ text: "stop the work", language: "en", inferenceMs: 1, complete: true });
  await Promise.resolve();
  await Promise.resolve();
  expect(events.transcript).not.toHaveBeenCalled();
  expect(events.accept).not.toHaveBeenCalled();
  voice.close();
});
it("releases the local recognizer if closed during startup without opening a microphone", async () => {
  const getUserMedia = setup();
  let ready!: (value: any) => void;
  backend.start.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        ready = resolve;
      }),
  );
  const voice = new LocalVoice(callbacks(), "tr");
  const pending = voice.connect();
  voice.close();
  ready({ lease: "late", model: "small", device: "cuda" });
  await pending;
  expect(backend.release).toHaveBeenCalledWith("late");
  expect(getUserMedia).not.toHaveBeenCalled();
});
it("stops microphone tracks and releases resources, including a late microphone permission grant", async () => {
  const getUserMedia = setup();
  let grant!: (value: any) => void;
  getUserMedia.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        grant = resolve;
      }),
  );
  const voice = new LocalVoice(callbacks(), "tr");
  const pending = voice.connect();
  await Promise.resolve();
  voice.close();
  grant({ getTracks: () => [track], getAudioTracks: () => [track] });
  await pending;
  expect(track.stop).toHaveBeenCalled();
  expect(backend.release).toHaveBeenCalledWith("local");
});
it("captures and transcribes PCM locally with the app language as a hint, and mutes actual input", async () => {
  setup();
  const events = callbacks();
  const voice = new LocalVoice(events, "en");
  await voice.connect();
  for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
  for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
  await Promise.resolve();
  await Promise.resolve();
  expect(events.start).toHaveBeenCalledTimes(1);
  expect(backend.transcribe).toHaveBeenCalledWith("local", expect.any(String), "en", undefined);
  expect(events.transcript).toHaveBeenCalledWith(expect.objectContaining({ language: "tr" }), {
    sessionId: "a",
    sequence: 1,
  });
  voice.mute(true);
  expect(track.enabled).toBe(false);
  voice.close();
  expect(contexts[0].close).toHaveBeenCalled();
});
it("never falls back to a network text-to-speech voice", () => {
  setup();
  const voice = new LocalVoice(callbacks(), "tr");
  expect(voice.speak("Merhaba")).toBe(false);
  expect(speechSynthesis.speak).not.toHaveBeenCalled();
  voice.close();
});
it("plays streamed local PCM and stops scheduled chunks on silence", async () => {
  setup();
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(7680)), sampleRate: 48000 });
  const voice = new LocalVoice(callbacks(), "tr", { natural: true, engine: "voxcpm2" });
  await voice.connect();
  expect(voice.speak("Merhaba")).toBe(true);
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  expect(playback[0].start).toHaveBeenCalledWith(0.35, 0);
  expect(speechSynthesis.speak).not.toHaveBeenCalled();
  voice.silence();
  expect(playback[0].stop).toHaveBeenCalledOnce();
  voice.close();
});
it("queues appended natural sentences back to back and drops the queue on silence", async () => {
  setup();
  const chunk = { audio: btoa("\0\0".repeat(4800)), sampleRate: 48000 };
  backend.speak.mockResolvedValueOnce({ id: "one" }).mockResolvedValueOnce({ id: "two" });
  backend.speechNext
    .mockResolvedValueOnce(chunk)
    .mockResolvedValueOnce({ done: true })
    .mockResolvedValueOnce(chunk)
    .mockResolvedValueOnce({ done: true });
  const voice = new LocalVoice(callbacks(), "tr", { natural: true, engine: "voxcpm2" });
  await voice.connect();
  expect(voice.speak("Birinci cümle.")).toBe(true);
  expect(voice.speak("İkinci cümle.", true)).toBe(true);
  // The Host synthesizes one text at a time: the second waits for the first stream.
  expect(backend.speak).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(playback).toHaveLength(2));
  expect(backend.speak.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
    "Birinci cümle.",
    "İkinci cümle.",
  ]);
  // 0.1 s chunks at 48 kHz; the second sentence starts where the first ends.
  expect(playback[0].start).toHaveBeenCalledWith(0.35, 0);
  expect(playback[1].start.mock.calls[0][0]).toBeCloseTo(0.45);

  voice.speak("Üçüncü.", true);
  voice.silence();
  await Promise.resolve();
  await Promise.resolve();
  expect(backend.speak).toHaveBeenCalledTimes(2);
  voice.close();
});
it("cancels a late synthesis acceptance without playing stale audio", async () => {
  setup();
  let accept!: (value: { id: string }) => void;
  backend.speak.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        accept = resolve;
      }),
  );
  const voice = new LocalVoice(callbacks(), "tr", { natural: true });
  await voice.connect();
  voice.speak("Merhaba");
  voice.silence();
  accept({ id: "late" });
  await vi.waitFor(() => expect(backend.speechCancel).toHaveBeenCalledWith("local", "late"));
  expect(playback).toHaveLength(0);
  voice.close();
});

it("smooths normalized microphone RMS without state callbacks and resets on mute and close", async () => {
  setup();
  const events = callbacks();
  const level = { current: 0 };
  const voice = new LocalVoice(events, "en", undefined, level);
  await voice.connect();
  events.state.mockClear();
  expect(voice.level).toBe(level);
  nodes[0].port.onmessage({ data: new Int16Array(1024).fill(16384).buffer });
  expect(voice.level).toBe(level);
  expect(level.current).toBeCloseTo(0.275);
  // One loud frame without pitch (a click or breath) is not speech.
  expect(events.state).not.toHaveBeenCalled();
  nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
  expect(level.current).toBeCloseTo(0.22);
  expect(events.state).not.toHaveBeenCalled();
  voice.mute(true);
  expect(level.current).toBe(0);
  nodes[0].port.onmessage({ data: new Int16Array(1024).fill(-32768).buffer });
  expect(level.current).toBe(0);
  voice.mute(false);
  nodes[0].port.onmessage({ data: new Int16Array(1024).fill(-32768).buffer });
  expect(level.current).toBeGreaterThan(0);
  expect(level.current).toBeLessThanOrEqual(1);
  voice.close();
  expect(level.current).toBe(0);
});

async function settleSpeech() {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

it("uses the microphone chosen while another one is opening", async () => {
  const getUserMedia = setup() as unknown as ReturnType<typeof vi.fn>;
  const granted = Promise.withResolvers<MediaStream>();
  getUserMedia.mockImplementationOnce(() => granted.promise);
  const events = { ...callbacks(), microphoneNotice: vi.fn() };
  const voice = new LocalVoice(events, "en", undefined, undefined, { deviceId: "desk" });
  const connecting = voice.connect();
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  void voice.switchMicrophone("usb");
  granted.resolve(stream);
  await connecting;
  expect(getUserMedia.mock.calls.map(([asked]) => asked.audio.deviceId?.exact)).toEqual([
    "desk",
    "usb",
  ]);
  expect(events.microphoneNotice).toHaveBeenLastCalledWith("", "usb");
  voice.close();
});

it("connects with the newer microphone when the older one cannot open", async () => {
  const getUserMedia = setup() as unknown as ReturnType<typeof vi.fn>;
  const refused = Promise.withResolvers<MediaStream>();
  getUserMedia.mockImplementationOnce(() => refused.promise);
  const voice = new LocalVoice(callbacks(), "en", undefined, undefined, { deviceId: "desk" });
  const connecting = voice.connect();
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  void voice.switchMicrophone("usb");
  refused.reject(new DOMException("gone", "NotFoundError"));
  await connecting;
  expect(getUserMedia.mock.calls.map(([asked]) => asked.audio.deviceId?.exact)).toEqual([
    "desk",
    "usb",
  ]);
  voice.close();
});

it("says that it kept the previous microphone when the chosen one cannot open", async () => {
  const getUserMedia = setup() as unknown as ReturnType<typeof vi.fn>;
  const events = { ...callbacks(), microphoneNotice: vi.fn() };
  const voice = new LocalVoice(events, "en", undefined, undefined, { deviceId: "desk" });
  await voice.connect();
  events.microphoneNotice.mockClear();
  getUserMedia.mockRejectedValueOnce(new DOMException("gone", "NotFoundError"));
  await voice.switchMicrophone("usb");
  expect(events.microphoneNotice.mock.calls).toEqual([
    ["", "usb"],
    [MICROPHONE_KEPT_NOTICE, "usb"],
  ]);
  expect(events.error).not.toHaveBeenCalled();
  voice.close();
});

it("tries each microphone choice once, and again when it is chosen again", async () => {
  const getUserMedia = setup() as unknown as ReturnType<typeof vi.fn>;
  const voice = new LocalVoice(callbacks(), "en", undefined, undefined, { deviceId: "desk" });
  await voice.connect();
  getUserMedia.mockClear();
  getUserMedia.mockRejectedValueOnce(new DOMException("gone", "NotFoundError"));
  await Promise.all(["usb", "headset", "camera"].map((id) => voice.switchMicrophone(id)));
  const opened = () => getUserMedia.mock.calls.map(([asked]) => asked.audio.deviceId?.exact);
  expect(opened()).toEqual(["camera", "desk"]);
  await voice.switchMicrophone("camera");
  expect(opened()).toEqual(["camera", "desk", "camera"]);
  voice.close();
});

it("opens the newer microphone when the older one hangs, and stops the older one when it is late", async () => {
  const getUserMedia = setup() as unknown as ReturnType<typeof vi.fn>;
  const late = Promise.withResolvers<unknown>();
  const lateTrack = { stop: vi.fn() };
  getUserMedia.mockImplementationOnce(() => late.promise);
  vi.useFakeTimers();
  const voice = new LocalVoice(callbacks(), "en", undefined, undefined, { deviceId: "desk" });
  const connecting = voice.connect();
  await vi.advanceTimersByTimeAsync(0);
  void voice.switchMicrophone("usb");
  await vi.advanceTimersByTimeAsync(VOICE_MICROPHONE_STEP_MS);
  await connecting;
  expect(getUserMedia.mock.calls.map(([asked]) => asked.audio.deviceId?.exact)).toEqual([
    "desk",
    "usb",
  ]);
  late.resolve({ getTracks: () => [lateTrack] });
  await vi.advanceTimersByTimeAsync(0);
  expect(lateTrack.stop).toHaveBeenCalled();
  voice.close();
});

it("speaks through the system synthesizer when its voice cannot be rendered", async () => {
  setup();
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
  speechSynthesis.getVoices = () =>
    [{ localService: true, lang: "en-US" }] as SpeechSynthesisVoice[];
  const supported = vi.spyOn(systemSpeech, "shouldRenderSystemSpeech").mockReturnValue(true);
  const render = vi
    .spyOn(systemSpeech, "renderSystemSpeech")
    .mockRejectedValue(new Error("timed out"));
  try {
    const voice = new LocalVoice(callbacks(), "en");
    voice.speak("Hello");
    await vi.waitFor(() => expect(speechSynthesis.speak).toHaveBeenCalledOnce());
    voice.close();
  } finally {
    supported.mockRestore();
    render.mockRestore();
  }
});

/** Plays two parts of 0.1 s on an output that gets stuck once another speaker is chosen. */
async function playOnStuckOutput(
  events: Partial<ConstructorParameters<typeof LocalVoice>[0]> = {},
  third?: Promise<unknown>,
) {
  setup();
  vi.useFakeTimers();
  const Base = AudioContext;
  vi.stubGlobal(
    "AudioContext",
    class extends Base {
      setSinkId = () => new Promise<void>(() => {});
    },
  );
  const chunk = { audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 };
  backend.speechNext.mockResolvedValueOnce(chunk).mockResolvedValueOnce(chunk);
  if (third) backend.speechNext.mockImplementationOnce(() => third);
  const voice = new LocalVoice({ ...callbacks(), ...events }, "en", { natural: true });
  voice.setOutputMuted(true);
  await voice.connect();
  const delivered = vi.fn();
  voice.speak("First", false, delivered);
  await vi.advanceTimersByTimeAsync(10);
  expect(playback).toHaveLength(2);
  // 0.04 s of the first part were played; it starts after 0.05 s.
  contexts[1].currentTime = 0.09;
  contexts[1].close.mockImplementation(() => new Promise(() => {}));
  saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "desk-speaker" });
  return { voice, delivered };
}

it("continues a reply where it stopped when its output is replaced", async () => {
  const events = { error: vi.fn(), playback: vi.fn(), replyCutOff: vi.fn() };
  const { voice, delivered } = await playOnStuckOutput(events);
  try {
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS + 10);
    // The old output never closes, so its sound must be stopped and disconnected.
    for (const source of playback.slice(0, 2)) {
      expect(source.stop).toHaveBeenCalledOnce();
      expect(source.onended).toBeNull();
    }
    expect(contexts[1].createGain.mock.results[0].value.disconnect).toHaveBeenCalled();
    expect(contexts[2].createGain.mock.results[0].value.gain.value).toBe(0);
    expect(playback.slice(2).map((source) => source.start.mock.calls[0])).toEqual([
      [0.05, expect.closeTo(0.04)],
      [expect.closeTo(0.11), 0],
    ]);
    // Both parts count as heard only after they ended on the new output.
    expect(delivered).not.toHaveBeenCalled();
    // A second replacement adds to the first position.
    contexts[2].currentTime = 0.07;
    saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "" });
    await vi.advanceTimersByTimeAsync(0);
    saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "desk-speaker" });
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS + 10);
    expect(playback.slice(4).map((source) => source.start.mock.calls[0])).toEqual([
      [0.05, expect.closeTo(0.06)],
      [expect.closeTo(0.09), 0],
    ]);
    expect(delivered).not.toHaveBeenCalled();
    for (const source of playback.slice(4)) source.onended();
    await settleSpeech();
    expect(delivered).toHaveBeenCalledOnce();
    expect(events.replyCutOff).not.toHaveBeenCalled();
    expect(events.error).not.toHaveBeenCalled();
  } finally {
    voice.close();
    localStorage.removeItem("bycoda.voice");
  }
});

it("keeps speech that arrives during the wait for a replaced output in order", async () => {
  const third = Promise.withResolvers<unknown>();
  const { voice, delivered } = await playOnStuckOutput({}, third.promise);
  const resumed = Promise.withResolvers<void>();
  const Stuck = AudioContext;
  vi.stubGlobal(
    "AudioContext",
    class extends Stuck {
      override resume = vi.fn(() => resumed.promise);
    },
  );
  try {
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS + 10);
    third.resolve({ audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 });
    await settleSpeech();
    expect(contexts[2].createBufferSource).not.toHaveBeenCalled();
    resumed.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(playback.slice(2).map((source) => source.start.mock.calls[0])).toEqual([
      [0.05, expect.closeTo(0.04)],
      [expect.closeTo(0.11), 0],
      [expect.closeTo(0.21), 0],
    ]);
    for (const source of playback.slice(2)) source.onended();
    await settleSpeech();
    expect(delivered).toHaveBeenCalledOnce();
  } finally {
    voice.close();
    localStorage.removeItem("bycoda.voice");
  }
});

it("does not continue a reply that was stopped while its output was replaced", async () => {
  let silence = () => {};
  const { voice, delivered } = await playOnStuckOutput({ speakerNotice: () => silence() });
  silence = () => voice.silence();
  try {
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS + 10);
    expect(contexts[2].createBufferSource).not.toHaveBeenCalled();
    expect(delivered).not.toHaveBeenCalled();
    // A new reply plays on the new output.
    backend.speechNext.mockResolvedValueOnce({
      audio: btoa("\0\0".repeat(1600)),
      sampleRate: 16000,
    });
    voice.speak("Second");
    await vi.advanceTimersByTimeAsync(10);
    expect(contexts[2].createBufferSource).toHaveBeenCalledOnce();
  } finally {
    voice.close();
    localStorage.removeItem("bycoda.voice");
  }
});

it("ends playback without a cut-off notice when the last part had just ended", async () => {
  const events = { error: vi.fn(), playback: vi.fn(), replyCutOff: vi.fn() };
  const { voice } = await playOnStuckOutput(events);
  // The audio clock has started, then both parts ended, but their events have not run.
  await vi.advanceTimersByTimeAsync(100);
  expect(events.playback).toHaveBeenLastCalledWith(true);
  contexts[1].currentTime = 1;
  vi.stubGlobal("AudioContext", function () {
    throw new Error("no more contexts");
  });
  try {
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS + 10);
    expect(events.playback).toHaveBeenLastCalledWith(false);
    expect(events.replyCutOff).not.toHaveBeenCalled();
  } finally {
    voice.close();
    localStorage.removeItem("bycoda.voice");
  }
});

it("says that a reply was cut off when its output cannot be replaced", async () => {
  const events = { error: vi.fn(), replyCutOff: vi.fn() };
  const { voice } = await playOnStuckOutput(events);
  vi.stubGlobal("AudioContext", function () {
    throw new Error("no more contexts");
  });
  try {
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS + 10);
    expect(events.replyCutOff).toHaveBeenCalledOnce();
    expect(events.error.mock.calls).toEqual([[VOICE_OUTPUT_PROBLEMS.default]]);
  } finally {
    voice.close();
    localStorage.removeItem("bycoda.voice");
  }
});

it("says when system speech fails, but not when it was stopped", () => {
  setup();
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
  speechSynthesis.getVoices = () =>
    [{ localService: true, lang: "en-US" }] as SpeechSynthesisVoice[];
  Reflect.set(speechSynthesis, "paused", true);
  speechSynthesis.resume = vi.fn();
  const events = callbacks();
  const voice = new LocalVoice(events, "en");
  const fail = (error: string) => {
    voice.speak("Hello");
    const spoken = vi.mocked(speechSynthesis.speak).mock.lastCall![0];
    spoken.onerror!({ error } as SpeechSynthesisErrorEvent);
  };
  fail("interrupted");
  expect(speechSynthesis.resume).toHaveBeenCalled();
  expect(events.error).not.toHaveBeenCalled();
  fail("audio-hardware");
  expect(events.error).toHaveBeenCalledWith("Local voice playback failed.");
  voice.close();
});

it("plays a reply that waits for the speaker on the replacement output", async () => {
  setup();
  vi.useFakeTimers();
  localStorage.setItem("bycoda.voice", JSON.stringify({ speakerOutputId: "desk-speaker" }));
  const Base = AudioContext;
  vi.stubGlobal(
    "AudioContext",
    class extends Base {
      setSinkId = () => new Promise<void>(() => {});
    },
  );
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 });
  const events = { ...callbacks(), speakerNotice: vi.fn() };
  const voice = new LocalVoice(events, "en", { natural: true });
  await voice.connect();
  voice.speak("Hello");
  await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS - 1);
  expect(playback).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(10);
  expect(contexts).toHaveLength(3);
  expect(contexts[2].createBufferSource).toHaveBeenCalledOnce();
  expect(events.speakerNotice).toHaveBeenCalledWith(VOICE_OUTPUT_NOTICES.selected, "desk-speaker");
  expect(events.error).not.toHaveBeenCalled();
  voice.close();
  localStorage.removeItem("bycoda.voice");
});

it("mutes natural playback gain without cancelling speech or disabling input", async () => {
  setup();
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 });
  const events = callbacks(),
    voice = new LocalVoice(events, "en", { natural: true });
  voice.setOutputMuted(true);
  await voice.connect();
  voice.speak("Hello");
  await settleSpeech();
  const gain = contexts[1].createGain.mock.results[0].value;
  expect(gain.gain.value).toBe(0);
  expect(playback[0].connect).toHaveBeenCalledWith(gain);
  voice.setOutputMuted(false);
  expect(gain.gain.value).toBe(1);
  expect(playback[0].stop).not.toHaveBeenCalled();
  expect(track.enabled).toBe(true);
  voice.close();
});

it("reports a speaker it cannot switch to as a notice, not an error", async () => {
  setup();
  localStorage.setItem("bycoda.voice", JSON.stringify({ speakerOutputId: "desk-speaker" }));
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 });
  const events = { ...callbacks(), speakerNotice: vi.fn() };
  const voice = new LocalVoice(events, "en", { natural: true });
  await voice.connect();
  voice.speak("Hello");
  await vi.waitFor(() =>
    expect(events.speakerNotice).toHaveBeenCalledWith(
      VOICE_OUTPUT_NOTICES.unsupported,
      "desk-speaker",
    ),
  );
  expect(events.error).not.toHaveBeenCalled();
  voice.close();
  localStorage.removeItem("bycoda.voice");
});

it("ends a suspended output wait instead of polling forever", async () => {
  setup();
  vi.useFakeTimers();
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 });
  const events = callbacks(),
    voice = new LocalVoice(events, "en", { natural: true });
  await voice.connect();
  voice.speak("Hello");
  await settleSpeech();
  contexts[1].state = "suspended";
  await vi.advanceTimersByTimeAsync(5_200);
  expect(events.error).toHaveBeenCalledWith("Voice playback is suspended. Start voice again.");
  expect(playback[0].stop).toHaveBeenCalledOnce();
  expect(events.playback).not.toHaveBeenCalledWith(true);
  voice.close();
});

it("reports natural playback only after its audio clock starts and until the final chunk ends", async () => {
  setup();
  vi.useFakeTimers();
  const chunk = { audio: btoa("\0\0".repeat(7680)), sampleRate: 48000 };
  backend.speechNext.mockResolvedValueOnce(chunk).mockResolvedValueOnce(chunk);
  const events = callbacks();
  const voice = new LocalVoice(events, "en", { natural: true, engine: "voxcpm2" });
  await voice.connect();
  voice.speak("Hello");
  await settleSpeech();
  expect(playback).toHaveLength(2);
  // Playback has its own device-rate context, separate from 16 kHz capture.
  expect(contexts).toHaveLength(2);
  expect(backend.speak).toHaveBeenCalledWith("local", "Hello", "en");
  expect(events.playback).not.toHaveBeenCalled();
  // A suspended audio clock does not imply audible playback, even after wall time passes.
  contexts[1].state = "suspended";
  await vi.advanceTimersByTimeAsync(350);
  expect(events.playback).not.toHaveBeenCalled();
  contexts[1].state = "running";
  contexts[1].currentTime = 0.35;
  await vi.advanceTimersByTimeAsync(350);
  expect(events.playback.mock.calls).toEqual([[true]]);
  playback[0].onended();
  expect(events.playback.mock.calls).toEqual([[true]]);
  playback[1].onended();
  expect(events.playback.mock.calls).toEqual([[true], [false]]);
  voice.close();
  expect(contexts[1].close).toHaveBeenCalled();
});

it("cancels pending natural onset and ignores ended events from replaced speech", async () => {
  setup();
  vi.useFakeTimers();
  const chunk = { audio: btoa("\0\0".repeat(7680)), sampleRate: 48000 };
  backend.speechNext.mockResolvedValueOnce(chunk);
  const events = callbacks();
  const voice = new LocalVoice(events, "en", { natural: true, engine: "voxcpm2" });
  await voice.connect();
  voice.speak("First");
  await settleSpeech();
  voice.silence();
  contexts[1].currentTime = 1;
  await vi.advanceTimersByTimeAsync(1000);
  expect(events.playback).not.toHaveBeenCalled();
  backend.speechNext.mockResolvedValueOnce(chunk);
  voice.speak("Second");
  await settleSpeech();
  contexts[1].currentTime = 1.35;
  await vi.advanceTimersByTimeAsync(350);
  expect(events.playback.mock.calls).toEqual([[true]]);
  playback[0].onended();
  expect(events.playback.mock.calls).toEqual([[true]]);
  voice.silence();
  expect(events.playback.mock.calls).toEqual([[true], [false]]);
  voice.close();
});

it("uses system utterance lifecycle and rejects stale events after silence or replacement", () => {
  setup();
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      constructor(public text: string) {}
    },
  );
  speechSynthesis.getVoices = () =>
    [{ localService: true, lang: "en-US" }] as SpeechSynthesisVoice[];
  const events = callbacks();
  const voice = new LocalVoice(events, "en");
  voice.speak("First");
  const first = vi.mocked(speechSynthesis.speak).mock.calls[0][0];
  expect(events.playback).not.toHaveBeenCalled();
  first.onstart!({} as SpeechSynthesisEvent);
  expect(events.playback.mock.calls).toEqual([[true]]);
  voice.speak("Second");
  const second = vi.mocked(speechSynthesis.speak).mock.calls[1][0];
  second.onstart!({} as SpeechSynthesisEvent);
  first.onend!({} as SpeechSynthesisEvent);
  expect(events.playback.mock.calls).toEqual([[true], [false], [true]]);
  second.onerror!({} as SpeechSynthesisErrorEvent);
  expect(events.playback.mock.calls).toEqual([[true], [false], [true], [false]]);
  voice.speak("Third");
  const third = vi.mocked(speechSynthesis.speak).mock.calls[2][0];
  voice.close();
  third.onstart!({} as SpeechSynthesisEvent);
  expect(events.playback.mock.calls).toEqual([[true], [false], [true], [false]]);
});

it("ends a finished sentence at the short pause with Smart Turn and keeps listening otherwise", async () => {
  setup();
  backend.start.mockResolvedValueOnce({
    lease: "local",
    model: "turbo",
    device: "cuda",
    turn: true,
  } as any);
  const events = callbacks();
  const voice = new LocalVoice(events, "en", undefined, undefined, { languageLock: "tr" });
  await voice.connect();
  const speech = () => nodes[0].port.onmessage({ data: voicedFrame().buffer });
  const quiet = () => nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
  // A mid-sentence pause: the model says "not finished", so nothing is transcribed.
  for (let i = 0; i < 5; i++) speech();
  for (let i = 0; i < 4; i++) quiet();
  await vi.waitFor(() => expect(backend.endpoint).toHaveBeenCalledOnce());
  expect(backend.endpoint).toHaveBeenCalledWith("local", expect.any(String), "en", "tr");
  expect(events.transcript).not.toHaveBeenCalled();
  // The first answer arrives before the speaker goes on: one check runs at a time.
  await new Promise((resolve) => setTimeout(resolve, 0));
  // The sentence ends: its text arrives with the pause check, after ~0.25 s of silence.
  backend.endpoint.mockResolvedValueOnce({
    text: "Testleri çalıştır.",
    language: "tr",
    inferenceMs: 400,
    complete: true,
  });
  for (let i = 0; i < 3; i++) speech();
  for (let i = 0; i < 4; i++) quiet();
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  expect(events.transcript.mock.calls[0][0]).toMatchObject({ text: "Testleri çalıştır." });
  // The committed turn is not transcribed again by the fallback silence.
  for (let i = 0; i < 30; i++) quiet();
  await Promise.resolve();
  expect(backend.transcribe).not.toHaveBeenCalled();
  voice.close();
});

async function smartCall(events: ReturnType<typeof callbacks>) {
  setup();
  backend.start.mockResolvedValueOnce({
    lease: "local",
    model: "turbo",
    device: "cuda",
    turn: true,
  } as any);
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  const speech = () => {
    for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
  };
  const quiet = async (frames: number) => {
    for (let i = 0; i < frames; i++) {
      nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
      for (let tick = 0; tick < 5; tick++) await Promise.resolve();
    }
  };
  speech();
  return { voice, quiet };
}

it("asks the turn check again when it had no answer instead of waiting out the pause", async () => {
  backend.endpoint.mockRejectedValueOnce(new Error("busy")).mockResolvedValueOnce({
    text: "Testleri çalıştır.",
    language: "tr",
    inferenceMs: 100,
    complete: true,
  });
  const events = callbacks();
  const { voice, quiet } = await smartCall(events);
  await quiet(8); // 0.51 s
  expect(backend.endpoint).toHaveBeenCalledTimes(2);
  expect(events.transcript).toHaveBeenCalledOnce();
  expect(backend.transcribe).not.toHaveBeenCalled();
  voice.close();
});

it("keeps listening about 1.7 s when the turn check hears a speaker mid-thought", async () => {
  backend.endpoint.mockResolvedValueOnce({ complete: false });
  const events = callbacks();
  const { voice, quiet } = await smartCall(events);
  await quiet(26); // 1.66 s
  expect(backend.transcribe).not.toHaveBeenCalled();
  expect(backend.endpoint).toHaveBeenCalledOnce();
  await quiet(1);
  expect(backend.transcribe).toHaveBeenCalledOnce();
  voice.close();
});

it("does not treat a transcript without a turn verdict as a finished sentence", async () => {
  // A Host whose turn model failed to load used to transcribe every pause check.
  const unchecked = { text: "Şey,", language: "tr", inferenceMs: 1 };
  backend.endpoint
    .mockResolvedValueOnce(unchecked)
    .mockResolvedValueOnce(unchecked)
    .mockResolvedValueOnce(unchecked);
  const events = callbacks();
  const { voice, quiet } = await smartCall(events);
  await quiet(20); // 1.28 s
  expect(events.transcript).not.toHaveBeenCalled();
  await quiet(1); // the usual pause still ends the turn
  expect(backend.transcribe).toHaveBeenCalledOnce();
  voice.close();
});

it("starts complete Supertonic sentences almost at once and plays its 44.1 kHz audio as is", async () => {
  setup();
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(4410)), sampleRate: 44100 });
  const voice = new LocalVoice(callbacks(), "tr", { natural: true });
  await voice.connect();
  expect(voice.speak("Merhaba")).toBe(true);
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  expect(playback[0].start).toHaveBeenCalledWith(0.05, 0);
  expect(contexts[1].createBuffer).toHaveBeenCalledWith(1, 4410, 44100);
  voice.close();
});
it("consumes recognized backchannels without interrupting playback or accepting a new turn", async () => {
  setup();
  const events = {
    ...callbacks(),
    accept: vi.fn((binding) => binding),
    interceptTranscript: vi.fn(() => true),
  };
  backend.transcribe.mockResolvedValueOnce({ text: "hı hı", language: "tr", inferenceMs: 1 });
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  vi.mocked(speechSynthesis.cancel).mockClear();
  for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
  for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
  await vi.waitFor(() => expect(events.interceptTranscript).toHaveBeenCalledOnce());
  expect(events.accept).not.toHaveBeenCalled();
  expect(events.transcript).not.toHaveBeenCalled();
  expect(speechSynthesis.cancel).not.toHaveBeenCalled();
  voice.close();
});
it("keeps words that began before a stop was recognized", async () => {
  setup();
  const finish: ((result: any) => void)[] = [];
  for (let i = 0; i < 2; i++)
    backend.transcribe.mockImplementationOnce(() => new Promise((resolve) => finish.push(resolve)));
  let sequence = 0;
  const events = {
    ...callbacks(),
    start: () => ({ sequence }),
    accept: vi.fn((binding) => (binding.sequence === sequence ? binding : undefined)),
    // As the voice panel does: a stop ends the turn before it.
    interceptTranscript: vi.fn((result, binding) => {
      if (binding.sequence !== sequence) return true;
      if (result.text !== "dur") return false;
      binding.sequence = ++sequence;
      return true;
    }),
  };
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  try {
    for (let turn = 0; turn < 2; turn++) {
      for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
      for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
    }
    finish[0]({ text: "dur", language: "tr", inferenceMs: 1 });
    await vi.waitFor(() => expect(events.interceptTranscript).toHaveBeenCalledOnce());
    finish[1]({ text: "saat kaç", language: "tr", inferenceMs: 1 });
    await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
    expect(vi.mocked(events.transcript).mock.calls[0]![0]).toMatchObject({ text: "saat kaç" });
  } finally {
    voice.close();
  }
});
it("does not admit older recognition after a newer acknowledged backchannel", async () => {
  setup();
  const finish: ((result: any) => void)[] = [];
  for (let i = 0; i < 2; i++)
    backend.transcribe.mockImplementationOnce(() => new Promise((resolve) => finish.push(resolve)));
  const events = {
    ...callbacks(),
    accept: vi.fn((binding) => binding),
    interceptTranscript: vi.fn((result) => result.text === "tamam"),
  };
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  try {
    for (let turn = 0; turn < 2; turn++) {
      for (let i = 0; i < 5; i++) nodes[0].port.onmessage({ data: voicedFrame().buffer });
      for (let i = 0; i < 20; i++) nodes[0].port.onmessage({ data: new Int16Array(1024).buffer });
    }
    finish[1]({ text: "tamam", language: "tr", inferenceMs: 1 });
    await vi.waitFor(() => expect(events.interceptTranscript).toHaveBeenCalledOnce());
    finish[0]({ text: "eski isteği başlat", language: "tr", inferenceMs: 1 });
    await Promise.resolve();
    await Promise.resolve();
    expect(events.accept).not.toHaveBeenCalled();
    expect(events.transcript).not.toHaveBeenCalled();
  } finally {
    voice.close();
  }
});

it("marks natural speech delivered only after its audio ends, never after cancellation", async () => {
  setup();
  const chunk = { audio: btoa("\0\0".repeat(4800)), sampleRate: 48000 };
  backend.speechNext.mockResolvedValueOnce(chunk).mockResolvedValueOnce({ done: true });
  const voice = new LocalVoice(callbacks(), "tr", { natural: true, engine: "voxcpm2" });
  await voice.connect();
  const delivered = vi.fn();
  voice.speak("Merhaba", false, delivered);
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  await vi.waitFor(() => expect(backend.speechNext).toHaveBeenCalledTimes(2));
  expect(delivered).not.toHaveBeenCalled();
  playback[0].onended();
  await vi.waitFor(() => expect(delivered).toHaveBeenCalledOnce());
  backend.speechNext.mockResolvedValueOnce(chunk).mockResolvedValueOnce({ done: true });
  const cancelled = vi.fn();
  voice.speak("Tekrar", false, cancelled);
  await vi.waitFor(() => expect(playback).toHaveLength(2));
  voice.silence();
  playback[1].onended();
  await Promise.resolve();
  expect(cancelled).not.toHaveBeenCalled();
  voice.close();
});
it("uses a patient default fallback while preserving an explicit silence setting", async () => {
  setup();
  const voice = new LocalVoice(callbacks(), "tr");
  await voice.connect();
  const push = (frame: Int16Array) => nodes[0].port.onmessage({ data: frame.buffer });
  for (let n = 0; n < 6; n++) push(voicedFrame());
  for (let n = 0; n < 10; n++) push(new Int16Array(1024));
  expect(backend.transcribe).not.toHaveBeenCalled();
  for (let n = 0; n < 10; n++) push(new Int16Array(1024));
  expect(backend.transcribe).toHaveBeenCalledOnce();
  voice.configureConversation({ turnEndSilence: 0.6 });
  for (let n = 0; n < 6; n++) push(voicedFrame());
  for (let n = 0; n < 10; n++) push(new Int16Array(1024));
  expect(backend.transcribe).toHaveBeenCalledTimes(2);
  voice.close();
});

it("restores Smart Turn when explicit silence is cleared and keeps manual mode manual", async () => {
  setup();
  backend.start.mockResolvedValueOnce({
    lease: "local",
    model: "small",
    device: "cuda",
    turn: true,
  } as any);
  const voice = new LocalVoice(callbacks(), "tr", undefined, undefined, { turnEndSilence: 0.6 });
  await voice.connect();
  voice.configureConversation({ turnEndSilence: undefined });
  const push = (frame: Int16Array) => nodes[0].port.onmessage({ data: frame.buffer });
  for (let n = 0; n < 6; n++) push(voicedFrame());
  for (let n = 0; n < 10; n++) push(new Int16Array(1024));
  expect(backend.endpoint).toHaveBeenCalledOnce();
  expect(backend.transcribe).not.toHaveBeenCalled();
  voice.configureConversation({ manualTurnEnd: true, turnEndSilence: undefined });
  for (let n = 0; n < 30; n++) push(new Int16Array(1024));
  expect(backend.transcribe).not.toHaveBeenCalled();
  voice.close();
});

it("closes and reports Microphone lost when the active microphone track ends mid-call", async () => {
  setup();
  const cb = callbacks();
  const voice = new LocalVoice(cb, "en");
  await voice.connect();
  const onended = (track as unknown as { onended: (() => void) | null }).onended;
  expect(typeof onended).toBe("function");
  Reflect.set(track, "readyState", "ended");
  onended!();
  expect(cb.error).toHaveBeenCalledWith("Microphone lost.", true);
});

const pushFrames = (frame: () => Int16Array, count: number) => {
  for (let i = 0; i < count; i++) nodes[0].port.onmessage({ data: frame().buffer });
};
const silence = () => new Int16Array(1024);

it("answers a turn longer than the 20 s cap once, from all of its words", async () => {
  setup();
  backend.transcribe
    .mockResolvedValueOnce({ text: "ilk bölüm", language: "tr", inferenceMs: 1 })
    .mockResolvedValueOnce({ text: "ikinci bölüm", language: "tr", inferenceMs: 1 });
  const events = callbacks();
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  pushFrames(voicedFrame, 330); // about 21 s of speech
  await settleSpeech();
  // The speaker is still talking: nothing is answered mid-sentence.
  expect(events.transcript).not.toHaveBeenCalled();
  pushFrames(silence, 20);
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  expect(events.transcript.mock.calls[0][0]).toMatchObject({ text: "ilk bölüm ikinci bölüm" });
  expect(backend.transcribe).toHaveBeenCalledTimes(2);
  voice.close();
});

it("still answers when the speaker stops right after the 20 s cap", async () => {
  setup();
  backend.transcribe.mockResolvedValueOnce({ text: "uzun cümle", language: "tr", inferenceMs: 1 });
  const events = callbacks();
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  let frames = 0;
  while (!backend.transcribe.mock.calls.length && frames++ < 400) pushFrames(voicedFrame, 1);
  expect(backend.transcribe).toHaveBeenCalledOnce();
  await settleSpeech();
  expect(events.transcript).not.toHaveBeenCalled();
  pushFrames(silence, 20);
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  expect(events.transcript.mock.calls[0][0]).toMatchObject({ text: "uzun cümle" });
  voice.close();
});

it("recognizes a long manual turn in pieces the Host accepts and keeps all words", async () => {
  setup();
  let call = 0;
  const lengths: number[] = [];
  const piece = (async (_lease: string, audio: string) => {
    lengths.push(atob(audio).length / 2);
    return { text: `parça${++call}`, language: "tr", inferenceMs: 1 };
  }) as never;
  backend.transcribe.mockImplementationOnce(piece).mockImplementationOnce(piece);
  const events = callbacks();
  const voice = new LocalVoice(events, "tr", undefined, undefined, { manualTurnEnd: true });
  await voice.connect();
  pushFrames(voicedFrame, 600); // about 38 s
  voice.finishTurn();
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  expect(events.transcript.mock.calls[0][0]).toMatchObject({ text: "parça1 parça2" });
  expect(lengths.length).toBe(2);
  for (const samples of lengths) expect(samples).toBeLessThanOrEqual(30 * 16000);
  voice.close();
});

it("ignores the assistant's own words heard through the microphone while it speaks", async () => {
  setup();
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 });
  backend.transcribe.mockResolvedValueOnce({
    text: "bugün hava çok güzel dışarı çıkmak için",
    language: "tr",
    inferenceMs: 1,
  });
  const events = { ...callbacks(), accept: vi.fn((binding) => binding) };
  const voice = new LocalVoice(events, "tr", { natural: true });
  await voice.connect();
  voice.speak("Bugün hava çok güzel, dışarı çıkmak için harika bir gün.");
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
  pushFrames(voicedFrame, 10);
  pushFrames(silence, 20);
  await vi.waitFor(() => expect(backend.transcribe).toHaveBeenCalledOnce());
  await settleSpeech();
  expect(events.accept).not.toHaveBeenCalled();
  expect(events.transcript).not.toHaveBeenCalled();
  voice.close();
});

it("lets the owner interrupt the assistant with different words", async () => {
  setup();
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 });
  backend.transcribe.mockResolvedValueOnce({
    text: "dur testleri çalıştır önce",
    language: "tr",
    inferenceMs: 1,
  });
  const events = { ...callbacks(), accept: vi.fn((binding) => binding) };
  const voice = new LocalVoice(events, "tr", { natural: true });
  await voice.connect();
  voice.speak("Bugün hava çok güzel, dışarı çıkmak için harika bir gün.");
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
  pushFrames(voicedFrame, 10);
  pushFrames(silence, 20);
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  voice.close();
});

it("keeps words the owner repeats after the reply has finished", async () => {
  setup();
  backend.transcribe.mockResolvedValueOnce({
    text: "bugün hava çok güzel dışarı çıkmak için",
    language: "tr",
    inferenceMs: 1,
  });
  const events = callbacks();
  const voice = new LocalVoice(events, "tr", { natural: true });
  await voice.connect();
  voice.speak("Bugün hava çok güzel, dışarı çıkmak için harika bir gün.");
  await settleSpeech();
  pushFrames(voicedFrame, 10);
  pushFrames(silence, 20);
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  voice.close();
});

it("keeps partial dictation silent during active playback and preserves earlier words past 20 s", async () => {
  setup();
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 });
  const events = { ...callbacks(), partial: vi.fn() };
  const voice = new LocalVoice(events, "tr", { natural: true });
  await voice.connect();
  voice.speak("Bugün hava çok güzel.");
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
  backend.transcribe.mockResolvedValueOnce({ text: "bugün hava", language: "tr", inferenceMs: 1 });
  pushFrames(voicedFrame, 20);
  await settleSpeech();
  expect(events.partial).not.toHaveBeenCalled();
  expect(events.transcript).not.toHaveBeenCalled();
  playback[0].onended();
  pushFrames(silence, 20);
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  events.partial.mockClear();
  events.transcript.mockClear();

  let carryCount = 0;
  backend.transcribe.mockImplementation((async (_lease: string, audio: string) => {
    const samples = atob(audio).length / 2;
    if (samples >= 18 * 16000) {
      carryCount++;
      return { text: "ilk bölüm devamı", language: "tr", inferenceMs: 1 };
    }
    return { text: carryCount ? "ikinci bölüm" : "ilk bölüm", language: "tr", inferenceMs: 1 };
  }) as never);
  pushFrames(voicedFrame, 20);
  await vi.waitFor(() =>
    expect(events.partial).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "ilk bölüm", final: false }),
    ),
  );
  pushFrames(voicedFrame, 310);
  await settleSpeech();
  pushFrames(voicedFrame, 20);
  await vi.waitFor(() =>
    expect(events.partial).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "ilk bölüm devamı ikinci bölüm", final: false }),
    ),
  );
  pushFrames(silence, 20);
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  expect(events.transcript.mock.calls[0][0]).toMatchObject({
    text: "ilk bölüm devamı ikinci bölüm",
  });
  voice.close();
});

it("keeps a newer speaking turn's partial when an older turn settles late", async () => {
  setup();
  const first = Promise.withResolvers<{ text: string; language: string; inferenceMs: number }>();
  backend.transcribe
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ text: "yeni konuşma", language: "tr", inferenceMs: 1 });
  const events = { ...callbacks(), partial: vi.fn() };
  const voice = new LocalVoice(events, "tr", undefined, undefined, { turnEndSilence: 0.6 });
  await voice.connect();
  pushFrames(voicedFrame, 3);
  pushFrames(silence, 10);
  pushFrames(voicedFrame, 20);
  first.resolve({ text: "eski konuşma", language: "tr", inferenceMs: 1 });
  await settleSpeech();
  pushFrames(voicedFrame, 1);
  await vi.waitFor(() =>
    expect(events.partial).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "yeni konuşma", final: false }),
    ),
  );
  voice.close();
});

it("intercepts an accepted transcript via consumeOwnerTranscript once without a model turn", async () => {
  setup();
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 });
  backend.transcribe.mockResolvedValue({ text: "Tam ekran yap", language: "tr", inferenceMs: 1 });
  const accept = vi.fn((binding) => ({ ...binding, sequence: binding.sequence + 1 }));
  const consumeOwnerTranscript = vi.fn(() => true);
  const events = { ...callbacks(), partial: vi.fn(), accept, consumeOwnerTranscript };
  const voice = new LocalVoice(events, "tr", { natural: true });
  await voice.connect();
  voice.speak("Devam eden yanıt.");
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  pushFrames(voicedFrame, 20);
  await vi.waitFor(() => expect(events.partial).toHaveBeenCalled());
  pushFrames(silence, 20);
  await vi.waitFor(() =>
    expect(consumeOwnerTranscript).toHaveBeenCalledExactlyOnceWith("Tam ekran yap"),
  );
  expect(accept).toHaveBeenCalledOnce();
  expect(playback[0].stop).toHaveBeenCalledOnce();
  expect(events.partial).toHaveBeenLastCalledWith(undefined);
  expect(events.transcript).not.toHaveBeenCalled();
  voice.close();
});

it("discards an unsubmitted speech fragment when playback begins with barge-in disabled", async () => {
  setup();
  backend.speechNext.mockResolvedValueOnce({ audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 });
  const events = { ...callbacks(), partial: vi.fn() };
  const voice = new LocalVoice(events, "tr", { natural: true }, undefined, {
    allowBargeIn: false,
  });
  await voice.connect();
  pushFrames(voicedFrame, 6);
  voice.speak("Dinle beni.");
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
  playback[0].onended();
  pushFrames(silence, 20);
  await settleSpeech();
  expect(backend.transcribe).not.toHaveBeenCalled();
  expect(events.transcript).not.toHaveBeenCalled();
  voice.close();
});

it.each([
  { label: "noise", text: "[cough]", intercept: false },
  { label: "echo", text: "bugün hava çok güzel dışarı çıkmak için", intercept: false },
  { label: "backchannel", text: "hı hı", intercept: true },
])(
  "pauses natural playback at local onset, holds through pending ASR, and resumes on $label",
  async ({ text, intercept }) => {
    setup();
    const chunk = { audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 };
    const secondChunk = Promise.withResolvers<any>();
    backend.speechNext.mockResolvedValueOnce(chunk).mockReturnValueOnce(secondChunk.promise);
    const pendingAsr = Promise.withResolvers<{
      text: string;
      language: string;
      inferenceMs: number;
    }>();
    backend.transcribe.mockReturnValueOnce(pendingAsr.promise);
    const events = {
      ...callbacks(),
      accept: vi.fn((binding) => binding),
      interceptTranscript: vi.fn(() => intercept),
    };
    const voice = new LocalVoice(events, "tr", { natural: true });
    await voice.connect();
    const delivered = vi.fn();
    voice.speak("Bugün hava çok güzel, dışarı çıkmak için harika bir gün.", false, delivered);
    await vi.waitFor(() => expect(playback).toHaveLength(1));
    Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
    const [input, output] = contexts;
    output.resume.mockClear();
    output.suspend.mockClear();

    pushFrames(voicedFrame, 10);
    expect(output.suspend).toHaveBeenCalledOnce();
    expect(input.suspend).not.toHaveBeenCalled();
    expect(playback[0].stop).not.toHaveBeenCalled();
    expect(backend.speechCancel).not.toHaveBeenCalled();

    // Capture stays live and finishes the turn into pending ASR without resuming output.
    pushFrames(silence, 20);
    expect(backend.transcribe).toHaveBeenCalledOnce();
    expect(output.resume).not.toHaveBeenCalled();
    expect(backend.speechCancel).not.toHaveBeenCalled();

    // Finishing the first stream and appending another natural sentence while yielded
    // must not resume the paused output clock.
    secondChunk.resolve({ done: true });
    backend.speak.mockResolvedValueOnce({ id: "speech-2" });
    backend.speechNext.mockResolvedValueOnce(chunk).mockResolvedValueOnce({ done: true });
    voice.speak("İkinci cümle.", true);
    await vi.waitFor(() => expect(playback).toHaveLength(2));
    expect(output.resume).not.toHaveBeenCalled();

    pendingAsr.resolve({ text, language: "tr", inferenceMs: 1 });
    await settleSpeech();
    expect(output.resume).toHaveBeenCalledOnce();
    expect(playback[0].stop).not.toHaveBeenCalled();
    expect(playback[1].stop).not.toHaveBeenCalled();
    expect(events.accept).not.toHaveBeenCalled();
    expect(events.transcript).not.toHaveBeenCalled();
    expect(delivered).not.toHaveBeenCalled();

    playback[0].onended();
    await settleSpeech();
    expect(delivered).toHaveBeenCalledOnce();
    voice.close();
  },
);

it("yields natural playback at onset and cancels only after accepted words", async () => {
  setup();
  const chunk = { audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 };
  backend.speechNext.mockResolvedValueOnce(chunk).mockResolvedValueOnce({ done: true });
  const pendingAsr = Promise.withResolvers<{
    text: string;
    language: string;
    inferenceMs: number;
  }>();
  backend.transcribe.mockReturnValueOnce(pendingAsr.promise);
  const events = {
    ...callbacks(),
    accept: vi.fn((binding) => ({ ...binding, sequence: 2 })),
  };
  const voice = new LocalVoice(events, "tr", { natural: true });
  await voice.connect();
  const delivered = vi.fn();
  voice.speak("Devam eden uzun yanıt.", false, delivered);
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
  const [, output] = contexts;
  output.resume.mockClear();
  output.suspend.mockClear();

  pushFrames(voicedFrame, 10);
  expect(output.suspend).toHaveBeenCalledOnce();
  expect(playback[0].stop).not.toHaveBeenCalled();
  expect(events.accept).not.toHaveBeenCalled();

  pushFrames(silence, 20);
  expect(backend.transcribe).toHaveBeenCalledOnce();
  expect(output.resume).not.toHaveBeenCalled();
  expect(playback[0].stop).not.toHaveBeenCalled();

  pendingAsr.resolve({ text: "Dur ve testleri çalıştır", language: "tr", inferenceMs: 1 });
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  expect(events.accept).toHaveBeenCalledWith({ sessionId: "a", sequence: 1 });
  expect(events.transcript).toHaveBeenCalledWith(
    expect.objectContaining({ text: "Dur ve testleri çalıştır" }),
    { sessionId: "a", sequence: 2 },
  );
  expect(playback[0].stop).toHaveBeenCalledOnce();
  expect(output.resume).toHaveBeenCalledOnce();

  // Stale playback completion after cancellation must not deliver a receipt.
  playback[0].onended();
  await settleSpeech();
  expect(delivered).not.toHaveBeenCalled();
  voice.close();
});

it.each([
  { label: "noise", text: "[cough]", intercept: false },
  { label: "echo", text: "bugün hava çok güzel dışarı çıkmak için", intercept: false },
  { label: "backchannel", text: "tamam", intercept: true },
])(
  "pauses browser speech at local onset, holds through pending ASR, and resumes on $label",
  async ({ text, intercept }) => {
    setup();
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        constructor(public text: string) {}
      },
    );
    speechSynthesis.getVoices = () =>
      [{ localService: true, lang: "tr-TR" }] as SpeechSynthesisVoice[];
    const pendingAsr = Promise.withResolvers<{
      text: string;
      language: string;
      inferenceMs: number;
    }>();
    backend.transcribe.mockReturnValueOnce(pendingAsr.promise);
    const events = {
      ...callbacks(),
      accept: vi.fn((binding) => binding),
      interceptTranscript: vi.fn(() => intercept),
    };
    const voice = new LocalVoice(events, "tr");
    await voice.connect();
    const delivered = vi.fn();
    expect(
      voice.speak("Bugün hava çok güzel, dışarı çıkmak için harika bir gün.", false, delivered),
    ).toBe(true);
    const first = vi.mocked(speechSynthesis.speak).mock.calls[0][0];
    first.onstart!({} as SpeechSynthesisEvent);
    vi.mocked(speechSynthesis.cancel).mockClear();
    vi.mocked(speechSynthesis.pause).mockClear();
    vi.mocked(speechSynthesis.resume).mockClear();

    pushFrames(voicedFrame, 10);
    expect(speechSynthesis.pause).toHaveBeenCalledOnce();
    expect(speechSynthesis.cancel).not.toHaveBeenCalled();

    // Appending another utterance while yielded must not resume the paused synthesizer.
    expect(voice.speak("Devamı burada.", true)).toBe(true);
    expect(speechSynthesis.resume).not.toHaveBeenCalled();

    pushFrames(silence, 20);
    expect(backend.transcribe).toHaveBeenCalledOnce();
    expect(speechSynthesis.resume).not.toHaveBeenCalled();

    pendingAsr.resolve({ text, language: "tr", inferenceMs: 1 });
    await settleSpeech();
    expect(speechSynthesis.resume).toHaveBeenCalledOnce();
    expect(speechSynthesis.cancel).not.toHaveBeenCalled();
    expect(events.accept).not.toHaveBeenCalled();
    expect(events.transcript).not.toHaveBeenCalled();
    expect(delivered).not.toHaveBeenCalled();

    first.onend!({} as SpeechSynthesisEvent);
    expect(delivered).toHaveBeenCalledOnce();
    voice.close();
  },
);

it("cancels paused browser speech only after accepted words and suppresses stale receipts", async () => {
  setup();
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      constructor(public text: string) {}
    },
  );
  speechSynthesis.getVoices = () =>
    [{ localService: true, lang: "tr-TR" }] as SpeechSynthesisVoice[];
  const pendingAsr = Promise.withResolvers<{
    text: string;
    language: string;
    inferenceMs: number;
  }>();
  backend.transcribe.mockReturnValueOnce(pendingAsr.promise);
  const events = { ...callbacks(), accept: vi.fn((binding) => ({ ...binding, sequence: 2 })) };
  const voice = new LocalVoice(events, "tr");
  await voice.connect();
  const delivered = vi.fn();
  expect(voice.speak("Uzun bir açıklama.", false, delivered)).toBe(true);
  const utterance = vi.mocked(speechSynthesis.speak).mock.calls[0][0];
  utterance.onstart!({} as SpeechSynthesisEvent);
  vi.mocked(speechSynthesis.cancel).mockClear();
  vi.mocked(speechSynthesis.pause).mockClear();
  vi.mocked(speechSynthesis.resume).mockClear();

  pushFrames(voicedFrame, 10);
  expect(speechSynthesis.pause).toHaveBeenCalledOnce();
  expect(speechSynthesis.cancel).not.toHaveBeenCalled();
  pushFrames(silence, 20);
  expect(speechSynthesis.cancel).not.toHaveBeenCalled();

  pendingAsr.resolve({ text: "Dur artık", language: "tr", inferenceMs: 1 });
  await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledOnce());
  expect(speechSynthesis.cancel).toHaveBeenCalledOnce();
  expect(speechSynthesis.paused).toBe(false);
  utterance.onend!({} as SpeechSynthesisEvent);
  expect(delivered).not.toHaveBeenCalled();
  voice.close();
});

it("yields rendered system speech through routed VoiceOutput and resumes on noise", async () => {
  setup();
  speechSynthesis.getVoices = () =>
    [{ localService: true, lang: "en-US" }] as SpeechSynthesisVoice[];
  const supported = vi.spyOn(systemSpeech, "shouldRenderSystemSpeech").mockReturnValue(true);
  const render = vi
    .spyOn(systemSpeech, "renderSystemSpeech")
    .mockResolvedValue(new ArrayBuffer(32));
  const pendingAsr = Promise.withResolvers<{
    text: string;
    language: string;
    inferenceMs: number;
  }>();
  backend.transcribe.mockReturnValueOnce(pendingAsr.promise);
  try {
    const events = callbacks();
    const voice = new LocalVoice(events, "en");
    await voice.connect();
    expect(voice.speak("Rendered reply")).toBe(true);
    await vi.waitFor(() => expect(playback).toHaveLength(1));
    Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
    const [, output] = contexts;
    output.suspend.mockClear();
    output.resume.mockClear();

    pushFrames(voicedFrame, 10);
    expect(output.suspend).toHaveBeenCalledOnce();
    pushFrames(silence, 20);
    expect(output.resume).not.toHaveBeenCalled();

    pendingAsr.resolve({ text: "[cough]", language: "en", inferenceMs: 1 });
    await settleSpeech();
    expect(output.resume).toHaveBeenCalledOnce();
    expect(playback[0].stop).not.toHaveBeenCalled();
    voice.close();
  } finally {
    supported.mockRestore();
    render.mockRestore();
  }
});

it("keeps playback paused while an older valid ASR is still pending and resumes once superseded", async () => {
  setup();
  const chunk = { audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 };
  backend.speechNext.mockResolvedValueOnce(chunk).mockResolvedValueOnce({ done: true });
  const pending: Array<
    ReturnType<
      typeof Promise.withResolvers<{ text: string; language: string; inferenceMs: number }>
    >
  > = [];
  for (let i = 0; i < 4; i++) {
    const deferred = Promise.withResolvers<{
      text: string;
      language: string;
      inferenceMs: number;
    }>();
    pending.push(deferred);
    backend.transcribe.mockReturnValueOnce(deferred.promise);
  }
  const events = {
    ...callbacks(),
    accept: vi.fn((binding) => binding),
    interceptTranscript: vi.fn((result) => result.text === "tamam"),
  };
  const voice = new LocalVoice(events, "tr", { natural: true });
  await voice.connect();
  voice.speak("Devam eden yanıt.");
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
  const [, output] = contexts;
  output.suspend.mockClear();
  output.resume.mockClear();

  // Two overlapping turns: rejecting the newer noise keeps playback paused for the older turn.
  for (let turn = 0; turn < 2; turn++) {
    pushFrames(voicedFrame, 10);
    pushFrames(silence, 20);
  }
  expect(output.suspend).toHaveBeenCalledOnce();
  pending[1].resolve({ text: "[cough]", language: "tr", inferenceMs: 1 });
  await settleSpeech();
  expect(output.resume).not.toHaveBeenCalled();
  pending[0].resolve({ text: "", language: "tr", inferenceMs: 1 });
  await settleSpeech();
  expect(output.resume).toHaveBeenCalledOnce();

  // A newer backchannel supersedes the older pending turn and resumes immediately.
  output.suspend.mockClear();
  output.resume.mockClear();
  for (let turn = 0; turn < 2; turn++) {
    pushFrames(voicedFrame, 10);
    pushFrames(silence, 20);
  }
  expect(output.suspend).toHaveBeenCalledOnce();
  pending[3].resolve({ text: "tamam", language: "tr", inferenceMs: 1 });
  await settleSpeech();
  expect(output.resume).toHaveBeenCalledOnce();
  pending[2].resolve({ text: "eski komut", language: "tr", inferenceMs: 1 });
  await settleSpeech();
  expect(events.accept).not.toHaveBeenCalled();
  expect(playback[0].stop).not.toHaveBeenCalled();
  voice.close();
});

it("resumes yielded playback on mute and disabling barge-in, and closes without resuming", async () => {
  setup();
  const chunk = { audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 };
  backend.speechNext.mockResolvedValueOnce(chunk).mockResolvedValueOnce({ done: true });
  const pendingAsr = Promise.withResolvers<{
    text: string;
    language: string;
    inferenceMs: number;
  }>();
  backend.transcribe.mockReturnValueOnce(pendingAsr.promise);
  const events = { ...callbacks(), accept: vi.fn((binding) => binding) };
  const voice = new LocalVoice(events, "tr", { natural: true });
  await voice.connect();
  voice.speak("Devam eden yanıt.");
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
  const [, output] = contexts;
  output.suspend.mockClear();
  output.resume.mockClear();

  // Mute during pending ASR resumes playback immediately and invalidates the pending turn.
  pushFrames(voicedFrame, 10);
  pushFrames(silence, 20);
  expect(output.suspend).toHaveBeenCalledOnce();
  voice.mute(true);
  expect(output.resume).toHaveBeenCalledOnce();
  voice.mute(false);
  expect(output.suspend).toHaveBeenCalledOnce();
  pendingAsr.resolve({ text: "dur", language: "tr", inferenceMs: 1 });
  await settleSpeech();
  expect(events.accept).not.toHaveBeenCalled();
  expect(playback[0].stop).not.toHaveBeenCalled();

  // Disabling barge-in while yielded resumes playback immediately.
  output.suspend.mockClear();
  output.resume.mockClear();
  pushFrames(voicedFrame, 10);
  expect(output.suspend).toHaveBeenCalledOnce();
  voice.configureConversation({ allowBargeIn: false });
  expect(output.resume).toHaveBeenCalledOnce();

  // Closing while yielded must not resume the paused output before closing it.
  voice.configureConversation({ allowBargeIn: true });
  output.suspend.mockClear();
  output.resume.mockClear();
  pushFrames(voicedFrame, 10);
  expect(output.suspend).toHaveBeenCalledOnce();
  voice.close();
  expect(output.resume).not.toHaveBeenCalled();
  expect(output.close).toHaveBeenCalledOnce();
});

it("does not fail queued natural playback as suspended during a long deliberate barge-in yield", async () => {
  setup();
  vi.useFakeTimers();
  const chunk = { audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 };
  backend.speechNext.mockResolvedValueOnce(chunk).mockResolvedValueOnce({ done: true });
  const events = callbacks();
  const voice = new LocalVoice(events, "tr", { natural: true, engine: "voxcpm2" });
  await voice.connect();
  voice.speak("Bekleyen yanıt.");
  await settleSpeech();
  expect(playback).toHaveLength(1);
  const [, output] = contexts;
  output.suspend.mockClear();
  output.resume.mockClear();

  pushFrames(voicedFrame, 10);
  expect(output.suspend).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(6_000);
  expect(events.error).not.toHaveBeenCalled();
  expect(playback[0].stop).not.toHaveBeenCalled();

  backend.transcribe.mockResolvedValueOnce({ text: "[cough]", language: "tr", inferenceMs: 1 });
  pushFrames(silence, 20);
  await settleSpeech();
  expect(output.resume).toHaveBeenCalledOnce();
  output.currentTime = 0.35;
  await vi.advanceTimersByTimeAsync(150);
  expect(events.playback).toHaveBeenLastCalledWith(true);
  voice.close();
});

it("keeps playback paused across incomplete Smart Turn pauses and resumes on empty endpoint", async () => {
  setup();
  backend.start.mockResolvedValueOnce({
    lease: "local",
    model: "small",
    device: "cuda",
    turn: true,
  } as any);
  const chunk = { audio: btoa("\0\0".repeat(1600)), sampleRate: 16000 };
  backend.speechNext.mockResolvedValueOnce(chunk).mockResolvedValueOnce({ done: true });
  backend.endpoint
    .mockResolvedValueOnce({ complete: false })
    .mockResolvedValueOnce({ text: "", language: "tr", inferenceMs: 1, complete: true });
  const events = callbacks();
  const voice = new LocalVoice(events, "tr", { natural: true });
  await voice.connect();
  voice.speak("Devam eden yanıt.");
  await vi.waitFor(() => expect(playback).toHaveLength(1));
  Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
  const [, output] = contexts;
  output.suspend.mockClear();
  output.resume.mockClear();

  pushFrames(voicedFrame, 10);
  expect(output.suspend).toHaveBeenCalledOnce();
  pushFrames(silence, 4);
  await vi.waitFor(() => expect(backend.endpoint).toHaveBeenCalledTimes(1));
  await settleSpeech();
  expect(output.resume).not.toHaveBeenCalled();

  pushFrames(voicedFrame, 4);
  pushFrames(silence, 4);
  await vi.waitFor(() => expect(backend.endpoint).toHaveBeenCalledTimes(2));
  await settleSpeech();
  expect(output.resume).toHaveBeenCalledOnce();
  expect(playback[0].stop).not.toHaveBeenCalled();
  voice.close();
});

it("closes paused browser speech without resuming it first", async () => {
  setup();
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      constructor(public text: string) {}
    },
  );
  speechSynthesis.getVoices = () =>
    [{ localService: true, lang: "tr-TR" }] as SpeechSynthesisVoice[];
  const voice = new LocalVoice(callbacks(), "tr");
  await voice.connect();
  voice.speak("Kapanırken duraklatılmış yanıt.");
  const utterance = vi.mocked(speechSynthesis.speak).mock.calls[0][0];
  utterance.onstart!({} as SpeechSynthesisEvent);
  vi.mocked(speechSynthesis.cancel).mockClear();
  vi.mocked(speechSynthesis.pause).mockClear();
  vi.mocked(speechSynthesis.resume).mockClear();

  pushFrames(voicedFrame, 10);
  expect(speechSynthesis.pause).toHaveBeenCalledOnce();
  voice.close();
  expect(speechSynthesis.cancel).toHaveBeenCalledOnce();
  expect(speechSynthesis.resume).not.toHaveBeenCalled();
});

it("keeps a replaced output paused while local speech is still pending and resumes on noise", async () => {
  const { voice, delivered } = await playOnStuckOutput();
  const pendingAsr = Promise.withResolvers<{
    text: string;
    language: string;
    inferenceMs: number;
  }>();
  backend.transcribe.mockReturnValueOnce(pendingAsr.promise);
  try {
    Reflect.apply(Reflect.get(voice, "setPlayback"), voice, [true]);
    pushFrames(voicedFrame, 10);
    expect(contexts[1].suspend).toHaveBeenCalledOnce();
    pushFrames(silence, 20);
    expect(backend.transcribe).toHaveBeenCalledOnce();

    // Stuck speaker switch replaces the output while ASR is still pending.
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS + 10);
    expect(contexts).toHaveLength(3);
    expect(contexts[2].suspend).toHaveBeenCalledOnce();

    contexts[2].resume.mockClear();
    pendingAsr.resolve({ text: "[cough]", language: "en", inferenceMs: 1 });
    await settleSpeech();
    expect(contexts[2].resume).toHaveBeenCalledOnce();
    for (const source of playback.slice(2)) source.onended();
    await settleSpeech();
    expect(delivered).toHaveBeenCalledOnce();
  } finally {
    voice.close();
    localStorage.removeItem("bycoda.voice");
  }
});
