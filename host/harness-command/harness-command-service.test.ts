import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execFileAsync: vi.fn(),
  providerLaunch: vi.fn(async (path: string, args: string[]) => ({ command: path, args })),
  latestProviderVersion: vi.fn(),
  runProviderUpdate: vi.fn(async () => "updated"),
  cancelProviderUpdate: vi.fn(async () => true),
}));

vi.mock("../../src/shared/lib/processExecution.node", () => ({
  execFileAsync: mocks.execFileAsync,
}));
vi.mock("../process", () => ({
  providerLaunch: mocks.providerLaunch,
}));
vi.mock("./provider-updates", () => ({
  latestProviderVersion: mocks.latestProviderVersion,
  runProviderUpdate: mocks.runProviderUpdate,
  cancelProviderUpdate: mocks.cancelProviderUpdate,
}));

import { HarnessCommandService } from "./harness-command-service";

const dirs: string[] = [];

afterEach(async () => {
  vi.clearAllMocks();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-harness-cmd-"));
  dirs.push(dir);
  const bin = join(dir, "codex.exe");
  await writeFile(bin, "v1");
  const invoke = vi.fn(async (command: string) => {
    if (command === "harness_resolve_codex" || command === "harness_resolve_configured")
      return { path: bin };
    return null;
  });
  const service = new HarnessCommandService({
    backend: { invoke: async <T>(command: string) => (await invoke(command)) as T },
    directory: dir,
    activeBinaries: () => ({}),
  });
  return { dir, bin, invoke, service };
}

describe("HarnessCommandService", () => {
  it("does not join a lookup started before the path override was cleared", async () => {
    const { bin, invoke, service } = await fixture();
    const previous = Promise.withResolvers<{ path: string }>();
    invoke.mockReturnValueOnce(previous.promise);
    const lookup = () =>
      service.execute({ command: "binary.resolve", args: { provider: "codex" } });
    const before = lookup();
    await service.execute({
      command: "binary.paths.save",
      args: { provider: "codex", path: null },
    });
    const after = lookup();
    previous.resolve({ path: "old" });
    await expect(before).resolves.toEqual({ path: "old" });
    await expect(after).resolves.toEqual({ path: bin });
  });

  it("coalesces concurrent binary.inspect probes and reuses unchanged binary versions", async () => {
    const { bin, service } = await fixture();
    const version = Promise.withResolvers<{ stdout: string; stderr: string }>();
    mocks.execFileAsync.mockReturnValueOnce(version.promise);

    const calls = Promise.all([
      service.execute({ command: "binary.inspect", args: { provider: "codex" } }),
      service.execute({ command: "binary.inspect", args: { provider: "codex" } }),
      service.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ]);
    await vi.waitFor(() => expect(mocks.execFileAsync).toHaveBeenCalledTimes(1));
    version.resolve({ stdout: "codex-cli 1.2.3\n", stderr: "" });
    const results = await calls;
    expect(results).toEqual([
      { path: bin, version: "codex-cli 1.2.3" },
      { path: bin, version: "codex-cli 1.2.3" },
      { path: bin, version: "codex-cli 1.2.3" },
    ]);

    // Subsequent inspect on the unchanged binary reuses the cached version without spawning again.
    await expect(
      service.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: bin, version: "codex-cli 1.2.3" });
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(1);

    // Updating the binary on disk invalidates the cached version.
    await writeFile(bin, "v2-updated");
    const later = new Date(Date.now() + 5_000);
    await utimes(bin, later, later);
    mocks.execFileAsync.mockResolvedValueOnce({ stdout: "codex-cli 1.2.4\n", stderr: "" });
    await expect(
      service.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: bin, version: "codex-cli 1.2.4" });
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(2);
  });

  it("never caches binary.inspect failures and invalidates cache after update.run", async () => {
    const { bin, service } = await fixture();
    mocks.execFileAsync.mockRejectedValueOnce(new Error("timed out"));
    await expect(
      service.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: bin, error: "timed out" });

    mocks.execFileAsync.mockResolvedValueOnce({ stdout: "codex-cli 1.2.3\n", stderr: "" });
    await expect(
      service.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: bin, version: "codex-cli 1.2.3" });
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(2);

    await service.execute({ command: "update.run", args: { provider: "codex" } });
    mocks.execFileAsync.mockResolvedValueOnce({ stdout: "codex-cli 1.3.0\n", stderr: "" });
    await expect(
      service.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: bin, version: "codex-cli 1.3.0" });
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(3);
  });

  it("coalesces concurrent binary.resolve calls for the same provider", async () => {
    const { bin, invoke, service } = await fixture();
    const pending = Promise.withResolvers<{ path: string }>();
    invoke.mockReturnValueOnce(pending.promise);

    const calls = Promise.all([
      service.execute({ command: "binary.resolve", args: { provider: "codex" } }),
      service.execute({ command: "binary.resolve", args: { provider: "codex" } }),
    ]);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    pending.resolve({ path: bin });
    await expect(calls).resolves.toEqual([{ path: bin }, { path: bin }]);
  });
});
