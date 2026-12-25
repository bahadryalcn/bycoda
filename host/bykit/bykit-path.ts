import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Folder of the running Host package; host.mjs and `bin/` sit side by side in it. */
const hostFolder = () => dirname(fileURLToPath(import.meta.url));

const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const PREVIEW_PATTERN = /^(\d+\.\d+\.\d+)-preview\.([1-9]\d{0,14})$/;

export function isInstalledBykitVersion(value: string): boolean {
  return VERSION_PATTERN.test(value) || PREVIEW_PATTERN.test(value);
}

let managedDataDir: string | undefined;

/** Registers the persistent Host data directory where auto-updated bykit lives at a fixed path. */
export function setManagedBykitDataDir(dataDir: string | undefined): void {
  managedDataDir = dataDir;
}

/** The currently registered persistent Host data directory, if any. */
export function getManagedBykitDataDir(): string | undefined {
  return managedDataDir;
}

/** Stable X.Y.Z supersedes X.Y.Z-preview.N. Compare preview numbers numerically. */
export function compareBykitVersions(a: string, b: string): number {
  const left = PREVIEW_PATTERN.exec(a);
  const right = PREVIEW_PATTERN.exec(b);
  const x = (left?.[1] ?? a).split(".").map(Number);
  const y = (right?.[1] ?? b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (!left || !right) return Number(!!right) - Number(!!left);
  return Math.sign(Number(left[2]) - Number(right[2]));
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
    // Windows editors and PowerShell can save the file with a byte order mark.
    const parsed: unknown = JSON.parse(
      readFileSync(join(managedBykitDirectory(dataDir), "bykit-version.json"), "utf8").replace(
        /^\uFEFF/,
        "",
      ),
    );
    // Older Hosts require the last stable baseline in version, or they reseed
    // from their bundled binary on startup. A stable update replaces this file.
    const record = parsed as {
      version?: unknown;
      previewVersion?: unknown;
      source?: unknown;
    } | null;
    if (
      record?.source === "preview" &&
      typeof record.previewVersion === "string" &&
      PREVIEW_PATTERN.test(record.previewVersion)
    )
      return record.previewVersion;
    const version = record?.version;
    return typeof version === "string" && isInstalledBykitVersion(version) ? version : undefined;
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
  (env as NodeJS.ProcessEnv)[key] =
    current === directory || current.startsWith(`${directory}${separator}`)
      ? current
      : current
        ? `${directory}${separator}${current}`
        : directory;
  return env;
}

const bykitAgents = new Set([
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "opencode",
  "grok",
  "cursor",
  "windsurf",
  "hermes",
  "pi",
  "omp",
  "fx",
  "generic-acp",
]);

/** Apply to the provider's child environment only. Never persist profile IDs as agent names. */
export function configureProviderBykit(
  env: NodeJS.ProcessEnv,
  enabled: boolean,
  provider: unknown,
  folder?: string,
  platform: NodeJS.Platform = process.platform,
) {
  delete env.BYKIT_AGENT;
  delete env.BYKIT_HOST_GUIDED;
  if (!enabled) {
    env.BYKIT_DISABLE_HOOK = "1";
    return;
  }
  if (typeof provider === "string" && bykitAgents.has(provider)) {
    env.BYKIT_AGENT = provider;
    // The native profile or bykitHint already supplies the CLI card. Only
    // omit duplicate startup text. Older Bykit versions ignore this signal.
    env.BYKIT_HOST_GUIDED = "1";
  }
  withBundledBykit(env, folder, platform);
  // The optional PowerShell alias resolves its worker before searching PATH.
  // Only override its automatic choice inside an enabled provider child.
  if (platform === "win32" && !env.BYKIT_DAEMON_BIN) {
    const binary = bundledBykitPath(folder, platform);
    if (binary) env.BYKIT_DAEMON_BIN = binary;
  }
}
