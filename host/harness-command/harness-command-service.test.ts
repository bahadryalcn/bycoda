import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execFileAsync: vi.fn(),
  providerLaunch: vi.fn(async (path: string, args: string[]) => ({ command: path, args })),
  codexNativeBinary: vi.fn(async (_entry: string): Promise<string | undefined> => undefined),
  latestProviderVersion: vi.fn(),
  runProviderUpdate: vi.fn(async () => "updated"),
  cancelProviderUpdate: vi.fn(async () => true),
}));

vi.mock("../../src/shared/lib/processExecution.node", () => ({
  execFileAsync: mocks.execFileAsync,
}));
vi.mock("../process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../process")>();
  return {
    ...actual,
    providerLaunch: mocks.providerLaunch,
    codexNativeBinary: mocks.codexNativeBinary,
  };
});
vi.mock("./provider-updates", () => ({
  latestProviderVersion: mocks.latestProviderVersion,
  runProviderUpdate: mocks.runProviderUpdate,
  cancelProviderUpdate: mocks.cancelProviderUpdate,
}));

import { HarnessCommandService } from "./harness-command-service";
import { buildSyntheticPe } from "./pe-version.test-support";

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

  it("persists verified versions across restarts and invalidates when a shim target changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-harness-persist-"));
    dirs.push(dir);
    const shim = join(dir, "codex.cmd");
    const pkgDir = join(dir, "node_modules", "@openai", "codex");
    const script = join(pkgDir, "bin", "codex.js");
    const nativeExe = join(
      pkgDir,
      "node_modules",
      "@openai",
      "codex-win32-x64",
      "vendor",
      "x86_64-pc-windows-msvc",
      "bin",
      "codex.exe",
    );
    await mkdir(join(script, ".."), { recursive: true });
    await mkdir(join(nativeExe, ".."), { recursive: true });
    await writeFile(shim, "@echo shim");
    await writeFile(
      join(pkgDir, "package.json"),
      JSON.stringify({ name: "@openai/codex", version: "0.178.0" }),
    );
    await writeFile(script, "// codex wrapper");
    await writeFile(nativeExe, "native-v1");

    mocks.providerLaunch.mockImplementation(async (path, args) =>
      path === shim
        ? { command: process.execPath, args: [script, ...args] }
        : { command: path, args },
    );
    mocks.codexNativeBinary.mockImplementation(async (entry) =>
      entry === script ? nativeExe : undefined,
    );
    const makeService = () =>
      new HarnessCommandService({
        backend: {
          invoke: async <T>(command: string) =>
            (command === "harness_resolve_codex" ? { path: shim } : null) as T,
        },
        directory: dir,
        activeBinaries: () => ({}),
      });

    mocks.execFileAsync.mockResolvedValueOnce({ stdout: "codex-cli 0.178.0\n", stderr: "" });
    const first = makeService();
    await expect(
      first.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: shim, version: "codex-cli 0.178.0" });
    // Direct native launch skips spawning node.exe for codex.js and runs on the background lane.
    expect(mocks.execFileAsync).toHaveBeenCalledWith(
      nativeExe,
      ["--version"],
      expect.objectContaining({ windowsHide: true, lane: "background" }),
    );
    first.close();

    // Restarted Host reuses persisted verified version without spawning again.
    const second = makeService();
    await expect(
      second.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: shim, version: "codex-cli 0.178.0" });
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(1);

    // Updating the native target (without touching codex.cmd) invalidates the cache.
    await writeFile(nativeExe, "native-v2-longer");
    const later = new Date(Date.now() + 5_000);
    await utimes(nativeExe, later, later);
    mocks.execFileAsync.mockResolvedValueOnce({ stdout: "codex-cli 0.179.0\n", stderr: "" });
    await expect(
      second.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: shim, version: "codex-cli 0.179.0" });
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(2);
    second.close();

    // update.run on a fresh Host clears persisted cache even before binary.inspect loads it.
    const third = makeService();
    await third.execute({ command: "update.run", args: { provider: "codex" } });
    mocks.execFileAsync.mockResolvedValueOnce({ stdout: "codex-cli 0.180.0\n", stderr: "" });
    await expect(
      third.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: shim, version: "codex-cli 0.180.0" });
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(3);
    third.close();
  });

  it("ignores corrupt persisted cache and never persists inspection errors", async () => {
    const { dir, bin, service } = await fixture();
    const cacheFile = join(dir, "binary-inspect-cache.json");
    await writeFile(cacheFile, "{not-json");
    mocks.execFileAsync.mockRejectedValueOnce(new Error("secret-token-should-not-persist"));
    await expect(
      service.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: bin, error: "secret-token-should-not-persist" });
    // Corrupt file was ignored without writing error details.
    expect(await readFile(cacheFile, "utf8")).toBe("{not-json");

    mocks.execFileAsync.mockResolvedValueOnce({ stdout: "codex-cli 1.2.3\n", stderr: "" });
    await expect(
      service.execute({ command: "binary.inspect", args: { provider: "codex" } }),
    ).resolves.toEqual({ path: bin, version: "codex-cli 1.2.3" });
    const persisted = await readFile(cacheFile, "utf8");
    expect(persisted).toContain("codex-cli 1.2.3");
    expect(persisted).not.toContain("secret-token-should-not-persist");
  });

  it("bounds concurrent cold binary.inspect executions and aborts them on close", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-harness-cap-"));
    dirs.push(dir);
    const providers = ["claude", "codex", "grok", "opencode", "pi", "omp"] as const;
    const bins: Record<string, string> = {};
    for (const provider of providers) {
      const p = join(dir, `${provider}.exe`);
      await writeFile(p, provider);
      bins[provider] = p;
    }
    const service = new HarnessCommandService({
      backend: {
        invoke: async <T>(command: string) =>
          ({ path: bins[command.replace(/^harness_resolve_/, "")]! }) as T,
      },
      directory: dir,
      activeBinaries: () => ({}),
    });

    let active = 0;
    let peak = 0;
    const gates: Array<{ signal?: AbortSignal; finish: () => void }> = [];
    mocks.execFileAsync.mockImplementation(
      (_cmd: string, _args: string[], options?: { signal?: AbortSignal }) => {
        active += 1;
        peak = Math.max(peak, active);
        return new Promise((resolve, reject) => {
          const finish = () => {
            active -= 1;
            resolve({ stdout: "tool 1.0.0\n", stderr: "" });
          };
          options?.signal?.addEventListener(
            "abort",
            () => {
              active -= 1;
              reject(new DOMException("Host stopping", "AbortError"));
            },
            { once: true },
          );
          gates.push({ signal: options?.signal, finish });
        });
      },
    );

    const pending = Promise.all(
      providers.map((provider) =>
        service.execute({ command: "binary.inspect", args: { provider } }),
      ),
    );
    await vi.waitFor(() => expect(gates).toHaveLength(3));
    expect(peak).toBe(3);

    // Release one slot -> exactly one more probe starts, never exceeding 3.
    gates[0]!.finish();
    await vi.waitFor(() => expect(gates).toHaveLength(4));
    expect(peak).toBe(3);

    // Closing aborts active probes and drains queued ones without hanging.
    service.close();
    const results = (await pending) as Array<{ version?: string; error?: string }>;
    expect(results.filter((r) => r.version === "tool 1.0.0")).toHaveLength(1);
    expect(results.filter((r) => !!r.error)).toHaveLength(5);
  });

  it("reads native Windows claude.exe PE version without spawning while still probing explicit binaryPath overrides", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-harness-pe-"));
    dirs.push(dir);
    const claudeExe = join(dir, "claude.exe");
    await writeFile(
      claudeExe,
      buildSyntheticPe({
        productName: "Claude Code",
        productVersion: "2.1.352.0",
        fixedVersion: [2, 1, 352, 0],
      }),
    );
    const service = new HarnessCommandService({
      backend: {
        invoke: async <T>(command: string) =>
          (command === "harness_resolve_claude" || command === "harness_resolve_configured"
            ? { path: claudeExe }
            : null) as T,
      },
      directory: dir,
      activeBinaries: () => ({}),
    });

    await expect(
      service.execute({ command: "binary.inspect", args: { provider: "claude" } }),
    ).resolves.toEqual({ path: claudeExe, version: "2.1.352 (Claude Code)" });
    expect(mocks.execFileAsync).not.toHaveBeenCalled();

    // Updating claude.exe on disk picks up the new PE version without spawning.
    await writeFile(
      claudeExe,
      buildSyntheticPe({
        productName: "Claude Code",
        productVersion: "2.1.353.0",
        fixedVersion: [2, 1, 353, 0],
      }),
    );
    const later = new Date(Date.now() + 5_000);
    await utimes(claudeExe, later, later);
    await expect(
      service.execute({ command: "binary.inspect", args: { provider: "claude" } }),
    ).resolves.toEqual({ path: claudeExe, version: "2.1.353 (Claude Code)" });
    expect(mocks.execFileAsync).not.toHaveBeenCalled();

    // Explicit binaryPath validation in Settings still runs `--version` to verify execution.
    await service.execute({ command: "update.run", args: { provider: "claude" } });
    mocks.execFileAsync.mockResolvedValueOnce({
      stdout: "2.1.353 (Claude Code)\n",
      stderr: "",
    });
    await expect(
      service.execute({
        command: "binary.inspect",
        args: { provider: "claude", binaryPath: claudeExe },
      }),
    ).resolves.toEqual({ path: claudeExe, version: "2.1.353 (Claude Code)" });
    expect(mocks.execFileAsync).toHaveBeenCalledTimes(1);
    expect(mocks.execFileAsync).toHaveBeenCalledWith(
      claudeExe,
      ["--version"],
      expect.objectContaining({ lane: "background", windowsHide: true }),
    );
    service.close();
  });
});
