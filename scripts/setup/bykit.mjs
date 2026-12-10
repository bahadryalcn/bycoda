import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { closeSync, existsSync, openSync } from "node:fs";

/**
 * The one place that pins the bundled bykit CLI (https://github.com/bahadryalcn/bykit).
 * Bump `version` and every sha256 together from the release's SHA256SUMS file.
 * A value that is not 64 hex characters fails packaging loudly.
 */
export const BYKIT_PIN = Object.freeze({
  version: "0.4.15",
  repository: "https://github.com/bahadryalcn/bykit",
  // Host target -> release target triple and the sha256 of the release archive.
  targets: {
    "darwin-arm64": {
      triple: "aarch64-apple-darwin",
      sha256: "949b1b8918a2bbf2d279c61cd455d1734b4bfb1fe4d1c3d43777684cbfdee749",
    },
    "darwin-x64": {
      triple: "x86_64-apple-darwin",
      sha256: "c04c184a75a953603bafec2e2f8e915c3b7bf0df80cc89a53ffa5a33a3c6bc40",
    },
    "linux-x64": {
      triple: "x86_64-unknown-linux-gnu",
      sha256: "2f085e33f5eedcb64f0e2aadaef0f947cab0b6ae970b9d836c3ba721e723cd5d",
    },
    "win32-x64": {
      triple: "x86_64-pc-windows-msvc",
      sha256: "b709609c70e235a230844c772dbad9ae449103abc9348fe2531e5a11c9a985fd",
    },
  },
});

// Windows ARM64 runs the verified x64 Windows bykit.exe via Windows Prism emulation.
export const BYKIT_TARGET_ALIASES = Object.freeze({
  "win32-arm64": "win32-x64",
});

/** Resolves a Host target to its pinned release target (applying OS emulation aliases). */
export function resolveBykitTarget(target, pin = BYKIT_PIN) {
  return target in pin.targets ? target : (BYKIT_TARGET_ALIASES[target] ?? target);
}

/** True when a Host target has a pinned bykit release (directly or via alias). */
export function hasBykitTarget(target, pin = BYKIT_PIN) {
  return resolveBykitTarget(target, pin) in pin.targets;
}

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Release asset name and URL for one Host target. */
export function bykitAsset(target, pin = BYKIT_PIN) {
  const resolved = resolveBykitTarget(target, pin);
  const entry = pin.targets[resolved];
  if (!entry) throw new Error(`bykit has no release for host target ${target}`);
  const windows = resolved.startsWith("win32-");
  const name = `bykit-v${pin.version}-${entry.triple}.${windows ? "zip" : "tar.gz"}`;
  return {
    name,
    windows,
    sha256: entry.sha256,
    url: `${pin.repository}/releases/download/v${pin.version}/${name}`,
  };
}

function requireChecksum(asset) {
  if (!/^[a-f0-9]{64}$/.test(asset.sha256))
    throw new Error(
      `The bykit checksum for ${asset.name} is a placeholder; fill scripts/setup/bykit.mjs from the release SHA256SUMS before packaging.`,
    );
}

/** Download (or reuse) the pinned archive; every byte is verified against the pin. */
export async function readBykitArchive({ target, cacheRoot, pin = BYKIT_PIN, fetcher = fetch }) {
  const asset = bykitAsset(target, pin);
  requireChecksum(asset);
  const directory = resolve(cacheRoot ?? join(homedir(), ".bycoda-build", "helpers"), "bykit");
  await mkdir(directory, { recursive: true });
  const path = join(directory, asset.name);
  let bytes = await readFile(path).catch(() => undefined);
  if (!bytes || hash(bytes) !== asset.sha256) {
    const response = await fetcher(asset.url, {
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error(`bykit download failed: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (hash(bytes) !== asset.sha256) throw new Error("bykit checksum mismatch");
    await writeFile(path, bytes);
  }
  return { ...asset, path };
}

async function findBinary(directory, name) {
  for (const entry of await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isFile() && entry.name === name) return join(entry.parentPath, entry.name);
  throw new Error(`The bykit archive has no ${name}`);
}

function windowsTar() {
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  return existsSync(system) ? system : "tar";
}

/** Extract the verified archive and place the binary at <folder>/bin/bykit[.exe]. */
export async function copyBykit(options) {
  const { target, folder } = options;
  const archive = await readBykitArchive(options);
  const name = archive.windows ? "bykit.exe" : "bykit";
  const scratch = await mkdtemp(join(folder, ".bykit-"));
  try {
    if (archive.windows)
      if (process.platform === "win32")
        // Windows' own bsdtar reads zip; a GNU tar earlier on PATH (Git) takes "C:" for a host.
        execFileSync(windowsTar(), ["-xf", archive.path, "-C", scratch], {
          windowsHide: true,
        });
      else execFileSync("unzip", ["-q", archive.path, "-d", scratch]);
    else {
      // Stdin avoids GNU tar reading a drive letter as a remote host; no strip, the layout is unknown.
      const input = openSync(archive.path, "r");
      try {
        execFileSync("tar", ["-xzf", "-"], {
          cwd: scratch,
          windowsHide: true,
          stdio: [input, "pipe", "pipe"],
        });
      } finally {
        closeSync(input);
      }
    }
    const source = await findBinary(scratch, name);
    const destination = join(folder, "bin", name);
    await mkdir(dirname(destination), { recursive: true });
    await rename(source, destination);
    if (!archive.windows) await chmod(destination, 0o755);
    return {
      path: destination,
      version: options.pin?.version ?? BYKIT_PIN.version,
      target,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
