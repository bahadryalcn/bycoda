import type { Stats } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { workspacePath } from "../workspaces/workspace";

/** Bounded filesystem concurrency for dirty baseline capture; results apply in path order. */
const CAPTURE_CONCURRENCY = 16;

const mib = (bytes: number) => `${bytes / (1024 * 1024)} MB`;

export type BeginGitRunner = (
  cwd: string,
  args: string[],
  index?: string,
  input?: string,
  magic?: boolean,
) => Promise<Buffer>;

/**
 * Parses `git status --porcelain=v1 -z` output into unique cwd-relative paths in Git's sorted
 * order. Strips `prefix` (from `rev-parse --show-prefix`) for nested projects and defensively
 * skips rename source tokens or ignored entries even when `--no-renames` and `--ignored=no` are set.
 */
export function parseGitStatusPorcelainV1(
  output: Buffer | string,
  prefix = "",
  caseInsensitive = process.platform === "win32",
): string[] {
  const text = typeof output === "string" ? output : output.toString("utf8");
  if (!text) return [];
  const normalizedPrefix = caseInsensitive ? prefix.toLowerCase() : prefix;
  const parts = text.split("\0");
  const seen = new Set<string>();
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4 || entry[2] !== " ") continue;
    const x = entry[0];
    const y = entry[1];
    const repoPath = entry.slice(3);
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      // Porcelain v1 `-z` emits `XY TO\0FROM\0` for renames/copies.
      i++;
    }
    if (x === "!" && y === "!") continue;
    let relPath = repoPath;
    if (prefix) {
      if (repoPath.length <= prefix.length) continue;
      const head = repoPath.slice(0, prefix.length);
      if ((caseInsensitive ? head.toLowerCase() : head) !== normalizedPrefix) continue;
      relPath = repoPath.slice(prefix.length);
    }
    if (relPath) seen.add(relPath);
  }
  return [...seen];
}

/**
 * True when `cwd` is provably the repository/worktree top-level (prefix `""`), avoiding an extra
 * `git rev-parse --show-prefix` process on root checkouts.
 */
async function isDirectGitRoot(cwd: string): Promise<boolean> {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) return false;
  const dotGit = join(cwd, ".git");
  const meta = await lstat(dotGit).catch(() => undefined);
  if (!meta) return false;
  if (meta.isFile()) return true;
  if (meta.isDirectory()) {
    const config = await readFile(join(dotGit, "config"), "utf8").catch(() => undefined);
    if (config === undefined) return false;
    return !/^\s*(?:worktree\s*=|\[include)/im.test(config);
  }
  return false;
}

/**
 * Discovers all modified, staged, unmerged, and non-ignored untracked paths under `cwd` using a
 * single `git status --porcelain=v1 -z` process (plus a parallel `rev-parse --show-prefix` only
 * for nested subdirectories or non-standard git layouts).
 */
export async function discoverBeginGitPaths(
  cwd: string,
  git: BeginGitRunner,
  hostOwnedWithin: (cwd: string) => Promise<string[]>,
): Promise<string[]> {
  const [directRoot, excludes] = await Promise.all([isDirectGitRoot(cwd), hostOwnedWithin(cwd)]);
  const baseArgs = [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--no-renames",
    "--ignored=no",
    "--ignore-submodules=dirty",
    "--",
  ];
  const magic = excludes.length > 0;
  const statusArgs = magic
    ? [...baseArgs, ":(literal).", ...excludes.map((path) => `:(exclude,literal)${path}`)]
    : [...baseArgs, "."];

  if (directRoot) {
    const statusOut = await git(cwd, statusArgs, undefined, undefined, magic);
    return parseGitStatusPorcelainV1(statusOut, "");
  }
  const [statusOut, prefixOut] = await Promise.all([
    git(cwd, statusArgs, undefined, undefined, magic),
    git(cwd, ["rev-parse", "--show-prefix"]),
  ]);
  const prefix = prefixOut.toString("utf8").replace(/\r?\n$/, "");
  return parseGitStatusPorcelainV1(statusOut, prefix);
}

function assertInsideCanonicalRoot(canonicalRoot: string, actual: string): void {
  const rel = relative(canonicalRoot, actual);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("Path is outside the checkout");
  }
}

export async function verifyExistingAncestor(
  canonicalRoot: string,
  startPath: string,
  dirVerified: Map<string, Promise<void>>,
): Promise<void> {
  let ancestor = startPath;
  for (;;) {
    const cached = dirVerified.get(ancestor);
    if (cached) {
      await cached;
      return;
    }
    try {
      await lstat(ancestor);
      const actual = await realpath(ancestor);
      assertInsideCanonicalRoot(canonicalRoot, actual);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = resolve(ancestor, "..");
      if (parent === ancestor) throw new Error("Invalid Git path");
      ancestor = parent;
    }
  }
}

export async function verifyDirectory(
  canonicalRoot: string,
  dir: string,
  dirVerified: Map<string, Promise<void>>,
): Promise<void> {
  let pending = dirVerified.get(dir);
  if (!pending) {
    pending = (async () => {
      const actual = await realpath(dir);
      assertInsideCanonicalRoot(canonicalRoot, actual);
    })();
    void pending.catch(() => undefined);
    dirVerified.set(dir, pending);
  }
  await pending;
}

/**
 * Validates that a relative Git path stays inside `canonicalRoot` (including symlink/junction
 * ancestors and deleted paths), sharing per-directory `realpath` checks across one operation.
 */
export async function verifyGitPath(
  canonicalRoot: string,
  relPath: unknown,
  dirVerified: Map<string, Promise<void>>,
): Promise<string> {
  if (typeof relPath !== "string") throw new Error("Invalid Git path");
  if (relPath.split(/[\\/]/).includes("..")) throw new Error("Path is outside the workspace");
  const abs = workspacePath(canonicalRoot, relPath);
  let meta: Stats | undefined;
  try {
    meta = await lstat(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (!meta) {
    await verifyExistingAncestor(canonicalRoot, dirname(abs), dirVerified);
    return abs;
  }
  if (!meta.isFile() || meta.isSymbolicLink()) {
    try {
      const actual = await realpath(abs);
      assertInsideCanonicalRoot(canonicalRoot, actual);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await verifyExistingAncestor(canonicalRoot, dirname(abs), dirVerified);
    }
    return abs;
  }
  await verifyDirectory(canonicalRoot, dirname(abs), dirVerified);
  return abs;
}

type CandidateOutcome =
  | { kind: "skip" }
  | { kind: "too-large" }
  | { kind: "over-baseline" }
  | { kind: "ok"; raw: string; mode: number };

function base64DecodedLength(encoded: string): number {
  const len = encoded.length;
  if (len === 0) return 0;
  let padding = 0;
  if (encoded.charCodeAt(len - 1) === 0x3d) padding++;
  if (len > 1 && encoded.charCodeAt(len - 2) === 0x3d) padding++;
  return Math.floor((len * 3) / 4) - padding;
}

async function readBaselineCandidate(
  canonicalRoot: string,
  relPath: string,
  maxBytes: number,
  remainingBudget: number,
  dirVerified: Map<string, Promise<void>>,
  isHostOwned: (cwd: string, path: string) => Promise<boolean>,
  prefetched?: ReadonlyMap<string, { raw: string; mode: number } | null>,
): Promise<CandidateOutcome> {
  // Never open or stat Host storage files (SQLite WAL/SHM locks).
  if (await isHostOwned(canonicalRoot, relPath)) return { kind: "skip" };
  if (typeof relPath !== "string") throw new Error("Invalid Git path");
  if (relPath.split(/[\\/]/).includes("..")) throw new Error("Path is outside the workspace");

  const cached = prefetched?.get(relPath);
  if (cached) {
    if (base64DecodedLength(cached.raw) > maxBytes) return { kind: "too-large" };
    if (cached.raw.length > remainingBudget) return { kind: "over-baseline" };
    return { kind: "ok", raw: cached.raw, mode: cached.mode };
  }

  const abs = workspacePath(canonicalRoot, relPath);

  let meta: Stats | undefined;
  try {
    meta = await lstat(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  if (!meta) {
    await verifyExistingAncestor(canonicalRoot, dirname(abs), dirVerified);
    return { kind: "skip" };
  }

  if (!meta.isFile() || meta.isSymbolicLink()) {
    try {
      const actual = await realpath(abs);
      assertInsideCanonicalRoot(canonicalRoot, actual);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await verifyExistingAncestor(canonicalRoot, dirname(abs), dirVerified);
    }
    return { kind: "skip" };
  }

  await verifyDirectory(canonicalRoot, dirname(abs), dirVerified);
  if (meta.size > maxBytes) return { kind: "too-large" };
  // Base64 length of N bytes is ceil(N / 3) * 4; skip reading files guaranteed past the cap.
  if (Math.ceil(meta.size / 3) * 4 > remainingBudget) return { kind: "over-baseline" };

  let data: Buffer;
  try {
    data = await readFile(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "skip" };
    throw error;
  }
  if (data.length > maxBytes) return { kind: "too-large" };
  return { kind: "ok", raw: data.toString("base64"), mode: meta.mode & 0o777 };
}

export type CaptureBeginBaselineOptions = {
  /** Canonical (`realpath`-resolved) checkout directory. */
  cwd: string;
  paths: readonly string[];
  maxFiles: number;
  maxBytes: number;
  maxBaselineBytes: number;
  isHostOwned: (cwd: string, path: string) => Promise<boolean>;
  /** Verified on-disk images already read in the same turn start (plain non-symlink files only). */
  prefetched?: ReadonlyMap<string, { raw: string; mode: number } | null>;
};

export type CaptureBeginBaselineResult = {
  dirty: { [path: string]: string };
  modes: { [path: string]: number };
  reason?: string;
};

/**
 * Captures exact baseline bytes and permission bits for already-dirty/untracked files using a
 * single `lstat` + cached parent-directory `realpath` validation per file, with bounded
 * concurrency applied in deterministic path order to preserve exact quotas and error semantics.
 */
export async function captureBeginDirtyBaseline(
  options: CaptureBeginBaselineOptions,
): Promise<CaptureBeginBaselineResult> {
  const { cwd, paths, maxFiles, maxBytes, maxBaselineBytes, isHostOwned, prefetched } = options;
  const dirty: { [path: string]: string } = Object.create(null);
  const modes: { [path: string]: number } = Object.create(null);
  const dirVerified = new Map<string, Promise<void>>([[cwd, Promise.resolve()]]);
  let bytes = 0;
  let stored = 0;
  let reason: string | undefined;
  let index = 0;

  while (index < paths.length) {
    if (stored >= maxFiles) {
      reason ??= `more than ${maxFiles} files were already modified or untracked when the turn started`;
      break;
    }
    const remainingSlots = maxFiles - stored;
    const batchSize = Math.min(CAPTURE_CONCURRENCY, remainingSlots, paths.length - index);
    const batchPaths = paths.slice(index, index + batchSize);
    index += batchSize;
    const remainingBudget = maxBaselineBytes - bytes;

    const settled = await Promise.all(
      batchPaths.map((relPath) =>
        readBaselineCandidate(
          cwd,
          relPath,
          maxBytes,
          remainingBudget,
          dirVerified,
          isHostOwned,
          prefetched,
        ).then(
          (outcome) => ({ ok: true as const, relPath, outcome }),
          (error: unknown) => ({ ok: false as const, relPath, error }),
        ),
      ),
    );

    for (const entry of settled) {
      if (!entry.ok) throw entry.error;
      const { relPath, outcome } = entry;
      if (outcome.kind === "skip") continue;
      if (outcome.kind === "too-large") {
        reason ??= `a file that was already modified exceeds the ${mib(maxBytes)} checkpoint limit`;
        continue;
      }
      if (outcome.kind === "over-baseline" || bytes + outcome.raw.length > maxBaselineBytes) {
        reason ??= `already-modified files exceed the ${mib(maxBaselineBytes)} baseline limit`;
        continue;
      }
      bytes += outcome.raw.length;
      stored++;
      dirty[relPath] = outcome.raw;
      modes[relPath] = outcome.mode;
    }
  }

  return { dirty, modes, ...(reason ? { reason } : {}) };
}
