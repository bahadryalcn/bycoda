import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { managedBykitPath, managedBykitVersion, setManagedBykitDataDir } from "./bykit-path";
import { BykitUpdater, parseChecksumForAsset } from "./bykit-updater";

const folders: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  folders.push(dir);
  return dir;
}

function makeHostBundle(version: string, content: string): string {
  const folder = tempDir("bykit-host-");
  const name = process.platform === "win32" ? "bykit.exe" : "bykit";
  mkdirSync(join(folder, "bin"), { recursive: true });
  writeFileSync(join(folder, "bin", name), content, "utf8");
  writeFileSync(join(folder, "version.json"), JSON.stringify({ bykitVersion: version }), "utf8");
  return folder;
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
});
