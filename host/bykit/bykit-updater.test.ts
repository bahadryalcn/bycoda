import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleDevicesRpc } from "../server/rpc-devices";
import { HostStore } from "../store";
import { managedBykitPath, managedBykitVersion, setManagedBykitDataDir } from "./bykit-path";
import { BykitUpdater, parseChecksumForAsset } from "./bykit-updater";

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
  it("scopes setup and toggle changes to this Host even when a legacy setup stamp exists", async () => {
    const dataDir = tempDir("bykit-host-only-");
    const store = new HostStore(join(dataDir, "host.db"));
    const hostFolder = makeHostBundle("0.4.29", "host-bundle");
    // Detect legacy calls even under Vitest, where global setup used to be disabled.
    const updater = Object.assign(new BykitUpdater({ dataDir, hostFolder, enabled: false }), {
      syncGlobalSetup: vi.fn(async () => undefined),
      uninstallGlobalSetup: vi.fn(async () => undefined),
    });
    const stamp = join(dataDir, "bin", "bykit-global-setup.json");
    mkdirSync(join(dataDir, "bin"), { recursive: true });
    const legacy = JSON.stringify({ version: "0.4.28", binaryPath: "standalone" });
    writeFileSync(stamp, legacy);
    try {
      updater.start();
      await vi.waitFor(() => expect(managedBykitVersion(dataDir)).toBe("0.4.29"));
      const resetPublications = vi.fn();
      const dependencies = {
        engine: { store },
        bykitUpdater: updater,
        mcpHub: { resetPublications },
        tasks: { limits: { settings: async () => ({}) }, tick: async () => undefined },
      } as unknown as Parameters<typeof handleDevicesRpc>[0];
      for (const enabled of [false, false, true]) {
        const request = {
          input: { method: "host.settings.save" },
          params: { bykitInstructions: enabled, includeUsage: false },
        } as unknown as Parameters<typeof handleDevicesRpc>[1];
        await handleDevicesRpc(dependencies, request);
        expect(request.result).toMatchObject({ bykitStatus: { enabled } });
      }
      expect(updater.syncGlobalSetup).not.toHaveBeenCalled();
      expect(updater.uninstallGlobalSetup).not.toHaveBeenCalled();
      expect(resetPublications).toHaveBeenCalledTimes(2);
      expect(readFileSync(stamp, "utf8")).toBe(legacy);
      expect(readFileSync(managedBykitPath(dataDir)!, "utf8")).toBe("host-bundle");
    } finally {
      updater.close();
      await store.close();
    }
  });

  it("keeps opted-in preview binaries until stable catches up", async () => {
    const dataDir = tempDir("bykit-preview-");
    const hostFolder = makeHostBundle("0.4.12", "old bundle");
    const updater = new BykitUpdater({ dataDir, hostFolder, enabled: false });
    await updater.seedFromBundled();
    writeFileSync(managedBykitPath(dataDir)!, "preview");
    writeFileSync(
      join(dataDir, "bin", "bykit-version.json"),
      JSON.stringify({
        source: "preview",
        version: "0.4.29",
        previewVersion: "0.4.30-preview.46",
      }),
    );
    expect((await updater.seedFromBundled()).seeded).toBe(false);
    expect(managedBykitVersion(dataDir)).toBe("0.4.30-preview.46");
    expect(readFileSync(managedBykitPath(dataDir)!, "utf8")).toBe("preview");
    const stable = new BykitUpdater({
      dataDir,
      hostFolder: makeHostBundle("0.4.30", "stable"),
      enabled: false,
    });
    expect((await stable.seedFromBundled()).seeded).toBe(true);
    expect(managedBykitVersion(dataDir)).toBe("0.4.30");
  });

  it("updates although an earlier backup is still locked", async () => {
    const dataDir = tempDir("bykit-locked-");
    const seed = (version: string) =>
      new BykitUpdater({
        dataDir,
        hostFolder: makeHostBundle(version, `bundle-${version}`, "win32"),
        platform: "win32",
        enabled: false,
      }).seedFromBundled();
    await seed("0.1.0");
    // A non-empty directory cannot be removed or renamed over, like a running backup.
    const locked = `${managedBykitPath(dataDir, "win32")}.old`;
    mkdirSync(join(locked, "held"), { recursive: true });

    expect((await seed("0.2.0")).seeded).toBe(true);
    expect((await seed("0.3.0")).seeded).toBe(true);
    expect(readFileSync(managedBykitPath(dataDir, "win32")!, "utf8")).toBe("bundle-0.3.0");
    expect(existsSync(locked)).toBe(true);
  });

  // Only Windows locks a running executable.
  it.skipIf(process.platform !== "win32")(
    "replaces a running binary twice without stopping it",
    async () => {
      const dataDir = tempDir("bykit-running-");
      const seed = (version: string) =>
        new BykitUpdater({
          dataDir,
          hostFolder: makeHostBundle(version, `bundle-${version}`),
          enabled: false,
        }).seedFromBundled();
      await seed("0.1.0");
      const destination = managedBykitPath(dataDir)!;
      copyFileSync(join(process.env.SystemRoot!, "System32", "PING.EXE"), destination);
      const running = spawn(destination, ["-n", "60", "127.0.0.1"], {
        stdio: "ignore",
        windowsHide: true,
      });
      const exited = new Promise((resolve) => running.once("exit", resolve));
      try {
        await new Promise((resolve, reject) => {
          running.once("spawn", resolve);
          running.once("error", reject);
        });
        expect((await seed("0.2.0")).seeded).toBe(true);
        expect((await seed("0.3.0")).seeded).toBe(true);
        expect(readFileSync(destination, "utf8")).toBe("bundle-0.3.0");
      } finally {
        running.kill();
        await exited;
      }
    },
  );

  it("removes only the backups it created itself", async () => {
    const dataDir = tempDir("bykit-backups-");
    const updater = new BykitUpdater({
      dataDir,
      hostFolder: makeHostBundle("0.1.0", "bundle", "win32"),
      platform: "win32",
      enabled: false,
    });
    await updater.seedFromBundled();
    const bin = join(dataDir, "bin");
    const own = ["bykit.exe.old", "bykit.exe.bycoda-old-01234567-89ab-4cde-8f01-23456789abcd"];
    const foreign = [
      "bykit.exe.old-20261224-204154",
      "bykit.exe.old-6343d8",
      "bykit.exe.backup-20261224",
      "bykit.exe.bycoda-old-manual",
      "bykit.exe.bycoda-old-01234567-89ab-4cde-8f01-23456789abcd.keep",
    ];
    for (const name of [...own, ...foreign]) writeFileSync(join(bin, name), name);

    await updater.seedFromBundled();

    expect(own.filter((name) => existsSync(join(bin, name)))).toEqual([]);
    expect(foreign.filter((name) => existsSync(join(bin, name)))).toEqual(foreign);
  });

  it.each([
    ["missing", undefined],
    ["unreadable", "{not json"],
    ["without a valid version", JSON.stringify({ version: "latest" })],
  ])("never downgrades when the version file is %s", async (_, metadata) => {
    const dataDir = tempDir("bykit-repair-");
    const bin = join(dataDir, "bin");
    mkdirSync(bin, { recursive: true });
    const record = join(bin, "bykit-version.json");
    const exe = join(bin, process.platform === "win32" ? "bykit.exe" : "bykit");
    const hostFolder = makeHostBundle("0.4.0", "bundled");

    for (const installed of ["0.4.0", "0.5.0", "0.4.1-preview.2"]) {
      writeFileSync(exe, "installed");
      if (metadata === undefined) rmSync(record, { force: true });
      else writeFileSync(record, metadata);
      const updater = new BykitUpdater({
        dataDir,
        hostFolder,
        enabled: false,
        probeVersion: async () => installed,
      });
      expect(await updater.seedFromBundled()).toMatchObject({
        seeded: false,
        version: installed,
      });
      expect(readFileSync(exe, "utf8")).toBe("installed");
      expect(managedBykitVersion(dataDir)).toBe(installed);
    }
  });

  it("replaces an older binary and one that cannot run", async () => {
    for (const installed of ["0.3.0", undefined]) {
      const dataDir = tempDir("bykit-replace-");
      mkdirSync(join(dataDir, "bin"), { recursive: true });
      const exe = join(dataDir, "bin", process.platform === "win32" ? "bykit.exe" : "bykit");
      writeFileSync(exe, "installed");
      const updater = new BykitUpdater({
        dataDir,
        hostFolder: makeHostBundle("0.4.0", "bundled"),
        enabled: false,
        probeVersion: async () => installed,
      });
      expect((await updater.seedFromBundled()).seeded).toBe(true);
      expect(readFileSync(exe, "utf8")).toBe("bundled");
    }
  });

  it("reads a version file saved with a byte order mark", async () => {
    const dataDir = tempDir("bykit-bom-");
    const hostFolder = makeHostBundle("0.4.0", "bundled");
    const updater = new BykitUpdater({ dataDir, hostFolder, enabled: false });
    await updater.seedFromBundled();
    writeFileSync(
      join(dataDir, "bin", "bykit-version.json"),
      `\uFEFF${JSON.stringify({ version: "0.5.0", source: "release" })}`,
    );
    expect(managedBykitVersion(dataDir)).toBe("0.5.0");
    expect((await updater.seedFromBundled()).seeded).toBe(false);
  });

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

    const legacySetup = vi.fn(async () => undefined);
    Object.assign(updater, { syncGlobalSetup: legacySetup });
    const result = await updater.checkNow();
    expect(legacySetup).not.toHaveBeenCalled();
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
    expect(updater.status().updateErrorOperation).toBe("check");
    expect(updater.status().updateErrorCause).toBe("rate_limit");

    // The same failure from an install is reported as an install failure.
    await expect(updater.installUpdate()).rejects.toThrow("HTTP 429");
    expect(updater.status().updateErrorOperation).toBe("install");
    expect(updater.status().updateErrorCause).toBe("rate_limit");

    failNext = false;
    await updater.checkAvailable();
    expect(updater.status()).toMatchObject({
      updateError: null,
      updateErrorOperation: null,
      updateErrorCause: null,
    });
  });

  it("distinguishes generic HTTP 403 from explicit GitHub rate limiting and checksum failures", async () => {
    const dataDir = tempDir("bykit-cause-");
    const hostFolder = makeHostBundle("0.3.5", "bundled-0.3.5");
    const { assetName, bytes } = makeArchive("release-0.4.0");
    let mode: "403-plain" | "403-ratelimit" | "checksum" = "403-plain";
    const updater = new BykitUpdater({
      dataDir,
      hostFolder,
      fetcher: async (input) => {
        const url = String(input);
        if (url.endsWith("/releases/latest")) {
          if (mode === "403-plain") return new Response("forbidden", { status: 403 });
          if (mode === "403-ratelimit") {
            return new Response("rate limit exceeded", {
              status: 403,
              headers: { "x-ratelimit-remaining": "0" },
            });
          }
          return Response.json({ tag_name: "v0.4.0" });
        }
        if (url.endsWith("/SHA256SUMS")) {
          return new Response(`${"0".repeat(64)}  ${assetName}\n`);
        }
        if (url.endsWith(`/${assetName}`)) return new Response(new Uint8Array(bytes));
        return new Response("not found", { status: 404 });
      },
      enabled: false,
    });

    await updater.checkAvailable();
    expect(updater.status().updateErrorCause).toBe("download");

    mode = "403-ratelimit";
    await updater.checkAvailable();
    expect(updater.status().updateErrorCause).toBe("rate_limit");

    mode = "checksum";
    await expect(updater.installUpdate()).rejects.toThrow("checksum mismatch");
    expect(updater.status().updateErrorCause).toBe("checksum");
    expect(updater.status().updateErrorOperation).toBe("install");
  });

  it("exposes rate_limit via host.settings.get after bykit.update.install RPC rejects on a rate-limited 403", async () => {
    const dataDir = tempDir("bykit-rpc-403-");
    const store = new HostStore(join(dataDir, "host.db"));
    const hostFolder = makeHostBundle("0.3.5", "bundled-0.3.5");
    const updater = new BykitUpdater({
      dataDir,
      hostFolder,
      fetcher: async () =>
        new Response("API rate limit exceeded", {
          status: 403,
          headers: { "x-ratelimit-remaining": "0" },
        }),
      enabled: false,
    });
    try {
      const dependencies = {
        engine: { store },
        bykitUpdater: updater,
        mcpHub: { resetPublications: vi.fn() },
        tasks: { limits: { settings: async () => ({}) }, tick: async () => undefined },
      } as unknown as Parameters<typeof handleDevicesRpc>[0];
      const installReq = {
        input: { method: "bykit.update.install" },
        params: {},
      } as unknown as Parameters<typeof handleDevicesRpc>[1];
      await expect(handleDevicesRpc(dependencies, installReq)).rejects.toThrow("HTTP 403");

      const statusReq = {
        input: { method: "host.settings.get" },
        params: { includeUsage: false },
      } as unknown as Parameters<typeof handleDevicesRpc>[1];
      await handleDevicesRpc(dependencies, statusReq);
      expect(statusReq.result).toMatchObject({
        bykitStatus: {
          updateError: "bykit latest release check failed: HTTP 403",
          updateErrorOperation: "install",
          updateErrorCause: "rate_limit",
        },
      });
    } finally {
      updater.close();
      await store.close();
    }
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
});
