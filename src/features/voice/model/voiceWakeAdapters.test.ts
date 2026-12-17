// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import captureSource from "./voiceCapture.js?raw";
import { VAD_TUNING } from "../../../shared/model/voice-realtime/voiceVad";
const backend = vi.hoisted(() => ({
  start: vi.fn(),
  release: vi.fn().mockResolvedValue(undefined),
  keepAlive: vi.fn().mockResolvedValue(undefined),
  transcribe: vi.fn(),
}));
vi.mock("./localVoiceClient", () => ({ localVoiceBackend: backend }));
vi.mock("./microphoneAccess", async (original) => ({
  ...(await original<typeof import("./microphoneAccess")>()),
  openMicrophone: async () => ({ getTracks: () => [{ stop }] }),
}));
const stop = vi.fn();
it("batches only sustained wake silence and delivers pre-roll before the first loud frame", () => {
  const messages: Array<ArrayBuffer | ArrayBuffer[]> = [];
  const Processor = runInNewContext(captureSource, {
    AudioWorkletProcessor: class {
      port = { postMessage: (data: ArrayBuffer | ArrayBuffer[]) => messages.push(data) };
    },
    registerProcessor: (_name: string, processor: unknown) => processor,
  });
  const wake = new Processor({ processorOptions: { wakeQuietPeak: VAD_TUNING.minRms } });
  const quiet = new Float32Array(1024).fill(0.001);
  for (let i = 0; i < 20; i++) wake.process([[quiet]]);
  expect(messages).toHaveLength(11);
  const loud = new Float32Array(1024).fill(0.5);
  wake.process([[loud]]);
  expect(messages.flat().map((data) => new Int16Array(data)[0])).toEqual([
    ...Array(20).fill(32),
    16383,
  ]);
  messages.length = 0;
  const dictation = new Processor();
  for (let i = 0; i < 20; i++) dictation.process([[quiet]]);
  expect(messages).toHaveLength(20);
});
import { localWakeDeps } from "./voiceWakeAdapters";
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
it("uses the configured wake phrase and explicit voice language only for the listening lease", async () => {
  backend.start.mockResolvedValueOnce({ lease: "wake" });
  backend.transcribe.mockResolvedValueOnce({ text: "Hey Arif" });
  const deps = localWakeDeps({
    config: { natural: false },
    phrase: "Hey Arif",
    language: "tr",
    languageLock: "tr",
  });
  await expect(deps.recognize("clip")).resolves.toBe("Hey Arif");
  expect(backend.start).toHaveBeenCalledWith({ natural: false, wakePhrase: "Hey Arif" }, true);
  expect(backend.transcribe).toHaveBeenCalledWith("wake", "clip", "tr", "tr");
  deps.closeRecognizer();
});

it("lets the Host unload after silence, then reacquires on the next phrase", async () => {
  vi.useFakeTimers();
  backend.start.mockResolvedValueOnce({ lease: "first" }).mockResolvedValueOnce({ lease: "next" });
  backend.transcribe.mockResolvedValue({ text: "hello" });
  const deps = localWakeDeps({ config: {} });
  await deps.recognize("pcm");
  await vi.advanceTimersByTimeAsync(45000);
  await deps.recognize("pcm");
  await vi.advanceTimersByTimeAsync(45000);
  expect(backend.release).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(16000);
  expect(backend.release).toHaveBeenCalledExactlyOnceWith("first");
  await deps.recognize("pcm");
  expect(backend.start).toHaveBeenCalledTimes(2);
  deps.closeRecognizer();
});

it("does not release a wake lease while transcription is still in flight", async () => {
  vi.useFakeTimers();
  backend.start.mockResolvedValueOnce({ lease: "busy" });
  let finish!: (result: { text: string }) => void;
  backend.transcribe.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const deps = localWakeDeps({ config: {} });
  const result = deps.recognize("pcm");
  await vi.advanceTimersByTimeAsync(90_000);
  expect(backend.release).not.toHaveBeenCalled();
  finish({ text: "hello" });
  await expect(result).resolves.toBe("hello");
  deps.closeRecognizer();
  await vi.advanceTimersByTimeAsync(90_000);
  expect(backend.release).toHaveBeenCalledExactlyOnceWith("busy");
});

it("releases rejected transcription and clears heartbeat", async () => {
  vi.useFakeTimers();
  backend.start.mockResolvedValue({ lease: "one" });
  backend.transcribe.mockRejectedValue(new Error("ASR failed"));
  const deps = localWakeDeps({ config: {} });
  await expect(deps.recognize("pcm")).rejects.toThrow("ASR failed");
  await Promise.resolve();
  expect(backend.release).toHaveBeenCalledWith("one");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(backend.keepAlive).not.toHaveBeenCalled();
  deps.closeRecognizer();
  expect(backend.release).toHaveBeenCalledTimes(1);
});
it("stop during acquisition releases once without transcription or heartbeat", async () => {
  vi.useFakeTimers();
  let finish!: (value: { lease: string }) => void;
  backend.start.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const deps = localWakeDeps({ config: {} });
  const result = deps.recognize("pcm");
  deps.closeRecognizer();
  finish({ lease: "late" });
  await expect(result).rejects.toThrow("Wake listening stopped.");
  await Promise.resolve();
  expect(backend.release).toHaveBeenCalledExactlyOnceWith("late");
  expect(backend.transcribe).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(backend.keepAlive).not.toHaveBeenCalled();
});

it("stops heartbeating an expired wake lease and starts fresh for the next phrase", async () => {
  vi.useFakeTimers();
  backend.start.mockResolvedValueOnce({ lease: "old" }).mockResolvedValueOnce({ lease: "new" });
  backend.transcribe.mockResolvedValue({ text: "speech" });
  backend.keepAlive.mockRejectedValueOnce(new Error("Voice connection expired."));
  const deps = localWakeDeps({ config: {} });
  try {
    await expect(deps.recognize("first")).resolves.toBe("speech");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(backend.keepAlive).toHaveBeenCalledExactlyOnceWith("old");
    expect(backend.release).toHaveBeenCalledExactlyOnceWith("old");
    await expect(deps.recognize("second")).resolves.toBe("speech");
    expect(backend.transcribe).toHaveBeenLastCalledWith("new", "second", undefined, undefined);
  } finally {
    deps.closeRecognizer();
  }
});
it.each(["resume", "worklet"])("closes tracks and context after %s failure", async (phase) => {
  const close = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "suspended";
      close = close;
      resume =
        phase === "resume"
          ? vi.fn().mockRejectedValue(new Error("setup"))
          : vi.fn().mockResolvedValue(undefined);
      audioWorklet = { addModule: vi.fn().mockRejectedValue(new Error("setup")) };
    },
  );
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn() },
  });
  await expect(
    localWakeDeps({ config: {} }).openCapture(() => {}, new AbortController().signal),
  ).rejects.toThrow("setup");
  expect(stop).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
});

it.each(["supported", "rejected", "throws"])(
  "keeps capture working with a %s silent sink",
  async (mode) => {
    const setSinkId = vi.fn(() => {
      if (mode === "throws") throw new TypeError("Unsupported sink");
      if (mode === "rejected") return Promise.reject(new Error("Unavailable"));
      return Promise.resolve();
    });
    const close = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "AudioContext",
      class {
        sampleRate = 16000;
        state = "running";
        destination = {};
        setSinkId = setSinkId;
        close = close;
        resume = vi.fn().mockResolvedValue(undefined);
        audioWorklet = { addModule: vi.fn().mockResolvedValue(undefined) };
        createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
      },
    );
    vi.stubGlobal(
      "AudioWorkletNode",
      class {
        port = { onmessage: null };
        connect = vi.fn();
        disconnect = vi.fn();
      },
    );
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn() },
    });
    const capture = await localWakeDeps({ config: {} }).openCapture(
      () => {},
      new AbortController().signal,
    );
    expect(setSinkId).toHaveBeenCalledWith({ type: "none" });
    capture.close();
    expect(close).toHaveBeenCalledTimes(1);
  },
);
