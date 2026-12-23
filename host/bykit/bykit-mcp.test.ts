import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { resetBykitCache, saveBykitEnabled } from "./bykit-hint";
import { MINIMUM_BYKIT_MCP_VERSION, resolveBykitMcpLaunch } from "./bykit-mcp";

const cleanups: (() => Promise<void>)[] = [];

function createStore() {
  const dir = mkdtempSync(join(tmpdir(), "bykit-mcp-"));
  const host = new HostStore(join(dir, "host.db"));
  cleanups.push(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return host;
}

beforeEach(() => {
  resetBykitCache();
  vi.useRealTimers();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("resolveBykitMcpLaunch", () => {
  it("limits managed child sessions to one MCP schema on compatible releases", async () => {
    const host = createStore();
    const options = {
      bundledPath: () => "/managed/bykit",
      bundledVersion: () => "0.4.20",
      cwd: tmpdir(),
      child: true,
    };
    const launch = async (opts: typeof options) => (await resolveBykitMcpLaunch(host, opts))?.args;
    expect(await launch(options)).toEqual(["mcp", "--batch-only", "--cwd", tmpdir()]);
    expect(await launch({ ...options, child: false })).toEqual(["mcp", "--cwd", tmpdir()]);
    expect(await launch({ ...options, cwd: "" })).toEqual(["mcp", "--batch-only"]);
    expect(await launch({ ...options, bundledVersion: () => "0.4.19" })).toEqual([
      "mcp",
      "--cwd",
      tmpdir(),
    ]);
    await saveBykitEnabled(host, false);
    expect(await launch(options)).toBeUndefined();
  });

  it("leaves Claude on the CLI from 0.4.34, as bykit setup does, and keeps MCP for the others", async () => {
    const host = createStore();
    const args = async (harness: string, version: string, child = false) =>
      (
        await resolveBykitMcpLaunch(host, {
          bundledPath: () => "/managed/bykit",
          bundledVersion: () => version,
          harness,
          child,
        })
      )?.args;
    expect(await args("claude", "0.4.34")).toBeUndefined();
    expect(await args("claude", "0.5.0", true)).toBeUndefined();
    expect(await args("claude", "0.4.33")).toEqual(["mcp"]);
    expect(await args("codex", "0.4.34")).toEqual(["mcp"]);
    expect(await args("opencode", "0.4.34", true)).toEqual(["mcp", "--batch-only"]);
  });

  it("respects native ACP server names in the selected profile or worktree without changing either", async () => {
    const host = createStore();
    const root = mkdtempSync(join(tmpdir(), "bykit-acp-"));
    cleanups.push(async () => rmSync(root, { recursive: true, force: true }));
    const cwd = join(root, "worktree");
    mkdirSync(join(cwd, ".cursor"), { recursive: true });
    mkdirSync(join(root, ".gemini", "config"), { recursive: true });
    const opts = {
      bundledPath: () => "/managed/bykit",
      bundledVersion: () => "0.4.29",
      home: root,
      cwd,
    };
    const expected = { command: "/managed/bykit", args: ["mcp", "--cwd", cwd] };
    const config = join(root, ".gemini", "config", "mcp_config.json");
    const content = JSON.stringify({
      mcpServers: { bykit: { command: "bykit", args: ["mcp"] }, other: { command: "keep" } },
    });
    writeFileSync(config, content);
    expect(await resolveBykitMcpLaunch(host, { ...opts, harness: "antigravity" })).toBeUndefined();
    expect(
      await resolveBykitMcpLaunch(host, { ...opts, harness: "antigravity", home: cwd }),
    ).toEqual(expected);
    expect(await resolveBykitMcpLaunch(host, { ...opts, harness: "codex" })).toEqual(expected);
    expect(await resolveBykitMcpLaunch(host, { ...opts, harness: "cursor" })).toEqual(expected);
    writeFileSync(
      join(cwd, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { bykit: { disabled: true } } }),
    );
    expect(await resolveBykitMcpLaunch(host, { ...opts, harness: "cursor" })).toBeUndefined();
    expect(
      await resolveBykitMcpLaunch(host, { ...opts, harness: "cursor", cwd: root }),
    ).toMatchObject({ command: "/managed/bykit" });
    expect(readFileSync(config, "utf8")).toEqual(content);
  });
  it("returns { command, args: ['mcp'] } when bykitInstructions is enabled and version >= 0.4.9", async () => {
    const host = createStore();
    const launch = await resolveBykitMcpLaunch(host, {
      bundledPath: () => "C:\\Users\\demo\\AppData\\bycoda\\bin\\bykit.exe",
      bundledVersion: () => MINIMUM_BYKIT_MCP_VERSION,
    });
    expect(launch).toEqual({
      command: "C:\\Users\\demo\\AppData\\bycoda\\bin\\bykit.exe",
      args: ["mcp"],
    });
  });

  it("returns undefined when bykitInstructions is disabled", async () => {
    const host = createStore();
    await saveBykitEnabled(host, false);
    const launch = await resolveBykitMcpLaunch(host, {
      bundledPath: () => "/opt/bycoda/bin/bykit",
      bundledVersion: () => "0.4.10",
    });
    expect(launch).toBeUndefined();
  });

  it("returns undefined when the active bykit version is older than 0.4.9", async () => {
    const host = createStore();
    expect(
      await resolveBykitMcpLaunch(host, {
        bundledPath: () => "/opt/bycoda/bin/bykit",
        bundledVersion: () => "0.4.8",
      }),
    ).toBeUndefined();
  });

  it("re-resolves after resetBykitCache() (e.g. when BykitUpdater installs a newer version)", async () => {
    const host = createStore();
    let currentVersion = "0.4.8";
    const lookup = vi.fn(async () => "/usr/local/bin/bykit");
    const probeVersion = vi.fn(async () => currentVersion);
    let now = 1_000;

    const first = await resolveBykitMcpLaunch(host, {
      bundledPath: () => undefined,
      lookup,
      probeVersion,
      now: () => now,
    });
    expect(first).toBeUndefined();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(probeVersion).toHaveBeenCalledTimes(1);

    // Cached within 60s before reset
    now += 10_000;
    currentVersion = "0.4.10";
    const cached = await resolveBykitMcpLaunch(host, {
      bundledPath: () => undefined,
      lookup,
      probeVersion,
      now: () => now,
    });
    expect(cached).toBeUndefined();
    expect(lookup).toHaveBeenCalledTimes(1);

    // Resetting cache (as BykitUpdater does) picks up the new version immediately
    resetBykitCache();
    const updated = await resolveBykitMcpLaunch(host, {
      bundledPath: () => undefined,
      lookup,
      probeVersion,
      now: () => now,
    });
    expect(updated).toEqual({ command: "/usr/local/bin/bykit", args: ["mcp"] });
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(probeVersion).toHaveBeenCalledTimes(2);
  });

  it("rejects binary paths with control characters", async () => {
    const host = createStore();
    expect(
      await resolveBykitMcpLaunch(host, {
        bundledPath: () => "/opt/bykit\nmalicious",
        bundledVersion: () => "0.4.10",
      }),
    ).toBeUndefined();
  });

  it("binds --cwd for existing directories when bykit >= 0.4.11 and falls back cleanly otherwise", async () => {
    const host = createStore();
    const workspace = mkdtempSync(join(tmpdir(), "bykit-mcp-cwd-"));
    cleanups.push(async () => rmSync(workspace, { recursive: true, force: true }));

    const bound = await resolveBykitMcpLaunch(host, {
      bundledPath: () => "/opt/bycoda/bin/bykit",
      bundledVersion: () => "0.4.11",
      cwd: workspace,
    });
    expect(bound).toEqual({
      command: "/opt/bycoda/bin/bykit",
      args: ["mcp", "--cwd", workspace],
    });

    // Older versions (< 0.4.11) omit --cwd so startup never fails on unknown flags.
    const older = await resolveBykitMcpLaunch(host, {
      bundledPath: () => "/opt/bycoda/bin/bykit",
      bundledVersion: () => "0.4.10",
      cwd: workspace,
    });
    expect(older).toEqual({
      command: "/opt/bycoda/bin/bykit",
      args: ["mcp"],
    });

    // Missing or invalid directories omit --cwd rather than breaking session startup.
    const missing = await resolveBykitMcpLaunch(host, {
      bundledPath: () => "/opt/bycoda/bin/bykit",
      bundledVersion: () => "0.4.13",
      cwd: join(workspace, "does-not-exist"),
    });
    expect(missing).toEqual({
      command: "/opt/bycoda/bin/bykit",
      args: ["mcp"],
    });
  });
});
