import { createHash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { setImmediate as yieldToHost } from "node:timers/promises";
import { manifestChunks } from "../checkpoints/checkpoint-manifest-io";
import { hostGitExec, withGitDeadline } from "../git/git-exec-pool";
import { safeGitPath, workspacePath } from "../workspaces/workspace";
import { writeFileAtomic } from "../storage/atomic-write";
import { createRevertGuardSession, type RevertFileGuard } from "./session-file-revert-guard";
import {
  findGitFilteredPaths,
  GIT_READ_ENV,
  readGitBlobs,
  readGitWorkspaceSnapshot,
  reconstructExactWorkingTreeBytes,
  type GitWorkspaceSnapshot,
} from "./session-file-revert-git";
import { pathKey } from "../../src/shared/lib/paths";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { IdentifierSchema } from "../../src/shared/model/host-contracts/schemas";
import type { HarnessFileChange } from "../../src/integrations/harness/core/types";

type Image = { raw: string; mode: number } | null;
export type FileRevision = { before: Image; after: Image; conflict?: string };
type Turn = {
  id: string;
  userBlockId: string;
  files: { [path: string]: FileRevision };
  unavailable?: string;
};
type History = { version: 1; cwd: string; turns: Turn[] };
type HistoryIndexEntry = {
  id: string;
  userBlockId: string;
  hash: string;
  bytes: number;
  settled: boolean;
};
type HistoryIndex = { version: 3; cwd: string; turns: HistoryIndexEntry[]; checksum: string };
type GitBaselineEntry = {
  oid: string;
  diskSize: number;
  mode: number;
  statKey: string;
};
type BaselineStat = {
  statKey: string;
  racy: boolean;
};
type Active = {
  cwd: string;
  turn: Turn;
  beginWallMs: number;
  gitMode: boolean;
  gitPrefix: string;
  baseline: Map<string, Image>;
  baselineStats: Map<string, BaselineStat>;
  gitBaseline: Map<string, GitBaselineEntry>;
  complete: boolean;
  scanError?: unknown;
  /** Why the baseline is not complete, unless the turn was stopped while it was read. */
  baselineError?: unknown;
  claimed: Map<string, Image>;
  prepared: Map<string, Image>;
  excluded: Map<string, string>;
  conflicts: Set<string>;
  proofs: Map<string, FileRevision>;
  proofCalls: Set<string>;
  proofBytes: number;
};
export type FilesRevertPlan = {
  authorityGeneration?: number;
  planToken?: string;
  files: { path: string; action: "restore" | "delete"; conflict?: string }[];
  unavailable?: string;
};
export type FileRevertAuthority = (
  sessionId: string,
  authorityGeneration?: number,
) => Promise<void>;
export class FileRevertAuthorityError extends Error {
  readonly code = "FILE_REVERT_AUTHORITY";
  partialResult?: { reverted: string[]; skipped: Array<{ path: string; reason: string }> };
}
export function fileRevertGeneration(value: unknown): number | undefined {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new FileRevertAuthorityError("Invalid file revert authority generation");
  return value;
}
export async function assertFileRevertAuthority(
  port: FileRevertAuthority | undefined,
  session: string,
  generation?: number,
): Promise<void> {
  generation = fileRevertGeneration(generation);
  if (typeof port !== "function")
    throw new FileRevertAuthorityError("File revert requires a durable authority guard");
  try {
    await port(session, generation);
  } catch (error) {
    throw new FileRevertAuthorityError(error instanceof Error ? error.message : String(error));
  }
}
const revertToken = (
  session: string,
  cwd: string,
  userBlockId: string,
  generation: number,
  files: Map<string, FileRevision>,
) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        "session-files-revert/v2",
        session,
        cwd,
        userBlockId,
        generation,
        [...files],
      ]),
    )
    .digest("hex");
const MAX_FILE = 8 * 1024 * 1024;
const MAX_HISTORY = 64 * 1024 * 1024;
const historyHeaderBytes = (cwd: string) =>
  Buffer.byteLength(JSON.stringify({ version: 1, cwd, turns: [] }));
export const MAX_NON_GIT_SCAN_FILES = 20_000;
export const TOO_MANY_FILES_FOR_TURN_HISTORY = "Too many files for turn history";
/** Cooldown after a non-git folder exceeds the 20k safety limit before rescanning automatically. */
const NON_GIT_OVER_LIMIT_COOLDOWN_MS = 5 * 60_000;
const MAX_OVER_LIMIT_CACHE = 1024;
export type FileRevertScanPolicy = {
  maxNonGitFiles?: number;
  overLimitCooldownMs?: number;
  now?: () => number;
};
export type FileRevertGitStatusSummary = {
  prefix: string;
  /** Unique cwd-relative dirty/staged/unmerged/untracked paths in Git's sorted order. */
  paths: string[];
  /** True when any status entry indicates a staged difference between HEAD and index. */
  hasStagedChanges: boolean;
  /** True when any status entry ends with `/` (e.g., an untracked nested Git repository). */
  hasTrailingSlashEntry: boolean;
  /** Stat signature of the repo's real `.git/index` captured before `git status` ran. */
  indexSigBefore?: string;
};
export type FileRevertBeginReuse = {
  gitStatus?: FileRevertGitStatusSummary;
  /** Verified on-disk baseline images read during `fileHistory.begin()`. */
  baseline?: ReadonlyMap<string, Image>;
};
/** Maximum clean candidates prefetched in parallel with `scanStat` via a single `git check-attr`. */
const PARALLEL_CHECK_ATTR_LIMIT = 24_000;
type NonGitOverLimitEntry = {
  at: number;
  rootIdentity?: string;
};
async function hasGitMarker(cwd: string): Promise<boolean> {
  if (process.env.GIT_DIR) return true;
  for (let path = cwd; ; path = dirname(path)) {
    const marker = await lstat(join(path, ".git")).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
      if (error.code === "EACCES" || error.code === "EPERM") return false;
      throw error;
    });
    if (marker === false) return false;
    if (marker) return true;
    if (dirname(path) === path) return false;
  }
}
async function folderIdentity(cwd: string): Promise<string | undefined> {
  const meta = await lstat(cwd).catch(() => undefined);
  if (!meta?.isDirectory()) return undefined;
  return meta.ino ? `${meta.dev}:${meta.ino}` : "dir";
}
const validId = (value: string) => {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error("Invalid file history ID");
  return value;
};
const same = (a: Image, b: Image) =>
  a?.raw === b?.raw && (process.platform === "win32" || a?.mode === b?.mode);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const fingerprint = async (cwd: string, path: string) => {
  try {
    const meta = await lstat(await safeGitPath(cwd, path));
    return JSON.stringify([meta.size, meta.mtimeMs, meta.ctimeMs, meta.ino, meta.mode]);
  } catch (error) {
    return message(error);
  }
};

/** Initial batch size when an abandonment callback is active, preserving responsive cancellation. */
const SCAN_BATCH = 4;
/** High-concurrency stat batch size once the scan passes the initial cancellation window. */
const SCAN_STAT_BATCH = 64;
/** Concurrency for eager disk reads (dirty, untracked, filtered, or non-Git files). */
const SCAN_READ_BATCH = 32;
/** Files modified within this window of turn start are always re-read at finish to avoid racy timestamps. */
const RACY_STAT_WINDOW_MS = 2_000;
const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;
const statFingerprint = (meta: BigIntStats | null) =>
  meta
    ? `${meta.dev}:${meta.ino}:${meta.size}:${meta.mtimeNs}:${meta.ctimeNs}:${meta.mode}:${meta.nlink}`
    : "ENOENT";
const isRacyStat = (meta: BigIntStats | null, beginWallMs: number) => {
  if (!meta) return true;
  const cutoff = beginWallMs - RACY_STAT_WINDOW_MS;
  return Number(meta.mtimeMs) >= cutoff || Number(meta.ctimeMs) >= cutoff;
};
type Settled<T> = { value: T } | { error: unknown };
const settled = <T>(work: Promise<T>): Promise<Settled<T>> =>
  work.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
const unwrap = <T>(result: Settled<T>): T => {
  if ("error" in result) throw result.error;
  return result.value;
};

/** Reverse only validated provider hunks; unchanged regions come from current bytes. */
export function reverseProviderUpdate(current: string, diff: string): string {
  const lines = current.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const patch = diff.split("\n");
  if (patch.at(-1) === "") patch.pop();
  const before: string[] = [];
  let cursor = 0;
  let hunks = 0;
  for (let i = 0; i < patch.length;) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(patch[i]);
    if (!header) {
      if (hunks || !/^(?:diff |index |--- |\+\+\+ |$)/.test(patch[i]))
        throw new Error("Unsupported provider update patch");
      i++;
      continue;
    }
    hunks++;
    const oldStart = Number(header[1]);
    const oldCount = Number(header[2] ?? 1);
    const newStart = Number(header[3]);
    const newCount = Number(header[4] ?? 1);
    const oldIndex = oldCount ? oldStart - 1 : oldStart;
    const newIndex = newCount ? newStart - 1 : newStart;
    if (
      ![oldStart, oldCount, newStart, newCount].every(Number.isSafeInteger) ||
      oldIndex < 0 ||
      newIndex < cursor ||
      newIndex > lines.length
    )
      throw new Error("Invalid provider update range");
    for (let index = cursor; index < newIndex; index++) before.push(lines[index]);
    if (before.length !== oldIndex) throw new Error("Inconsistent provider update positions");
    cursor = newIndex;
    const body: Array<{ kind: string; text: string }> = [];
    i++;
    while (i < patch.length && !patch[i].startsWith("@@ ")) {
      const line = patch[i++];
      if (line === "\\ No newline at end of file") {
        const previous = body.at(-1);
        if (!previous || !previous.text.endsWith("\n"))
          throw new Error("Invalid no-newline marker");
        previous.text = previous.text.slice(0, -1);
      } else if (/^[ +-]/.test(line)) body.push({ kind: line[0], text: `${line.slice(1)}\n` });
      else throw new Error("Unsupported provider update hunk");
    }
    if (
      body.filter((line) => line.kind !== "+").length !== oldCount ||
      body.filter((line) => line.kind !== "-").length !== newCount
    )
      throw new Error("Provider update hunk counts do not match");
    for (const line of body) {
      if (line.kind !== "-") {
        if (lines[cursor] !== line.text)
          throw new Error("Current file differs from provider update");
        cursor++;
      }
      if (line.kind !== "+") before.push(line.text);
    }
  }
  if (!hunks) throw new Error("Provider update has no verifiable hunks");
  for (; cursor < lines.length; cursor++) before.push(lines[cursor]);
  if (before.some((line, index) => index < before.length - 1 && !line.endsWith("\n")))
    throw new Error("Provider update has a non-final no-newline marker");
  return before.join("");
}

/**
 * Parent folders proven plain during one read-only workspace scan. A scan is one snapshot of the
 * checkout; edits, claims and reverts never pass one and check every component each time.
 */
type ScanFolders = Map<string, Promise<void> | true> & {
  parents?: Map<string, Promise<string>>;
};
/**
 * Puts `from` at `to` without replacing anything already there. A hard link is exclusive, but
 * exFAT, FAT32 and some network or FUSE volumes refuse links; there the move is a rename after
 * confirming the path is still free, so a revert never leaves the file only under a rescue name.
 */
async function placeExclusive(from: string, to: string) {
  try {
    await link(from, to);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
  }
  const taken = await lstat(to).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  if (taken) throw new Error("File changed during revert");
  await rename(from, to);
}
/** Expected per-path refusal when a path cannot participate in file-level revert. */
class UnrevertablePathError extends Error {}

const UNREVERTABLE_PATH_MESSAGES = new Set([
  "Invalid workspace path",
  "Invalid Git path",
  "Path is outside the workspace",
  "Path is outside the checkout",
]);

/** True when `error` is an expected per-path refusal (outside checkout, nested repo, link, metadata). */
export function isUnrevertablePathError(error: unknown): boolean {
  if (error instanceof UnrevertablePathError) return true;
  return error instanceof Error && UNREVERTABLE_PATH_MESSAGES.has(error.message);
}

/** The parent-folder part of `filePath`: no link, a directory, and not a nested repository. */
async function plainFolder(folder: string) {
  const meta = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (meta?.isSymbolicLink()) throw new UnrevertablePathError("Linked paths cannot be reverted");
  if (meta && !meta.isDirectory()) throw new UnrevertablePathError("Parent is not a directory");
  if (
    meta &&
    (await lstat(join(folder, ".git")).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    ))
  )
    throw new UnrevertablePathError("Nested repositories cannot be reverted");
}
/** Reject every symlink component (including links within the checkout), nested
 * repositories, and hard links. Restoring an alias must never modify another path. */
async function filePath(cwd: string, path: string, scan?: ScanFolders) {
  const abs = await safeGitPath(cwd, path);
  const parts = relative(cwd, abs).split(/[\\/]/);
  if (
    parts.some((part) => part.replace(/[. ]+$/, "").toLowerCase() === ".git" || part.includes(":"))
  )
    throw new UnrevertablePathError("Git metadata and alternate data streams cannot be reverted");
  let cursor = cwd;
  for (let i = 0; i < parts.length; i++) {
    cursor = join(cursor, parts[i]);
    if (scan && i < parts.length - 1) {
      // Thousands of files share a few folders: check each folder once per scan.
      let checked = scan.get(cursor);
      if (checked === true) continue;
      if (!checked) {
        const pending = plainFolder(cursor).then(() => {
          scan.set(cursor, true);
        });
        void pending.catch(() => {});
        scan.set(cursor, pending);
        checked = pending;
      }
      await checked;
      continue;
    }
    const meta = await lstat(cursor).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (meta?.isSymbolicLink()) throw new UnrevertablePathError("Linked paths cannot be reverted");
    if (meta && i < parts.length - 1 && !meta.isDirectory())
      throw new UnrevertablePathError("Parent is not a directory");
    if (
      meta?.isDirectory() &&
      (await lstat(join(cursor, ".git")).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return false;
          throw error;
        },
      ))
    )
      throw new UnrevertablePathError("Nested repositories cannot be reverted");
    if (meta?.isFile() && meta.nlink > 1)
      throw new UnrevertablePathError("Hard-linked files cannot be reverted");
  }
  return abs;
}
async function image(cwd: string, path: string, scan?: ScanFolders): Promise<Image> {
  const abs = await filePath(cwd, path, scan);
  try {
    const meta = await lstat(abs);
    if (!meta.isFile() || meta.size > MAX_FILE)
      throw new UnrevertablePathError("File is unsupported or exceeds 8 MiB");
    return { raw: (await readFile(abs)).toString("base64"), mode: meta.mode & 0o777 };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Validates `path` during a read-only workspace scan where `cwd` is already canonical (`realpath`).
 * Checks every parent folder once per scan for links and nested repos without redundant `realpath` calls.
 */
async function validateScanPath(cwd: string, path: string, scan: ScanFolders): Promise<string> {
  // Share the full parent check (including pending checks) only within this scan.
  // Restrict reuse to ordinary leaf names. Unusual Windows names, separators,
  // metadata and traversal must still pass the complete path validator.
  if (typeof path === "string" && path.length <= 4096) {
    const slash = path.lastIndexOf("/");
    const leaf = path.slice(slash + 1);
    if (
      /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(leaf) &&
      !leaf.endsWith(".") &&
      !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(leaf)
    ) {
      const prefix = path.slice(0, slash + 1);
      const parents = (scan.parents ??= new Map<string, Promise<string>>());
      let parent = parents.get(prefix);
      if (!parent) {
        parent = checkedScanPath(cwd, path, scan).then((abs) => abs.slice(0, -leaf.length));
        parents.set(prefix, parent);
      }
      return (await parent) + leaf;
    }
  }
  return checkedScanPath(cwd, path, scan);
}

async function checkedScanPath(cwd: string, path: string, scan: ScanFolders): Promise<string> {
  if (typeof path !== "string") throw new UnrevertablePathError("Invalid Git path");
  if (path.split(/[\\/]/).includes(".."))
    throw new UnrevertablePathError("Path is outside the workspace");
  const abs = workspacePath(cwd, path);
  const rel = relative(cwd, abs);
  const parts = rel.split(/[\\/]/);
  if (
    parts.some((part) => part.replace(/[. ]+$/, "").toLowerCase() === ".git" || part.includes(":"))
  )
    throw new UnrevertablePathError("Git metadata and alternate data streams cannot be reverted");
  if (parts.length > 1) {
    const parentAbs = dirname(abs);
    const cachedParent = scan.get(parentAbs);
    if (cachedParent === true) return abs;
    if (cachedParent) {
      await cachedParent;
      return abs;
    }
    let cursor = cwd;
    for (let i = 0; i < parts.length - 1; i++) {
      cursor = join(cursor, parts[i]);
      let checked = scan.get(cursor);
      if (checked === true) continue;
      if (!checked) {
        const pending = plainFolder(cursor).then(() => {
          scan.set(cursor, true);
        });
        void pending.catch(() => {});
        scan.set(cursor, pending);
        checked = pending;
      }
      await checked;
    }
  }
  return abs;
}

type ScanStatResult = { abs: string; meta: BigIntStats | null };

async function scanStat(cwd: string, path: string, scan: ScanFolders): Promise<ScanStatResult> {
  const abs = await validateScanPath(cwd, path, scan);
  let meta: BigIntStats;
  try {
    meta = await lstat(abs, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { abs, meta: null };
    throw error;
  }
  if (meta.isSymbolicLink()) throw new UnrevertablePathError("Linked paths cannot be reverted");
  if (meta.isDirectory()) {
    if (
      await lstat(join(abs, ".git")).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return false;
          throw error;
        },
      )
    )
      throw new UnrevertablePathError("Nested repositories cannot be reverted");
    throw new UnrevertablePathError("File is unsupported or exceeds 8 MiB");
  }
  if (meta.isFile() && meta.nlink > 1n)
    throw new UnrevertablePathError("Hard-linked files cannot be reverted");
  if (!meta.isFile() || meta.size > BigInt(MAX_FILE))
    throw new UnrevertablePathError("File is unsupported or exceeds 8 MiB");
  return { abs, meta };
}

async function readImageFromMeta(abs: string, meta: BigIntStats | null): Promise<Image> {
  if (!meta) return null;
  try {
    const buf = await readFile(abs);
    if (buf.length > MAX_FILE)
      throw new UnrevertablePathError("File is unsupported or exceeds 8 MiB");
    return { raw: buf.toString("base64"), mode: Number(meta.mode) & 0o777 };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function scanFingerprint(cwd: string, path: string, scan: ScanFolders): Promise<string> {
  try {
    const abs = await validateScanPath(cwd, path, scan);
    const meta = await lstat(abs, { bigint: true });
    if (!meta.isSymbolicLink()) return statFingerprint(meta);
  } catch {
    // Fall back to safeGitPath-backed fingerprint for symlinks, nested repos, or missing paths.
  }
  return fingerprint(cwd, path);
}

/** No Git index/tree/ref writes. Only changed files survive a completed turn.
 * The bounded live baseline is discarded on completion; crashes are unavailable. */
export class SessionFileRevert {
  private active = new Map<string, Active>();
  private nonGitOverLimit = new Map<string, NonGitOverLimitEntry>();
  constructor(
    private root: string,
    private budget = MAX_HISTORY,
    private readonly authority?: FileRevertAuthority,
    /** Host storage (database files and folders) that a workspace may contain; never captured. */
    private readonly hostOwned: readonly string[] = [],
    private readonly scanPolicy: FileRevertScanPolicy = {},
  ) {}
  /** Clears cached non-git over-limit state so an explicit retry scans the folder immediately. */
  async clearNonGitScanLimit(cwd?: string): Promise<void> {
    if (cwd === undefined) {
      this.nonGitOverLimit.clear();
      return;
    }
    this.nonGitOverLimit.delete(pathKey(resolve(cwd)));
    const canonical = await realpath(cwd).catch(() => undefined);
    if (canonical) this.nonGitOverLimit.delete(pathKey(canonical));
  }
  private async cachedNonGitOverLimit(cwd: string, retryScan = false): Promise<boolean> {
    const key = pathKey(cwd);
    if (retryScan) {
      this.nonGitOverLimit.delete(key);
      return false;
    }
    const entry = this.nonGitOverLimit.get(key);
    if (!entry) return false;
    const cooldownMs = this.scanPolicy.overLimitCooldownMs ?? NON_GIT_OVER_LIMIT_COOLDOWN_MS;
    const now = this.scanPolicy.now ?? monotonicNow;
    if (elapsedSince(entry.at, now()) >= cooldownMs) {
      this.nonGitOverLimit.delete(key);
      return false;
    }
    if (await hasGitMarker(cwd)) {
      this.nonGitOverLimit.delete(key);
      return false;
    }
    const currentIdentity = await folderIdentity(cwd);
    if (!currentIdentity || currentIdentity !== entry.rootIdentity) {
      this.nonGitOverLimit.delete(key);
      return false;
    }
    return true;
  }
  private async rememberNonGitOverLimit(cwd: string): Promise<void> {
    const key = pathKey(cwd);
    const cooldownMs = this.scanPolicy.overLimitCooldownMs ?? NON_GIT_OVER_LIMIT_COOLDOWN_MS;
    const now = this.scanPolicy.now ?? monotonicNow;
    const current = now();
    for (const [cachedKey, entry] of this.nonGitOverLimit)
      if (elapsedSince(entry.at, current) >= cooldownMs) this.nonGitOverLimit.delete(cachedKey);
    this.nonGitOverLimit.delete(key);
    this.nonGitOverLimit.set(key, {
      at: current,
      rootIdentity: await folderIdentity(cwd),
    });
    while (this.nonGitOverLimit.size > MAX_OVER_LIMIT_CACHE) {
      const oldest = this.nonGitOverLimit.keys().next().value;
      if (oldest === undefined) break;
      this.nonGitOverLimit.delete(oldest);
    }
  }
  private hostOwnedCanonical?: Promise<string[]>;
  /** Canonical Host-owned paths; a sidecar that does not exist yet resolves by its folder. */
  private ownedPaths(): Promise<string[]> {
    this.hostOwnedCanonical ??= Promise.all(
      [this.root, ...this.hostOwned].map((path) =>
        realpath(path).catch(() =>
          realpath(dirname(path)).then(
            (folder) => join(folder, basename(path)),
            () => resolve(path),
          ),
        ),
      ),
    );
    return this.hostOwnedCanonical;
  }
  /** True for a workspace path that is, or lies inside, the Host's own storage. */
  async isHostOwned(cwd: string, path: string): Promise<boolean> {
    const key = pathKey(join(cwd, path));
    return (await this.ownedPaths()).some((owned) => {
      const root = pathKey(owned);
      return key === root || key.startsWith(`${root}/`);
    });
  }
  /** Host-owned paths inside `cwd`, relative with forward slashes (for Git pathspec excludes). */
  async hostOwnedWithin(cwd: string): Promise<string[]> {
    const base = pathKey(cwd);
    return (await this.ownedPaths())
      .filter((owned) => pathKey(owned).startsWith(`${base}/`))
      .map((owned) => relative(cwd, owned).replace(/\\/g, "/"));
  }
  private async withoutHostOwned(cwd: string, paths: string[]): Promise<string[]> {
    if (!paths.length) return paths;
    const base = pathKey(cwd);
    const ownedRoots = (await this.ownedPaths())
      .map(pathKey)
      .filter((root) => root === base || root.startsWith(`${base}/`));
    if (!ownedRoots.length) return paths;
    const kept: string[] = [];
    for (const path of paths) {
      const key = pathKey(join(cwd, path));
      if (!ownedRoots.some((root) => key === root || key.startsWith(`${root}/`))) kept.push(path);
    }
    return kept;
  }
  private path(session: string) {
    return join(this.root, validId(session), "file-history.json");
  }
  private indexPath(session: string) {
    return join(this.root, validId(session), "file-history.v2.json");
  }
  private blobPath(session: string, hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid file history block");
    return join(this.root, validId(session), "file-history-v2", `${hash}.json`);
  }
  private indexChecksum(cwd: string, turns: HistoryIndexEntry[]) {
    return createHash("sha256")
      .update(JSON.stringify({ version: 3, cwd, turns }))
      .digest("hex");
  }
  private async readTurn(session: string, entry: HistoryIndexEntry): Promise<Turn> {
    const text = await readFile(this.blobPath(session, entry.hash), "utf8");
    if (
      Buffer.byteLength(text) !== entry.bytes ||
      createHash("sha256").update(text).digest("hex") !== entry.hash
    )
      throw new Error("File history block failed integrity check");
    const turn = JSON.parse(text) as Turn;
    if (
      !turn ||
      turn.id !== entry.id ||
      turn.userBlockId !== entry.userBlockId ||
      (entry.settled !== undefined && entry.settled !== !turn.unavailable) ||
      !turn.files ||
      typeof turn.files !== "object"
    )
      throw new Error("File history block does not match its index");
    turn.files = Object.assign(Object.create(null), turn.files);
    return turn;
  }
  private async readIndex(session: string, cwd: string, startFresh = false): Promise<HistoryIndex> {
    let raw: string;
    try {
      raw = await readFile(this.indexPath(session), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const legacy = await this.load(session, cwd, startFresh);
      await this.save(session, legacy);
      raw = await readFile(this.indexPath(session), "utf8");
    }
    const value = JSON.parse(raw) as HistoryIndex | { version: 2; cwd: string; turns: string[] };
    if (value.version === 2) {
      // Existing v2 data is upgraded once, after each block passes its hash.
      const legacy = await this.load(session, cwd, startFresh);
      await this.save(session, legacy);
      return this.readIndex(session, cwd);
    }
    if (
      value.version === 3 &&
      Array.isArray(value.turns) &&
      value.turns.some((entry) => entry && entry.settled === undefined)
    ) {
      const legacy = await this.load(session, cwd, startFresh);
      await this.save(session, legacy);
      return this.readIndex(session, cwd);
    }
    if (
      value.version !== 3 ||
      typeof value.cwd !== "string" ||
      !Array.isArray(value.turns) ||
      value.turns.length > 2048 ||
      value.turns.some(
        (entry) =>
          !entry ||
          typeof entry.id !== "string" ||
          typeof entry.userBlockId !== "string" ||
          typeof entry.hash !== "string" ||
          !/^[a-f0-9]{64}$/.test(entry.hash) ||
          !Number.isSafeInteger(entry.bytes) ||
          entry.bytes < 0 ||
          typeof entry.settled !== "boolean",
      ) ||
      value.checksum !== this.indexChecksum(value.cwd, value.turns)
    )
      throw new Error("File history index is invalid or belongs to another checkout");
    if (value.cwd !== cwd) {
      // A turn beginning after the session moved to another folder (a reattached conversation)
      // starts a new history there; the old folder's turns cannot be reverted here anyway.
      // `begin` finished any active capture first, so no entry is still being written.
      if (!startFresh)
        throw new Error("File history index is invalid or belongs to another checkout");
      console.warn("File history was reset for a session that moved to another folder");
      await this.writeIndex(session, cwd, [], value.turns);
      return { version: 3, cwd, turns: [], checksum: this.indexChecksum(cwd, []) };
    }
    return value;
  }
  private async writeIndex(
    session: string,
    cwd: string,
    turns: HistoryIndexEntry[],
    previous: HistoryIndexEntry[],
  ) {
    let bytes =
      historyHeaderBytes(cwd) +
      turns.reduce((sum, entry) => sum + entry.bytes, 0) +
      Math.max(0, turns.length - 1);
    while ((bytes > this.budget || turns.length > 2048) && turns.length) {
      // Only the newest entry can belong to a capture in progress. An older unsettled entry is a
      // finished but incomplete turn, or a stub a restart orphaned, and ages out like any other.
      if (!turns[0].settled && turns.length === 1)
        throw new Error("File history capacity is held by unresolved captures");
      bytes -= turns[0].bytes + (turns.length > 1 ? 1 : 0);
      turns.shift();
    }
    await writeFileAtomic(
      this.indexPath(session),
      JSON.stringify({ version: 3, cwd, turns, checksum: this.indexChecksum(cwd, turns) }),
    );
    const retained = new Set(turns.map((entry) => entry.hash));
    for (const hash of new Set(previous.map((entry) => entry.hash)))
      if (!retained.has(hash))
        await rm(this.blobPath(session, hash), { force: true }).catch(() => undefined);
  }
  private async storeTurn(session: string, turn: Turn, cwd: string): Promise<HistoryIndexEntry> {
    const digest = createHash("sha256");
    const chunks: Buffer[] = [];
    let bytes = 0;
    const limit = this.budget - historyHeaderBytes(cwd);
    for (const part of manifestChunks(turn)) {
      const chunk = Buffer.from(part);
      bytes += chunk.length;
      digest.update(chunk);
      if (bytes <= limit) chunks.push(chunk);
      else chunks.length = 0;
      if (chunk.length >= 1024 * 1024) await yieldToHost();
    }
    const hash = digest.digest("hex");
    // writeIndex must prune an entry that cannot fit even by itself (or
    // reject an unresolved capture). Never leave that block behind on disk.
    if (bytes <= limit) {
      const path = this.blobPath(session, hash);
      try {
        const stored = await readFile(path);
        let offset = 0;
        for (const chunk of chunks) {
          if (!stored.subarray(offset, offset + chunk.length).equals(chunk))
            throw new Error("File history block failed integrity check");
          offset += chunk.length;
        }
        if (offset !== stored.length) throw new Error("File history block failed integrity check");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await writeFileAtomic(path, chunks);
      }
    }
    return {
      id: turn.id,
      userBlockId: turn.userBlockId,
      hash,
      bytes,
      settled: !turn.unavailable,
    };
  }
  /** Called only after writer retirement while the checkpoint session queue is held. */
  async retireDeletedSession(
    session: string,
    cwd: string,
    checkoutRemoved = false,
  ): Promise<{ retainedUnknown: boolean }> {
    if (this.active.has(session)) throw new Error("File history capture is still active");
    const marker = join(this.root, validId(session), "file-history-retirement.json");
    const pendingRetirement = await lstat(marker).then(
      () => true,
      (error) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      },
    );
    if (pendingRetirement)
      throw new Error("Previous file history retirement is unresolved; evidence retained");
    let raw: string;
    try {
      raw = await readFile(this.indexPath(session), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { retainedUnknown: true };
      throw error;
    }
    // A removed checkout cannot be canonicalized again; its recorded canonical path
    // is the same checkout when the comparison key matches.
    const recorded = (JSON.parse(raw) as { cwd?: unknown }).cwd;
    if (checkoutRemoved && typeof recorded === "string" && pathKey(recorded) === pathKey(cwd))
      cwd = recorded;
    if ((JSON.parse(raw) as { version?: number }).version === 2) {
      await this.readIndex(session, cwd);
      raw = await readFile(this.indexPath(session), "utf8");
    }
    const index = JSON.parse(raw) as HistoryIndex;
    if (
      index.version !== 3 ||
      index.cwd !== cwd ||
      !Array.isArray(index.turns) ||
      index.checksum !== this.indexChecksum(index.cwd, index.turns)
    )
      throw new Error("File history retirement requires a valid current index");
    // Verify all named evidence before retiring the index. An orphan is not
    // presumed dead merely because it is absent from the published index.
    // No capture is active here (checked above), so an unavailable turn is an incomplete or
    // orphaned one that nothing will resolve; it must not keep the history on disk.
    for (const entry of index.turns) await this.readTurn(session, entry);
    await writeFileAtomic(marker, raw);
    await writeFileAtomic(
      this.indexPath(session),
      JSON.stringify({
        version: 3,
        cwd,
        turns: [],
        checksum: this.indexChecksum(cwd, []),
      }),
    );
    for (const hash of new Set(index.turns.map((entry) => entry.hash)))
      await rm(this.blobPath(session, hash), { force: true });
    await rm(marker, { force: true });
    // Legacy backups and unreferenced blocks have no proven retirement owner.
    return { retainedUnknown: true };
  }
  /** `startFresh`: a turn is beginning, so history that cannot be read for this
   * checkout (the session moved to another folder, or the file is damaged) is
   * replaced instead of failing every later turn of the session. Reverting
   * still refuses it. */
  private async load(session: string, cwd: string, startFresh = false): Promise<History> {
    try {
      let history: History | undefined;
      try {
        const index = JSON.parse(await readFile(this.indexPath(session), "utf8")) as
          | HistoryIndex
          | { version: 2; cwd: string; turns: string[] };
        if (
          (index.version !== 2 && index.version !== 3) ||
          typeof index.cwd !== "string" ||
          !Array.isArray(index.turns)
        )
          throw new Error("Invalid file history index");
        const turns: Turn[] = [];
        if (index.version === 3) {
          if (index.checksum !== this.indexChecksum(index.cwd, index.turns))
            throw new Error("Invalid file history index checksum");
          for (const entry of index.turns) turns.push(await this.readTurn(session, entry));
        } else {
          for (const hash of index.turns) {
            const text = await readFile(this.blobPath(session, hash), "utf8");
            if (createHash("sha256").update(text).digest("hex") !== hash)
              throw new Error("File history block failed integrity check");
            turns.push(JSON.parse(text) as Turn);
          }
        }
        history = { version: 1, cwd: index.cwd, turns };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        // Only a missing index permits legacy fallback. Missing indexed blocks
        // are corruption and must not resurrect an older legacy snapshot.
        try {
          await lstat(this.indexPath(session));
        } catch (missing) {
          if ((missing as NodeJS.ErrnoException).code === "ENOENT") {
            history = JSON.parse(await readFile(this.path(session), "utf8")) as History;
          } else throw missing;
        }
        if (!history) throw new Error("Indexed file history block is missing", { cause: error });
      }
      if (!history) throw new Error("File history is unavailable");
      if (history.version !== 1 || history.cwd !== cwd || !Array.isArray(history.turns))
        throw new Error("File history belongs to another checkout or format");
      for (const turn of history.turns) turn.files = Object.assign(Object.create(null), turn.files);
      return history;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, cwd, turns: [] };
      if (startFresh) {
        const indexed = await lstat(this.indexPath(session)).then(
          () => true,
          (failure) => {
            if ((failure as NodeJS.ErrnoException).code === "ENOENT") return false;
            throw failure;
          },
        );
        if (indexed) throw error;
        console.warn("File history was reset for a new turn:", error);
        return { version: 1, cwd, turns: [] };
      }
      throw error;
    }
  }
  private async save(session: string, history: History) {
    let previous: HistoryIndexEntry[] = [];
    try {
      const stored = JSON.parse(await readFile(this.indexPath(session), "utf8")) as
        | HistoryIndex
        | { version: 2; turns: string[] };
      if (!Array.isArray(stored.turns)) throw new Error("Invalid file history index");
      if (stored.version === 2)
        previous = stored.turns.map((hash) => ({
          hash,
          id: "",
          userBlockId: "",
          bytes: 0,
          settled: false,
        }));
      else if (
        stored.version === 3 &&
        stored.checksum === this.indexChecksum(stored.cwd, stored.turns)
      )
        previous = stored.turns;
      else throw new Error("Invalid file history index");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const entries: HistoryIndexEntry[] = [];
    for (const turn of history.turns)
      entries.push(await this.storeTurn(session, turn, history.cwd));
    await this.writeIndex(session, history.cwd, entries, previous);
  }
  private async nonGitPaths(cwd: string, abandoned?: () => boolean): Promise<string[] | undefined> {
    const requested = this.scanPolicy.maxNonGitFiles;
    const limit =
      requested !== undefined && Number.isSafeInteger(requested) && requested >= 0
        ? Math.min(requested, MAX_NON_GIT_SCAN_FILES)
        : MAX_NON_GIT_SCAN_FILES;
    const paths: string[] = [];
    const owned = new Set((await this.ownedPaths()).map(pathKey));
    let stopped = false;
    const walk = async (dir: string) => {
      if (stopped || abandoned?.()) {
        stopped = true;
        return;
      }
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (stopped || abandoned?.()) {
          stopped = true;
          return;
        }
        if ([".git", "node_modules", "temp", "target"].includes(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory() && owned.has(pathKey(path))) continue;
        if (entry.isFile()) paths.push(relative(cwd, path).replace(/\\/g, "/"));
        else if (entry.isDirectory()) {
          if (
            await lstat(join(path, ".git")).then(
              () => true,
              () => false,
            )
          )
            continue;
          await walk(path);
        }
        if (stopped) return;
        if (paths.length > limit) {
          await this.rememberNonGitOverLimit(cwd);
          throw new Error(TOO_MANY_FILES_FOR_TURN_HISTORY);
        }
      }
    };
    await walk(cwd);
    if (stopped) return undefined;
    this.nonGitOverLimit.delete(pathKey(cwd));
    return this.withoutHostOwned(cwd, paths);
  }
  /**
   * `abandoned` reports a turn that was stopped while its baseline is still being read. The scan
   * ends there and the baseline counts as incomplete, so a cancelled turn is not held behind a
   * read of every workspace file.
   */
  async begin(
    session: string,
    cwd: string,
    turnId: string,
    userBlockId = turnId,
    abandoned?: () => boolean,
    options?: {
      retryScan?: boolean;
      hostOwnedExcludes?: readonly string[];
      reuseOut?: FileRevertBeginReuse;
      onGitSnapshotReady?: (status: FileRevertGitStatusSummary) => void;
    },
  ) {
    validId(turnId);
    // Transcript block IDs are opaque RPC identifiers, never path components.
    IdentifierSchema.parse(userBlockId);
    cwd = await realpath(cwd);
    if (this.active.get(session)?.turn.id === turnId) return;
    if (this.active.has(session))
      // The end of an earlier turn has nothing to do with how long this one may wait.
      await withGitDeadline(undefined, () =>
        this.finish(session, cwd, this.active.get(session)!.turn.id, true),
      );
    const index = await this.readIndex(session, cwd, true);
    if (index.turns.some((previous) => previous.id === turnId))
      throw new Error("File history turn was already recorded; a new turn ID is required");
    const turn: Turn = {
      id: turnId,
      userBlockId,
      files: Object.create(null),
      unavailable: "Turn file capture was interrupted",
    };
    const entry = await this.storeTurn(session, turn, cwd);
    await this.writeIndex(session, cwd, [...index.turns, entry], index.turns);
    const active: Active = {
      cwd,
      turn,
      beginWallMs: Date.now(),
      gitMode: false,
      gitPrefix: "",
      baseline: new Map(),
      baselineStats: new Map(),
      gitBaseline: new Map(),
      complete: true,
      claimed: new Map(),
      prepared: new Map(),
      excluded: new Map(),
      conflicts: new Set(),
      proofs: new Map(),
      proofCalls: new Set(),
      proofBytes: 0,
    };
    this.active.set(session, active);
    let gitSnapshot: GitWorkspaceSnapshot | undefined;
    let paths: string[] | undefined;
    try {
      if (await this.isHostOwned(cwd, "")) {
        paths = [];
      } else {
        if (await this.cachedNonGitOverLimit(cwd, options?.retryScan))
          throw new Error(TOO_MANY_FILES_FOR_TURN_HISTORY);
        const excludes = options?.hostOwnedExcludes ?? (await this.hostOwnedWithin(cwd));
        gitSnapshot = await readGitWorkspaceSnapshot(cwd, undefined, excludes);
        if (gitSnapshot) {
          this.nonGitOverLimit.delete(pathKey(cwd));
          active.gitMode = true;
          active.gitPrefix = gitSnapshot.prefix;
          const gitStatus: FileRevertGitStatusSummary = {
            prefix: gitSnapshot.prefix,
            paths: gitSnapshot.statusPaths,
            hasStagedChanges: gitSnapshot.hasStagedChanges,
            hasTrailingSlashEntry: gitSnapshot.hasTrailingSlashEntry,
            indexSigBefore: gitSnapshot.indexSigBefore,
          };
          if (options?.reuseOut) options.reuseOut.gitStatus = gitStatus;
          options?.onGitSnapshotReady?.(gitStatus);
          paths = await this.withoutHostOwned(cwd, gitSnapshot.paths);
        } else {
          paths = await this.nonGitPaths(cwd, abandoned);
        }
      }
    } catch (error) {
      active.complete = false;
      active.scanError = error;
      active.baselineError = error;
      return;
    }
    if (!paths) {
      active.complete = false;
      return;
    }
    let size = 0;
    const scan: ScanFolders = new Map();
    const attrAbort = abandoned ? new AbortController() : undefined;
    let prefetchedFiltered: Promise<Set<string>> | undefined;
    let prefetchedSubset: Set<string> | undefined;
    let attemptedPrefetch = false;
    const startPrefetchFiltered = (snapshot: GitWorkspaceSnapshot) => {
      if (attemptedPrefetch) return;
      attemptedPrefetch = true;
      const candidates: string[] = [];
      let estimatedBytes = 0;
      for (const path of paths) {
        const tracked = snapshot.tracked.get(path);
        // Start Git alongside the first stats. An index size can be stale or
        // missing, so it bounds only speculation, never the captured baseline.
        if (tracked?.sizeHint && tracked.sizeHint <= MAX_FILE)
          estimatedBytes += base64Length(tracked.sizeHint);
        if (estimatedBytes > this.budget) {
          prefetchedSubset = new Set(candidates);
          break;
        }
        if (tracked?.cleanCandidate && !snapshot.statusDirty.has(path)) {
          candidates.push(path);
          if (candidates.length > PARALLEL_CHECK_ATTR_LIMIT) return;
        }
      }
      if (!candidates.length) {
        prefetchedFiltered = Promise.resolve(new Set<string>());
        return;
      }
      prefetchedFiltered = findGitFilteredPaths(
        cwd,
        candidates,
        attrAbort?.signal,
        snapshot.tracked,
      );
      // Consume rejection if scanStat aborts or throws before awaiting `prefetchedFiltered`.
      void prefetchedFiltered.catch(() => undefined);
    };
    try {
      if (gitSnapshot) {
        if (!abandoned) startPrefetchFiltered(gitSnapshot);
        const cleanInBudget: Array<{ path: string; abs: string; meta: BigIntStats; oid: string }> =
          [];
        const eagerInBudget: Array<{ path: string; abs: string; meta: BigIntStats | null }> = [];
        for (let start = 0; start < paths.length;) {
          if (abandoned?.()) {
            attrAbort?.abort();
            active.complete = false;
            break;
          }
          if (abandoned && start >= 12) startPrefetchFiltered(gitSnapshot);
          const batchSize = abandoned && start < 12 ? SCAN_BATCH : SCAN_STAT_BATCH;
          const batch = paths.slice(start, start + batchSize);
          start += batch.length;
          // Once the budget is spent every later file is excluded whatever it holds: skip full reads.
          const overBudget = size > this.budget;
          const work = batch.map((path) =>
            overBudget ? scanFingerprint(cwd, path, scan) : settled(scanStat(cwd, path, scan)),
          );
          const marks = new Map<string, Promise<string>>();
          for (let i = 0; i < batch.length; i++) {
            const path = batch[i];
            if (overBudget) {
              active.excluded.set(path, await (work[i] as Promise<string>));
              continue;
            }
            const statResult = await (work[i] as Promise<Settled<ScanStatResult>>);
            if ("value" in statResult) {
              const { abs, meta } = statResult.value;
              size += meta ? base64Length(Number(meta.size)) : 0;
              if (size <= this.budget) {
                const tracked = gitSnapshot.tracked.get(path);
                if (meta !== null && tracked?.cleanCandidate && !gitSnapshot.statusDirty.has(path))
                  cleanInBudget.push({ path, abs, meta, oid: tracked.oid });
                else eagerInBudget.push({ path, abs, meta });
                continue;
              }
              if (meta) {
                active.excluded.set(path, statFingerprint(meta));
                continue;
              }
            }
            marks.set(path, scanFingerprint(cwd, path, scan));
          }
          for (const [path, mark] of marks) active.excluded.set(path, await mark);
        }
        if (active.complete) {
          const filteredPaths =
            cleanInBudget.length && prefetchedFiltered
              ? await prefetchedFiltered
              : new Set<string>();
          // Every actual clean candidate must have a verified attribute result.
          if (!prefetchedFiltered || prefetchedSubset) {
            const remaining = cleanInBudget.flatMap(({ path }) =>
              prefetchedSubset?.has(path) ? [] : [path],
            );
            for (const path of await findGitFilteredPaths(
              cwd,
              remaining,
              attrAbort?.signal,
              gitSnapshot.tracked,
            ))
              filteredPaths.add(path);
          }
          for (const item of cleanInBudget) {
            if (filteredPaths.has(item.path)) {
              eagerInBudget.push({ path: item.path, abs: item.abs, meta: item.meta });
            } else {
              active.gitBaseline.set(item.path, {
                oid: item.oid,
                diskSize: Number(item.meta.size),
                mode: Number(item.meta.mode) & 0o777,
                statKey: statFingerprint(item.meta),
              });
            }
          }
          for (let start = 0; start < eagerInBudget.length; start += SCAN_READ_BATCH) {
            if (abandoned?.()) {
              active.complete = false;
              break;
            }
            const batch = eagerInBudget.slice(start, start + SCAN_READ_BATCH);
            const reads = batch.map((item) => settled(readImageFromMeta(item.abs, item.meta)));
            const marks = new Map<string, Promise<string>>();
            for (let i = 0; i < batch.length; i++) {
              const item = batch[i];
              const read = await reads[i];
              if ("value" in read) {
                active.baseline.set(item.path, read.value);
                active.baselineStats.set(item.path, {
                  statKey: statFingerprint(item.meta),
                  racy: isRacyStat(item.meta, active.beginWallMs),
                });
              } else {
                marks.set(item.path, scanFingerprint(cwd, item.path, scan));
              }
            }
            for (const [path, mark] of marks) active.excluded.set(path, await mark);
          }
          if (options?.reuseOut) {
            options.reuseOut.baseline = active.baseline;
          }
        }
      } else {
        for (let start = 0; start < paths.length;) {
          if (abandoned?.()) {
            active.complete = false;
            break;
          }
          const batchSize = abandoned && start < 12 ? SCAN_BATCH : SCAN_READ_BATCH;
          const batch = paths.slice(start, start + batchSize);
          start += batch.length;
          // Once the budget is spent every later file is excluded whatever it holds: skip its read.
          const overBudget = size > this.budget;
          const work = batch.map((path) =>
            overBudget
              ? scanFingerprint(cwd, path, scan)
              : settled(
                  scanStat(cwd, path, scan).then(async (stat) => ({
                    meta: stat.meta,
                    image: await readImageFromMeta(stat.abs, stat.meta),
                  })),
                ),
          );
          const marks = new Map<string, Promise<string>>();
          for (let i = 0; i < batch.length; i++) {
            const path = batch[i];
            if (overBudget) {
              active.excluded.set(path, await (work[i] as Promise<string>));
              continue;
            }
            const read = await (work[i] as Promise<
              Settled<{ meta: BigIntStats | null; image: Image }>
            >);
            if ("value" in read) {
              size += read.value.image?.raw.length ?? 0;
              if (size <= this.budget) {
                active.baseline.set(path, read.value.image);
                active.baselineStats.set(path, {
                  statKey: statFingerprint(read.value.meta),
                  racy: isRacyStat(read.value.meta, active.beginWallMs),
                });
                continue;
              }
              if (read.value.meta) {
                active.excluded.set(path, statFingerprint(read.value.meta));
                continue;
              }
            }
            marks.set(path, scanFingerprint(cwd, path, scan));
          }
          for (const [path, mark] of marks) active.excluded.set(path, await mark);
        }
      }
    } catch (error) {
      active.complete = false;
      active.baselineError = error;
    }
  }
  /** Why this running turn cannot be undone; undefined when its baseline is complete. */
  baselineFailure(session: string, turnId: string): string | undefined {
    const active = this.active.get(session);
    return active?.turn.id === turnId && active.baselineError !== undefined
      ? message(active.baselineError)
      : undefined;
  }
  /** Must run immediately before the session's structured write, paired with
   * claim after it. Post-edit provider events alone cannot prove a shared baseline. */
  async prepare(session: string, cwd: string, turnId: string, paths: string[]) {
    const active = this.active.get(session);
    if (!active || active.turn.id !== turnId || active.cwd !== (await realpath(cwd))) return;
    for (const path of paths) {
      let normalized: string;
      let before: Image;
      try {
        normalized = relative(active.cwd, await filePath(active.cwd, path)).replace(/\\/g, "/");
        // Host storage is never read here, even when a provider names it.
        if (await this.isHostOwned(active.cwd, normalized)) continue;
        before = await image(active.cwd, normalized);
      } catch (error) {
        if (isUnrevertablePathError(error)) continue;
        throw error;
      }
      if (this.active.get(session) !== active) return;
      if (active.claimed.has(normalized) && !same(active.claimed.get(normalized)!, before))
        active.conflicts.add(normalized);
      if (!active.prepared.has(normalized)) active.prepared.set(normalized, before);
    }
  }
  async claim(session: string, cwd: string, turnId: string, paths: string[]) {
    const active = this.active.get(session);
    if (!active || active.turn.id !== turnId || active.cwd !== (await realpath(cwd))) return;
    for (const path of paths) {
      let normalized: string;
      let after: Image;
      try {
        normalized = relative(active.cwd, await filePath(active.cwd, path)).replace(/\\/g, "/");
        if (await this.isHostOwned(active.cwd, normalized)) continue;
        after = await image(active.cwd, normalized);
      } catch (error) {
        if (isUnrevertablePathError(error)) continue;
        throw error;
      }
      if (this.active.get(session) !== active) return;
      active.claimed.set(normalized, after);
    }
  }
  /** Codex file notifications arrive after writes. Their proof replaces the late
   * prepare/claim heuristic; it never authorizes a previous journal entry. */
  async claimProof(
    session: string,
    cwd: string,
    turnId: string,
    callId: string,
    changes: HarnessFileChange[],
  ) {
    const active = this.active.get(session);
    if (!active || active.turn.id !== turnId || active.cwd !== (await realpath(cwd))) return;
    if (this.active.get(session) !== active || active.proofCalls.has(callId)) return;
    if (
      typeof callId !== "string" ||
      !callId ||
      callId.length > 512 ||
      active.proofCalls.size >= 4096 ||
      !Array.isArray(changes) ||
      !changes.length ||
      changes.length > 4096
    ) {
      active.complete = false;
      return;
    }
    active.proofCalls.add(callId);
    for (const change of changes) {
      try {
        const path = relative(active.cwd, await filePath(active.cwd, change.path)).replace(
          /\\/g,
          "/",
        );
        if (await this.isHostOwned(active.cwd, path)) continue;
        if (
          typeof change.contents !== "string" ||
          Buffer.byteLength(change.contents) > MAX_FILE ||
          Buffer.from(change.contents).toString("utf8") !== change.contents
        )
          throw new Error("Provider proof exceeds file capture limits");
        const actual = await image(active.cwd, path);
        const textImage = (
          text: string,
          mode = actual?.mode ??
            active.baseline.get(path)?.mode ??
            active.gitBaseline.get(path)?.mode ??
            0o644,
        ): Image => {
          if (Buffer.byteLength(text) > MAX_FILE)
            throw new Error("Provider proof exceeds file capture limits");
          return { raw: Buffer.from(text, "utf8").toString("base64"), mode };
        };
        const previous = active.proofs.get(path);
        let unavailableBefore: string | undefined;
        let before: Image;
        let after: Image;
        if (change.kind === "add") {
          before = null;
          after = textImage(change.contents);
          if (
            !previous &&
            (active.baseline.get(path) ||
              active.gitBaseline.has(path) ||
              active.excluded.has(path) ||
              !active.complete)
          )
            unavailableBefore =
              "Pre-edit contents for overwritten provider AddFile are unavailable";
          else if (!previous) {
            // Git's baseline enumeration omits ignored files. AddFile may have
            // overwritten one, so absence there cannot authorize deletion.
            let knownNonIgnored = false;
            try {
              await hostGitExec.exec("git", ["check-ignore", "-q", "--no-index", "--", path], {
                cwd: active.cwd,
                env: GIT_READ_ENV,
                windowsHide: true,
                encoding: "utf8",
                maxBuffer: 4096,
                timeout: 15_000,
              });
            } catch (error) {
              knownNonIgnored = (error as { code?: number }).code === 1;
            }
            if (!knownNonIgnored)
              unavailableBefore =
                "Pre-edit contents for ignored or unverified provider AddFile are unavailable";
          }
        } else if (change.kind === "delete") {
          before = textImage(
            change.contents,
            active.baseline.get(path)?.mode ?? active.gitBaseline.get(path)?.mode ?? 0o644,
          );
          after = null;
        } else if (change.kind === "update") {
          if (!actual) throw new Error("Updated file is missing");
          const current = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
            Buffer.from(actual.raw, "base64"),
          );
          before = textImage(reverseProviderUpdate(current, change.contents));
          after = actual;
        } else throw new Error("Unsupported provider file proof");
        const revision = {
          before: previous ? previous.before : before,
          after,
          conflict:
            previous?.conflict ??
            unavailableBefore ??
            (previous && !same(previous.after, before)
              ? "File changed outside this session between edits"
              : undefined),
        };
        const bytes = (value: FileRevision | undefined) =>
          (value?.before?.raw.length ?? 0) + (value?.after?.raw.length ?? 0);
        const nextSize = active.proofBytes - bytes(previous) + bytes(revision);
        if (nextSize > this.budget || (!previous && active.proofs.size >= 4096))
          throw new Error("Provider proof exceeded the turn history budget");
        if (this.active.get(session) !== active) return;
        active.proofBytes = nextSize;
        active.proofs.set(path, revision);
      } catch {
        // Unsupported or malformed evidence must never fall back to a stale baseline.
        active.complete = false;
      }
    }
  }
  /**
   * `untouched` is the caller's proof that this turn never reached its provider. With no edit
   * claimed or prepared either, the turn changed nothing: it is recorded empty without listing or
   * reading the workspace again, so stopping it is not held behind a second full scan.
   */
  async finish(
    session: string,
    cwd: string,
    turnId: string,
    shared = false,
    untouched = false,
    gitBefore?: Map<string, { oid: string; raw?: string }>,
  ) {
    const active = this.active.get(session);
    if (!active || active.turn.id !== turnId || active.cwd !== (await realpath(cwd))) return;
    try {
      const index = await this.readIndex(session, active.cwd);
      const position = index.turns.findIndex((entry) => entry.id === turnId);
      if (position < 0) return;
      const turn = await this.readTurn(session, index.turns[position]);
      if (untouched && !active.claimed.size && !active.prepared.size && !active.proofs.size) {
        delete turn.unavailable;
        const entries = [...index.turns];
        entries[position] = await this.storeTurn(session, turn, active.cwd);
        await this.writeIndex(session, active.cwd, entries, index.turns);
        return { files: turn.files, shared };
      }
      if (!shared && active.scanError !== undefined) {
        turn.unavailable = message(active.scanError);
        const entries = [...index.turns];
        entries[position] = await this.storeTurn(session, turn, active.cwd);
        await this.writeIndex(session, active.cwd, entries, index.turns);
        throw active.scanError;
      }
      if (!active.complete) {
        turn.unavailable =
          active.scanError !== undefined
            ? message(active.scanError)
            : "The turn exceeded file capture limits or contains unsupported files";
        const entries = [...index.turns];
        entries[position] = await this.storeTurn(session, turn, active.cwd);
        await this.writeIndex(session, active.cwd, entries, index.turns);
        return undefined;
      }
      const scan: ScanFolders = new Map();
      const finishStats = new Map<string, Settled<ScanStatResult>>();
      const finishExcluded = new Map<string, string>();
      const statKnownPaths = async (checkPaths: string[], excludedPaths: string[]) => {
        for (let start = 0; start < checkPaths.length; start += SCAN_STAT_BATCH) {
          const batch = checkPaths.slice(start, start + SCAN_STAT_BATCH);
          const results = await Promise.all(
            batch.map((path) => settled(scanStat(active.cwd, path, scan))),
          );
          for (let i = 0; i < batch.length; i++) finishStats.set(batch[i], results[i]);
        }
        for (let start = 0; start < excludedPaths.length; start += SCAN_STAT_BATCH) {
          const batch = excludedPaths.slice(start, start + SCAN_STAT_BATCH);
          const results = await Promise.all(
            batch.map((path) => scanFingerprint(active.cwd, path, scan)),
          );
          for (let i = 0; i < batch.length; i++) finishExcluded.set(batch[i], results[i]);
        }
      };
      let finishGit: GitWorkspaceSnapshot | undefined;
      let discovered: Set<string>;
      if (shared || !active.complete) {
        discovered = new Set<string>();
      } else {
        try {
          if (await this.isHostOwned(active.cwd, "")) {
            discovered = new Set<string>();
          } else if (active.gitMode) {
            const knownCheckPaths: string[] = [];
            for (const path of active.baseline.keys())
              if (!active.proofs.has(path) && !active.claimed.has(path)) knownCheckPaths.push(path);
            for (const path of active.gitBaseline.keys())
              if (!active.proofs.has(path) && !active.claimed.has(path)) knownCheckPaths.push(path);
            const knownExcludedPaths: string[] = [];
            for (const path of active.excluded.keys())
              if (!active.proofs.has(path) && !active.claimed.has(path))
                knownExcludedPaths.push(path);
            const [gitSettled] = await Promise.allSettled([
              readGitWorkspaceSnapshot(active.cwd, active.gitPrefix),
              statKnownPaths(knownCheckPaths, knownExcludedPaths),
            ]);
            if (gitSettled.status === "rejected") throw gitSettled.reason;
            finishGit = gitSettled.value;
            if (finishGit) {
              this.nonGitOverLimit.delete(pathKey(active.cwd));
              discovered = new Set(await this.withoutHostOwned(active.cwd, finishGit.paths));
            } else {
              if (await this.cachedNonGitOverLimit(active.cwd))
                throw new Error(TOO_MANY_FILES_FOR_TURN_HISTORY);
              discovered = new Set((await this.nonGitPaths(active.cwd)) ?? []);
            }
          } else {
            if (await this.cachedNonGitOverLimit(active.cwd))
              throw new Error(TOO_MANY_FILES_FOR_TURN_HISTORY);
            finishGit = await readGitWorkspaceSnapshot(active.cwd);
            if (finishGit) {
              this.nonGitOverLimit.delete(pathKey(active.cwd));
              discovered = new Set(await this.withoutHostOwned(active.cwd, finishGit.paths));
            } else {
              discovered = new Set((await this.nonGitPaths(active.cwd)) ?? []);
            }
          }
        } catch (error) {
          turn.unavailable = message(error);
          const entries = [...index.turns];
          entries[position] = await this.storeTurn(session, turn, active.cwd);
          await this.writeIndex(session, active.cwd, entries, index.turns);
          throw error;
        }
      }
      const candidates = shared
        ? [...new Set([...active.claimed.keys(), ...active.proofs.keys()])]
        : [
            ...new Set([
              ...active.baseline.keys(),
              ...active.gitBaseline.keys(),
              ...active.excluded.keys(),
              ...active.claimed.keys(),
              ...active.proofs.keys(),
              ...discovered,
            ]),
          ];
      const remainingCheck: string[] = [];
      const remainingExcluded: string[] = [];
      for (const path of candidates) {
        if (active.proofs.has(path) || active.claimed.has(path)) continue;
        if (active.excluded.has(path)) {
          if (!finishExcluded.has(path)) remainingExcluded.push(path);
        } else if (!finishStats.has(path)) {
          if (active.baseline.has(path) || active.gitBaseline.has(path) || active.complete)
            remainingCheck.push(path);
        }
      }
      if (remainingCheck.length || remainingExcluded.length)
        await statKnownPaths(remainingCheck, remainingExcluded);

      const pendingDiffs: string[] = [];
      const blobRequests: Array<{ oid: string; expectedDiskSize: number }> = [];
      const toReadAfter: Array<{ path: string; abs: string; meta: BigIntStats | null }> = [];
      for (const path of candidates) {
        const proof = active.proofs.get(path);
        if (proof) {
          if (!same(proof.before, proof.after) || proof.conflict) turn.files[path] = proof;
          continue;
        }
        if (active.excluded.has(path)) {
          if (active.claimed.has(path) || active.excluded.get(path) !== finishExcluded.get(path))
            active.complete = false;
          continue;
        }
        const hasBaseline = active.baseline.has(path) || active.gitBaseline.has(path);
        if (!hasBaseline && !active.complete) continue;
        const gitEntry = active.gitBaseline.get(path);
        if (!active.claimed.has(path)) {
          const finStat = finishStats.get(path);
          if (!finStat || "error" in finStat) {
            active.complete = false;
            continue;
          }
          if (gitEntry && !shared && finishGit) {
            const finTracked = finishGit.tracked.get(path);
            if (
              finStat.value.meta !== null &&
              statFingerprint(finStat.value.meta) === gitEntry.statKey &&
              !finishGit.statusDirty.has(path) &&
              finTracked?.cleanCandidate === true &&
              finTracked.oid === gitEntry.oid
            )
              continue;
          } else if (active.baseline.has(path) && !shared) {
            const statInfo = active.baselineStats.get(path);
            if (
              statInfo &&
              !statInfo.racy &&
              statFingerprint(finStat.value.meta) === statInfo.statKey
            )
              continue;
          }
          toReadAfter.push({ path, abs: finStat.value.abs, meta: finStat.value.meta });
        }
        if (gitEntry && !(shared && active.prepared.has(path)))
          blobRequests.push({ oid: gitEntry.oid, expectedDiskSize: gitEntry.diskSize });
        pendingDiffs.push(path);
      }

      let gitBlobs: Map<string, Buffer> | undefined;
      if (blobRequests.length) {
        try {
          gitBlobs = await readGitBlobs(active.cwd, blobRequests);
        } catch {
          active.complete = false;
        }
      }
      const afterImages = new Map<string, Settled<Image>>();
      for (let start = 0; start < toReadAfter.length; start += SCAN_READ_BATCH) {
        const batch = toReadAfter.slice(start, start + SCAN_READ_BATCH);
        const reads = await Promise.all(
          batch.map((item) => settled(readImageFromMeta(item.abs, item.meta))),
        );
        for (let i = 0; i < batch.length; i++) afterImages.set(batch[i].path, reads[i]);
      }

      for (const path of pendingDiffs) {
        const hasBaseline = active.baseline.has(path) || active.gitBaseline.has(path);
        let before: Image;
        if ((shared || !hasBaseline) && active.prepared.has(path)) {
          before = active.prepared.get(path)!;
        } else if (active.baseline.has(path)) {
          before = active.baseline.get(path)!;
        } else if (active.gitBaseline.has(path)) {
          const gitEntry = active.gitBaseline.get(path)!;
          const blob = gitBlobs?.get(gitEntry.oid);
          const exact = blob
            ? reconstructExactWorkingTreeBytes(blob, gitEntry.diskSize)
            : undefined;
          if (!exact) {
            // A normalized checkout cannot recover ambiguous original bytes.
            if (!shared) gitBefore?.set(path, { oid: gitEntry.oid });
            active.complete = false;
            continue;
          }
          before = { raw: exact.toString("base64"), mode: gitEntry.mode };
          if (!shared && !active.conflicts.has(path))
            gitBefore?.set(path, { oid: gitEntry.oid, raw: before.raw });
        } else {
          before = null;
        }
        try {
          const after = active.claimed.has(path)
            ? active.claimed.get(path)!
            : unwrap(afterImages.get(path)!);
          if (!same(before, after))
            turn.files[path] = {
              before,
              after,
              conflict:
                (shared || (!hasBaseline && !discovered.has(path))) && !active.prepared.has(path)
                  ? "Pre-edit contents could not be verified during overlapping turns"
                  : active.conflicts.has(path)
                    ? "File changed outside this session between edits"
                    : undefined,
            };
        } catch {
          active.complete = false;
        }
      }
      if (active.complete) delete turn.unavailable;
      else
        turn.unavailable =
          active.scanError !== undefined
            ? message(active.scanError)
            : "The turn exceeded file capture limits or contains unsupported files";
      const entries = [...index.turns];
      entries[position] = await this.storeTurn(session, turn, active.cwd);
      await this.writeIndex(session, active.cwd, entries, index.turns);
      return turn.unavailable ? undefined : { files: turn.files, shared };
    } finally {
      this.active.delete(session);
    }
  }
  private selection(history: History, userBlockId: string) {
    const index = history.turns.findIndex((turn) => turn.userBlockId === userBlockId);
    if (index < 0)
      return {
        files: new Map<string, FileRevision>(),
        unavailable: "File history for this message is unavailable or has been pruned",
      };
    const turns = history.turns.slice(index);
    const unavailable = turns.find((turn) => turn.unavailable)?.unavailable;
    const files = new Map<string, FileRevision>();
    for (const turn of turns)
      for (const [path, revision] of Object.entries(turn.files)) {
        const previous = files.get(path);
        files.set(
          path,
          previous
            ? {
                before: previous.before,
                after: revision.after,
                conflict:
                  previous.conflict ??
                  (!same(previous.after, revision.before)
                    ? "File changed outside this session between turns"
                    : revision.conflict),
              }
            : { ...revision },
        );
      }
    return { files, unavailable };
  }
  private async conflict(cwd: string, path: string, revision: FileRevision) {
    // History recorded before this guard can name Host storage; it is never read or restored.
    if (await this.isHostOwned(cwd, path)) return "Host storage is never reverted";
    if (revision.conflict) return revision.conflict;
    try {
      if (!same(await image(cwd, path), revision.after)) return "File changed outside this session";
    } catch (error) {
      return message(error);
    }
  }
  async plan(
    session: string,
    cwd: string,
    userBlockId: string,
    authorityGeneration?: number,
  ): Promise<FilesRevertPlan> {
    const generation = fileRevertGeneration(authorityGeneration);
    await assertFileRevertAuthority(this.authority, session, generation);
    IdentifierSchema.parse(userBlockId);
    cwd = await realpath(cwd);
    if (this.active.has(session)) return { files: [], unavailable: "Session is still running" };
    let history: History;
    try {
      history = await this.load(session, cwd);
    } catch (error) {
      return { files: [], unavailable: message(error) };
    }
    const selection = this.selection(history, userBlockId);
    if (selection.unavailable) return { files: [], unavailable: selection.unavailable };
    const files: FilesRevertPlan["files"] = [];
    for (const [path, revision] of selection.files)
      files.push({
        path,
        action: revision.before ? "restore" : "delete",
        conflict: await this.conflict(cwd, path, revision),
      });
    await assertFileRevertAuthority(this.authority, session, generation);
    return {
      files,
      ...(generation === undefined
        ? {}
        : {
            authorityGeneration: generation,
            planToken: revertToken(session, cwd, userBlockId, generation, selection.files),
          }),
    };
  }
  /** Call only after conversation rewind has persisted, for BOTH file choices.
   * Truncation changes bookkeeping; it never modifies checkout files. */
  async forgetFromMessage(session: string, cwd: string, userBlockId: string) {
    IdentifierSchema.parse(userBlockId);
    cwd = await realpath(cwd);
    if (this.active.has(session)) throw new Error("Session is still running");
    const history = await this.load(session, cwd);
    const index = history.turns.findIndex((turn) => turn.userBlockId === userBlockId);
    if (index < 0) return;
    history.turns.splice(index);
    await this.save(session, history);
  }
  async revert(
    session: string,
    cwd: string,
    userBlockId: string,
    planToken?: string,
    onReverted?: (path: string, restored: Image) => void,
    authorityGeneration?: number,
  ) {
    const generation = fileRevertGeneration(authorityGeneration);
    await assertFileRevertAuthority(this.authority, session, generation);
    IdentifierSchema.parse(userBlockId);
    cwd = await realpath(cwd);
    if (this.active.has(session)) throw new Error("Session is still running");
    const history = await this.load(session, cwd);
    const selection = this.selection(history, userBlockId);
    if (selection.unavailable) throw new Error(selection.unavailable);
    if (
      generation !== undefined &&
      (typeof planToken !== "string" ||
        planToken !== revertToken(session, cwd, userBlockId, generation, selection.files))
    )
      throw new Error("File revert preview changed; review it again before reverting files");
    const result = { reverted: [] as string[], skipped: [] as { path: string; reason: string }[] };
    let authorityFailure: FileRevertAuthorityError | undefined;
    // One guard helper serves every file of this revert (one process start on Windows).
    const guards = createRevertGuardSession(cwd);
    try {
      for (const [path, revision] of selection.files) {
        let rescue: string | undefined;
        let staged: string | undefined;
        let guard: RevertFileGuard | undefined;
        try {
          const conflict = await this.conflict(cwd, path, revision);
          if (conflict) throw new Error(conflict);
          let abs = await filePath(cwd, path);
          await assertFileRevertAuthority(this.authority, session, generation);
          await mkdir(dirname(abs), { recursive: true });
          guard = await guards.acquire(abs);
          guard.check();
          if (revision.before) {
            await assertFileRevertAuthority(this.authority, session, generation);
            staged = join(dirname(abs), `.bycoda-restore-${randomUUID()}`);
            await writeFile(staged, Buffer.from(revision.before.raw, "base64"), { flag: "wx" });
            if (process.platform !== "win32") await chmod(staged, revision.before.mode);
          }
          // Revalidate after asynchronous preparation. Atomically take possession of
          // the current directory entry, then validate the captured contents again.
          abs = await filePath(cwd, path);
          const again = await this.conflict(cwd, path, revision);
          if (again) throw new Error(again);
          guard.check();
          if (revision.after) {
            const rescuePath = join(dirname(abs), `.bycoda-rescue-${randomUUID()}`);
            await assertFileRevertAuthority(this.authority, session, generation);
            await rename(abs, rescuePath);
            rescue = rescuePath;
            const held = await image(cwd, relative(cwd, rescue));
            if (!same(held, revision.after)) throw new Error("File changed during revert");
          }
          // link is exclusive: never replace a new file written during this window.
          guard.check();
          await filePath(cwd, path);
          await assertFileRevertAuthority(this.authority, session, generation);
          if (staged) await placeExclusive(staged, abs);
          else if (
            await lstat(abs).then(
              () => true,
              (e: NodeJS.ErrnoException) => {
                if (e.code === "ENOENT") return false;
                throw e;
              },
            )
          )
            throw new Error("File changed during revert");
          if (rescue) {
            await rm(rescue);
            rescue = undefined;
          }
          result.reverted.push(path);
          onReverted?.(path, revision.before);
        } catch (error) {
          let reason = message(error);
          if (rescue) {
            try {
              await placeExclusive(rescue, await filePath(cwd, path));
              await rm(rescue, { force: true });
            } catch {
              reason += `; original preserved at ${rescue}`;
            }
          }
          if (error instanceof FileRevertAuthorityError) {
            authorityFailure = new FileRevertAuthorityError(reason);
            result.skipped.push({ path, reason });
            break;
          }
          result.skipped.push({ path, reason });
        } finally {
          try {
            if (staged) await rm(staged, { force: true });
          } finally {
            await guard?.release();
          }
        }
      }
    } finally {
      await guards.close();
    }
    // Remove only successfully reverted paths from the selected turns. Retain
    // skipped history so a later retry can explain the same conflict honestly.
    const index = history.turns.findIndex((turn) => turn.userBlockId === userBlockId);
    for (const turn of history.turns.slice(index))
      for (const path of result.reverted) delete turn.files[path];
    // Finish bookkeeping for already committed per-file effects even if a later
    // authority check fails. Cleanup/rollback must not bless any remaining file.
    if (!result.reverted.length && !authorityFailure)
      await assertFileRevertAuthority(this.authority, session, generation);
    if (result.reverted.length || !authorityFailure) await this.save(session, history);
    if (authorityFailure) {
      authorityFailure.partialResult = {
        reverted: [...result.reverted],
        skipped: [...result.skipped],
      };
      if (result.reverted.length)
        authorityFailure.message += `; already reverted ${result.reverted.length} file(s): ${JSON.stringify(result.reverted)}; review them before a new request`;
      throw authorityFailure;
    }
    return result;
  }
}
