import { expect, it, vi } from "vitest";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clearProviderResolution,
  codexNativeBinary,
  launchChainSignature,
  providerLaunch,
  resolveProvider,
} from "./process";

it("resolves the Antigravity CLI without requiring the separate ACP server", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-agy-resolve-"));
  const candidate = join(directory, process.platform === "win32" ? "agy.exe" : "agy");
  writeFileSync(candidate, "fixture");
  chmodSync(candidate, 0o755);
  vi.stubEnv("PATH", directory);
  clearProviderResolution();
  try {
    expect(await resolveProvider("antigravity")).toBe(candidate);
  } finally {
    clearProviderResolution();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each(["cursor", "pi", "fx"] as const)(
  "does not execute an unrelated ambiguous %s binary while resolving providers",
  async (provider) => {
    const directory = mkdtempSync(join(tmpdir(), "bycoda-provider-identity-"));
    const name = provider === "cursor" ? "agent" : provider;
    const candidate = join(directory, name);
    const sentinel = join(directory, "executed");
    writeFileSync(candidate, `#!/bin/sh\nprintf bad > '${sentinel}'\n`);
    chmodSync(candidate, 0o755);
    vi.stubEnv("PATH", directory);
    try {
      let resolved: string | undefined;
      try {
        resolved = await resolveProvider(provider);
      } catch {
        /* no matching provider is expected on CI */
      }
      expect(resolved).not.toBe(candidate);
      expect(existsSync(sentinel)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform !== "win32")(
  "recognizes a Cursor agent shim without executing it",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "bycoda-cursor-identity-"));
    const targetDirectory = join(directory, "cursor-agent-package");
    const target = join(targetDirectory, "cursor-agent");
    const candidate = join(directory, "agent");
    const sentinel = join(directory, "executed");
    mkdirSync(targetDirectory);
    writeFileSync(target, `#!/bin/sh\nprintf bad > '${sentinel}'\n`);
    chmodSync(target, 0o755);
    symlinkSync(target, candidate);
    vi.stubEnv("PATH", directory);
    try {
      expect(await resolveProvider("cursor")).toBe(candidate);
      expect(existsSync(sentinel)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it("prefers the Antigravity ACP server over an agy CLI found earlier on PATH", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-agy-order-"));
  const cli = join(directory, "cli");
  const server = join(directory, "server");
  mkdirSync(cli);
  mkdirSync(server);
  const windows = process.platform === "win32";
  const agy = join(cli, windows ? "agy.exe" : "agy");
  const acp = join(server, windows ? "agy_acp_server.exe" : "agy_acp_server.par");
  for (const file of [agy, acp]) {
    writeFileSync(file, "fixture");
    chmodSync(file, 0o755);
  }
  vi.stubEnv("PATH", [cli, server].join(windows ? ";" : ":"));
  clearProviderResolution();
  try {
    expect(await resolveProvider("antigravity")).toBe(acp);
  } finally {
    clearProviderResolution();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("launches npm cmd-shim targets without a shell and rejects unsafe shims", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-cmd-shim-"));
  const shim = (name: string, body: string) => {
    const path = join(directory, `${name}.cmd`);
    writeFileSync(path, `@ECHO off\r\nGOTO start\r\n:start\r\nSETLOCAL\r\n${body}\r\n`);
    return path;
  };
  const script = join(directory, "node_modules", "opencode-ai", "bin", "opencode.js");
  const binary = join(directory, "node_modules", "grok", "bin", "grok.exe");
  const bundled = join(directory, "versions", "1", "node.exe");
  const bundledScript = join(directory, "versions", "1", "index.js");
  for (const file of [script, binary, bundled, bundledScript]) {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "fixture");
  }
  mkdirSync(join(directory, "nested"));
  try {
    const node = shim(
      "opencode",
      'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n' +
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\opencode-ai\\bin\\opencode.js" %*',
    );
    expect(await providerLaunch(node, ["acp"], "win32")).toEqual({
      command: process.execPath,
      args: [script, "acp"],
    });
    const exe = shim("grok", '"%dp0%\\node_modules\\grok\\bin\\grok.exe"   %*');
    expect(await providerLaunch(exe, ["--version"], "win32")).toEqual({
      command: binary,
      args: ["--version"],
    });
    const installer = shim("agent", '"%~dp0versions\\1\\node.exe" "%~dp0versions\\1\\index.js" %*');
    expect(await providerLaunch(installer, ["-p"], "win32")).toEqual({
      command: bundled,
      args: [bundledScript, "-p"],
    });
    for (const unsafe of [
      shim("nested/escape", '"%dp0%\\..\\node_modules\\grok\\bin\\grok.exe" %*'),
      shim(
        "sh",
        'SET "_prog=%dp0%\\sh.exe"\r\n"%_prog%" "%dp0%\\node_modules\\opencode-ai\\bin\\opencode.js" %*',
      ),
      shim("custom", "powershell -File run.ps1 %*"),
    ])
      await expect(providerLaunch(unsafe, [], "win32")).rejects.toThrow(
        "Unsupported Windows provider launcher",
      );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it.each(["@earendil-works/pi-coding-agent", "@mariozechner/pi-coding-agent"])(
  "launches the supported Pi npm shim for %s without a shell",
  async (name) => {
    const directory = mkdtempSync(join(tmpdir(), "bycoda-pi-npm-"));
    const launcher = join(directory, "pi.cmd");
    const packageRoot = join(directory, "node_modules", name);
    const entry = join(packageRoot, "dist/cli.js");
    mkdirSync(join(entry, ".."), { recursive: true });
    writeFileSync(launcher, "@echo wrapper must not execute");
    writeFileSync(entry, "// thin launcher");
    writeFileSync(
      join(packageRoot, "package.json"),
      JSON.stringify({ name, bin: { pi: "dist/cli.js" } }),
    );
    try {
      expect(await providerLaunch(launcher, ["--mode", "rpc"], "win32")).toEqual({
        command: process.execPath,
        args: [entry, "--mode", "rpc"],
      });
      writeFileSync(
        join(packageRoot, "package.json"),
        JSON.stringify({ name, bin: { pi: "../../../outside.js" } }),
      );
      await expect(providerLaunch(launcher, [], "win32")).rejects.toThrow("Missing Pi");
      writeFileSync(
        join(packageRoot, "package.json"),
        JSON.stringify({ name: "unrelated", bin: { pi: "dist/cli.js" } }),
      );
      await expect(providerLaunch(launcher, [], "win32")).rejects.toThrow("Missing Pi");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform !== "win32")(
  "recognizes a thin Pi npm symlink by its package manifest",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "bycoda-pi-identity-"));
    const packageRoot = join(directory, "package");
    const entry = join(packageRoot, "dist/cli.js");
    const candidate = join(directory, "pi");
    mkdirSync(join(entry, ".."), { recursive: true });
    writeFileSync(entry, "#!/usr/bin/env node\n// thin stub\n");
    chmodSync(entry, 0o755);
    writeFileSync(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: "@earendil-works/pi-coding-agent" }),
    );
    symlinkSync(entry, candidate);
    vi.stubEnv("PATH", directory);
    try {
      expect(await resolveProvider("pi")).toBe(candidate);
      writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ name: "unrelated" }));
      await expect(resolveProvider("pi")).rejects.toThrow("not installed");
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it("remembers a resolved provider but notices when its launcher is gone", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-provider-cache-"));
  const candidate = join(directory, process.platform === "win32" ? "codex.exe" : "codex");
  writeFileSync(candidate, "#!/bin/sh\n");
  chmodSync(candidate, 0o755);
  vi.stubEnv("PATH", directory);
  clearProviderResolution();
  try {
    expect(await resolveProvider("codex")).toBe(candidate);
    // Same answer from memory, even with PATH entries that no longer matter.
    expect(await resolveProvider("codex")).toBe(candidate);
    rmSync(candidate);
    const fallback = await resolveProvider("codex").catch(() => undefined);
    expect(fallback).not.toBe(candidate);
    // A real install outside PATH (for example %APPDATA%\npm) is remembered instead.
    if (fallback === undefined) {
      writeFileSync(candidate, "#!/bin/sh\n# reinstalled\n");
      chmodSync(candidate, 0o755);
      expect(await resolveProvider("codex")).toBe(candidate);
    }
  } finally {
    clearProviderResolution();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("resolves the native Windows codex.exe inside @openai/codex without escaping the package", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-codex-native-"));
  const codexRoot = join(directory, "node_modules", "@openai", "codex");
  const script = join(codexRoot, "bin", "codex.js");
  const nativeExe = join(
    codexRoot,
    "node_modules",
    "@openai",
    "codex-win32-x64",
    "vendor",
    "x86_64-pc-windows-msvc",
    "bin",
    "codex.exe",
  );
  mkdirSync(join(script, ".."), { recursive: true });
  mkdirSync(join(nativeExe, ".."), { recursive: true });
  writeFileSync(script, "// wrapper");
  writeFileSync(nativeExe, "exe");
  try {
    expect(await codexNativeBinary(script, "win32", "x64")).toBe(nativeExe);
    expect(await codexNativeBinary(script, "linux", "x64")).toBeUndefined();
    expect(
      await codexNativeBinary(join(codexRoot, "bin", "other.js"), "win32", "x64"),
    ).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("invalidates launchChainSignature when any file in a shim launch chain changes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-launch-sig-"));
  const pkgRoot = join(directory, "node_modules", "@example", "agy");
  const script = join(pkgRoot, "bin", "agy.js");
  const manifest = join(pkgRoot, "package.json");
  const shim = join(directory, "agy.cmd");
  mkdirSync(join(script, ".."), { recursive: true });
  writeFileSync(shim, "@echo off\r\n");
  writeFileSync(script, "console.log('v1');\n");
  writeFileSync(manifest, JSON.stringify({ name: "@example/agy", version: "1.0.0" }));
  try {
    const launch = { command: process.execPath, args: [script, "--help"] };
    const initial = await launchChainSignature(shim, launch);
    expect(initial).toBeDefined();
    expect(initial!.split("|")).toHaveLength(3);

    writeFileSync(script, "console.log('v2-updated');\n");
    const afterScript = await launchChainSignature(shim, launch);
    expect(afterScript).toBeDefined();
    expect(afterScript).not.toBe(initial);

    writeFileSync(manifest, JSON.stringify({ name: "@example/agy", version: "1.0.1-beta" }));
    const afterManifest = await launchChainSignature(shim, launch);
    expect(afterManifest).toBeDefined();
    expect(afterManifest).not.toBe(afterScript);

    rmSync(script);
    expect(await launchChainSignature(shim, launch)).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
