import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const dirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function createWindowsAgyShimFixture(options: { delayMs?: number } = {}) {
  const root = await mkdtemp(join(tmpdir(), "bycoda-agy-resolve-fixture-"));
  dirs.push(root);
  const hostDir = join(root, "host-data");
  const binDir = join(root, "bin");
  const pkgDir = join(binDir, "node_modules", "@fixture", "agy");
  const scriptPath = join(pkgDir, "bin", "agy.js");
  const manifestPath = join(pkgDir, "package.json");
  const shimPath = join(binDir, "agy.cmd");
  const countPath = join(root, "help-spawns.log");

  await mkdir(hostDir, { recursive: true });
  await mkdir(join(scriptPath, ".."), { recursive: true });
  await writeFile(manifestPath, JSON.stringify({ name: "@fixture/agy", version: "1.0.0" }));
  await writeFile(
    scriptPath,
    [
      'const fs = require("node:fs");',
      `fs.appendFileSync(${JSON.stringify(countPath)}, "help\\n");`,
      options.delayMs
        ? `const until = Date.now() + ${options.delayMs}; while (Date.now() < until) {}`
        : "",
      'process.stdout.write("Available subcommands:\\n  acp   Start the ACP stdio server\\n");',
    ].join("\n"),
  );
  await writeFile(
    shimPath,
    [
      "@ECHO off",
      "GOTO start",
      ":start",
      "SETLOCAL",
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ") ELSE (",
      '  SET "_prog=node"',
      ")",
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@fixture\\agy\\bin\\agy.js" %*',
      "",
    ].join("\r\n"),
  );

  const readSpawnCount = async () => {
    const text = await readFile(countPath, "utf8").catch(() => "");
    return text.split(/\r?\n/).filter(Boolean).length;
  };

  return {
    root,
    hostDir,
    binDir,
    pkgDir,
    scriptPath,
    manifestPath,
    shimPath,
    countPath,
    readSpawnCount,
  };
}

async function bootHostSession(hostDir: string, binDir: string) {
  vi.resetModules();
  vi.stubEnv("PATH", binDir);
  const { clearProviderResolution, resolveProvider } = await import("../process");
  const { HostChildBackend } = await import("../child-backend");
  const { HarnessCommandService } = await import("../harness-command/harness-command-service");
  clearProviderResolution();
  const backend = new HostChildBackend();
  // Mirror Host boot (`discoverAvailableProviders`): warm `resolveProvider("antigravity")`.
  const warmPath = await resolveProvider("antigravity");
  const service = new HarnessCommandService({
    backend,
    directory: hostDir,
    activeBinaries: () => ({}),
  });
  return {
    warmPath,
    service,
    cleanup: async () => {
      service.close();
      await backend.close();
      clearProviderResolution();
    },
  };
}

describe.runIf(process.platform === "win32")("Windows Antigravity binary.resolve caching", () => {
  it("reuses persisted transport across Host restarts when the resolution cache is warm and invalidates on launch-chain upgrade", async () => {
    const fixture = await createWindowsAgyShimFixture({ delayMs: 200 });

    // Boot 1: cold transport probe spawns `--help` once and persists verified transport.
    const first = await bootHostSession(fixture.hostDir, fixture.binDir);
    try {
      expect(first.warmPath).toBe(fixture.shimPath);
      const result = await first.service.execute({
        command: "binary.resolve",
        args: { provider: "antigravity" },
      });
      expect(result).toEqual({
        path: fixture.shimPath,
        transport: "acp",
        args: ["acp"],
      });
      expect(await fixture.readSpawnCount()).toBe(1);
    } finally {
      await first.cleanup();
    }

    // Boot 2: restarted Host with warm `resolveProvider` cache reuses persisted transport
    // without spawning `--help` again.
    const second = await bootHostSession(fixture.hostDir, fixture.binDir);
    try {
      expect(second.warmPath).toBe(fixture.shimPath);
      const result = await second.service.execute({
        command: "binary.resolve",
        args: { provider: "antigravity" },
      });
      expect(result).toEqual({
        path: fixture.shimPath,
        transport: "acp",
        args: ["acp"],
      });
      expect(await fixture.readSpawnCount()).toBe(1);

      // `binary.inspect` reuses the resolved transport without spawning again.
      await expect(
        second.service.execute({
          command: "binary.inspect",
          args: { provider: "antigravity" },
        }),
      ).resolves.toEqual({
        path: fixture.shimPath,
        version: "ACP server",
      });
      expect(await fixture.readSpawnCount()).toBe(1);

      // In-place upgrade of the shim's target script without touching `agy.cmd` invalidates
      // the cached transport and re-probes live.
      await writeFile(
        fixture.scriptPath,
        [
          'const fs = require("node:fs");',
          `fs.appendFileSync(${JSON.stringify(fixture.countPath)}, "help\\n");`,
          'process.stdout.write("Commands:\\n  update   Update CLI\\n");',
        ].join("\n"),
      );
      const later = new Date(Date.now() + 5_000);
      await utimes(fixture.scriptPath, later, later);

      const upgraded = await second.service.execute({
        command: "binary.resolve",
        args: { provider: "antigravity" },
      });
      expect(upgraded).toEqual({
        path: fixture.shimPath,
        transport: "stream-json",
        args: [],
      });
      expect(await fixture.readSpawnCount()).toBe(2);

      await expect(
        second.service.execute({
          command: "binary.inspect",
          args: { provider: "antigravity" },
        }),
      ).resolves.toEqual({
        path: fixture.shimPath,
        version: "agy CLI (stream-json)",
      });
      expect(await fixture.readSpawnCount()).toBe(2);

      // Saving/clearing an Antigravity override invalidates cached transport state.
      await second.service.execute({
        command: "binary.paths.save",
        args: { provider: "antigravity", path: null },
      });
      await expect(
        second.service.execute({
          command: "binary.resolve",
          args: { provider: "antigravity" },
        }),
      ).resolves.toEqual({
        path: fixture.shimPath,
        transport: "stream-json",
        args: [],
      });
      expect(await fixture.readSpawnCount()).toBe(3);
    } finally {
      await second.cleanup();
    }
  });
});
