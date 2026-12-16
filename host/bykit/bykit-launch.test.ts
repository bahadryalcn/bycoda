import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { HostChildBackend } from "../child-backend";
import { HostRunWriters } from "../execution/run-writers";
import { setManagedBykitDataDir } from "./bykit-path";

it("checks the child-visible path, cwd and hook switch across provider launches", async () => {
  const root = mkdtempSync(join(tmpdir(), "bykit-provider-"));
  const backend = new HostChildBackend();
  const file = join(root, "probe.cjs");
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, process.platform === "win32" ? "bykit.exe" : "bykit"), "");
  writeFileSync(
    join(bin, "bykit-version.json"),
    JSON.stringify({ version: "99.0.0", source: "release" }),
  );
  writeFileSync(
    file,
    `
    const path = require('node:path');
    const { writeFileSync, realpathSync } = require('node:fs');
    writeFileSync(path.join(__dirname, process.argv[2]), JSON.stringify({
      active: process.env.PATH.split(path.delimiter)[0] === process.argv[3],
      cwd: realpathSync.native(process.cwd()) === realpathSync.native(__dirname),
      agent: process.env.BYKIT_AGENT || null,
      guided: process.env.BYKIT_HOST_GUIDED ?? null,
      mcpCwd: process.env.BYKIT_CWD ?? null,
      disabled: process.env.BYKIT_DISABLE_HOOK === "1",
      ...(process.argv[2] === "claude" ? { denied: process.argv.slice(4) } : {}),
    }));
  `,
  );
  const cases = [
    ["antigravity", "enabled", true],
    ["claude", "disabled", false],
    ["codex", "enabled", true],
    ["gemini", "unreadable", false],
    ["opencode", "utility", false],
    ["pi", "no-tools", false],
    ["grok", "enabled", true],
    ["omp", "enabled", true],
    ["fx", "enabled", true],
  ] as const;
  setManagedBykitDataDir(root);
  vi.stubEnv("BYKIT_DISABLE_HOOK", undefined);
  vi.stubEnv("BYKIT_HOST_GUIDED", "inherited");
  vi.stubEnv("BYKIT_CWD", undefined);
  try {
    backend.bykitHooksEnabled = async (id) => {
      if (id === "gemini") throw new Error("unreadable setting");
      return id !== "claude";
    };
    for (const [provider, mode, active] of cases) {
      const output = join(root, provider);
      await backend.invoke("harness_spawn", {
        command: file,
        cwd: root,
        sessionId: provider,
        binaryProvider: provider,
        args: [
          provider,
          bin,
          ...(provider === "claude"
            ? ["--input-format", "stream-json", "--disallowedTools", "Agent"]
            : []),
          ...(mode === "no-tools" ? ["--no-tools", "--no-extensions", "--no-mcp"] : []),
        ],
        ...(mode === "utility" ? { purpose: "utility" } : {}),
      });
      const observed = await vi.waitFor(() => JSON.parse(readFileSync(output, "utf8")), {
        timeout: 5000,
      });
      expect(observed, provider).toEqual({
        active,
        cwd: true,
        agent: active ? provider : null,
        guided: active ? "1" : null,
        mcpCwd: null,
        disabled: !active,
        ...(provider === "claude"
          ? {
              denied: expect.arrayContaining([
                "--disallowedTools",
                "Agent",
                "mcp__bykit__bykit_batch",
                "mcp__bykit__bykit_read",
              ]),
            }
          : {}),
      });
    }
  } finally {
    vi.unstubAllEnvs();
    setManagedBykitDataDir(undefined);
    await backend.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

it.each(["enabled", "disabled", "pinned"])(
  "binds native Antigravity MCP to the Host workspace rather than the launcher directory (%s)",
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), "bykit-antigravity-"));
    const project = join(root, "project");
    mkdirSync(project);
    const writers = new HostRunWriters();
    const backend = new HostChildBackend({}, undefined, undefined, writers);
    const script = join(root, "agy.cjs");
    writeFileSync(
      script,
      `
    require('node:fs').writeFileSync('observed.json', JSON.stringify({
      launcher: process.cwd(), workspace: process.env.BYKIT_CWD
    }));
  `,
    );
    const pinned = join(root, "custom");
    mkdirSync(pinned);
    vi.stubEnv("BYKIT_CWD", mode === "pinned" ? pinned : undefined);
    backend.bykitHooksEnabled = async () => mode !== "disabled";
    vi.spyOn(backend, "resolve").mockResolvedValue(script);
    const hostRun = writers.reserve({
      owner: {},
      sessionId: "logical",
      runId: "test",
      isCurrent: () => true,
    });
    try {
      await writers.setExecutionCwd(hostRun, project);
      await backend.invoke("harness_spawn", {
        command: script,
        cwd: root,
        binaryProvider: "antigravity",
        sessionId: "logical#1",
        args: [],
        hostRun,
      });
      const result = await vi.waitFor(
        () => JSON.parse(readFileSync(join(root, "observed.json"), "utf8")),
        { timeout: 5000 },
      );
      expect(realpathSync.native(result.launcher)).toBe(realpathSync.native(root));
      if (mode === "disabled") expect(result.workspace).toBeUndefined();
      else
        expect(realpathSync.native(result.workspace)).toBe(
          realpathSync.native(mode === "pinned" ? pinned : project),
        );
    } finally {
      vi.unstubAllEnvs();
      await writers.finish(hostRun);
      await backend.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
