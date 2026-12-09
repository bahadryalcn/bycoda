import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { resolveOnPath } from "../mcp/hub/launch";
import type { HostStore } from "../store";
import { bykitCacheEpoch, readBykitEnabled } from "./bykit-hint";
import { bundledBykitPath, bundledBykitVersion, compareBykitVersions } from "./bykit-path";

/** First bykit release that ships `bykit hook <agent>` (older clap builds exit 2, which blocks Claude Bash). */
export const MINIMUM_BYKIT_HOOK_VERSION = "0.4.8";

export type BykitHookAgent = "claude";

const LOOKUP_DEADLINE_MS = 1_500;
const CACHE_MS = 60_000;
const VERSION_RE = /\b(\d+\.\d+\.\d+)\b/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;

type Lookup = (command: string) => Promise<string | undefined>;
type VersionProbe = (binaryPath: string) => Promise<string | undefined>;
type SettingsStore = Pick<HostStore, "ready" | "db">;

let cachedPathLookup: { epoch: number; at: number; path: string | undefined } | undefined;
const cachedVersionByPath = new Map<
  string,
  { epoch: number; at: number; version: string | undefined }
>();

/** Extracts a `X.Y.Z` semver string from `bykit --version` output. */
export function parseBykitVersionOutput(output: string): string | undefined {
  return VERSION_RE.exec(output)?.[1];
}

/**
 * Formats a shell-safe `<quoted bykit path> hook <agent>` command without mutating project files.
 * Windows paths use forward slashes inside double quotes so both Git Bash (`sh -c`) and `cmd.exe`
 * execute paths containing spaces safely; POSIX paths use single quotes.
 */
export function formatBykitHookCommand(
  binaryPath: string,
  agent: BykitHookAgent,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const trimmed = binaryPath.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return undefined;
  const windows = platform === "win32" || WINDOWS_DRIVE_RE.test(trimmed);
  if (windows) {
    const normalized = trimmed.replace(/\\/g, "/");
    // Double-quoted strings in Git Bash expand `$` and backticks; reject unexpected shell chars.
    if (/["$`]/.test(normalized)) return undefined;
    return `"${normalized}" hook ${agent}`;
  }
  const escaped = trimmed.replace(/'/g, "'\\''");
  return `'${escaped}' hook ${agent}`;
}

async function defaultVersionProbe(binaryPath: string): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await execFileAsync(binaryPath, ["--version"], {
      timeout: LOOKUP_DEADLINE_MS,
      maxBuffer: 64 * 1024,
      windowsHide: true,
      encoding: "utf8",
    });
    return parseBykitVersionOutput(`${stdout}\n${stderr}`);
  } catch {
    return undefined;
  }
}

async function resolvePathWithDeadline(
  lookup: Lookup,
  now: () => number,
): Promise<string | undefined> {
  const epoch = bykitCacheEpoch();
  if (
    cachedPathLookup &&
    cachedPathLookup.epoch === epoch &&
    now() - cachedPathLookup.at < CACHE_MS
  ) {
    return cachedPathLookup.path;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), LOOKUP_DEADLINE_MS);
  });
  const found = await Promise.race([lookup("bykit").catch(() => undefined), deadline]).finally(() =>
    clearTimeout(timer),
  );
  const resolved = typeof found === "string" && found.trim() ? found.trim() : undefined;
  cachedPathLookup = { epoch, at: now(), path: resolved };
  return resolved;
}

async function probeVersionCached(
  binaryPath: string,
  probe: VersionProbe,
  now: () => number,
): Promise<string | undefined> {
  const epoch = bykitCacheEpoch();
  const cached = cachedVersionByPath.get(binaryPath);
  if (cached && cached.epoch === epoch && now() - cached.at < CACHE_MS) return cached.version;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), LOOKUP_DEADLINE_MS);
  });
  const version = await Promise.race([probe(binaryPath).catch(() => undefined), deadline]).finally(
    () => clearTimeout(timer),
  );
  if (cachedVersionByPath.size >= 32) cachedVersionByPath.clear();
  cachedVersionByPath.set(binaryPath, { epoch, at: now(), version });
  return version;
}

export interface ResolveBykitBinaryOptions {
  lookup?: Lookup;
  probeVersion?: VersionProbe;
  now?: () => number;
  bundledPath?: () => string | undefined;
  bundledVersion?: () => string | undefined;
}

export interface ResolveBykitHookOptions extends ResolveBykitBinaryOptions {
  platform?: NodeJS.Platform;
}

/**
 * Resolves the active `bykit` binary when `bykitInstructions` is enabled and its verified
 * version is at least `minimumVersion`. Shares the `bykitCacheEpoch()`-keyed path and version
 * caches so `resetBykitCache()` invalidates hook and MCP resolvers together.
 */
export async function resolveVerifiedBykitBinary(
  store: SettingsStore,
  minimumVersion: string,
  options?: ResolveBykitBinaryOptions,
): Promise<{ path: string; version: string } | undefined> {
  const enabled = await readBykitEnabled(store).catch(() => true);
  if (!enabled) return undefined;

  const now = options?.now ?? Date.now;
  const probe = options?.probeVersion ?? defaultVersionProbe;

  const active = (options?.bundledPath ?? bundledBykitPath)();
  let binaryPath: string | undefined;
  let version: string | undefined;

  if (active) {
    binaryPath = active;
    version = (options?.bundledVersion ?? bundledBykitVersion)();
  } else {
    binaryPath = await resolvePathWithDeadline(
      options?.lookup ?? ((command) => resolveOnPath(command)),
      now,
    );
  }
  const trimmed = binaryPath?.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return undefined;

  if (!version) {
    version = await probeVersionCached(trimmed, probe, now);
  }
  if (!version || compareBykitVersions(version, minimumVersion) < 0) return undefined;

  return { path: trimmed, version };
}

/**
 * Resolves the launch-time `bykit hook <agent>` command when `bykitInstructions` is enabled and
 * a verified `bykit >= 0.4.8` binary is available on the Host. Returns `undefined` otherwise so
 * missing or older binaries never break agent tool execution.
 */
export async function resolveBykitHookCommand(
  store: SettingsStore,
  agent: BykitHookAgent,
  options?: ResolveBykitHookOptions,
): Promise<string | undefined> {
  const verified = await resolveVerifiedBykitBinary(store, MINIMUM_BYKIT_HOOK_VERSION, options);
  if (!verified) return undefined;
  return formatBykitHookCommand(verified.path, agent, options?.platform);
}
