import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hostGitExec } from "../git/git-exec-pool";

/** Read-only Git probes must never take or contend on `.git/index.lock`. */
export const GIT_READ_ENV: Readonly<Record<string, string>> = { GIT_OPTIONAL_LOCKS: "0" };

const GIT_TIMEOUT_MS = 15_000;
const LIST_MAX_BUFFER = 16 * 1024 * 1024;
const CHECK_ATTR_BATCH = 4_000;
const CHECK_ATTR_MAX_BUFFER = 32 * 1024 * 1024;
const CAT_FILE_MAX_OIDS = 512;
const CAT_FILE_MAX_BYTES = 16 * 1024 * 1024;
const CAT_FILE_MAX_BUFFER = 32 * 1024 * 1024;

export type GitStageEntry = {
  mode: string;
  oid: string;
  /** True only for a normal stage-0 regular file (`H`, mode 100644/100755) without special index flags. */
  cleanCandidate: boolean;
};

export type GitWorkspaceSnapshot = {
  prefix: string;
  /** Ordered deduplicated paths matching `git ls-files --cached --others --exclude-standard`. */
  paths: string[];
  tracked: Map<string, GitStageEntry>;
  /** Paths reported by `git status --porcelain=v1` relative to `cwd`. */
  statusDirty: Set<string>;
};

const isNotGitRepositoryError = (error: unknown) =>
  String((error as { stderr?: string }).stderr).includes("not a git repository");

/**
 * Fast pre-check for plain non-Git folders so they do not spawn Git subprocesses needlessly.
 * Returns true conservatively whenever Git env vars are set or an ancestor cannot be inspected.
 */
export async function mightBeGitRepo(cwd: string): Promise<boolean> {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) return true;
  for (let current = cwd; ; current = dirname(current)) {
    const marker = await lstat(join(current, ".git")).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
      return true;
    });
    if (marker) return true;
    if (dirname(current) === current) return false;
  }
}

async function hasDirectGitMarker(cwd: string): Promise<boolean> {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) return false;
  return lstat(join(cwd, ".git")).then(
    () => true,
    () => false,
  );
}

/**
 * Captures the Git index stage metadata and working-tree/untracked status in parallel.
 * Returns `undefined` when `cwd` is not a Git repository; rethrows all other Git errors
 * (such as dubious ownership refusals) so callers keep fail-closed semantics.
 */
export async function readGitWorkspaceSnapshot(
  cwd: string,
  knownPrefix?: string,
): Promise<GitWorkspaceSnapshot | undefined> {
  if (!(await mightBeGitRepo(cwd))) return undefined;

  let resolvedPrefix = knownPrefix;
  if (resolvedPrefix === undefined && (await hasDirectGitMarker(cwd))) resolvedPrefix = "";

  const stagePromise = hostGitExec.exec("git", ["ls-files", "-v", "--stage", "-z", "--", "."], {
    cwd,
    env: GIT_READ_ENV,
    windowsHide: true,
    encoding: "utf8",
    maxBuffer: LIST_MAX_BUFFER,
    timeout: GIT_TIMEOUT_MS,
  });
  const statusPromise = hostGitExec.exec(
    "git",
    [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--no-renames",
      "--ignore-submodules=none",
      "--",
      ".",
    ],
    {
      cwd,
      env: GIT_READ_ENV,
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: LIST_MAX_BUFFER,
      timeout: GIT_TIMEOUT_MS,
    },
  );
  const prefixPromise =
    resolvedPrefix === undefined
      ? hostGitExec.exec("git", ["rev-parse", "--show-prefix"], {
          cwd,
          env: GIT_READ_ENV,
          windowsHide: true,
          encoding: "utf8",
          maxBuffer: 64 * 1024,
          timeout: GIT_TIMEOUT_MS,
        })
      : undefined;

  const [stageSettled, statusSettled, prefixSettled] = await Promise.allSettled([
    stagePromise,
    statusPromise,
    prefixPromise ?? Promise.resolve(undefined),
  ]);

  if (stageSettled.status === "rejected") {
    if (isNotGitRepositoryError(stageSettled.reason)) return undefined;
    throw stageSettled.reason;
  }
  if (statusSettled.status === "rejected") {
    if (isNotGitRepositoryError(statusSettled.reason)) return undefined;
    throw statusSettled.reason;
  }
  if (prefixSettled.status === "rejected") {
    if (isNotGitRepositoryError(prefixSettled.reason)) return undefined;
    throw prefixSettled.reason;
  }

  const prefix =
    resolvedPrefix ??
    String(prefixSettled.value?.stdout ?? "")
      .replace(/\r?\n$/, "")
      .replace(/\\/g, "/");

  const paths: string[] = [];
  const tracked = new Map<string, GitStageEntry>();
  const stageStdout = String(stageSettled.value.stdout);
  for (const record of stageStdout.split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const rawPath = record.slice(tab + 1);
    if (!rawPath) continue;
    const header = record.slice(0, tab).split(" ");
    if (header.length < 4) continue;
    const [tag, mode, oid, stage] = header;
    const cleanCandidate =
      tag === "H" &&
      stage === "0" &&
      (mode === "100644" || mode === "100755") &&
      /^[a-f0-9]{40,64}$/.test(oid);
    const existing = tracked.get(rawPath);
    if (!existing) {
      tracked.set(rawPath, { mode, oid, cleanCandidate });
      paths.push(rawPath);
    } else {
      existing.cleanCandidate = false;
    }
  }

  const statusDirty = new Set<string>();
  const untrackedSeen = new Set<string>();
  const statusStdout = String(statusSettled.value.stdout);
  for (const record of statusStdout.split("\0")) {
    if (record.length < 4) continue;
    const xy = record.slice(0, 2);
    const statusPath = record.slice(3);
    let relPath: string;
    if (prefix) {
      if (!statusPath.startsWith(prefix)) continue;
      relPath = statusPath.slice(prefix.length);
      if (!relPath) continue;
    } else {
      relPath = statusPath;
    }
    statusDirty.add(relPath);
    if (xy === "??" && !tracked.has(relPath) && !untrackedSeen.has(relPath)) {
      untrackedSeen.add(relPath);
      paths.push(relPath);
    }
  }

  return { prefix, paths, tracked, statusDirty };
}

/**
 * Returns the subset of `cleanPaths` that have a non-unspecified/non-unset `filter`, `ident`,
 * or `working-tree-encoding` Git attribute. Such files are read eagerly from disk rather than
 * relying on raw Git blob reconstruction.
 */
export async function findGitFilteredPaths(
  cwd: string,
  cleanPaths: readonly string[],
): Promise<Set<string>> {
  const filtered = new Set<string>();
  // Git also sees ignored .gitattributes files, configured attributes and index fallbacks.
  // A clean filter can change bytes without changing their length.

  for (let start = 0; start < cleanPaths.length; start += CHECK_ATTR_BATCH) {
    const batch = cleanPaths.slice(start, start + CHECK_ATTR_BATCH);
    const result = await hostGitExec.exec(
      "git",
      ["check-attr", "--stdin", "-z", "filter", "ident", "working-tree-encoding"],
      {
        cwd,
        env: GIT_READ_ENV,
        input: `${batch.join("\0")}\0`,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: CHECK_ATTR_MAX_BUFFER,
        timeout: GIT_TIMEOUT_MS,
      },
    );
    const tokens = String(result.stdout).split("\0");
    if (tokens.length !== batch.length * 9 + 1 || tokens.at(-1) !== "")
      throw new Error("Incomplete Git attribute response");
    for (let i = 0; i + 2 < tokens.length; i += 3) {
      const path = tokens[i];
      if (path !== batch[Math.floor(i / 9)]) throw new Error("Unexpected Git attribute path");
      const info = tokens[i + 2];
      if (path && info !== "unspecified" && info !== "unset") filtered.add(path);
    }
  }
  return filtered;
}

/**
 * Reads raw Git blobs for the requested OIDs using chunked `git cat-file --batch` calls.
 * Missing or non-blob objects are omitted so callers fail closed.
 */
export async function readGitBlobs(
  cwd: string,
  requests: readonly { oid: string; expectedDiskSize: number }[],
): Promise<Map<string, Buffer>> {
  const blobs = new Map<string, Buffer>();
  const uniqueSizes = new Map<string, number>();
  for (const request of requests) {
    if (!/^[a-f0-9]{40,64}$/.test(request.oid)) continue;
    const prev = uniqueSizes.get(request.oid) ?? 0;
    if (request.expectedDiskSize > prev) uniqueSizes.set(request.oid, request.expectedDiskSize);
    else if (!uniqueSizes.has(request.oid)) uniqueSizes.set(request.oid, request.expectedDiskSize);
  }
  const entries = [...uniqueSizes.entries()];
  for (let index = 0; index < entries.length;) {
    const batchOids: string[] = [];
    let batchBytes = 0;
    while (index < entries.length && batchOids.length < CAT_FILE_MAX_OIDS) {
      const [oid, size] = entries[index];
      if (batchOids.length > 0 && batchBytes + size > CAT_FILE_MAX_BYTES) break;
      batchOids.push(oid);
      batchBytes += size;
      index++;
    }
    const result = await hostGitExec.exec("git", ["cat-file", "--batch"], {
      cwd,
      env: GIT_READ_ENV,
      input: `${batchOids.join("\n")}\n`,
      windowsHide: true,
      encoding: "buffer",
      maxBuffer: CAT_FILE_MAX_BUFFER,
      timeout: GIT_TIMEOUT_MS,
    });
    const buf = Buffer.isBuffer(result.stdout)
      ? result.stdout
      : Buffer.from(result.stdout as ArrayBufferLike);
    let offset = 0;
    for (const oid of batchOids) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl < 0) throw new Error("Truncated git cat-file --batch header");
      const header = buf.subarray(offset, nl).toString("utf8");
      offset = nl + 1;
      if (header === `${oid} missing` || header.endsWith(" missing")) continue;
      const parts = header.split(" ");
      if (parts.length !== 3) throw new Error("Malformed git cat-file --batch header");
      const size = Number(parts[2]);
      if (!Number.isSafeInteger(size) || size < 0 || offset + size >= buf.length)
        throw new Error("Invalid git cat-file --batch payload");
      if (buf[offset + size] !== 0x0a) throw new Error("Malformed git cat-file --batch terminator");
      if (parts[0] === oid && parts[1] === "blob")
        blobs.set(oid, Buffer.from(buf.subarray(offset, offset + size)));
      offset += size + 1;
    }
  }
  return blobs;
}

/**
 * Reconstructs exact pre-turn working-tree bytes from a clean Git index blob and the
 * `lstat` byte length captured at turn start.
 *
 * When no `filter`/`ident`/`working-tree-encoding` attribute applies, the only byte transform
 * Git can perform between working tree and blob is LF <-> CRLF normalization:
 * - Equal byte lengths prove bit-for-bit identity.
 * - Pure LF->CRLF expansion or CRLF->LF reduction is mathematically unique when every line
 *   ending participates.
 * - Any ambiguous mixed-EOL delta returns `undefined` so the caller fails closed.
 */
export function reconstructExactWorkingTreeBytes(
  blob: Buffer,
  expectedDiskSize: number,
): Buffer | undefined {
  if (blob.length === expectedDiskSize) return blob;
  if (blob.length < expectedDiskSize) {
    let lfCount = 0;
    for (let i = 0; i < blob.length; i++) {
      if (blob[i] === 0x0a) {
        if (i > 0 && blob[i - 1] === 0x0d) return undefined;
        lfCount++;
      }
    }
    if (blob.length + lfCount !== expectedDiskSize) return undefined;
    const out = Buffer.allocUnsafe(expectedDiskSize);
    let write = 0;
    for (let i = 0; i < blob.length; i++) {
      if (blob[i] === 0x0a) out[write++] = 0x0d;
      out[write++] = blob[i];
    }
    return out;
  }
  let crlfCount = 0;
  for (let i = 0; i + 1 < blob.length; i++) {
    if (blob[i] === 0x0d && blob[i + 1] === 0x0a) crlfCount++;
  }
  if (blob.length - crlfCount !== expectedDiskSize) return undefined;
  const out = Buffer.allocUnsafe(expectedDiskSize);
  let write = 0;
  for (let i = 0; i < blob.length; i++) {
    if (blob[i] === 0x0d && i + 1 < blob.length && blob[i + 1] === 0x0a) continue;
    out[write++] = blob[i];
  }
  return out;
}
