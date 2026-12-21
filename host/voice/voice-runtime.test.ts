import { afterEach, expect, it, vi } from "vitest";
import { inspectVoiceRuntime, voiceRuntimeConfig } from "./voice-runtime";

type MockExecOptions = {
  windowsHide?: boolean;
  timeout?: number;
  maxBuffer?: number;
  encoding?: string;
  signal?: AbortSignal;
  lane?: string;
};

const { execFileAsync } = vi.hoisted(() => ({
  execFileAsync:
    vi.fn<
      (
        program: string,
        args: string[],
        options?: MockExecOptions,
      ) => Promise<{ stdout: string; stderr: string }>
    >(),
}));
vi.mock("../../src/shared/lib/processExecution.node", () => ({ execFileAsync }));
vi.mock("node:fs/promises", () => ({ readdir: vi.fn(async () => []) }));
const gpu = vi.hoisted(() => ({ value: undefined as { name: string; cuda?: string } | undefined }));
vi.mock("./voice-gpu", () => ({ detectNvidiaGpu: async () => gpu.value }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  execFileAsync.mockReset();
  gpu.value = undefined;
});

function deferredExec(options?: MockExecOptions) {
  let resolve!: (value: { stdout: string; stderr: string }) => void;
  let reject!: (error: Error) => void;
  let aborted = false;
  const promise = new Promise<{ stdout: string; stderr: string }>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const onAbort = () => {
    aborted = true;
    reject(new Error("aborted"));
  };
  if (options?.signal?.aborted) onAbort();
  else options?.signal?.addEventListener("abort", onAbort, { once: true });
  return {
    promise,
    get aborted() {
      return aborted;
    },
    succeed(result: object) {
      options?.signal?.removeEventListener("abort", onAbort);
      resolve({ stdout: JSON.stringify(result), stderr: "" });
    },
    fail(code = 1) {
      options?.signal?.removeEventListener("abort", onAbort);
      reject(Object.assign(new Error(`exit ${code}`), { code }));
    },
  };
}

function settledExec(result?: object, code = 0, options?: MockExecOptions) {
  const deferred = deferredExec(options);
  if (result) {
    queueMicrotask(() => {
      if (code === 0) deferred.succeed(result);
      else deferred.fail(code);
    });
  }
  return deferred;
}

it("preserves a Turkish interpreter path decoded in UTF-8", async () => {
  const result = { python: "C:/Çağrı/python.exe", missing: [], ready: true };
  execFileAsync.mockImplementation(
    (_program: string, _args: string[], options?: MockExecOptions) => {
      expect(options?.encoding).toBe("utf8");
      expect(options?.lane).toBe("background");
      return settledExec(result, 0, options).promise;
    },
  );
  expect(await inspectVoiceRuntime({ natural: false })).toEqual(result);
});
it("accepts custom model paths as data and rejects malformed runtime options", () => {
  expect(
    voiceRuntimeConfig({
      python: " C:\\Voice\\python.exe ",
      whisperPath: "G:\\Models\\whisper",
      natural: true,
    }),
  ).toEqual({ python: "C:\\Voice\\python.exe", whisperPath: "G:\\Models\\whisper", natural: true });
  for (const value of [
    null,
    [],
    { python: 4 },
    { python: "x\ncommand" },
    { ttsPath: "a".repeat(4097) },
    { natural: "true" },
    { device: "cuda" },
  ])
    expect(() => voiceRuntimeConfig(value)).toThrow();
});

it("starts fallback probes without waiting when the preferred interpreter fails", async () => {
  vi.useFakeTimers();
  vi.stubEnv("BYCODA_VOICE_PYTHON", "missing-python");
  const ready = { python: "working-python", missing: [], ready: true };
  execFileAsync.mockRejectedValueOnce(new Error("ENOENT")).mockResolvedValue({
    stdout: JSON.stringify(ready),
    stderr: "",
  });
  const inspecting = inspectVoiceRuntime({ natural: false }, { readinessOnly: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(execFileAsync.mock.calls[0][0]).toBe("missing-python");
  expect(execFileAsync.mock.calls.length).toBeGreaterThan(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(await inspecting).toEqual(ready);
});

it.each([false, true])("bounds a stalled interpreter (readinessOnly=%s)", async (readinessOnly) => {
  vi.stubEnv("BYCODA_VOICE_PYTHON", "stalled-python");
  let stalled!: ReturnType<typeof deferredExec>;
  const ready = { python: "working-python", missing: [], ready: true };
  execFileAsync.mockImplementation(
    (program: string, _args: string[], options?: MockExecOptions) => {
      if (program === "stalled-python") {
        stalled = deferredExec(options);
        return stalled.promise;
      }
      return settledExec(ready, 0, options).promise;
    },
  );
  // Every interpreter is a mock, so the priority grace runs on fake time.
  vi.useFakeTimers();
  const inspecting = inspectVoiceRuntime({ natural: false }, { readinessOnly });
  if (readinessOnly) {
    await vi.advanceTimersByTimeAsync(199);
    expect(execFileAsync).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(execFileAsync.mock.calls.length).toBeGreaterThan(1);
  }
  await vi.advanceTimersByTimeAsync(1_499);
  expect(stalled.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await inspecting).toEqual(ready);
  expect(stalled.aborted).toBe(true);
  expect(execFileAsync.mock.calls.every(([, , options]) => Boolean(options?.windowsHide))).toBe(
    true,
  );
});

it("prefers the higher-priority ready interpreter when a later one answers first", async () => {
  vi.stubEnv("BYCODA_VOICE_PYTHON", "owned-python");
  let owned!: ReturnType<typeof deferredExec>;
  execFileAsync.mockImplementation(
    (program: string, _args: string[], options?: MockExecOptions) => {
      if (program === "owned-python") {
        owned = deferredExec(options);
        return owned.promise;
      }
      return settledExec({ python: "system-python", missing: [], ready: true }, 0, options).promise;
    },
  );
  const inspecting = inspectVoiceRuntime({ natural: false });
  await new Promise((resolve) => setTimeout(resolve, 20));
  owned.succeed({ python: "owned-python", missing: [], ready: true });
  expect((await inspecting).python).toBe("owned-python");
});

it("bounds the entire discovery scan and aborts interpreters that do not finish", async () => {
  vi.useFakeTimers();
  const pendingProbes: ReturnType<typeof deferredExec>[] = [];
  execFileAsync.mockImplementation(
    (_program: string, _args: string[], options?: MockExecOptions) => {
      const probe = deferredExec(options);
      pendingProbes.push(probe);
      return probe.promise;
    },
  );
  const pending = inspectVoiceRuntime({ natural: false });
  await vi.advanceTimersByTimeAsync(12_000);
  expect(await pending).toMatchObject({
    ready: false,
    missing: ["Python 3.10–3.12", "faster-whisper", "Whisper model"],
  });
  expect(pendingProbes.length).toBeGreaterThan(0);
  expect(pendingProbes.every((probe) => probe.aborted)).toBe(true);
});

it("keeps an explicit interpreter authoritative and ignores output from failed probes", async () => {
  execFileAsync.mockImplementation(
    (_program: string, _args: string[], options?: MockExecOptions) =>
      settledExec({ python: "failed-python", missing: [], ready: true }, 1, options).promise,
  );
  expect(await inspectVoiceRuntime({ python: "selected-python", natural: false })).toMatchObject({
    ready: false,
  });
  expect(execFileAsync).toHaveBeenCalledOnce();
  expect(execFileAsync.mock.calls[0][0]).toBe("selected-python");
});

it("prefers a compatible incomplete interpreter over an unsupported Python with fewer missing items", async () => {
  vi.stubEnv("BYCODA_VOICE_PYTHON", "unsupported-python");
  const supported = {
    python: "supported-python",
    missing: ["faster-whisper", "Whisper model"],
    ready: false,
  };
  execFileAsync.mockImplementation(
    (program: string, _args: string[], options?: MockExecOptions) =>
      settledExec(
        program === "unsupported-python"
          ? { missing: ["Python 3.10–3.12"], ready: false }
          : supported,
        0,
        options,
      ).promise,
  );
  expect(await inspectVoiceRuntime({ natural: false })).toEqual(supported);
});

it.skipIf(process.platform !== "win32")(
  "uses the Windows launcher to find supported versions outside PATH",
  async () => {
    const ready = { python: "C:/Other/Python312/python.exe", missing: [], ready: true };
    execFileAsync.mockImplementation(
      (program: string, args: string[], options?: MockExecOptions) =>
        settledExec(
          program === "py" && args[0] === "-3.12"
            ? ready
            : { missing: ["Python 3.10–3.12"], ready: false },
          0,
          options,
        ).promise,
    );
    expect(await inspectVoiceRuntime({ natural: false })).toEqual(ready);
    expect(
      execFileAsync.mock.calls.some(([program, args]) => program === "py" && args[0] === "-3.12"),
    ).toBe(true);
  },
);

it("keeps automatic processing implicit and validates explicit devices", () => {
  expect(voiceRuntimeConfig({ device: "auto" })).toEqual({});
  expect(voiceRuntimeConfig({ device: "gpu" })).toEqual({ device: "gpu" });
  expect(voiceRuntimeConfig({ device: "cpu" })).toEqual({ device: "cpu" });
});

it("reports a detected GPU and requires one when GPU processing is chosen", async () => {
  const ready = { python: "working-python", missing: [], ready: true, accelerated: false };
  execFileAsync.mockImplementation(
    (_program: string, _args: string[], options?: MockExecOptions) =>
      settledExec(ready, 0, options).promise,
  );
  expect(await inspectVoiceRuntime({ device: "gpu" })).toMatchObject({
    missing: ["NVIDIA GPU"],
    ready: false,
  });
  gpu.value = { name: "NVIDIA GeForce RTX 4070", cuda: "13.0" };
  expect(await inspectVoiceRuntime({})).toMatchObject({
    gpu: "NVIDIA GeForce RTX 4070",
    accelerated: false,
    ready: true,
  });
  expect((await inspectVoiceRuntime({ device: "cpu" })).gpu).toBeUndefined();
});

it("keeps VoxCPM2 explicit and Supertonic implicit, and rejects unknown voice engines", () => {
  expect(voiceRuntimeConfig({ natural: true, engine: "voxcpm2" })).toEqual({
    natural: true,
    engine: "voxcpm2",
  });
  expect(voiceRuntimeConfig({ natural: true, engine: "supertonic" })).toEqual({ natural: true });
  expect(() => voiceRuntimeConfig({ engine: "other" })).toThrow("Invalid voice engine.");
});

it("accepts ElevenLabs with an optional voice ID and reports a missing key during inspection", async () => {
  expect(voiceRuntimeConfig({ natural: true, engine: "elevenlabs", voiceId: "Voice123" })).toEqual({
    natural: true,
    engine: "elevenlabs",
    voiceId: "Voice123",
  });
  // A voice ID only applies to ElevenLabs.
  expect(voiceRuntimeConfig({ natural: true, voiceId: "Voice123" })).toEqual({ natural: true });
  expect(() => voiceRuntimeConfig({ engine: "elevenlabs", voiceId: "../x" })).toThrow(
    "Invalid voice ID.",
  );
  execFileAsync.mockImplementation(
    (_program: string, _args: string[], options?: MockExecOptions) =>
      settledExec({ python: "python", whisperPath: "w", missing: [], ready: true }, 0, options)
        .promise,
  );
  const config = { python: "python", natural: true, engine: "elevenlabs" };
  expect(await inspectVoiceRuntime(config, { cloudKey: async () => false })).toMatchObject({
    missing: ["ElevenLabs API key"],
    ready: false,
  });
  expect(await inspectVoiceRuntime(config, { cloudKey: async () => true })).toMatchObject({
    missing: [],
    ready: true,
  });
  // Setup inspects without a key check: installation does not need the key.
  expect(await inspectVoiceRuntime(config)).toMatchObject({ ready: true });
});

it("keeps a Supertonic speaker and ignores other speaker IDs for it", () => {
  expect(voiceRuntimeConfig({ natural: true, voiceId: "F3" })).toEqual({
    natural: true,
    voiceId: "F3",
  });
  expect(voiceRuntimeConfig({ natural: true, voiceId: "JBFqnCBsd6RMkjVDRZzb" })).toEqual({
    natural: true,
  });
  expect(voiceRuntimeConfig({ natural: true, engine: "voxcpm2", voiceId: "F3" })).toEqual({
    natural: true,
    engine: "voxcpm2",
  });
});
