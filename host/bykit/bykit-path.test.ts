import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bykitAvailable, resetBykitCache } from "./bykit-hint";
import {
  bundledBykitPath,
  bundledBykitVersion,
  compareBykitVersions,
  managedBykitPath,
  managedBykitVersion,
  setManagedBykitDataDir,
  withBundledBykit,
  configureProviderBykit,
} from "./bykit-path";

const folders: string[] = [];
function hostFolder(bundled: boolean, name = process.platform === "win32" ? "bykit.exe" : "bykit") {
  const folder = mkdtempSync(join(tmpdir(), "bykit-path-"));
  folders.push(folder);
  if (bundled) {
    mkdirSync(join(folder, "bin"));
    writeFileSync(join(folder, "bin", name), "");
    writeFileSync(join(folder, "version.json"), JSON.stringify({ bykitVersion: "0.2.0" }));
  }
  return folder;
}
beforeEach(resetBykitCache);
afterEach(() => {
  setManagedBykitDataDir(undefined);
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

it("counts the bundled binary when PATH has none", async () => {
  const folder = hostFolder(true);
  expect(
    await bykitAvailable(
      async () => undefined,
      undefined,
      () => bundledBykitPath(folder),
    ),
  ).toBe(true);
  expect(bundledBykitVersion(folder)).toBe("0.2.0");
});

it("keeps the Windows PowerShell worker on the same executable as the enabled session", () => {
  const folder = hostFolder(true, "bykit.exe");
  const env: NodeJS.ProcessEnv = {};
  configureProviderBykit(env, false, "codex", folder, "win32");
  expect(env.BYKIT_DAEMON_BIN).toBeUndefined();
  const active: NodeJS.ProcessEnv = {};
  configureProviderBykit(active, true, "antigravity", folder, "win32");
  expect(active.BYKIT_DAEMON_BIN).toBe(join(folder, "bin", "bykit.exe"));
  const pinned = { BYKIT_DAEMON_BIN: "D:\\custom\\bykit.exe" };
  configureProviderBykit(pinned, true, "codex", folder, "win32");
  expect(pinned.BYKIT_DAEMON_BIN).toBe("D:\\custom\\bykit.exe");
});

it("counts a PATH-only bykit and reports absent when neither exists", async () => {
  const folder = hostFolder(false);
  expect(
    await bykitAvailable(
      async () => "/usr/bin/bykit",
      undefined,
      () => bundledBykitPath(folder),
    ),
  ).toBe(true);
  resetBykitCache();
  expect(
    await bykitAvailable(
      async () => undefined,
      undefined,
      () => bundledBykitPath(folder),
    ),
  ).toBe(false);
  expect(bundledBykitVersion(folder)).toBeUndefined();
});

it("counts bykit when both exist", async () => {
  const folder = hostFolder(true);
  expect(
    await bykitAvailable(
      async () => "/usr/bin/bykit",
      undefined,
      () => bundledBykitPath(folder),
    ),
  ).toBe(true);
});

it("scopes the bundled CLI and agent label to enabled provider children", () => {
  const folder = hostFolder(true, "bykit");
  const env: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
  configureProviderBykit(env, false, "codex", folder, "linux");
  expect(env).toEqual({ PATH: "/usr/bin", BYKIT_DISABLE_HOOK: "1" });
  const active: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
  configureProviderBykit(active, true, "antigravity", folder, "linux");
  expect(active.BYKIT_AGENT).toBe("antigravity");
  expect(active.BYKIT_HOST_GUIDED).toBe("1");
  expect(active.PATH).toBe(`${join(folder, "bin")}:/usr/bin`);
  configureProviderBykit(active, true, "unknown-private-name", folder, "linux");
  expect(active.BYKIT_AGENT).toBeUndefined();
  expect(active.BYKIT_HOST_GUIDED).toBeUndefined();
  expect(active.PATH).toBe(`${join(folder, "bin")}:/usr/bin`);
});

it("puts the bundled directory ahead of the user's PATH", () => {
  const folder = hostFolder(true, "bykit");
  const env = withBundledBykit({ PATH: "/usr/bin" }, folder, "linux");
  expect(env.PATH).toBe(`${join(folder, "bin")}:/usr/bin`);
});

it("keeps Windows Path spelling and merges duplicates case-insensitively", () => {
  const folder = hostFolder(true, "bykit.exe");
  const env = withBundledBykit({ Path: "C:\\Windows", PATH: "C:\\Other" }, folder, "win32");
  expect(env.Path).toBe(`${join(folder, "bin")};C:\\Windows`);
  expect(Object.keys(env).filter((key) => key.toUpperCase() === "PATH")).toEqual(["Path"]);
});

it("leaves the environment alone without a bundle", () => {
  const env = withBundledBykit({ PATH: "/usr/bin" }, hostFolder(false), "linux");
  expect(env).toEqual({ PATH: "/usr/bin" });
});

it("resolves the fixed-path managed binary when registered", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "bykit-managed-"));
  folders.push(dataDir);
  mkdirSync(join(dataDir, "bin"));
  const name = process.platform === "win32" ? "bykit.exe" : "bykit";
  writeFileSync(join(dataDir, "bin", name), "");
  writeFileSync(
    join(dataDir, "bin", "bykit-version.json"),
    JSON.stringify({ version: "0.4.0", source: "release" }),
  );
  setManagedBykitDataDir(dataDir);

  expect(managedBykitPath(dataDir)).toBe(join(dataDir, "bin", name));
  expect(managedBykitVersion(dataDir)).toBe("0.4.0");
  expect(bundledBykitPath()).toBe(join(dataDir, "bin", name));
  expect(bundledBykitVersion()).toBe("0.4.0");
  expect(compareBykitVersions("0.3.10", "0.3.9")).toBe(1);
  expect(compareBykitVersions("0.4.30-preview.46", "0.4.29")).toBe(1);
  expect(compareBykitVersions("0.4.30-preview.46", "0.4.30")).toBe(-1);
  expect(compareBykitVersions("0.4.30", "0.4.30-preview.46")).toBe(1);
  expect(compareBykitVersions("0.4.30-preview.10", "0.4.30-preview.9")).toBe(1);
});
