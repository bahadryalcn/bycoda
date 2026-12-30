import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostStore } from "../store";
import * as processExecution from "../../src/shared/lib/processExecution.node";
import * as bykitPath from "./bykit-path";
import snapshot from "./bykit-guidance.json";
import { readBykitGuidance } from "./bykit-guidance";
import {
  BYKIT_CHILD_HINT,
  BYKIT_HINT,
  bykitAvailable,
  bykitHint,
  formatBykitHint,
  readBykitAutoUpdate,
  readBykitEnabled,
  readBykitStatus,
  resetBykitCache,
  saveBykitAutoUpdate,
  saveBykitEnabled,
} from "./bykit-hint";

const cleanups: (() => Promise<void>)[] = [];

function store() {
  const dir = mkdtempSync(join(tmpdir(), "bykit-"));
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
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

it("loads compact instructions once from the managed binary and falls back after an incompatible update", async () => {
  const host = store();
  const path = join(tmpdir(), "managed-test", "bykit");
  const probe = vi.spyOn(processExecution, "execFileAsync");
  vi.spyOn(bykitPath, "bundledBykitPath").mockReturnValue(path);
  const reply = (stdout: string) => ({ stdout, stderr: "" });
  probe.mockResolvedValueOnce(
    reply(JSON.stringify({ owner: "bykit owner", child: "bykit child" })),
  );
  const hint = (role: "owner" | "child") =>
    bykitHint(host, undefined, undefined, undefined, {
      platform: "linux",
      harness: "cursor",
      role,
    });
  const [owner, child] = await Promise.all([hint("owner"), hint("child")]);
  expect(owner).toContain("bykit owner");
  expect(child).toContain("bykit child");
  expect(probe).toHaveBeenCalledTimes(1);
  expect(probe).toHaveBeenCalledWith(
    path,
    ["setup", "--print-instructions"],
    expect.objectContaining({ windowsHide: true }),
  );
  resetBykitCache();
  probe.mockResolvedValueOnce(reply("invalid"));
  expect(await hint("owner")).toContain(snapshot.owner);
  probe.mockResolvedValueOnce(
    reply(JSON.stringify({ owner: "bykit ".repeat(40), child: "bykit child" })),
  );
  expect(await readBykitGuidance(path)).toBeUndefined();
  probe.mockRejectedValueOnce(new Error("older binary"));
  expect(await readBykitGuidance(path)).toBeUndefined();
});

const managed =
  "<!-- bykit:start -->\nbykit json FILE 'KEY.PATH'\nbykit find -c -e PAT -- PATH\nbykit replace OLD NEW PATH --apply\n<!-- bykit:end -->";

it("keeps standalone provider guidance intact and scopes the opt-out to the session", async () => {
  const host = store();
  const home = mkdtempSync(join(tmpdir(), "bykit-profile-"));
  try {
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, ".claude"));
    vi.stubEnv("CODEX_HOME", join(home, ".codex"));
    vi.stubEnv("GROK_HOME", join(home, ".grok"));
    vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
    for (const [harness, dir, file] of [
      ["codex", ".codex", "AGENTS.md"],
      ["claude", ".claude", "CLAUDE.md"],
      ["gemini", ".gemini", "GEMINI.md"],
      ["antigravity", ".gemini", "GEMINI.md"],
      ["opencode", ".config/opencode", "AGENTS.md"],
      ["grok", ".grok", "AGENTS.md"],
      ["pi", ".pi/agent", "AGENTS.md"],
      ["omp", ".omp/agent", "AGENTS.md"],
    ]) {
      const hint = () =>
        bykitHint(host, async () => "bykit", undefined, undefined, { harness, platform: "linux" });
      mkdirSync(join(home, dir), { recursive: true });
      const path = join(home, dir, file);
      writeFileSync(path, "Owner instructions");
      await saveBykitEnabled(host, true);
      expect(await hint()).toContain("bykit json");
      writeFileSync(path, managed);
      expect(await hint(), harness).not.toContain("bykit json");
      await saveBykitEnabled(host, false);
      expect(await hint(), harness).toContain("Do not use Bykit");
      writeFileSync(path, "Owner instructions");
      expect(await hint()).toBe("");
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("supplements older native profiles only when the active binary advertises inspect", async () => {
  const host = store();
  const dir = mkdtempSync(join(tmpdir(), "bykit-inspect-"));
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  vi.stubEnv("CODEX_HOME", dir);
  const path = join(dir, "AGENTS.md");
  writeFileSync(path, managed);
  vi.spyOn(bykitPath, "bundledBykitPath").mockReturnValue(join(dir, "bykit"));
  const probe = vi.spyOn(processExecution, "execFileAsync");
  const hint = () =>
    bykitHint(host, undefined, undefined, undefined, { platform: "linux", harness: "codex" });
  probe.mockResolvedValueOnce({ stdout: JSON.stringify(snapshot), stderr: "" });
  expect(await hint()).toBe("");
  resetBykitCache();
  const trace = "Trace: bykit inspect NAME PATH";
  probe.mockResolvedValueOnce({
    stdout: JSON.stringify({ owner: trace, child: trace }),
    stderr: "",
  });
  expect(await hint()).toBe(trace);
  writeFileSync(path, managed.replace("<!-- bykit:end -->", trace + "\n<!-- bykit:end -->"));
  expect(await hint()).toBe("");
  resetBykitCache();
  const inspect = "Def+callers: bykit inspect NAME PATH";
  const files = "Files: bykit read A B";
  probe.mockResolvedValueOnce({
    stdout: JSON.stringify({ owner: [inspect, files].join("\n"), child: inspect }),
    stderr: "",
  });
  expect(await hint()).toBe(files);
  writeFileSync(path, managed);
  expect(await hint()).toBe([inspect, files].join("\n"));
  expect(
    await bykitHint(host, undefined, undefined, undefined, {
      harness: "codex",
      platform: "linux",
      role: "child",
    }),
  ).toBe(inspect);
  const project = join(dir, "project");
  mkdirSync(project);
  writeFileSync(
    join(project, "AGENTS.md"),
    managed.replace("<!-- bykit:end -->", files + "\n<!-- bykit:end -->"),
  );
  writeFileSync(path, managed.replace("<!-- bykit:end -->", inspect + "\n<!-- bykit:end -->"));
  expect(
    await bykitHint(host, undefined, undefined, undefined, {
      harness: "codex",
      platform: "linux",
      cwd: project,
    }),
  ).toBe("");
});

it("fills only missing SQL, log and count hints advertised for the active role", async () => {
  const host = store();
  const dir = mkdtempSync(join(tmpdir(), "bykit-specialists-"));
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  vi.stubEnv("CODEX_HOME", dir);
  const project = join(dir, "project");
  mkdirSync(project);
  const sql = 'bykit sql DB --schema or "SQL"';
  const log = "bykit log FILE";
  const count = "bykit find -c -e P -e Q -g G";
  const block = (line: string) =>
    managed.replace("<!-- bykit:end -->", line + "\n<!-- bykit:end -->");
  writeFileSync(join(dir, "AGENTS.md"), block(sql));
  const local = join(project, "AGENTS.md");
  writeFileSync(local, block("private instructions"));
  vi.spyOn(bykitPath, "bundledBykitPath").mockReturnValue(join(dir, "bykit"));
  vi.spyOn(processExecution, "execFileAsync").mockResolvedValueOnce({
    stdout: JSON.stringify({ owner: [sql, log, "bykit read A B", count].join("\n"), child: log }),
    stderr: "",
  });
  const hint = (role: "owner" | "child") =>
    bykitHint(host, undefined, undefined, undefined, {
      platform: "linux",
      harness: "codex",
      cwd: project,
      role,
    });
  const read = "Files: bykit read A B";
  expect(await hint("owner")).toBe([log, count, read].join("\n"));
  expect(await hint("child")).toBe(log);
  writeFileSync(local, block([log, read].join("\n")));
  expect(await hint("owner")).toBe(count);
  expect(await hint("child")).toBe("");
  writeFileSync(local, block([log, count, read].join("\n")));
  expect(await hint("owner")).toBe("");
});

it("adds only the missing line lookup to earlier profiles and never quotes their text", async () => {
  const host = store();
  const dir = mkdtempSync(join(tmpdir(), "bykit-guidance-"));
  vi.stubEnv("CODEX_HOME", dir);
  const path = join(dir, "AGENTS.md");
  const hint = () =>
    bykitHint(host, async () => "bykit", undefined, undefined, {
      harness: "codex",
      platform: "linux",
    });
  try {
    const legacy = managed.replace(
      "<!-- bykit:end -->",
      "Symbol: bykit read FILE -s NAME\nprivate\n<!-- bykit:end -->",
    );
    writeFileSync(path, legacy);
    await saveBykitEnabled(host, true);
    expect(await hint()).toBe("Line: bykit find NAME FILE");
    await saveBykitEnabled(host, false);
    expect(await hint()).not.toContain("bykit find");
    // A transient project lookup error cannot erase the global opt-out.
    expect(
      await bykitHint(host, async () => "bykit", undefined, undefined, {
        harness: "codex",
        cwd: "invalid\0directory",
      }),
    ).toContain("Do not use Bykit");
    await saveBykitEnabled(host, true);
    writeFileSync(path, legacy.replace("Symbol:", "Line: bykit find NAME FILE\nBody:"));
    expect(await hint()).toBe("");
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("avoids repeating managed Codex guidance and respects overrides", async () => {
  const host = store();
  const dir = mkdtempSync(join(tmpdir(), "bykit-instructions-"));
  const hint = () =>
    bykitHint(host, async () => "bykit", undefined, undefined, {
      harness: "codex",
      platform: "win32",
    });
  vi.stubEnv("CODEX_HOME", dir);
  try {
    const text = managed;
    expect(await hint()).toContain("bykit json");
    writeFileSync(join(dir, "AGENTS.md"), text);
    expect(await hint()).toBe("");
    writeFileSync(join(dir, "AGENTS.md"), text.replace("bykit replace OLD NEW PATH --apply\n", ""));
    expect(await hint()).toBe(
      "Edit: edit tool (CRLF/LF & UTF-8) or bykit replace OLD NEW PATH --apply, never sed -i/scripts.",
    );
    writeFileSync(join(dir, "AGENTS.md"), text);
    writeFileSync(join(dir, "AGENTS.override.md"), "Project rules");
    expect(await hint()).toContain("bykit json");
    const cwd = join(dir, "worktree");
    mkdirSync(cwd);
    writeFileSync(join(cwd, "AGENTS.md"), managed);
    expect(
      await bykitHint(host, async () => "bykit", undefined, undefined, {
        harness: "codex",
        cwd,
        platform: "linux",
      }),
    ).toBe("");
    writeFileSync(join(dir, "AGENTS.override.md"), text.split("<!-- bykit:end")[0]);
    expect(await hint()).toContain("bykit json");
    writeFileSync(join(dir, "AGENTS.override.md"), text);
    expect(await hint()).not.toContain("bykit json");
    expect(
      await bykitHint(host, async () => "bykit", undefined, undefined, { harness: "cursor" }),
    ).toContain("bykit json");
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("adds the instruction block only when bykit resolves", async () => {
  const host = store();
  const hint = await bykitHint(host, async () => "/usr/bin/bykit");
  expect(hint).toBe(BYKIT_HINT);
  expect(hint).toContain("bykit json FILE [KEY.PATH]");
  expect(hint).toContain("Skip discovery");
  expect(hint).not.toContain("even for one lookup");
  expect(hint).toContain("bykit run -- CMD");
  expect(hint).not.toContain("--help");
  expect(hint).not.toContain("Never write files");
  expect(hint.length).toBeLessThanOrEqual(340);
  expect(BYKIT_CHILD_HINT.length).toBeLessThanOrEqual(300);
  resetBykitCache();
  expect(await bykitHint(host, async () => undefined)).toBe("");
});

it("follows the owner's switch, which is on until a choice is saved", async () => {
  const host = store();
  const installed = async () => "/usr/bin/bykit";
  expect(await readBykitEnabled(host)).toBe(true);
  expect(await saveBykitEnabled(host, false)).toBe(false);
  expect(await readBykitEnabled(host)).toBe(false);
  expect(await bykitHint(host, installed)).toBe("");
  await saveBykitEnabled(host, true);
  expect(await bykitHint(host, installed)).toBe(BYKIT_HINT);
  await expect(saveBykitEnabled(host, "off")).rejects.toThrow("true or false");
  expect(await readBykitEnabled(host)).toBe(true);
});

it("treats a lookup error as absent", async () => {
  expect(await bykitAvailable(() => Promise.reject(new Error("denied")))).toBe(false);
});

it("treats a hung lookup as absent after the deadline", async () => {
  vi.useFakeTimers();
  const pending = bykitAvailable(() => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await pending).toBe(false);
});

it("reuses the answer for a minute, then looks again", async () => {
  const lookup = vi.fn(async () => "bykit");
  let now = 1_000;
  await bykitAvailable(lookup, () => now);
  now += 30_000;
  await bykitAvailable(lookup, () => now);
  expect(lookup).toHaveBeenCalledTimes(1);
  now += 40_000;
  await bykitAvailable(lookup, () => now);
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("gives the hint for a bundled-only bykit and stays empty when the switch is off", async () => {
  const host = store();
  const bundled = () => "/host/bin/bykit";
  expect(await bykitHint(host, async () => undefined, undefined, bundled)).toBe(
    formatBykitHint({ nativeTools: { rg: false } }),
  );
  await saveBykitEnabled(host, false);
  expect(await bykitHint(host, async () => undefined, undefined, bundled)).toBe("");
});

it("formats role- and OS-specific hints and skips unnecessary native tool probes on every OS", async () => {
  const host = store();
  const bundled = () => "/host/bin/bykit";
  const lookup = vi.fn(async () => undefined);

  const winChild = await bykitHint(host, lookup, undefined, bundled, {
    platform: "win32",
    role: "child",
  });
  expect(winChild).toBe(formatBykitHint({ platform: "win32", role: "child" }));
  expect(lookup).not.toHaveBeenCalled();

  const linuxChildNoRg = await bykitHint(host, lookup, undefined, bundled, {
    platform: "linux",
    role: "child",
  });
  expect(linuxChildNoRg).toBe(
    formatBykitHint({ platform: "linux", role: "child", nativeTools: { rg: false } }),
  );
  expect(lookup).not.toHaveBeenCalled();

  vi.stubEnv("CLAUDE_CONFIG_DIR", join(tmpdir(), "bykit-empty-claude-profile"));
  const claudeOwner = await bykitHint(host, lookup, undefined, bundled, {
    platform: "darwin",
    role: "owner",
    harness: "claude",
  });
  expect(claudeOwner).toBe(
    formatBykitHint({
      platform: "darwin",
      role: "owner",
      harness: "claude",
      nativeTools: { rg: false },
    }),
  );
  vi.unstubAllEnvs();
  expect(claudeOwner).not.toContain("edit (stdin");
});

it("reports managed, bundled, path, and absent bykit status snapshots", async () => {
  const host = store();

  const managed = await readBykitStatus(host, {
    platform: "win32",
    managedPath: () => "C:\\data\\bin\\bykit.exe",
    managedVersion: () => "0.5.0",
    bundledPath: () => "C:\\data\\bin\\bykit.exe",
    bundledVersion: () => "0.4.0",
    nativeTools: { rg: true, jq: false, sqlite3: false },
  });
  expect(managed).toEqual({
    available: true,
    enabled: true,
    source: "managed",
    version: "0.5.0",
    platform: "windows",
    missingTools: ["jq", "sqlite3"],
  });

  const bundled = await readBykitStatus(host, {
    platform: "darwin",
    managedPath: () => undefined,
    bundledPath: () => "/host/bin/bykit",
    bundledVersion: () => "0.4.2",
    nativeTools: { rg: true, jq: true, sqlite3: true },
  });
  expect(bundled).toEqual({
    available: true,
    enabled: true,
    source: "bundled",
    version: "0.4.2",
    platform: "macos",
    missingTools: [],
  });

  resetBykitCache();
  await saveBykitEnabled(host, false);
  const pathOnly = await readBykitStatus(host, {
    platform: "linux",
    managedPath: () => undefined,
    bundledPath: () => undefined,
    lookup: async (cmd) => (cmd === "bykit" || cmd === "sqlite3" ? `/usr/bin/${cmd}` : undefined),
  });
  expect(pathOnly).toEqual({
    available: true,
    enabled: false,
    source: "path",
    version: null,
    platform: "linux",
    missingTools: ["rg", "jq"],
  });

  resetBykitCache();
  const absent = await readBykitStatus(host, {
    platform: "linux",
    managedPath: () => undefined,
    bundledPath: () => undefined,
    lookup: async () => undefined,
  });
  expect(absent).toEqual({
    available: false,
    enabled: false,
    source: "none",
    version: null,
    platform: "linux",
    missingTools: ["rg", "jq", "sqlite3"],
  });
});

it("persists bykitAutoUpdate (defaulting to true) and merges updater state into readBykitStatus", async () => {
  const host = store();
  expect(await readBykitAutoUpdate(host)).toBe(true);
  expect(await saveBykitAutoUpdate(host, false)).toBe(false);
  expect(await readBykitAutoUpdate(host)).toBe(false);
  await expect(saveBykitAutoUpdate(host, "notify")).rejects.toThrow("true or false");

  const withUpdater = await readBykitStatus(host, {
    platform: "win32",
    managedPath: () => "C:\\data\\bin\\bykit.exe",
    managedVersion: () => "0.4.6",
    bundledPath: () => "C:\\data\\bin\\bykit.exe",
    nativeTools: { rg: true, jq: false, sqlite3: false },
    updater: {
      status: () => ({
        latestVersion: "0.4.9",
        updateAvailable: true,
        checking: false,
        updating: false,
        updateError: null,
        checkedAt: 1_700_000_000_000,
      }),
    },
  });
  expect(withUpdater).toEqual({
    available: true,
    enabled: true,
    source: "managed",
    version: "0.4.6",
    platform: "windows",
    missingTools: ["jq", "sqlite3"],
    latestVersion: "0.4.9",
    updateAvailable: true,
    autoUpdate: false,
    checking: false,
    updating: false,
    updateError: null,
    checkedAt: 1_700_000_000_000,
  });
});
