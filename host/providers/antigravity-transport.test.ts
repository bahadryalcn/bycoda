import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { setProcessExecutionBackend } from "../../src/shared/lib/processExecution.node";
import {
  agySupportsAcp,
  antigravityLaunch,
  antigravitySteerOffered,
  configureAntigravityTransportCache,
  invalidateAntigravityTransportCache,
} from "./antigravity-transport";

const HELP_WITH_ACP =
  "Commands:\n  acp             Start the Agent Client Protocol (ACP) stdio server\n";
const HELP_OLD = "Commands:\n  update          Update agy\n";

function binary(name: string, content = "fixture") {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-agy-launch-"));
  const path = join(directory, name);
  writeFileSync(path, content);
  return { directory, path, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}

it("uses `agy acp` when the CLI lists the subcommand", async () => {
  const { path, cleanup } = binary("agy.exe");
  try {
    const run = vi.fn(async () => HELP_WITH_ACP);
    await expect(antigravityLaunch(path, "win32", run)).resolves.toEqual({
      transport: "acp",
      args: ["acp"],
    });
    // The answer is cached per path and modification time.
    await agySupportsAcp(path, run);
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
  }
});

it("falls back to stream-json for an older or unreadable CLI", async () => {
  const old = binary("agy.exe");
  const broken = binary("agy.exe");
  try {
    await expect(antigravityLaunch(old.path, "win32", async () => HELP_OLD)).resolves.toEqual({
      transport: "stream-json",
      args: [],
    });
    await expect(
      antigravityLaunch(broken.path, "win32", async () => {
        throw new Error("timed out");
      }),
    ).resolves.toMatchObject({ transport: "stream-json" });
    // A transient timeout is not cached permanently; a healthy retry recovers ACP.
    await expect(
      antigravityLaunch(broken.path, "win32", async () => HELP_WITH_ACP),
    ).resolves.toEqual({
      transport: "acp",
      args: ["acp"],
    });
  } finally {
    old.cleanup();
    broken.cleanup();
  }
});

it("keeps the standalone ACP server transport and its Linux uid flag", async () => {
  const { path, cleanup } = binary("agy_acp_server.par");
  try {
    const run = vi.fn(async () => HELP_OLD);
    await expect(antigravityLaunch(path, "linux", run)).resolves.toEqual({
      transport: "acp",
      args: ["--uid="],
    });
    await expect(antigravityLaunch(path, "win32", run)).resolves.toEqual({
      transport: "acp",
      args: [],
    });
    expect(run).not.toHaveBeenCalled();
  } finally {
    cleanup();
  }
});

it("persists verified transport across restarts, preserves steer state, and invalidates when the binary changes", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "bycoda-agy-cache-"));
  const { path, cleanup } = binary("agy.exe", "v1");
  try {
    const run = vi.fn(async () => HELP_WITH_ACP);
    const releaseFirst = configureAntigravityTransportCache(cacheDir);
    try {
      await expect(antigravityLaunch(path, "win32", run)).resolves.toEqual({
        transport: "acp",
        args: ["acp"],
      });
      expect(antigravitySteerOffered()).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      releaseFirst();
    }

    // Rebinding the same cache directory simulates a Host restart with empty in-memory cache.
    const releaseSecond = configureAntigravityTransportCache(cacheDir);
    try {
      await expect(antigravityLaunch(path, "win32", run)).resolves.toEqual({
        transport: "acp",
        args: ["acp"],
      });
      expect(antigravitySteerOffered()).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);

      // Replacing the binary invalidates the persisted signature and re-probes live.
      writeFileSync(path, "v2-older-cli");
      const later = new Date(Date.now() + 5_000);
      utimesSync(path, later, later);
      run.mockResolvedValueOnce(HELP_OLD);
      await expect(antigravityLaunch(path, "win32", run)).resolves.toEqual({
        transport: "stream-json",
        args: [],
      });
      expect(antigravitySteerOffered()).toBe(false);
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      releaseSecond();
    }

    // Restarting again reuses the newly persisted stream-json transport and keeps steer off.
    const releaseThird = configureAntigravityTransportCache(cacheDir);
    try {
      await expect(antigravityLaunch(path, "win32", run)).resolves.toEqual({
        transport: "stream-json",
        args: [],
      });
      expect(antigravitySteerOffered()).toBe(false);
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      releaseThird();
    }
  } finally {
    cleanup();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

it("ignores corrupt, expired, or future-skewed cache files and never persists probe failures or silent help", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "bycoda-agy-corrupt-"));
  const cacheFile = join(cacheDir, "antigravity-transport-cache.json");
  const { path, cleanup } = binary("agy.exe", "v1");
  try {
    writeFileSync(cacheFile, "{not-json");
    const releaseCorrupt = configureAntigravityTransportCache(cacheDir);
    try {
      await expect(
        antigravityLaunch(path, "win32", async () => {
          throw new Error("spawn EBUSY");
        }),
      ).resolves.toEqual({ transport: "stream-json", args: [] });
      // Failed probe never overwrites or persists error state.
      expect(readFileSync(cacheFile, "utf8")).toBe("{not-json");

      // Silent output falls back safely without persisting for 24h.
      await expect(antigravityLaunch(path, "win32", async () => "   \n")).resolves.toEqual({
        transport: "stream-json",
        args: [],
      });
      expect(readFileSync(cacheFile, "utf8")).toBe("{not-json");
      // A transient empty response must not disable ACP until the next Host restart.
      await expect(agySupportsAcp(path, async () => HELP_WITH_ACP)).resolves.toBe(true);
      const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 86_400_001);
      try {
        await expect(agySupportsAcp(path, async () => HELP_OLD)).resolves.toBe(false);
      } finally {
        clock.mockRestore();
      }
    } finally {
      releaseCorrupt();
    }

    // Expired or future-skewed entries are ignored and re-probed.
    writeFileSync(
      cacheFile,
      JSON.stringify({
        version: 1,
        entries: {
          [path]: {
            path,
            signature: "irrelevant",
            transport: "stream-json",
            savedAt: Date.now() + 5 * 60_000,
          },
        },
      }),
    );
    const releaseFuture = configureAntigravityTransportCache(cacheDir);
    try {
      const run = vi.fn(async () => HELP_WITH_ACP);
      await expect(antigravityLaunch(path, "win32", run)).resolves.toEqual({
        transport: "acp",
        args: ["acp"],
      });
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      releaseFuture();
    }

    // Invalidation before load clears persisted cache on disk so the next resolve probes live.
    const releaseInvalidate = configureAntigravityTransportCache(cacheDir);
    try {
      await invalidateAntigravityTransportCache();
      const run = vi.fn(async () => HELP_WITH_ACP);
      await expect(antigravityLaunch(path, "win32", run)).resolves.toEqual({
        transport: "acp",
        args: ["acp"],
      });
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      releaseInvalidate();
    }
  } finally {
    cleanup();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

it("coalesces concurrent cold probes and keeps help execution on the background lane", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "bycoda-agy-lane-"));
  const { path, cleanup } = binary("agy.exe", "v1");
  const gate = Promise.withResolvers<{ stdout: string; stderr: string }>();
  const execCalls: Array<{
    file: string;
    args: readonly string[];
    lane?: string;
    signal?: AbortSignal;
  }> = [];
  setProcessExecutionBackend((file, args, options) => {
    execCalls.push({ file, args, lane: options.lane, signal: options.signal });
    return gate.promise;
  });
  const release = configureAntigravityTransportCache(cacheDir);
  try {
    const pending = Promise.all([
      antigravityLaunch(path, "win32"),
      antigravityLaunch(path, "win32"),
      antigravityLaunch(path, "win32"),
    ]);
    await vi.waitFor(() => expect(execCalls).toHaveLength(1));
    expect(execCalls[0]).toMatchObject({
      file: path,
      args: ["--help"],
      lane: "background",
    });
    expect(execCalls[0]?.signal?.aborted).toBe(false);
    gate.resolve({ stdout: HELP_WITH_ACP, stderr: "" });
    await expect(pending).resolves.toEqual([
      { transport: "acp", args: ["acp"] },
      { transport: "acp", args: ["acp"] },
      { transport: "acp", args: ["acp"] },
    ]);
  } finally {
    release();
    setProcessExecutionBackend(undefined);
    cleanup();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

it.runIf(process.platform === "win32")(
  "invalidates cached transport when an agy.cmd shim target or package manifest changes in place",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "bycoda-agy-chain-"));
    const cacheDir = join(root, "cache");
    const pkgDir = join(root, "node_modules", "@fixture", "agy");
    const script = join(pkgDir, "bin", "agy.js");
    const manifest = join(pkgDir, "package.json");
    const shim = join(root, "agy.cmd");
    mkdirSync(cacheDir, { recursive: true });
    mkdirSync(join(script, ".."), { recursive: true });
    writeFileSync(manifest, JSON.stringify({ name: "@fixture/agy", version: "1.0.0" }));
    writeFileSync(script, "// v1");
    writeFileSync(
      shim,
      '@ECHO off\r\nSET "_prog=node"\r\n"%_prog%" "%dp0%\\node_modules\\@fixture\\agy\\bin\\agy.js" %*\r\n',
    );
    const release = configureAntigravityTransportCache(cacheDir);
    try {
      const run = vi.fn(async () => HELP_WITH_ACP);
      await expect(antigravityLaunch(shim, "win32", run)).resolves.toEqual({
        transport: "acp",
        args: ["acp"],
      });
      expect(run).toHaveBeenCalledTimes(1);

      // Unchanged shim + target reuses cache.
      await expect(antigravityLaunch(shim, "win32", run)).resolves.toEqual({
        transport: "acp",
        args: ["acp"],
      });
      expect(run).toHaveBeenCalledTimes(1);

      // Updating package.json in place without touching agy.cmd invalidates the signature.
      writeFileSync(manifest, JSON.stringify({ name: "@fixture/agy", version: "2.0.0-updated" }));
      const later = new Date(Date.now() + 5_000);
      utimesSync(manifest, later, later);
      run.mockResolvedValueOnce(HELP_OLD);
      await expect(antigravityLaunch(shim, "win32", run)).resolves.toEqual({
        transport: "stream-json",
        args: [],
      });
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      release();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
