import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { managedBykitPath, managedBykitVersion, setManagedBykitDataDir } from "./bykit-path";
import { BykitUpdater, parseChecksumForAsset, syncUserOwnedPathBinaries } from "./bykit-updater";

const folders: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  folders.push(dir);
  return dir;
}

function makeHostBundle(
  version: string,
  content: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const folder = tempDir("bykit-host-");
  const name = platform === "win32" ? "bykit.exe" : "bykit";
  mkdirSync(join(folder, "bin"), { recursive: true });
  writeFileSync(join(folder, "bin", name), content, "utf8");
  writeFileSync(join(folder, "version.json"), JSON.stringify({ bykitVersion: version }), "utf8");
  return folder;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeWindowsZipArchive(content: string): {
  assetName: string;
  bytes: Buffer;
  sha256: string;
} {
  const name = Buffer.from("bykit.exe", "utf8");
  const data = Buffer.from(content, "utf8");
  const checksum = crc32(data);
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);

  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  name.copy(central, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length + data.length, 16);

  const bytes = Buffer.concat([local, data, central, eocd]);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { assetName: "bykit-v0.4.0-x86_64-pc-windows-msvc.zip", bytes, sha256 };
}

function makeArchive(content: string): { assetName: string; bytes: Buffer; sha256: string } {
  const staging = tempDir("bykit-archive-");
  const windows = process.platform === "win32";
  const name = windows ? "bykit.exe" : "bykit";
  writeFileSync(join(staging, name), content, "utf8");
  const triple =
    process.platform === "win32"
      ? "x86_64-pc-windows-msvc"
      : process.platform === "darwin"
        ? process.arch === "arm64"
          ? "aarch64-apple-darwin"
          : "x86_64-apple-darwin"
        : "x86_64-unknown-linux-gnu";
  const assetName = `bykit-v0.4.0-${triple}.${windows ? "zip" : "tar.gz"}`;
  const archivePath = join(staging, assetName);
  if (windows) {
    const systemTar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    const tar = existsSync(systemTar) ? systemTar : "tar";
    execFileSync(tar, ["-a", "-cf", archivePath, "-C", staging, name], { windowsHide: true });
  } else {
    execFileSync("tar", ["-czf", archivePath, "-C", staging, name], { windowsHide: true });
  }
  const bytes = readFileSync(archivePath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { assetName, bytes, sha256 };
}

afterEach(() => {
  setManagedBykitDataDir(undefined);
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("parseChecksumForAsset", () => {
  it("extracts the matching SHA-256 hash", () => {
    const hash = "a".repeat(64);
    const text = `${"0".repeat(64)}  other.zip\n${hash} *bykit-v0.4.0-x86_64-pc-windows-msvc.zip\n`;
    expect(parseChecksumForAsset(text, "bykit-v0.4.0-x86_64-pc-windows-msvc.zip")).toBe(hash);
    expect(parseChecksumForAsset(text, "missing.zip")).toBeUndefined();
  });
});

describe("BykitUpdater", () => {
  it("seeds the fixed path from the bundled binary and skips when already current", async () => {
    const dataDir = tempDir("bykit-data-");
    const hostFolder = makeHostBundle("0.3.5", "bundled-0.3.5");
    const updater = new BykitUpdater({ dataDir, hostFolder, enabled: false });

    const first = await updater.seedFromBundled();
    expect(first.seeded).toBe(true);
    expect(first.version).toBe("0.3.5");
    expect(managedBykitVersion(dataDir)).toBe("0.3.5");
    expect(readFileSync(managedBykitPath(dataDir)!, "utf8")).toBe("bundled-0.3.5");

    const second = await updater.seedFromBundled();
    expect(second.seeded).toBe(false);
    expect(second.version).toBe("0.3.5");
  });

  it("downloads, verifies SHA-256, and replaces the binary at the same fixed path", async () => {
    const dataDir = tempDir("bykit-data-");
    const hostFolder = makeHostBundle("0.3.5", "bundled-0.3.5");
    const { assetName, bytes, sha256 } = makeArchive("release-0.4.0");
    const onUpdated = vi.fn();

    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/releases/latest")) return Response.json({ tag_name: "v0.4.0" });
      if (url.endsWith("/SHA256SUMS")) return new Response(`${sha256}  ${assetName}\n`);
      if (url.endsWith(`/${assetName}`)) return new Response(new Uint8Array(bytes));
      return new Response("not found", { status: 404 });
    };

    const updater = new BykitUpdater({
      dataDir,
      hostFolder,
      fetcher,
      enabled: false,
      onUpdated,
    });

    const result = await updater.checkNow();
    expect(result).toEqual({ updated: true, version: "0.4.0", reason: "updated" });
    const fixedPath = managedBykitPath(dataDir)!;
    expect(managedBykitVersion(dataDir)).toBe("0.4.0");
    expect(readFileSync(fixedPath, "utf8")).toBe("release-0.4.0");
    expect(onUpdated).toHaveBeenCalledWith({ version: "0.4.0", path: fixedPath });

    // Second check sees 0.4.0 is already installed and skips download.
    const again = await updater.checkNow();
    expect(again).toEqual({ updated: false, version: "0.4.0", reason: "up-to-date" });
  });

  it("refuses to overwrite the binary when SHA-256 verification fails", async () => {
    const dataDir = tempDir("bykit-data-");
    const hostFolder = makeHostBundle("0.3.5", "bundled-0.3.5");
    const { assetName, bytes } = makeArchive("tampered-0.4.0");
    const wrongHash = "f".repeat(64);

    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/releases/latest")) return Response.json({ tag_name: "v0.4.0" });
      if (url.endsWith("/SHA256SUMS")) return new Response(`${wrongHash}  ${assetName}\n`);
      if (url.endsWith(`/${assetName}`)) return new Response(new Uint8Array(bytes));
      return new Response("not found", { status: 404 });
    };

    const updater = new BykitUpdater({ dataDir, hostFolder, fetcher, enabled: false });
    await expect(updater.checkNow()).rejects.toThrow(/checksum mismatch/);
    expect(managedBykitVersion(dataDir)).toBe("0.3.5");
    expect(readFileSync(managedBykitPath(dataDir)!, "utf8")).toBe("bundled-0.3.5");
  });

  it("downloads the x64 Windows archive on win32-arm64 and skips unsupported linux-arm64", async () => {
    const dataDir = tempDir("bykit-data-arm64-");
    const hostFolder = makeHostBundle("0.3.5", "bundled-0.3.5", "win32");
    const { assetName, bytes, sha256 } = makeWindowsZipArchive("release-0.4.0-win64");
    const requestedUrls: string[] = [];

    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/releases/latest")) return Response.json({ tag_name: "v0.4.0" });
      if (url.endsWith("/SHA256SUMS")) return new Response(`${sha256}  ${assetName}\n`);
      if (url.endsWith(`/${assetName}`)) return new Response(new Uint8Array(bytes));
      return new Response("not found", { status: 404 });
    };

    const winArmUpdater = new BykitUpdater({
      dataDir,
      hostFolder,
      platform: "win32",
      arch: "arm64",
      fetcher,
      enabled: false,
    });
    expect(await winArmUpdater.checkNow()).toEqual({
      updated: true,
      version: "0.4.0",
      reason: "updated",
    });
    expect(requestedUrls.some((url) => url.endsWith(`/${assetName}`))).toBe(true);
    expect(managedBykitVersion(dataDir, "win32")).toBe("0.4.0");
    expect(readFileSync(managedBykitPath(dataDir, "win32")!, "utf8")).toBe("release-0.4.0-win64");

    const linuxArmFetcher = vi.fn<typeof fetch>();
    const linuxArmUpdater = new BykitUpdater({
      dataDir: tempDir("bykit-data-linux-arm64-"),
      hostFolder: makeHostBundle("0.3.5", "bundled-0.3.5", "linux"),
      platform: "linux",
      arch: "arm64",
      fetcher: linuxArmFetcher,
      enabled: false,
    });
    expect(await linuxArmUpdater.checkNow()).toEqual({
      updated: false,
      reason: "unsupported-target",
    });
    expect(linuxArmFetcher).not.toHaveBeenCalled();
  });

  it("checks release metadata in checkAvailable without downloading archives and reports current/behind/unknown", async () => {
    const dataDir = tempDir("bykit-check-");
    const hostFolder = makeHostBundle("0.3.5", "bundled-0.3.5");
    const requestedUrls: string[] = [];
    let releaseTag = "v0.4.0";
    let failNext = false;

    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (failNext) return new Response("rate limited", { status: 429 });
      if (url.endsWith("/releases/latest")) return Response.json({ tag_name: releaseTag });
      throw new Error(`Unexpected download during checkAvailable: ${url}`);
    };

    const updater = new BykitUpdater({ dataDir, hostFolder, fetcher, enabled: false });
    const behind = await updater.checkAvailable();
    expect(behind.status).toBe("behind");
    expect(behind.currentVersion).toBe("0.3.5");
    expect(behind.latestVersion).toBe("0.4.0");
    expect(typeof behind.checkedAt).toBe("number");
    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toMatch(/\/releases\/latest$/);
    expect(updater.status()).toMatchObject({
      latestVersion: "0.4.0",
      updateAvailable: true,
      checking: false,
      updating: false,
      updateError: null,
    });

    releaseTag = "v0.3.5";
    const current = await updater.checkAvailable();
    expect(current.status).toBe("current");
    expect(updater.status().updateAvailable).toBe(false);

    failNext = true;
    const unknown = await updater.checkAvailable();
    expect(unknown.status).toBe("unknown");
    expect(unknown.error).toContain("HTTP 429");
    expect(updater.status().updateError).toContain("HTTP 429");
  });

  it("deduplicates concurrent installUpdate calls and honors readAutoUpdate on scheduled checks", async () => {
    const dataDir = tempDir("bykit-policy-");
    const hostFolder = makeHostBundle("0.3.5", "bundled-0.3.5");
    const { assetName, bytes, sha256 } = makeArchive("release-0.4.0");
    const requestedUrls: string[] = [];
    let autoUpdate = false;
    let releaseSumsGate!: () => void;
    const sumsGate = new Promise<void>((resolve) => {
      releaseSumsGate = resolve;
    });

    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/releases/latest")) return Response.json({ tag_name: "v0.4.0" });
      if (url.endsWith("/SHA256SUMS")) {
        await sumsGate;
        return new Response(`${sha256}  ${assetName}\n`);
      }
      if (url.endsWith(`/${assetName}`)) return new Response(new Uint8Array(bytes));
      return new Response("not found", { status: 404 });
    };

    const updater = new BykitUpdater({
      dataDir,
      hostFolder,
      fetcher,
      enabled: false,
      readAutoUpdate: async () => autoUpdate,
    });

    // Scheduled check with autoUpdate=false checks metadata only and never downloads the archive.
    const notifyOnly = await updater.runScheduledCheck();
    expect(notifyOnly).toMatchObject({ status: "behind", latestVersion: "0.4.0" });
    expect(requestedUrls.some((url) => url.endsWith(`/${assetName}`))).toBe(false);
    expect(managedBykitVersion(dataDir)).toBe("0.3.5");
    expect(updater.status().updateAvailable).toBe(true);

    // Two concurrent installUpdate calls share one in-flight download.
    const first = updater.installUpdate();
    const second = updater.installUpdate();
    await vi.waitFor(() => {
      expect(updater.status().updating).toBe(true);
    });
    releaseSumsGate();
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toEqual({ updated: true, version: "0.4.0", reason: "updated" });
    expect(r2).toEqual(r1);
    expect(requestedUrls.filter((url) => url.endsWith(`/${assetName}`))).toHaveLength(1);
    expect(updater.status()).toMatchObject({
      latestVersion: "0.4.0",
      updateAvailable: false,
      updating: false,
      updateError: null,
    });

    // Scheduled check with autoUpdate=true delegates to installUpdate and reports up-to-date.
    autoUpdate = true;
    const autoResult = await updater.runScheduledCheck();
    expect(autoResult).toEqual({ updated: false, version: "0.4.0", reason: "up-to-date" });
  });

  it("syncs global agent setup once per managed version >= 0.4.14, uninstalls on disable, and respects failures", async () => {
    const dataDir = tempDir("bykit-global-setup-");
    const olderHost = makeHostBundle("0.4.13", "bundled-0.4.13");
    const runGlobalSetup = vi.fn(async () => true);
    const runGlobalUninstall = vi.fn(async () => undefined);

    const olderUpdater = new BykitUpdater({
      dataDir,
      hostFolder: olderHost,
      enabled: false,
      globalSetupEnabled: true,
      runGlobalSetup,
      runGlobalUninstall,
    });
    await olderUpdater.seedFromBundled();
    expect(await olderUpdater.syncGlobalSetup()).toEqual({
      synced: false,
      reason: "unsupported-version",
    });
    expect(runGlobalSetup).not.toHaveBeenCalled();

    // Upgrading to >= 0.4.14 syncs once and records a stamp so subsequent restarts are no-ops.
    const newerHost = makeHostBundle("0.4.14", "bundled-0.4.14");
    let settingEnabled = false;
    const updater = new BykitUpdater({
      dataDir,
      hostFolder: newerHost,
      enabled: false,
      globalSetupEnabled: true,
      readGlobalSetupEnabled: async () => settingEnabled,
      runGlobalSetup,
      runGlobalUninstall,
    });
    await updater.seedFromBundled();
    expect(await updater.syncGlobalSetup()).toEqual({ synced: false, reason: "disabled" });
    expect(await updater.uninstallGlobalSetup()).toEqual({
      synced: false,
      reason: "not-installed",
    });
    expect(runGlobalSetup).not.toHaveBeenCalled();
    expect(runGlobalUninstall).not.toHaveBeenCalled();

    settingEnabled = true;
    const first = await updater.syncGlobalSetup();
    expect(first).toEqual({ synced: true, reason: "synced" });
    expect(runGlobalSetup).toHaveBeenCalledTimes(1);
    expect(runGlobalSetup).toHaveBeenCalledWith(managedBykitPath(dataDir));

    const second = await updater.syncGlobalSetup();
    expect(second).toEqual({ synced: false, reason: "already-synced" });
    expect(runGlobalSetup).toHaveBeenCalledTimes(1);

    // Disabling bykitInstructions uninstalls global setup and removes the stamp.
    const uninstalled = await updater.uninstallGlobalSetup();
    expect(uninstalled).toEqual({ synced: true, reason: "uninstalled" });
    expect(runGlobalUninstall).toHaveBeenCalledTimes(1);
    expect(runGlobalUninstall).toHaveBeenCalledWith(managedBykitPath(dataDir));
    expect(await updater.uninstallGlobalSetup()).toEqual({
      synced: false,
      reason: "not-installed",
    });

    // Re-enabling after uninstall syncs again cleanly.
    expect(await updater.syncGlobalSetup()).toEqual({ synced: true, reason: "synced" });
    expect(runGlobalSetup).toHaveBeenCalledTimes(2);

    // Errors never throw or block Host startup/updates.
    const failingDataDir = tempDir("bykit-global-setup-fail-");
    const failingUpdater = new BykitUpdater({
      dataDir: failingDataDir,
      hostFolder: newerHost,
      enabled: false,
      globalSetupEnabled: true,
      runGlobalSetup: async () => {
        throw new Error("permission denied");
      },
    });
    await failingUpdater.seedFromBundled();
    expect(await failingUpdater.syncGlobalSetup()).toEqual({ synced: false, reason: "failed" });
  });

  it("syncUserOwnedPathBinaries updates only older regular files in allowlisted user-owned dirs", async () => {
    const fakeHome = tempDir("bykit-sync-home-");
    const managedDir = join(fakeHome, ".bycoda-host", "bin");
    const cargoBin = join(fakeHome, ".cargo", "bin");
    const localBin = join(fakeHome, ".local", "bin");
    const foreignBin = join(fakeHome, "homebrew-fake", "bin");
    mkdirSync(managedDir, { recursive: true });
    mkdirSync(cargoBin, { recursive: true });
    mkdirSync(localBin, { recursive: true });
    mkdirSync(foreignBin, { recursive: true });

    const exe = process.platform === "win32" ? "bykit.exe" : "bykit";
    const managedExe = join(managedDir, exe);
    const olderCargoExe = join(cargoBin, exe);
    const newerLocalExe = join(localBin, exe);
    const foreignExe = join(foreignBin, exe);

    writeFileSync(managedExe, "NEW-0.4.18");
    writeFileSync(olderCargoExe, "OLD-0.4.16");
    writeFileSync(newerLocalExe, "NEWER-0.5.0");
    writeFileSync(foreignExe, "OLD-FOREIGN-0.4.12");

    const sep = process.platform === "win32" ? ";" : ":";
    const result = await syncUserOwnedPathBinaries({
      managedPath: managedExe,
      managedVersion: "0.4.18",
      homeDir: fakeHome,
      env: { PATH: [managedDir, cargoBin, localBin, foreignBin].join(sep) },
      probeVersion: async (p) => {
        if (p === olderCargoExe) return "0.4.16";
        if (p === newerLocalExe) return "0.5.0";
        if (p === foreignExe) return "0.4.12";
        return undefined;
      },
    });

    expect(result.failed).toEqual([]);
    expect(result.updated).toEqual([olderCargoExe]);
    expect(readFileSync(olderCargoExe, "utf8")).toBe("NEW-0.4.18");
    expect(readFileSync(newerLocalExe, "utf8")).toBe("NEWER-0.5.0");
    expect(readFileSync(foreignExe, "utf8")).toBe("OLD-FOREIGN-0.4.12");
  });
});
