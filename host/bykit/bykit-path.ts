import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Folder of the running Host package; host.mjs and `bin/` sit side by side in it. */
const hostFolder = () => dirname(fileURLToPath(import.meta.url));

const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

let managedDataDir: string | undefined;

/** Registers the persistent Host data directory where auto-updated bykit lives at a fixed path. */
export function setManagedBykitDataDir(dataDir: string | undefined): void {
  managedDataDir = dataDir;
}

/** The currently registered persistent Host data directory, if any. */
export function getManagedBykitDataDir(): string | undefined {
  return managedDataDir;
}

/** Splits two semver strings (`X.Y.Z`) numerically; returns >0 when `a` is newer than `b`. */
export function compareBykitVersions(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

/** `<host folder>/bin`, where packaging places the pinned bykit binary. */
export const bundledBykitDirectory = (folder = hostFolder()) => join(folder, "bin");

/** `<dataDir>/bin`, the stable fixed directory where Bycoda keeps its managed bykit binary. */
export const managedBykitDirectory = (dataDir: string) => join(dataDir, "bin");

const binaryName = (platform: NodeJS.Platform) => (platform === "win32" ? "bykit.exe" : "bykit");

/** Absolute path of the managed fixed-path bykit binary, or undefined if not installed there. */
export function managedBykitPath(
  dataDir: string | undefined = managedDataDir,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!dataDir) return undefined;
  const path = join(managedBykitDirectory(dataDir), binaryName(platform));
  return existsSync(path) ? path : undefined;
}

/** Version recorded in `<dataDir>/bin/bykit-version.json` for the managed binary, if any. */
export function managedBykitVersion(
  dataDir: string | undefined = managedDataDir,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!dataDir || !managedBykitPath(dataDir, platform)) return undefined;
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(managedBykitDirectory(dataDir), "bykit-version.json"), "utf8"),
    );
    const version = (parsed as { version?: unknown } | null)?.version;
    return typeof version === "string" && VERSION_PATTERN.test(version) ? version : undefined;
  } catch {
    return undefined;
  }
}

function directBundledBykitPath(folder: string, platform: NodeJS.Platform): string | undefined {
  const path = join(bundledBykitDirectory(folder), binaryName(platform));
  return existsSync(path) ? path : undefined;
}

function directBundledBykitVersion(folder: string, platform: NodeJS.Platform): string | undefined {
  if (!directBundledBykitPath(folder, platform)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(folder, "version.json"), "utf8"));
    const version = (parsed as { bykitVersion?: unknown } | null)?.bykitVersion;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

function shouldPreferManaged(
  dataDir: string | undefined,
  folder: string,
  platform: NodeJS.Platform,
): boolean {
  if (!dataDir || !managedBykitPath(dataDir, platform)) return false;
  if (!directBundledBykitPath(folder, platform)) return true;
  const managedVersion = managedBykitVersion(dataDir, platform);
  const bundledVersion = directBundledBykitVersion(folder, platform);
  if (managedVersion && bundledVersion)
    return compareBykitVersions(managedVersion, bundledVersion) >= 0;
  return Boolean(managedVersion);
}

/**
 * Absolute path of the active bykit binary, or undefined when none is available.
 * When called without an explicit `folder`, prefers the fixed-path managed binary in
 * `<dataDir>/bin` whenever it is at least as new as the bundled binary.
 */
export function bundledBykitPath(
  folder?: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (folder !== undefined) return directBundledBykitPath(folder, platform);
  const resolvedHost = hostFolder();
  if (shouldPreferManaged(managedDataDir, resolvedHost, platform))
    return managedBykitPath(managedDataDir, platform);
  return directBundledBykitPath(resolvedHost, platform);
}

/** The active bykit version recorded at packaging or auto-update time, if any. */
export function bundledBykitVersion(
  folder?: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (folder !== undefined) return directBundledBykitVersion(folder, platform);
  const resolvedHost = hostFolder();
  if (shouldPreferManaged(managedDataDir, resolvedHost, platform))
    return managedBykitVersion(managedDataDir, platform);
  return directBundledBykitVersion(resolvedHost, platform);
}

/**
 * Puts the active bykit directory first on PATH so it wins over a user-installed one. Windows
 * names the variable `Path`, other systems `PATH`; the existing key is kept so the
 * child never sees two spellings. Returns the environment unchanged without a binary.
 */
export function withBundledBykit<T extends NodeJS.ProcessEnv>(
  env: T,
  folder?: string,
  platform: NodeJS.Platform = process.platform,
): T {
  const binary = bundledBykitPath(folder, platform);
  if (!binary) return env;
  const directory = dirname(binary);
  const keys = Object.keys(env).filter(
    (key) => (platform === "win32" ? key.toUpperCase() : key) === "PATH",
  );
  const key = keys[0] ?? (platform === "win32" ? "Path" : "PATH");
  const separator = platform === "win32" ? ";" : ":";
  const current = keys.map((name) => env[name]).find((value) => value) ?? "";
  for (const name of keys.slice(1)) delete env[name];
  (env as NodeJS.ProcessEnv)[key] = current ? `${directory}${separator}${current}` : directory;
  return env;
}
