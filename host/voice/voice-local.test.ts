import { afterEach, describe, expect, it, vi } from "vitest";

const spawnOverride = vi.hoisted(() => ({ child: undefined as unknown }));
vi.mock("../execution/spawn-worker", async (importActual) => {
  const actual = await importActual<typeof import("../execution/spawn-worker")>();
  return {
    ...actual,
    spawnOffMainThread: (...args: Parameters<typeof actual.spawnOffMainThread>) =>
      spawnOverride.child ?? actual.spawnOffMainThread(...args),
  };
});
import {
  DICTATION_WARM_MS,
  LOCAL_REQUEST_TIMEOUT_MS,
  LOCAL_WORKER_UNRESPONSIVE_MS,
  LocalVoiceService,
  validateVoiceAudio,
  VOICE_CONVERSATION_WITHOUT_SPEECH,
} from "./voice-local";
import * as gpuDetection from "./voice-gpu";
import * as runtime from "./voice-runtime";
import { perfMetrics } from "../diagnostics/perf-metrics";
import { runWithRequestTrace, startRequestTrace } from "../diagnostics/request-trace";

function startInternals(service: LocalVoiceService) {
  return service as unknown as {
    ensureWorker: () => Promise<{ model: string; device: string; turn: boolean }>;
    speech: { start: (config: unknown) => Promise<void> };
  };
}
const workerInfo = { model: "small", device: "cpu", turn: false };
const metricCount = (name: string) =>
  perfMetrics.snapshot().metrics.find((metric) => metric.name === name)?.count ?? 0;

it("logs only phase timings and the Host trace when voice startup is slow", async () => {
  vi.useFakeTimers();
  const service = new LocalVoiceService();
  const inspect = vi.spyOn(runtime, "inspectVoiceRuntime").mockResolvedValue({
    ready: true,
    missing: [],
    python: "private-python-path",
  });
  const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const trace = startRequestTrace("ws");
  vi.spyOn(startInternals(service), "ensureWorker").mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve(workerInfo), 5500)),
  );
  try {
    const starting = runWithRequestTrace(trace, () => service.start({ natural: false }, true));
    await vi.advanceTimersByTimeAsync(5500);
    await expect(starting).resolves.toMatchObject({ model: workerInfo.model });
    const line = write.mock.calls
      .map(([value]) => String(value))
      .find((value) => value.includes("local voice startup"));
    expect(line).toContain(`traceId=${trace.id}`);
    expect(line).toContain("probeOutcome=ready");
    expect(line).toContain("recognizerMs=5500");
    expect(line).toContain("speechOutcome=skipped");
    expect(line).not.toContain("private-python-path");
  } finally {
    service.close();
    inspect.mockRestore();
    write.mockRestore();
    vi.useRealTimers();
  }
});

it.each([
  [true, "Dictation"],
  [false, "Voice assistant"],
])(
  "points missing setup to the right page (recognition only: %s)",
  async (recognitionOnly, page) => {
    const service = new LocalVoiceService();
    const inspect = vi
      .spyOn(runtime, "inspectVoiceRuntime")
      .mockResolvedValue({ ready: false, missing: ["Whisper model"] });
    try {
      await expect(service.start({ natural: false }, recognitionOnly)).rejects.toThrow(
        `Open Settings > ${page}. Choose Locate files`,
      );
    } finally {
      inspect.mockRestore();
      service.close();
    }
  },
);

it("loads CPU speech alongside the recognizer", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = startInternals(service);
  let finishWorker!: (value: typeof workerInfo) => void;
  vi.spyOn(internals, "ensureWorker").mockReturnValue(
    new Promise((resolve) => {
      finishWorker = resolve;
    }),
  );
  const speech = vi.spyOn(internals.speech, "start").mockResolvedValue();
  try {
    const starting = service.start({ natural: true });
    await vi.waitFor(() => expect(speech).toHaveBeenCalledOnce());
    finishWorker(workerInfo);
    await expect(starting).resolves.toMatchObject({ model: "small" });
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("keeps GPU speech behind the recognizer so both never allocate at once", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python", ttsPath: "tts" });
  const internals = startInternals(service);
  let finishWorker!: (value: typeof workerInfo) => void;
  const worker = vi.spyOn(internals, "ensureWorker").mockReturnValue(
    new Promise((resolve) => {
      finishWorker = resolve;
    }),
  );
  const speech = vi.spyOn(internals.speech, "start").mockResolvedValue();
  try {
    const starting = service.start({ natural: true, engine: "voxcpm2" });
    await vi.waitFor(() => expect(worker).toHaveBeenCalledOnce());
    expect(speech).not.toHaveBeenCalled();
    finishWorker(workerInfo);
    await starting;
    expect(speech).toHaveBeenCalledOnce();
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("grants no lease and unloads when speech fails during a parallel start", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = startInternals(service);
  vi.spyOn(internals, "ensureWorker").mockResolvedValue(workerInfo);
  vi.spyOn(internals.speech, "start").mockRejectedValue(new Error("speech failed"));
  const close = vi.spyOn(service, "close");
  try {
    await expect(service.start({ natural: true })).rejects.toThrow("speech failed");
    expect(close).toHaveBeenCalled();
    expect(service.isActive).toBe(false);
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("reuses the wake readiness check for the matching recognizer only", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  vi.spyOn(startInternals(service), "ensureWorker").mockResolvedValue(workerInfo);
  try {
    await service.inspect({ natural: false });
    await service.start({ natural: false, idleUnloadMinutes: 5 }, true);
    expect(inspect).toHaveBeenCalledOnce();
    service.close();
    await service.start({ natural: false, device: "cpu" }, true);
    expect(inspect).toHaveBeenCalledTimes(2);
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("reuses a ready probe until startup fails or the installation changes", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = startInternals(service);
  const worker = vi.spyOn(internals, "ensureWorker").mockResolvedValue(workerInfo);
  try {
    await service.start({ natural: false });
    service.close();
    await service.start({ natural: false });
    service.close();
    expect(inspect).toHaveBeenCalledOnce();

    worker.mockRejectedValueOnce(new Error("worker failed"));
    await expect(service.start({ natural: false })).rejects.toThrow("worker failed");
    await service.start({ natural: false });
    service.close();
    expect(inspect).toHaveBeenCalledTimes(2);

    service.forgetRuntime();
    await service.start({ natural: false });
    expect(inspect).toHaveBeenCalledTimes(3);
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("records inspect, worker and speech phases only for work a start performs", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = startInternals(service);
  const before = ["inspect", "worker", "speech"].map((part) =>
    metricCount(`voice.local.start.${part}`),
  );
  vi.spyOn(internals, "ensureWorker").mockResolvedValue(workerInfo);
  vi.spyOn(internals.speech, "start").mockResolvedValue();
  try {
    await service.start({ natural: true });
    expect(
      ["inspect", "worker", "speech"].map((part) => metricCount(`voice.local.start.${part}`)),
    ).toEqual(before.map((count) => count + 1));
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("waits for GPU detection during start only when the owner requires the GPU", async () => {
  const detect = vi.spyOn(gpuDetection, "detectNvidiaGpu").mockResolvedValue(undefined);
  try {
    await runtime.inspectVoiceRuntime({ python: "bycoda-missing-python" }, { readinessOnly: true });
    expect(detect).not.toHaveBeenCalled();
    const required = await runtime.inspectVoiceRuntime(
      { python: "bycoda-missing-python", device: "gpu" },
      { readinessOnly: true },
    );
    expect(detect).toHaveBeenCalledOnce();
    expect(required.missing).toContain("NVIDIA GPU");
  } finally {
    detect.mockRestore();
  }
});

it("makes an explicit Whisper selection exact and rejects model paths as IDs", () => {
  expect(runtime.voiceRuntimeConfig({ whisperModel: "small", whisperExact: false })).toEqual({
    whisperModel: "small",
    whisperExact: true,
  });
  expect(runtime.voiceRuntimeConfig({ whisperModel: "turbo" })).toMatchObject({
    whisperModel: "turbo",
    whisperExact: true,
  });
  expect(() => runtime.voiceRuntimeConfig({ whisperModel: "../../custom" })).toThrow(
    "Invalid voice model selection.",
  );
});

it("does not expire a live lease because the wall clock jumps forward", async () => {
  vi.useFakeTimers();
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = service as unknown as { ensureWorker: () => Promise<unknown> };
  vi.spyOn(internals, "ensureWorker").mockResolvedValue({ model: "small", device: "cpu" });
  try {
    const { lease } = await service.start({ natural: false });
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(() => service.keepAlive(lease)).not.toThrow();
    await vi.advanceTimersByTimeAsync(105_000);
    expect(() => service.keepAlive(lease)).toThrow("expired");
  } finally {
    inspect.mockRestore();
    service.close();
    vi.useRealTimers();
  }
});
it("validates bounded PCM16 and language before starting any worker", () => {
  const audio = Buffer.alloc(6400).toString("base64");
  expect(validateVoiceAudio(audio, "tr")).toEqual({ audio, language: "tr" });
  for (const invalid of [
    "",
    "../../shell",
    Buffer.alloc(6401).toString("base64"),
    "A".repeat(1_280_004),
  ])
    expect(() => validateVoiceAudio(invalid, "tr")).toThrow();
  expect(() => validateVoiceAudio(audio, "tr;command")).toThrow();
});
it("rejects transcription without a lease and releases idempotently", async () => {
  const service = new LocalVoiceService();
  await expect(
    service.transcribe("unknown", Buffer.alloc(6400).toString("base64")),
  ).rejects.toThrow("expired");
  expect(service.release("unknown")).toEqual({ released: true });
  service.close();
});

it("counts a pending voice preflight as active before any worker starts", async () => {
  const service = new LocalVoiceService();
  let finish!: (value: runtime.VoiceRuntimeStatus) => void;
  const inspect = vi.spyOn(runtime, "inspectVoiceRuntime").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  try {
    expect(service.isActive).toBe(false);
    const starting = service.start({ natural: false });
    expect(service.isActive).toBe(true);
    finish({ ready: false, missing: ["Whisper model"] });
    await expect(starting).rejects.toThrow("incomplete");
    expect(service.isActive).toBe(false);
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("shares the recognizer for dictation without loading natural speech", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python", ttsPath: "tts" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    speech: { start: (config: unknown) => Promise<void> };
  };
  vi.spyOn(internals, "ensureWorker").mockResolvedValue({ model: "small", device: "cuda" });
  const speech = vi.spyOn(internals.speech, "start").mockResolvedValue();
  try {
    const dictation = await service.start({ natural: true }, true);
    expect(speech).not.toHaveBeenCalled();
    // The companion can join the same runtime afterwards and loads speech then.
    const companion = await service.start({ natural: true });
    expect(speech).toHaveBeenCalledOnce();
    expect(dictation.lease).not.toBe(companion.lease);
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("marks a selected model path as exact while keeping automatic detection automatic", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python", whisperPath: "owned/small" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    runtime: runtime.VoiceRuntimeConfig;
  };
  vi.spyOn(internals, "ensureWorker").mockResolvedValue({ model: "small", device: "cpu" });
  try {
    await service.start({ whisperPath: "owned/small", whisperExact: true }, true);
    expect(internals.runtime.whisperExact).toBe(true);
    service.close();
    await service.start({}, true);
    expect(internals.runtime.whisperExact).toBeUndefined();
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("shares a running companion recognizer when only dictation idle timeout differs", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    loading?: Promise<unknown>;
  };
  vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.loading = Promise.resolve({ model: "small", device: "cpu", turn: false });
    return { model: "small", device: "cpu", turn: false };
  });
  try {
    await service.start({ natural: false });
    await expect(
      service.start({ natural: false, idleUnloadMinutes: 1 }, true),
    ).resolves.toMatchObject({ model: "small" });
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("keeps the recognizer warm after dictation, reuses it and unloads after the grace period", async () => {
  vi.useFakeTimers();
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    child?: unknown;
  };
  const worker = vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.child = { kill: () => {} };
    (service as unknown as { loading: Promise<unknown> }).loading = Promise.resolve();
    return { model: "small", device: "cuda" };
  });
  const close = vi.spyOn(service, "close");
  try {
    const first = await service.start({ natural: false }, true);
    service.release(first.lease);
    expect(close).not.toHaveBeenCalled();
    // Kept warm without users: setup is not blocked by it.
    expect(service.isActive).toBe(false);
    const second = await service.start({ natural: false }, true);
    // The loaded recognizer is reused without probing the installation again.
    expect(inspect).toHaveBeenCalledOnce();
    expect(worker).toHaveBeenCalledTimes(2);
    expect(service.isActive).toBe(true);
    service.release(second.lease);
    vi.advanceTimersByTime(DICTATION_WARM_MS - 1);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    inspect.mockRestore();
    close.mockRestore();
    (internals as { child?: unknown }).child = undefined;
    service.close();
    vi.useRealTimers();
  }
});

it("honors the configured idle timeout, including immediate unload", async () => {
  vi.useFakeTimers();
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = service as unknown as { ensureWorker: () => Promise<unknown>; child?: unknown };
  vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.child = { kill: () => {} };
    return { model: "small", device: "cpu" };
  });
  const close = vi.spyOn(service, "close");
  try {
    const first = await service.start({ idleUnloadMinutes: 1 }, true);
    service.release(first.lease);
    vi.advanceTimersByTime(59_999);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(close).toHaveBeenCalledTimes(1);
    const second = await service.start({ idleUnloadMinutes: 0 }, true);
    service.release(second.lease);
    expect(close).toHaveBeenCalledTimes(2);
    expect(() => runtime.voiceRuntimeConfig({ idleUnloadMinutes: -1 })).toThrow(
      "Invalid dictation idle timeout",
    );
    expect(() => runtime.voiceRuntimeConfig({ idleUnloadMinutes: 121 })).toThrow(
      "Invalid dictation idle timeout",
    );
  } finally {
    inspect.mockRestore();
    close.mockRestore();
    internals.child = undefined;
    service.close();
    vi.useRealTimers();
  }
});

it("ignores a stale release while the replacement recognizer is starting", async () => {
  const service = new LocalVoiceService();
  const ready = Promise.withResolvers<{ model: string; device: string; turn: boolean }>();
  const kill = vi.fn();
  const internals = service as unknown as {
    ensureWorker: () => typeof ready.promise;
    child?: unknown;
  };
  vi.spyOn(internals, "ensureWorker").mockImplementation(() => {
    internals.child = { kill };
    return ready.promise;
  });
  try {
    const start = service.start(undefined, true);
    service.release("lease-from-the-previous-host");
    ready.resolve({ model: "small", device: "cpu", turn: false });
    await expect(start).resolves.toMatchObject({ model: "small" });
    expect(kill).not.toHaveBeenCalled();
  } finally {
    service.close();
  }
});

it("keeps no lease for starts whose callers gave up during a cold load", async () => {
  vi.useFakeTimers();
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    child?: unknown;
    leases: Map<string, number>;
    loading?: Promise<unknown>;
  };
  const loaded = Promise.withResolvers<{ model: string; device: string; turn: boolean }>();
  vi.spyOn(internals, "ensureWorker").mockImplementation(() => {
    internals.child = { kill: () => {} };
    internals.loading = loaded.promise;
    return loaded.promise;
  });
  const close = vi.spyOn(service, "close");
  try {
    const first = startRequestTrace("ws");
    const second = startRequestTrace("ws");
    const startWith = (trace: typeof first) =>
      runWithRequestTrace(trace, () => service.start({ natural: false }, true));
    const starts = [startWith(first)];
    await vi.advanceTimersByTimeAsync(3_000);
    starts.push(startWith(second));
    await vi.advanceTimersByTimeAsync(5_000);
    // Both callers went away while the recognizer was still loading.
    first.outcome = "cancelled";
    second.outcome = "disconnected";
    loaded.resolve(workerInfo);
    await Promise.all(starts);
    expect(internals.leases.size).toBe(0);
    // Dictation leaves the loaded recognizer warm for the caller's retry, not in use.
    expect(close).not.toHaveBeenCalled();
    expect(service.isActive).toBe(false);
    const log = write.mock.calls.map(([value]) => String(value)).join("");
    expect(log).toContain("outcome=abandoned");
    const retry = await service.start({ natural: false }, true);
    expect(internals.leases.has(retry.lease)).toBe(true);
    expect(inspect).toHaveBeenCalledOnce();
  } finally {
    inspect.mockRestore();
    write.mockRestore();
    close.mockRestore();
    internals.child = undefined;
    service.close();
    vi.useRealTimers();
  }
});

it("unloads a conversation runtime whose only caller gave up while it loaded", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    child?: unknown;
    leases: Map<string, number>;
  };
  vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.child = { kill: () => {} };
    return workerInfo;
  });
  const close = vi.spyOn(service, "close");
  const trace = startRequestTrace("ws");
  trace.outcome = "cancelled";
  try {
    await runWithRequestTrace(trace, () => service.start({ natural: false }));
    expect(internals.leases.size).toBe(0);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    inspect.mockRestore();
    close.mockRestore();
    internals.child = undefined;
    service.close();
  }
});

it("unloads at once when the voice companion releases the last connection", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = service as unknown as { ensureWorker: () => Promise<unknown>; child?: unknown };
  vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.child = { kill: () => {} };
    return { model: "small", device: "cuda" };
  });
  const close = vi.spyOn(service, "close");
  try {
    const companion = await service.start({ natural: false });
    service.release(companion.lease);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    inspect.mockRestore();
    close.mockRestore();
    internals.child = undefined;
    service.close();
  }
});

it.each([
  { natural: false, patch: { device: "cpu" }, reload: true },
  {
    natural: false,
    patch: { engine: "elevenlabs", voiceId: "changed", ttsPath: "/unused" },
    reload: false,
  },
  {
    natural: true,
    patch: { engine: "elevenlabs", voiceId: "changed", ttsPath: "/unused" },
    reload: false,
  },
])(
  "matches warm dictation by recognizer settings (natural=$natural, reload=$reload)",
  async ({ natural, patch, reload }) => {
    const service = new LocalVoiceService();
    const inspect = vi
      .spyOn(runtime, "inspectVoiceRuntime")
      .mockResolvedValue({ ready: true, missing: [], python: "python" });
    const internals = service as unknown as {
      ensureWorker: () => Promise<unknown>;
      child?: unknown;
    };
    vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
      internals.child = { kill: () => {} };
      (service as unknown as { loading: Promise<unknown> }).loading = Promise.resolve();
      return { model: "small", device: "cuda" };
    });
    const close = vi.spyOn(service, "close");
    try {
      const first = await service.start({ natural, device: "gpu" }, true);
      service.release(first.lease);
      expect(close).not.toHaveBeenCalled();
      const second = await service.start({ natural, device: "gpu", ...patch }, true);
      expect(second.lease).not.toBe(first.lease);
      expect(close).toHaveBeenCalledTimes(reload ? 1 : 0);
      expect(inspect).toHaveBeenCalledTimes(reload ? 2 : 1);
    } finally {
      inspect.mockRestore();
      close.mockRestore();
      internals.child = undefined;
      service.close();
    }
  },
);

it("reuses warm recognizer across wake and dictation defaults and coalesces concurrent probes", async () => {
  const service = new LocalVoiceService();
  const gate = Promise.withResolvers<runtime.VoiceRuntimeStatus>();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockReturnValueOnce(gate.promise)
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    child?: unknown;
  };
  vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.child = { kill: () => {} };
    (service as unknown as { loading: Promise<unknown> }).loading = Promise.resolve(workerInfo);
    return workerInfo;
  });
  const close = vi.spyOn(service, "close");
  try {
    // Two concurrent cold starts with equivalent installation settings coalesce into one probe.
    const a = service.start({ natural: false }, true);
    const b = service.start({ natural: false }, true);
    await vi.waitFor(() => expect(inspect).toHaveBeenCalledTimes(1));
    gate.resolve({ ready: true, missing: [], python: "python" });
    const [first, second] = await Promise.all([a, b]);
    expect(inspect).toHaveBeenCalledTimes(1);
    service.release(first.lease);
    service.release(second.lease);
    expect(close).not.toHaveBeenCalled();

    // Dictation with default auto/silenceFilter or natural=true reuses the warm Whisper worker.
    const dictationAuto = await service.start(
      { natural: false, dictationLanguage: "auto", dictationSilenceFilter: true },
      true,
    );
    service.release(dictationAuto.lease);
    const dictationNatural = await service.start({ natural: true }, true);
    service.release(dictationNatural.lease);
    expect(close).not.toHaveBeenCalled();
    expect(inspect).toHaveBeenCalledTimes(1);
  } finally {
    inspect.mockRestore();
    close.mockRestore();
    internals.child = undefined;
    service.close();
  }
});

it("names why a start was refused in the startup log", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python", ttsPath: "tts" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    loading?: Promise<unknown>;
    speech: { start: (config: unknown) => Promise<void> };
  };
  vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.loading = Promise.resolve(workerInfo);
    return workerInfo;
  });
  vi.spyOn(internals.speech, "start").mockResolvedValue();
  const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const startupLines = () =>
    write.mock.calls
      .map(([value]) => String(value))
      .filter((value) => value.includes("local voice startup"));
  try {
    await service.start({ natural: true, voiceId: "F1" }, true);
    await expect(service.start({ natural: true, voiceId: "M2" }, true)).rejects.toThrow(
      "Voice settings changed.",
    );
    expect(startupLines().at(-1)).toContain("reason=settings-changed");
    await expect(service.start({ natural: "invalid" })).rejects.toThrow();
    expect(startupLines().at(-1)).toContain("reason=config-invalid");
  } finally {
    service.close();
    inspect.mockRestore();
    write.mockRestore();
  }
});

// The phone read "the computer is not ready" whenever the desktop already ran voice with other settings.
it("lets the phone join a runtime loaded with other settings while desktop windows stay refused", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python", ttsPath: "tts" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    loading?: Promise<unknown>;
    runtime: runtime.VoiceRuntimeConfig;
    speech: { start: (config: unknown) => Promise<void> };
  };
  vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.loading = Promise.resolve(workerInfo);
    return workerInfo;
  });
  const speech = vi.spyOn(internals.speech, "start").mockResolvedValue();
  try {
    const desktop = await service.start(
      { natural: true, voiceId: "F1", idleUnloadMinutes: 7 },
      true,
    );
    const phoneConfig = { natural: true, voiceId: "M2", idleUnloadMinutes: 1 };
    await expect(service.start(phoneConfig, true)).rejects.toThrow("Voice settings changed.");
    const listening = await service.start(phoneConfig, true, { joinLoaded: true });
    const speaking = await service.start(phoneConfig, false, { joinLoaded: true });
    expect(new Set([desktop.lease, listening.lease, speaking.lease]).size).toBe(3);
    // The desktop's runtime, voice and idle timeout stay as the desktop chose them.
    expect(internals.runtime).toMatchObject({ voiceId: "F1", idleUnloadMinutes: 7 });
    expect(speech).toHaveBeenCalledOnce();
    expect(speech.mock.calls[0]![0]).toMatchObject({ voiceId: "F1" });
    expect(inspect).toHaveBeenCalledOnce();
    // The desktop itself still reconnects with its own settings.
    await expect(
      service.start({ natural: true, voiceId: "F1", idleUnloadMinutes: 7 }, true),
    ).resolves.toMatchObject({ model: workerInfo.model });
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

// Dictation (the computer's, or the phone's own message dictation) chose no reply voice; a phone call
// used to be refused with "voice is in use on this computer without spoken replies".
it("starts the phone call's reply voice beside a recognizer that only dictation loaded", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "speech-python", ttsPath: "tts" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    loading?: Promise<unknown>;
    runtime: runtime.VoiceRuntimeConfig;
    speech: { start: (config: unknown) => Promise<void> };
  };
  const worker = vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.loading = Promise.resolve(workerInfo);
    return workerInfo;
  });
  const speech = vi.spyOn(internals.speech, "start").mockResolvedValue();
  try {
    const dictation = await service.start({ natural: false }, true);
    const call = await service.start({ natural: true, voiceId: "M2" }, false, { joinLoaded: true });
    expect(call.lease).not.toBe(dictation.lease);
    expect(speech).toHaveBeenCalledOnce();
    expect(speech.mock.calls[0]![0]).toMatchObject({
      natural: true,
      voiceId: "M2",
      python: "speech-python",
      ttsPath: "tts",
    });
    // The recognizer keeps the dictation's settings; it is shared, not reloaded.
    expect(internals.runtime.natural).toBe(false);
    expect(worker).toHaveBeenCalledTimes(2);
    // The call's own listening turns share the same recognizer.
    await expect(
      service.start({ natural: true, voiceId: "M2" }, true, { joinLoaded: true }),
    ).resolves.toMatchObject({ model: workerInfo.model });
    // Desktop windows are still told to disconnect other voice settings.
    await expect(service.start({ natural: true })).rejects.toThrow("Voice settings changed.");
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("reloads a runtime held only by idle dictation when Talk starts with other settings", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python", ttsPath: "tts" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    loading?: Promise<unknown>;
    runtime: runtime.VoiceRuntimeConfig;
    speech: { start: (config: unknown) => Promise<void> };
  };
  vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.loading = Promise.resolve(workerInfo);
    return workerInfo;
  });
  vi.spyOn(internals.speech, "start").mockResolvedValue();
  try {
    const dictation = await service.start({ natural: false }, true);
    const call = await service.start({ natural: true, voiceId: "M2" });
    expect(call.lease).not.toBe(dictation.lease);
    expect(internals.runtime).toMatchObject({ natural: true, voiceId: "M2" });
    // The reloaded dictation lease must be started again.
    expect(() => service.keepAlive(dictation.lease)).toThrow("Voice connection expired");
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("keeps refusing Talk while dictation is transcribing", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    loading?: Promise<unknown>;
    requests: Map<string, unknown>;
  };
  vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.loading = Promise.resolve(workerInfo);
    return workerInfo;
  });
  try {
    await service.start({ natural: false }, true);
    internals.requests.set("busy", { timer: setTimeout(() => {}, 0), reject: () => {} });
    await expect(service.start({ natural: true })).rejects.toThrow("Voice settings changed.");
  } finally {
    internals.requests.clear();
    inspect.mockRestore();
    service.close();
  }
});

describe("a lease that yields (the phone call's pause check)", () => {
  const phone = { natural: false };
  const computer = { natural: false, device: "cpu" };
  /** A service whose recognizer loads at once, or when `load` is called. */
  function setup(slow = false) {
    const service = new LocalVoiceService();
    vi.spyOn(runtime, "inspectVoiceRuntime").mockResolvedValue({
      ready: true,
      missing: [],
      python: "python",
    });
    const internals = service as unknown as {
      ensureWorker: () => Promise<unknown>;
      loading?: Promise<unknown>;
      runtime: runtime.VoiceRuntimeConfig;
      requests: Map<string, unknown>;
    };
    const loads: { load(): void; fail(): void }[] = [];
    vi.spyOn(internals, "ensureWorker").mockImplementation(() => {
      internals.loading ??= slow
        ? new Promise((resolve, reject) =>
            loads.push({
              load: () => resolve(workerInfo),
              fail: () => reject(new Error("Local voice disconnected.")),
            }),
          )
        : Promise.resolve(workerInfo);
      return internals.loading;
    });
    return { service, internals, loads };
  }
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["dictation or wake listening", true],
    ["a voice call", false],
  ])("gives the recognizer to %s with other settings, also during a check", async (_who, only) => {
    const { service, internals } = setup();
    const yields = vi.fn();
    const lease = await service.start(phone, true, { joinLoaded: true, yields });
    const reject = vi.fn();
    internals.requests.set("check", { timer: setTimeout(() => {}, 0), reject });
    const own = await service.start(computer, only);
    expect(internals.runtime).toMatchObject({ device: "cpu" });
    expect(yields).toHaveBeenCalledOnce();
    expect(reject).toHaveBeenCalledOnce();
    expect(() => service.keepAlive(lease.lease)).toThrow("Voice connection expired");
    expect(() => service.keepAlive(own.lease)).not.toThrow();
    service.close();
  });

  it("gives it up while it is still loading", async () => {
    const { service, internals, loads } = setup(true);
    const waiting = service.start(phone, true, { joinLoaded: true, yields: vi.fn() });
    const refused = expect(waiting).rejects.toThrow("Local voice disconnected.");
    await vi.waitFor(() => expect(loads).toHaveLength(1));
    const own = service.start(computer, true);
    await vi.waitFor(() => expect(loads).toHaveLength(2));
    loads[0]!.fail();
    loads[1]!.load();
    await refused;
    expect(service.keepAlive((await own).lease)).toBeDefined();
    expect(internals.runtime).toMatchObject({ device: "cpu" });
    service.close();
  });

  it("shares the recognizer when the settings match, and leaves another client's lease alone", async () => {
    const { service } = setup();
    const yields = vi.fn();
    const lease = await service.start(phone, true, { joinLoaded: true, yields });
    const dictation = await service.start(phone, true);
    // The computer's own dictation holds it too, so other settings are refused as before.
    await expect(service.start(computer, true)).rejects.toThrow("Voice settings changed.");
    expect(yields).not.toHaveBeenCalled();
    for (const held of [lease, dictation])
      expect(() => service.keepAlive(held.lease)).not.toThrow();
    service.close();
  });
});

it("refuses a phone reply voice while a voice conversation without one is running", async () => {
  const service = new LocalVoiceService();
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    loading?: Promise<unknown>;
    speech: { start: (config: unknown) => Promise<void> };
  };
  vi.spyOn(internals, "ensureWorker").mockImplementation(async () => {
    internals.loading = Promise.resolve(workerInfo);
    return workerInfo;
  });
  const speech = vi.spyOn(internals.speech, "start").mockResolvedValue();
  try {
    await service.start({ natural: false });
    await expect(service.start({ natural: true }, false, { joinLoaded: true })).rejects.toThrow(
      VOICE_CONVERSATION_WITHOUT_SPEECH,
    );
    // Listening alone still shares the loaded recognizer.
    await expect(
      service.start({ natural: true }, true, { joinLoaded: true }),
    ).resolves.toMatchObject({ model: workerInfo.model });
    expect(speech).not.toHaveBeenCalled();
  } finally {
    inspect.mockRestore();
    service.close();
  }
});

it("settles a cancelled queued recognizer without unloading its replacement", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const child = () =>
    Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      kill: vi.fn(),
    });
  const service = new LocalVoiceService();
  try {
    const first = child();
    spawnOverride.child = first;
    const stopped = service.start(undefined, true).catch(String);
    service.close();
    const next = child();
    spawnOverride.child = next;
    const replacement = service.start(undefined, true);
    void replacement.catch(() => {});
    first.emit("close", null, "SIGTERM");
    expect(await Promise.race([stopped, flush()])).toContain("Local voice disconnected");
    expect(next.kill).not.toHaveBeenCalled();
    next.stdout.write(JSON.stringify({ ready: true, ...workerInfo }) + "\n");
    await expect(replacement).resolves.toMatchObject(workerInfo);
  } finally {
    service.close();
    spawnOverride.child = undefined;
  }
});

it("closes the worker and fails pending requests when the worker stdin errors", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const stdin = Object.assign(new EventEmitter(), { write: vi.fn() });
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  const service = new LocalVoiceService();
  const internals = service as unknown as {
    ensureWorker: () => Promise<unknown>;
    child?: unknown;
    requests: Map<string, unknown>;
  };
  try {
    // Mirror the real spawn site: worker startup registers the stdin error handler.
    spawnOverride.child = child;
    const starting = internals.ensureWorker();
    starting.catch(() => undefined);
    spawnOverride.child = undefined;
    expect(stdin.listenerCount("error")).toBeGreaterThan(0);
    expect(() => stdin.emit("error", new Error("EPIPE"))).not.toThrow();
    await expect(starting).rejects.toThrow("Local voice needs Python");
    expect(child.kill).toHaveBeenCalled();
    expect(internals.child).toBeUndefined();
  } finally {
    service.close();
  }
});

// Real streams carry the protocol; only timers are faked so stream delivery stays real.
const audio = Buffer.alloc(6400).toString("base64");
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

async function connectedWorker() {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const written: Array<{ id: string }> = [];
  const write = vi.fn((data: string, done?: (error?: Error | null) => void) => {
    written.push(JSON.parse(data));
    done?.();
    return true;
  });
  const child = Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), { write }),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const service = new LocalVoiceService();
  spawnOverride.child = child;
  const first = service.start({ natural: false });
  await flush();
  spawnOverride.child = undefined;
  child.stdout.write(JSON.stringify({ ready: true, model: "small", device: "cpu" }) + "\n");
  const windowA = await first;
  const windowB = await service.start({ natural: false });
  const reply = async (id: string, text = "hello") => {
    child.stdout.write(JSON.stringify({ id, text, language: "en", inferenceMs: 1 }) + "\n");
    await flush();
  };
  const cleanup = () => {
    spawnOverride.child = undefined;
    inspect.mockRestore();
    service.close();
    vi.useRealTimers();
  };
  return { service, child, write, written, windowA, windowB, reply, cleanup };
}

it("keeps wake vocabulary off shared conversation and dictation requests", async () => {
  const w = await connectedWorker();
  try {
    await expect(w.service.start({ natural: false, wakePhrase: 42 }, true)).rejects.toThrow(
      "Invalid wake phrase",
    );
    await expect(
      w.service.start({ natural: false, wakePhrase: "a".repeat(129) }, true),
    ).rejects.toThrow("Invalid wake phrase");
    const wake = await w.service.start({ natural: false, wakePhrase: "Hey, Arif!" }, true);
    const dictation = await w.service.start({ natural: false }, true);
    const single = await w.service.start({ natural: false, wakePhrase: "Merhaba" }, true);
    for (const target of [wake, dictation, w.windowA, single]) {
      const pending = w.service.transcribe(target.lease, audio, "tr");
      await flush();
      const request = w.written[w.written.length - 1]!;
      await w.reply(request.id);
      await pending;
      if (target === wake) expect(request).toMatchObject({ wakeWords: "Arif, Hey" });
      else expect(request).not.toHaveProperty("wakeWords");
    }
    w.service.release(wake.lease);
    await expect(w.service.transcribe(wake.lease, audio)).rejects.toThrow("expired");
  } finally {
    w.cleanup();
  }
});

it("checks a cloud pause without requesting a local transcript", async () => {
  const w = await connectedWorker();
  try {
    const pending = w.service.transcribe(w.windowA.lease, audio, undefined, "detect");
    await flush();
    const request = w.written[0]!;
    w.child.stdout.write(JSON.stringify({ id: request.id, detected: true }) + "\n");
    await expect(pending).resolves.toEqual({ complete: true });
    expect(request).toMatchObject({ endpoint: "detect" });
  } finally {
    w.cleanup();
  }
});

it("fails only the slow request and keeps the worker and every lease", async () => {
  const w = await connectedWorker();
  try {
    const slow = w.service.transcribe(w.windowA.lease, audio);
    const failure = expect(slow).rejects.toThrow("timed out");
    await flush();
    await vi.advanceTimersByTimeAsync(LOCAL_REQUEST_TIMEOUT_MS);
    await failure;
    expect(w.child.kill).not.toHaveBeenCalled();
    expect(() => w.service.keepAlive(w.windowA.lease)).not.toThrow();
    expect(w.service.keepAlive(w.windowB.lease)).toEqual({ ready: true });
    // The late reply for the abandoned request is dropped, not delivered anywhere.
    await w.reply(w.written[0]!.id, "late");
    const next = w.service.transcribe(w.windowB.lease, audio);
    await flush();
    await w.reply(w.written[1]!.id, "fresh");
    await expect(next).resolves.toMatchObject({ text: "fresh" });
    expect(w.child.kill).not.toHaveBeenCalled();
  } finally {
    w.cleanup();
  }
});

it("ignores stdout lines that are not worker protocol messages", async () => {
  const w = await connectedWorker();
  try {
    const pending = w.service.transcribe(w.windowA.lease, audio);
    await flush();
    for (const noise of [
      "UserWarning: something printed to stdout",
      "null",
      "7",
      '{"error":"stray worker error"}',
      `{"id":"unknown","text":"not ours"}`,
      "{broken",
    ])
      w.child.stdout.write(noise + "\n");
    w.child.stdout.write("x".repeat(40_000) + "\n");
    await flush();
    expect(w.child.kill).not.toHaveBeenCalled();
    expect(() => w.service.keepAlive(w.windowB.lease)).not.toThrow();
    await w.reply(w.written[0]!.id);
    await expect(pending).resolves.toMatchObject({ text: "hello" });
  } finally {
    w.cleanup();
  }
});

it("fails only the request whose stdin write errors", async () => {
  const w = await connectedWorker();
  try {
    const kept = w.service.transcribe(w.windowA.lease, audio);
    await flush();
    w.write.mockImplementationOnce((_data, done) => {
      done?.(new Error("write failed"));
      return false;
    });
    await expect(w.service.transcribe(w.windowB.lease, audio)).rejects.toThrow("failed");
    expect(w.child.kill).not.toHaveBeenCalled();
    expect(() => w.service.keepAlive(w.windowA.lease)).not.toThrow();
    await w.reply(w.written[0]!.id);
    await expect(kept).resolves.toMatchObject({ text: "hello" });
    // A healthy worker that is not owing replies is never restarted by the watchdog.
    await vi.advanceTimersByTimeAsync(LOCAL_WORKER_UNRESPONSIVE_MS);
    expect(w.child.kill).not.toHaveBeenCalled();
  } finally {
    w.cleanup();
  }
});

it("counts timed-out requests the worker still owes toward the busy limit", async () => {
  const w = await connectedWorker();
  try {
    const first = expect(w.service.transcribe(w.windowA.lease, audio)).rejects.toThrow("timed out");
    const second = expect(w.service.transcribe(w.windowB.lease, audio)).rejects.toThrow(
      "timed out",
    );
    await flush();
    await vi.advanceTimersByTimeAsync(LOCAL_REQUEST_TIMEOUT_MS);
    await Promise.all([first, second]);
    await expect(w.service.transcribe(w.windowA.lease, audio)).rejects.toThrow("busy");
    expect(w.write).toHaveBeenCalledTimes(2);
    // Answering an abandoned request frees its slot without a restart.
    await w.reply(w.written[0]!.id);
    const next = w.service.transcribe(w.windowA.lease, audio);
    await flush();
    await w.reply(w.written[2]!.id, "after");
    await expect(next).resolves.toMatchObject({ text: "after" });
    expect(w.child.kill).not.toHaveBeenCalled();
  } finally {
    w.cleanup();
  }
});

it("restarts a worker that owes a reply and goes silent", async () => {
  const w = await connectedWorker();
  try {
    const slow = expect(w.service.transcribe(w.windowA.lease, audio)).rejects.toThrow("timed out");
    await flush();
    await vi.advanceTimersByTimeAsync(LOCAL_REQUEST_TIMEOUT_MS);
    await slow;
    await vi.advanceTimersByTimeAsync(LOCAL_WORKER_UNRESPONSIVE_MS - LOCAL_REQUEST_TIMEOUT_MS - 1);
    expect(w.child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(w.child.kill).toHaveBeenCalledOnce();
    expect(() => w.service.keepAlive(w.windowB.lease)).toThrow("expired");
  } finally {
    w.cleanup();
  }
});

it("does not let a replaced worker's startup timer close its successor", async () => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const fake = () =>
    Object.assign(new EventEmitter(), {
      stdin: Object.assign(new EventEmitter(), { write: vi.fn() }),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    });
  const old = fake();
  const next = fake();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const inspect = vi
    .spyOn(runtime, "inspectVoiceRuntime")
    .mockResolvedValue({ ready: true, missing: [], python: "python" });
  const service = new LocalVoiceService();
  try {
    spawnOverride.child = old;
    const abandoned = service.start({ natural: false });
    abandoned.catch(() => undefined);
    await flush();
    // The old worker never reports exit, so its startup timer is still pending.
    service.close();
    spawnOverride.child = next;
    const restarted = service.start({ natural: false });
    await flush();
    spawnOverride.child = undefined;
    next.stdout.write(JSON.stringify({ ready: true, model: "small", device: "cpu" }) + "\n");
    const { lease } = await restarted;
    await vi.advanceTimersByTimeAsync(45_000);
    expect(next.kill).not.toHaveBeenCalled();
    expect(() => service.keepAlive(lease)).not.toThrow();
  } finally {
    spawnOverride.child = undefined;
    inspect.mockRestore();
    service.close();
    vi.useRealTimers();
  }
});
