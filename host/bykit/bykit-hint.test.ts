import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostStore } from "../store";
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
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

it("adds the instruction block only when bykit resolves", async () => {
  const host = store();
  const hint = await bykitHint(host, async () => "/usr/bin/bykit");
  expect(hint).toBe(BYKIT_HINT);
  expect(hint).toContain("Bykit MCP if present");
  expect(hint).toContain("bykit_*");
  expect(hint).toContain("bykit_batch");
  expect(hint).not.toContain("even for one lookup");
  expect(hint).toContain("bykit run -- <test/build>");
  expect(hint).toContain("bykit <cmd> --help");
  expect(hint).not.toContain("Never write files");
  expect(hint.length).toBeLessThanOrEqual(220);
  expect(BYKIT_CHILD_HINT.length).toBeLessThanOrEqual(185);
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

it("formats role- and OS-specific hints and skips Unix tool probes on Windows", async () => {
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
  expect(lookup).toHaveBeenCalled();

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
