import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { createLogger } from "../diagnostics/logger";
import { writeFileAtomic } from "../storage/atomic-write";
import { resetBykitCache } from "./bykit-hint";
import {
  bundledBykitPath,
  bundledBykitVersion,
  compareBykitVersions,
  managedBykitDirectory,
  managedBykitPath,
  managedBykitVersion,
} from "./bykit-path";

const DEFAULT_REPOSITORY = "https://github.com/bahadryalcn/bykit";
const DEFAULT_INITIAL_DELAY_MS = 15_000;
const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const API_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const EXTRACT_TIMEOUT_MS = 60_000;
const GLOBAL_SETUP_TIMEOUT_MS = 15_000;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/** First bykit release that ships `--binary` + hook `--self` + `BYKIT_DISABLE_HOOK` + resilient global auto-setup. */
export const MINIMUM_BYKIT_GLOBAL_SETUP_VERSION = "0.4.14";

const RELEASE_TARGETS: Record<string, { triple: string; windows: boolean }> = {
  "darwin-arm64": { triple: "aarch64-apple-darwin", windows: false },
  "darwin-x64": { triple: "x86_64-apple-darwin", windows: false },
  "linux-x64": { triple: "x86_64-unknown-linux-gnu", windows: false },
  // Windows ARM64 runs the x64 Windows binary via Windows Prism emulation.
  "win32-arm64": { triple: "x86_64-pc-windows-msvc", windows: true },
  "win32-x64": { triple: "x86_64-pc-windows-msvc", windows: true },
};

const defaultHostFolder = () => dirname(fileURLToPath(import.meta.url));
const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export type BykitCheckStatus = "current" | "behind" | "unknown";

export interface BykitAvailableCheck {
  status: BykitCheckStatus;
  currentVersion: string | null;
  latestVersion: string | null;
  checkedAt: number;
  error?: string;
}

export interface BykitUpdateStateSnapshot {
  latestVersion: string | null;
  updateAvailable: boolean;
  checking: boolean;
  updating: boolean;
  updateError: string | null;
  checkedAt: number | null;
}

export interface BykitUpdateResult {
  updated: boolean;
  version?: string;
  reason: "updated" | "up-to-date" | "unsupported-target" | "closed" | "failed";
}

export interface BykitUpdaterOptions {
  dataDir: string;
  hostFolder?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  repository?: string;
  fetcher?: typeof fetch;
  initialDelayMs?: number;
  intervalMs?: number;
  enabled?: boolean;
  /** Reads whether scheduled checks should install automatically (`true`) or only notify (`false`). */
  readAutoUpdate?: () => Promise<boolean>;
  /** Reads whether automatic global agent setup (`bykit setup --global --binary <path>`) is enabled. */
  readGlobalSetupEnabled?: () => Promise<boolean>;
  /** Master switch for automatic global agent setup (defaults off under Vitest or `BYCODA_BYKIT_GLOBAL_SETUP=0`). */
  globalSetupEnabled?: boolean;
  /** Override for running `bykit setup --global --binary <path>`, primarily for tests. Returns `false` if no agents were detected. */
  runGlobalSetup?: (binaryPath: string) => Promise<boolean>;
  /** Override for running `bykit setup --global --uninstall --all`, primarily for tests. */
  runGlobalUninstall?: (binaryPath: string) => Promise<void>;
  onUpdated?: (info: { version: string; path: string }) => void;
}

export interface BykitGlobalSetupResult {
  synced: boolean;
  reason:
    | "synced"
    | "uninstalled"
    | "not-installed"
    | "already-synced"
    | "disabled"
    | "unsupported-version"
    | "missing-binary"
    | "no-agents"
    | "closed"
    | "failed";
}

/** Parses a SHA256SUMS file and returns the expected lowercase SHA-256 for `assetName`. */
export function parseChecksumForAsset(text: string, assetName: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^([a-f0-9]{64})\s+\*?(\S+)$/i.exec(trimmed);
    if (match && match[2] === assetName) return match[1].toLowerCase();
  }
  return undefined;
}

function windowsTar(): string {
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  return existsSync(system) ? system : "tar";
}

async function findExtractedBinary(directory: string, name: string): Promise<string> {
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true }))
    if (entry.isFile() && entry.name === name) return join(entry.parentPath, entry.name);
  throw new Error(`The bykit archive has no ${name}`);
}

/**
 * Replaces the target binary in place at a fixed path. On Windows, renaming a running
 * executable to `.old` succeeds even while processes hold it open, letting the new binary
 * take the exact same path without changing the firewall identity.
 */
async function replaceBinarySafely(
  source: string,
  destination: string,
  windows: boolean,
): Promise<void> {
  await mkdir(dirname(destination), { recursive: true });
  const backup = `${destination}.old`;
  await rm(backup, { force: true }).catch(() => undefined);
  if (windows && existsSync(destination)) {
    await rename(destination, backup);
    try {
      await rename(source, destination);
    } catch (error) {
      await rename(backup, destination).catch(() => undefined);
      throw error;
    }
    await rm(backup, { force: true }).catch(() => undefined);
    return;
  }
  await rename(source, destination);
  if (!windows) await chmod(destination, 0o755);
}

async function writeVersionMetadata(
  binDir: string,
  version: string,
  source: "bundled" | "release",
): Promise<void> {
  const target = join(binDir, "bykit-version.json");
  await writeFileAtomic(
    target,
    `${JSON.stringify({ version, updatedAt: new Date().toISOString(), source }, null, 2)}\n`,
  );
}

interface GlobalSetupStamp {
  version: string;
  binaryPath: string;
  updatedAt: string;
}

function readGlobalSetupStamp(binDir: string): GlobalSetupStamp | undefined {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(binDir, "bykit-global-setup.json"), "utf8"),
    );
    const record = parsed as Partial<GlobalSetupStamp> | null;
    if (typeof record?.version === "string" && typeof record?.binaryPath === "string") {
      return {
        version: record.version,
        binaryPath: record.binaryPath,
        updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
      };
    }
  } catch {
    // Missing or unreadable stamp simply allows a fresh idempotent sync.
  }
  return undefined;
}

async function writeGlobalSetupStamp(
  binDir: string,
  version: string,
  binaryPath: string,
): Promise<void> {
  const target = join(binDir, "bykit-global-setup.json");
  await writeFileAtomic(
    target,
    `${JSON.stringify({ version, binaryPath, updatedAt: new Date().toISOString() }, null, 2)}\n`,
  );
}

async function defaultRunGlobalSetup(binaryPath: string): Promise<boolean> {
  try {
    await execFileAsync(binaryPath, ["setup", "--global", "--binary", binaryPath], {
      windowsHide: true,
      timeout: GLOBAL_SETUP_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
      encoding: "utf8",
    });
    return true;
  } catch (error) {
    const details = error as { code?: unknown; stderr?: unknown; message?: unknown };
    const stderr = String(details?.stderr ?? details?.message ?? "");
    if (details?.code === 2 && stderr.includes("no installed coding agents detected")) {
      return false;
    }
    throw error;
  }
}

async function defaultRunGlobalUninstall(binaryPath: string): Promise<void> {
  await execFileAsync(binaryPath, ["setup", "--global", "--uninstall", "--all"], {
    windowsHide: true,
    timeout: GLOBAL_SETUP_TIMEOUT_MS,
    maxBuffer: 256 * 1024,
    encoding: "utf8",
  });
}

const USER_PATH_PROBE_TIMEOUT_MS = 3_000;

function normalizeDirForCompare(dir: string, windows: boolean): string {
  const resolved = resolve(dir).replace(/[\\/]+$/, "");
  return windows ? resolved.toLowerCase() : resolved;
}

function allowedUserOwnedBinDirs(
  home: string,
  env: NodeJS.ProcessEnv,
  windows: boolean,
): Set<string> {
  const dirs = [join(home, ".local", "bin"), join(home, ".cargo", "bin"), join(home, "bin")];
  if (windows && env.LOCALAPPDATA) {
    dirs.push(join(env.LOCALAPPDATA, "Programs", "bykit"));
  }
  return new Set(dirs.map((d) => normalizeDirForCompare(d, windows)));
}

async function defaultProbeBykitVersion(binaryPath: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(binaryPath, ["--version"], {
      windowsHide: true,
      timeout: USER_PATH_PROBE_TIMEOUT_MS,
      maxBuffer: 16 * 1024,
      encoding: "utf8",
    });
    const firstLine =
      String(stdout ?? "")
        .split(/\r?\n/, 1)[0]
        ?.trim() ?? "";
    const match = /^bykit\s+(\d+\.\d+\.\d+)\b/.exec(firstLine);
    return match?.[1];
  } catch {
    return undefined;
  }
}

export interface UserPathSyncOptions {
  managedPath: string;
  managedVersion: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  probeVersion?: (binaryPath: string) => Promise<string | undefined>;
}

/**
 * Best-effort sync for older user-owned standalone `bykit` binaries on PATH (such as
 * `~/.local/bin`, `~/.cargo/bin`, `~/bin`, or `%LOCALAPPDATA%\Programs\bykit`). Never
 * touches symlinks, newer versions, or package-manager/system paths like Homebrew or `/usr/local/bin`.
 */
export async function syncUserOwnedPathBinaries(
  options: UserPathSyncOptions,
): Promise<{ updated: string[]; failed: Array<{ path: string; error: string }> }> {
  const updated: string[] = [];
  const failed: Array<{ path: string; error: string }> = [];
  if (!VERSION_PATTERN.test(options.managedVersion) || !existsSync(options.managedPath)) {
    return { updated, failed };
  }
  const platform = options.platform ?? process.platform;
  const windows = platform === "win32";
  const env = options.env ?? process.env;
  const pathValue = env.PATH ?? env.Path ?? "";
  if (!pathValue) return { updated, failed };

  const home = options.homeDir ?? homedir();
  const allowedDirs = allowedUserOwnedBinDirs(home, env, windows);
  const managedNormalized = normalizeDirForCompare(options.managedPath, windows);
  const exeName = windows ? "bykit.exe" : "bykit";
  const probe = options.probeVersion ?? defaultProbeBykitVersion;
  const seen = new Set<string>();

  for (const rawDir of pathValue.split(delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const normDir = normalizeDirForCompare(dir, windows);
    if (!allowedDirs.has(normDir)) continue;

    const candidate = join(dir, exeName);
    const normCandidate = normalizeDirForCompare(candidate, windows);
    if (normCandidate === managedNormalized || seen.has(normCandidate)) continue;
    seen.add(normCandidate);

    let stat;
    try {
      stat = lstatSync(candidate);
    } catch {
      continue;
    }
    // Never follow or overwrite symlinks (Homebrew, Scoop, Nix, custom links).
    if (!stat.isFile()) continue;

    const existingVersion = await probe(candidate);
    if (!existingVersion || !VERSION_PATTERN.test(existingVersion)) continue;
    if (compareBykitVersions(existingVersion, options.managedVersion) >= 0) continue;

    const staged = join(dir, `.bykit-sync-${process.pid}-${Date.now()}${windows ? ".exe" : ""}`);
    try {
      await copyFile(options.managedPath, staged);
      await replaceBinarySafely(staged, candidate, windows);
      updated.push(candidate);
    } catch (error) {
      await rm(staged, { force: true }).catch(() => undefined);
      failed.push({
        path: candidate,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { updated, failed };
}

/**
 * Keeps bykit at one stable path (`<dataDir>/bin/bykit[.exe]`) and periodically updates it
 * from verified GitHub releases so Bycoda gets bykit improvements automatically and Windows
 * Firewall only ever sees a single executable path.
 */
export class BykitUpdater {
  private readonly log = createLogger("host.bykit-updater");
  private readonly dataDir: string;
  private readonly hostFolder: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly repository: string;
  private readonly fetcher: typeof fetch;
  private readonly initialDelayMs: number;
  private readonly intervalMs: number;
  private readonly enabled: boolean;
  private readonly readAutoUpdate: () => Promise<boolean>;
  private readonly globalSetupEnabled: boolean;
  private readonly readGlobalSetupEnabled: () => Promise<boolean>;
  private readonly runGlobalSetup: (binaryPath: string) => Promise<boolean>;
  private readonly runGlobalUninstall: (binaryPath: string) => Promise<void>;
  private readonly onUpdated?: (info: { version: string; path: string }) => void;

  private initialTimer?: ReturnType<typeof setTimeout>;
  private periodicTimer?: ReturnType<typeof setInterval>;
  private inFlightCheck?: Promise<BykitAvailableCheck>;
  private inFlightInstall?: Promise<BykitUpdateResult>;
  private globalSetupChain: Promise<unknown> = Promise.resolve();
  private latestVersion: string | null = null;
  private checkedAt: number | null = null;
  private updateError: string | null = null;
  private closed = false;
  private readonly abort = new AbortController();

  constructor(options: BykitUpdaterOptions) {
    this.dataDir = options.dataDir;
    this.hostFolder = options.hostFolder ?? defaultHostFolder();
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.repository = options.repository ?? DEFAULT_REPOSITORY;
    this.fetcher = options.fetcher ?? fetch;
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.enabled =
      options.enabled ?? (!process.env.VITEST && process.env.BYCODA_BYKIT_AUTO_UPDATE !== "0");
    this.readAutoUpdate = options.readAutoUpdate ?? (async () => true);
    this.globalSetupEnabled =
      options.globalSetupEnabled ??
      (!process.env.VITEST && process.env.BYCODA_BYKIT_GLOBAL_SETUP !== "0");
    this.readGlobalSetupEnabled = options.readGlobalSetupEnabled ?? (async () => true);
    this.runGlobalSetup = options.runGlobalSetup ?? defaultRunGlobalSetup;
    this.runGlobalUninstall = options.runGlobalUninstall ?? defaultRunGlobalUninstall;
    this.onUpdated = options.onUpdated;
  }

  private currentVersion(): string | null {
    return (
      managedBykitVersion(this.dataDir, this.platform) ??
      bundledBykitVersion(this.hostFolder, this.platform) ??
      null
    );
  }

  private targetEntry(): { triple: string; windows: boolean } | undefined {
    return RELEASE_TARGETS[`${this.platform}-${this.arch}`];
  }

  private async fetchLatestReleaseVersion(): Promise<string> {
    const repoPath = new URL(this.repository).pathname.replace(/^\/|\/$/g, "");
    const latestResponse = await this.fetcher(
      `https://api.github.com/repos/${repoPath}/releases/latest`,
      {
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "bycoda-host-bykit-updater",
        },
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(API_TIMEOUT_MS)]),
      },
    );
    if (!latestResponse.ok)
      throw new Error(`bykit latest release check failed: HTTP ${latestResponse.status}`);
    const payload = (await latestResponse.json()) as { tag_name?: unknown };
    const latest = String(payload.tag_name ?? "").replace(/^v/, "");
    if (!VERSION_PATTERN.test(latest))
      throw new Error(`Unexpected bykit release tag: ${String(payload.tag_name ?? "")}`);
    return latest;
  }

  /** Current release-check and install status snapshot for `host.settings.get` and Settings UI. */
  status(): BykitUpdateStateSnapshot {
    const current = this.currentVersion();
    const updateAvailable =
      this.latestVersion !== null &&
      (current === null || compareBykitVersions(this.latestVersion, current) > 0);
    return {
      latestVersion: this.latestVersion,
      updateAvailable,
      checking: this.inFlightCheck !== undefined,
      updating: this.inFlightInstall !== undefined,
      updateError: this.updateError,
      checkedAt: this.checkedAt,
    };
  }

  /** Copies the Host's bundled bykit into the fixed `<dataDir>/bin` path when missing or newer. */
  async seedFromBundled(): Promise<{ seeded: boolean; version?: string; path?: string }> {
    const binDir = managedBykitDirectory(this.dataDir);
    const name = this.platform === "win32" ? "bykit.exe" : "bykit";
    const destination = join(binDir, name);
    await rm(`${destination}.old`, { force: true }).catch(() => undefined);

    const bundled = bundledBykitPath(this.hostFolder, this.platform);
    const bundledVersion = bundledBykitVersion(this.hostFolder, this.platform);
    if (!bundled || !bundledVersion || !VERSION_PATTERN.test(bundledVersion))
      return { seeded: false };

    const currentPath = managedBykitPath(this.dataDir, this.platform);
    const currentVersion = managedBykitVersion(this.dataDir, this.platform);
    if (
      currentPath &&
      currentVersion &&
      compareBykitVersions(currentVersion, bundledVersion) >= 0
    ) {
      return { seeded: false, version: currentVersion, path: currentPath };
    }

    await mkdir(binDir, { recursive: true });
    const staged = join(binDir, `.bykit-seed-${process.pid}-${Date.now()}`);
    try {
      await copyFile(bundled, staged);
      await replaceBinarySafely(staged, destination, this.platform === "win32");
      await writeVersionMetadata(binDir, bundledVersion, "bundled");
      resetBykitCache();
      return { seeded: true, version: bundledVersion, path: destination };
    } finally {
      await rm(staged, { force: true }).catch(() => undefined);
    }
  }

  /**
   * Best-effort, idempotent global registration of the managed fixed-path `bykit` binary
   * (`<binary> setup --global --binary <binary>`) across detected coding agents. Serialized so
   * a newer version or toggle-off never races or gets dropped, and never throws or blocks startup.
   */
  async syncGlobalSetup(info?: {
    version?: string;
    path?: string;
  }): Promise<BykitGlobalSetupResult> {
    if (this.closed) return { synced: false, reason: "closed" };
    if (!this.globalSetupEnabled) return { synced: false, reason: "disabled" };
    const next = this.globalSetupChain.then(() => this.runGlobalSetupSync(info));
    this.globalSetupChain = next.catch(() => undefined);
    return next;
  }

  /**
   * Reverses Bycoda's managed global agent setup when the owner disables `bykitInstructions`.
   * Only runs if Bycoda previously wrote a global setup stamp, so manual standalone `bykit`
   * installations are never unexpectedly removed.
   */
  async uninstallGlobalSetup(): Promise<BykitGlobalSetupResult> {
    if (this.closed) return { synced: false, reason: "closed" };
    if (!this.globalSetupEnabled) return { synced: false, reason: "disabled" };
    const next = this.globalSetupChain.then(() => this.runGlobalUninstallSync());
    this.globalSetupChain = next.catch(() => undefined);
    return next;
  }

  private async runGlobalUninstallSync(): Promise<BykitGlobalSetupResult> {
    const binDir = managedBykitDirectory(this.dataDir);
    const stampPath = join(binDir, "bykit-global-setup.json");
    const stamp = readGlobalSetupStamp(binDir);
    if (!stamp) return { synced: false, reason: "not-installed" };

    const binaryPath = managedBykitPath(this.dataDir, this.platform) ?? stamp.binaryPath;
    if (!binaryPath || !existsSync(binaryPath)) {
      await rm(stampPath, { force: true }).catch(() => undefined);
      return { synced: false, reason: "missing-binary" };
    }
    try {
      await this.runGlobalUninstall(binaryPath);
      await rm(stampPath, { force: true }).catch(() => undefined);
      this.log.info("Removed global bykit setup after bykitInstructions was disabled.", {
        path: binaryPath,
      });
      return { synced: true, reason: "uninstalled" };
    } catch (error) {
      this.log.warn("Best-effort global bykit uninstall failed.", {
        path: binaryPath,
        error: error instanceof Error ? error.message : String(error),
      });
      return { synced: false, reason: "failed" };
    }
  }

  private async runGlobalSetupSync(info?: {
    version?: string;
    path?: string;
  }): Promise<BykitGlobalSetupResult> {
    const settingEnabled = await this.readGlobalSetupEnabled().catch(() => true);
    if (!settingEnabled) return { synced: false, reason: "disabled" };

    const binaryPath = info?.path ?? managedBykitPath(this.dataDir, this.platform);
    const version = info?.version ?? managedBykitVersion(this.dataDir, this.platform);
    if (!binaryPath || !version || !VERSION_PATTERN.test(version)) {
      return { synced: false, reason: "missing-binary" };
    }
    if (compareBykitVersions(version, MINIMUM_BYKIT_GLOBAL_SETUP_VERSION) < 0) {
      return { synced: false, reason: "unsupported-version" };
    }

    const binDir = managedBykitDirectory(this.dataDir);
    const stamp = readGlobalSetupStamp(binDir);
    if (stamp && stamp.version === version && stamp.binaryPath === binaryPath) {
      return { synced: false, reason: "already-synced" };
    }

    try {
      const configured = await this.runGlobalSetup(binaryPath);
      if (!configured) return { synced: false, reason: "no-agents" };
      await writeGlobalSetupStamp(binDir, version, binaryPath);
      if (!process.env.VITEST && process.env.BYCODA_BYKIT_SYNC_PATH !== "0") {
        const pathSync = await syncUserOwnedPathBinaries({
          managedPath: binaryPath,
          managedVersion: version,
          platform: this.platform,
        });
        if (pathSync.updated.length > 0) {
          this.log.info("Updated older user-owned bykit binaries on PATH.", {
            version,
            paths: pathSync.updated.join(", "),
          });
        }
        for (const failure of pathSync.failed) {
          this.log.warn("Skipped updating user-owned bykit binary on PATH.", {
            version,
            path: failure.path,
            error: failure.error,
          });
        }
      }
      this.log.info("Synced global bykit setup for installed coding agents.", {
        version,
        path: binaryPath,
      });
      return { synced: true, reason: "synced" };
    } catch (error) {
      this.log.warn("Best-effort global bykit setup failed.", {
        version,
        path: binaryPath,
        error: error instanceof Error ? error.message : String(error),
      });
      return { synced: false, reason: "failed" };
    }
  }

  /** Checks GitHub for a newer bykit release without downloading or installing it. */
  async checkAvailable(): Promise<BykitAvailableCheck> {
    if (this.closed) {
      return {
        status: "unknown",
        currentVersion: this.currentVersion(),
        latestVersion: this.latestVersion,
        checkedAt: Date.now(),
        error: "closed",
      };
    }
    if (this.inFlightCheck) return this.inFlightCheck;
    this.inFlightCheck = this.runAvailableCheck().finally(() => {
      this.inFlightCheck = undefined;
    });
    return this.inFlightCheck;
  }

  private async runAvailableCheck(): Promise<BykitAvailableCheck> {
    await this.seedFromBundled().catch((error) => {
      this.log.warn("Failed to seed managed bykit from bundled copy.", {
        error: error instanceof Error ? error.message : String(error),
      });
    });

    const current = this.currentVersion();
    const now = Date.now();
    if (!this.targetEntry()) {
      this.checkedAt = now;
      this.updateError = null;
      return {
        status: "unknown",
        currentVersion: current,
        latestVersion: null,
        checkedAt: now,
      };
    }

    try {
      const latest = await this.fetchLatestReleaseVersion();
      const finishedAt = Date.now();
      this.latestVersion = latest;
      this.checkedAt = finishedAt;
      this.updateError = null;
      const status: BykitCheckStatus =
        current && compareBykitVersions(latest, current) <= 0 ? "current" : "behind";
      return {
        status,
        currentVersion: current,
        latestVersion: latest,
        checkedAt: finishedAt,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.updateError = message;
      return {
        status: "unknown",
        currentVersion: current,
        latestVersion: this.latestVersion,
        checkedAt: Date.now(),
        error: message,
      };
    }
  }

  /** Downloads, verifies SHA-256, and atomically installs the latest bykit release. */
  async installUpdate(): Promise<BykitUpdateResult> {
    if (this.closed) return { updated: false, reason: "closed" };
    if (this.inFlightInstall) return this.inFlightInstall;
    this.inFlightInstall = this.runInstall().finally(() => {
      this.inFlightInstall = undefined;
    });
    return this.inFlightInstall;
  }

  /** Checks GitHub for a newer bykit release, verifies SHA-256, and updates the fixed path. */
  async checkNow(): Promise<BykitUpdateResult> {
    return this.installUpdate();
  }

  /** Scheduled background tick: installs automatically when auto-update is on, or only checks when off. */
  async runScheduledCheck(): Promise<BykitUpdateResult | BykitAvailableCheck> {
    if (this.closed) return { updated: false, reason: "closed" };
    const autoUpdate = await this.readAutoUpdate().catch(() => true);
    return autoUpdate ? this.installUpdate() : this.checkAvailable();
  }

  private async runInstall(): Promise<BykitUpdateResult> {
    this.updateError = null;
    try {
      await this.seedFromBundled().catch((error) => {
        this.log.warn("Failed to seed managed bykit from bundled copy.", {
          error: error instanceof Error ? error.message : String(error),
        });
      });

      const target = this.targetEntry();
      if (!target) return { updated: false, reason: "unsupported-target" };

      const current = this.currentVersion();
      const latest = await this.fetchLatestReleaseVersion();
      this.latestVersion = latest;
      this.checkedAt = Date.now();

      if (current && compareBykitVersions(latest, current) <= 0)
        return { updated: false, version: current, reason: "up-to-date" };

      const extension = target.windows ? "zip" : "tar.gz";
      const assetName = `bykit-v${latest}-${target.triple}.${extension}`;
      const sumsUrl = `${this.repository}/releases/download/v${latest}/SHA256SUMS`;
      const sumsResponse = await this.fetcher(sumsUrl, {
        headers: { "user-agent": "bycoda-host-bykit-updater" },
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(API_TIMEOUT_MS)]),
      });
      if (!sumsResponse.ok)
        throw new Error(`bykit SHA256SUMS download failed: HTTP ${sumsResponse.status}`);
      const expectedSha = parseChecksumForAsset(await sumsResponse.text(), assetName);
      if (!expectedSha) throw new Error(`bykit v${latest} SHA256SUMS has no ${assetName}`);

      const archiveUrl = `${this.repository}/releases/download/v${latest}/${assetName}`;
      const archiveResponse = await this.fetcher(archiveUrl, {
        headers: { "user-agent": "bycoda-host-bykit-updater" },
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]),
      });
      if (!archiveResponse.ok)
        throw new Error(`bykit archive download failed: HTTP ${archiveResponse.status}`);
      const bytes = new Uint8Array(await archiveResponse.arrayBuffer());
      if (sha256Hex(bytes) !== expectedSha)
        throw new Error(`bykit v${latest} checksum mismatch for ${assetName}`);

      const binDir = managedBykitDirectory(this.dataDir);
      await mkdir(binDir, { recursive: true });
      const scratch = await mkdtemp(join(binDir, ".bykit-update-"));
      try {
        const archivePath = join(scratch, assetName);
        await writeFileAtomic(archivePath, bytes);
        const extractDir = join(scratch, "out");
        await mkdir(extractDir, { recursive: true });
        if (target.windows) {
          if (process.platform === "win32")
            await execFileAsync(windowsTar(), ["-xf", archivePath, "-C", extractDir], {
              windowsHide: true,
              timeout: EXTRACT_TIMEOUT_MS,
            });
          else
            await execFileAsync("unzip", ["-q", archivePath, "-d", extractDir], {
              timeout: EXTRACT_TIMEOUT_MS,
            });
        } else {
          await execFileAsync("tar", ["-xzf", archivePath, "-C", extractDir], {
            windowsHide: true,
            timeout: EXTRACT_TIMEOUT_MS,
          });
        }
        const name = target.windows ? "bykit.exe" : "bykit";
        const extracted = await findExtractedBinary(extractDir, name);
        const destination = join(binDir, name);
        await replaceBinarySafely(extracted, destination, target.windows);
        await writeVersionMetadata(binDir, latest, "release");
        resetBykitCache();
        this.latestVersion = latest;
        this.checkedAt = Date.now();
        this.updateError = null;
        this.onUpdated?.({ version: latest, path: destination });
        void this.syncGlobalSetup({ version: latest, path: destination }).catch((error) => {
          this.log.warn("Post-update global bykit setup failed.", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
        this.log.info("Updated managed bykit binary.", {
          previous: current ?? "none",
          version: latest,
          path: destination,
        });
        return { updated: true, version: latest, reason: "updated" };
      } finally {
        await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      }
    } catch (error) {
      this.updateError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  /** Seeds the fixed path immediately and schedules periodic background update checks. */
  start(): void {
    if (this.closed) return;
    void this.seedFromBundled()
      .catch((error) => {
        this.log.warn("Initial bykit seed failed.", {
          error: error instanceof Error ? error.message : String(error),
        });
        return { seeded: false, version: undefined, path: undefined };
      })
      .then((seeded) => this.syncGlobalSetup({ version: seeded.version, path: seeded.path }))
      .catch((error) => {
        this.log.warn("Initial global bykit setup failed.", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    if (!this.enabled) return;
    const run = () => {
      if (this.closed) return;
      void this.runScheduledCheck().catch((error) => {
        if (!this.closed)
          this.log.warn("Background bykit update check failed.", {
            error: error instanceof Error ? error.message : String(error),
          });
      });
    };
    this.initialTimer = setTimeout(run, this.initialDelayMs);
    this.initialTimer.unref();
    this.periodicTimer = setInterval(run, this.intervalMs);
    this.periodicTimer.unref();
  }

  close(): void {
    this.closed = true;
    this.abort.abort();
    if (this.initialTimer) clearTimeout(this.initialTimer);
    if (this.periodicTimer) clearInterval(this.periodicTimer);
    this.initialTimer = undefined;
    this.periodicTimer = undefined;
  }
}
