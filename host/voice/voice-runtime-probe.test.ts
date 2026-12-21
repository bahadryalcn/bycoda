import { afterEach, expect, it, vi } from "vitest";
const command = vi.hoisted(() => ({ statuses: new Map<string, unknown>(), calls: [] as string[] }));
vi.mock("node:fs/promises", () => ({ readdir: vi.fn(async () => []) }));
vi.mock("./voice-gpu", () => ({ detectNvidiaGpu: async () => undefined }));
vi.mock("../../src/shared/lib/processExecution.node", () => ({
  execFileAsync: async (python: string) => {
    command.calls.push(python);
    return { stdout: JSON.stringify(command.statuses.get(python) ?? {}), stderr: "" };
  },
}));
import { inspectVoiceRuntime } from "./voice-runtime";
afterEach(() => {
  command.statuses.clear();
  command.calls.length = 0;
  vi.unstubAllEnvs();
});

it("chooses compatible Python over an unsupported interpreter with fewer missing packages", async () => {
  vi.stubEnv("BYCODA_VOICE_PYTHON", "unsupported-python");
  command.statuses.set("unsupported-python", { missing: ["Python 3.10–3.12"], ready: false });
  for (const candidate of ["python", "python3"])
    command.statuses.set(candidate, {
      python: "compatible-python",
      missing: ["faster-whisper", "Whisper model", "voxcpm", "VoxCPM2 model"],
      ready: false,
    });
  const result = await inspectVoiceRuntime();
  expect(result.python).toBe("compatible-python");
  expect(result.ready).toBe(false);
});

it("honors an explicit installation without replacing it with automatic candidates", async () => {
  command.statuses.set("chosen-python", {
    python: "chosen-python",
    missing: ["Whisper model"],
    ready: false,
  });
  expect(await inspectVoiceRuntime({ python: "chosen-python" })).toMatchObject({
    python: "chosen-python",
    ready: false,
  });
  expect(command.calls).toEqual(["chosen-python"]);
});

it("starts voice with only the preferred interpreter when it is ready", async () => {
  vi.stubEnv("BYCODA_VOICE_PYTHON", "preferred-python");
  const ready = { python: "preferred-python", missing: [], ready: true };
  command.statuses.set("preferred-python", ready);
  expect(await inspectVoiceRuntime({ natural: false }, { readinessOnly: true })).toEqual(ready);
  expect(command.calls).toEqual(["preferred-python"]);
});
