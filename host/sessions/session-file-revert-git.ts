import { createHash } from "node:crypto";
import { lstat, open, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { hostGitExec } from "../git/git-exec-pool";
import { contentAttributesMayApply } from "../checkpoints/checkpoint-git-attributes";

/** Read-only Git probes must never take or contend on `.git/index.lock`. */
export const GIT_READ_ENV: Readonly<Record<string, string>> = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
};

const GIT_TIMEOUT_MS = 15_000;
const LIST_MAX_BUFFER = 16 * 1024 * 1024;
const CHECK_ATTR_MAX_BATCH = 24_000;
const CHECK_ATTR_TARGET_OUT_BYTES = 12 * 1024 * 1024;
const CHECK_ATTR_MAX_BUFFER = 32 * 1024 * 1024;
const CAT_FILE_MAX_OIDS = 512;
const CAT_FILE_MAX_BYTES = 16 * 1024 * 1024;
const CAT_FILE_MAX_BUFFER = 32 * 1024 * 1024;

export type GitStageEntry = {
  mode: string;
  oid: string;
  /** Last indexed working-tree size, only for estimating attribute prefetch. */
  sizeHint?: number;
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
  /** Unique cwd-relative dirty/staged/unmerged/untracked paths in Git's sorted order. */
  statusPaths: string[];
  /** True when any status entry indicates a staged difference between HEAD and index. */
  hasStagedChanges: boolean;
  /** True when any status entry ends with `/` (e.g. an untracked nested repository). */
  hasTrailingSlashEntry: boolean;
  /** Stat signature of the repo's real `.git/index` captured before `git status` ran. */
  indexSigBefore?: string;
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

/**
 * Resolves a direct repository/worktree root (prefix `""`) and its `.git/index` path when `cwd`
 * uses a standard `.git` directory or single-line gitfile without worktree/include overrides.
 */
async function probeDirectGitRoot(
  cwd: string,
): Promise<{ isDirectRoot: boolean; indexPath?: string; standardSha1Index: boolean }> {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) {
    return { isDirectRoot: false, standardSha1Index: false };
  }
  const hasIndexOverride = Boolean(process.env.GIT_INDEX_FILE);
  const dotGit = join(cwd, ".git");
  const meta = await lstat(dotGit).catch(() => undefined);
  if (!meta) return { isDirectRoot: false, standardSha1Index: false };
  if (meta.isFile() && !meta.isSymbolicLink()) {
    const text = await readFile(dotGit, "utf8").catch(() => undefined);
    if (text && !text.includes("\0")) {
      const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
      if (lines.length === 1 && lines[0].startsWith("gitdir:")) {
        const target = lines[0].slice("gitdir:".length).trim();
        if (target) {
          const gitdir = resolve(cwd, target);
          // Worktree gitfiles may use extensions in commondir config; only verify standard SHA-1
          // when commondir config has no `[extensions]` section.
          const commonText = await readFile(join(gitdir, "commondir"), "utf8").catch(
            () => undefined,
          );
          const commonDir = commonText ? resolve(gitdir, commonText.trim()) : gitdir;
          const config = await readFile(join(commonDir, "config"), "utf8").catch(() => undefined);
          const standardSha1Index =
            !hasIndexOverride &&
            config !== undefined &&
            !/^\s*\[extensions\]/im.test(config) &&
            !/^\s*(?:worktree\s*=|\[include)/im.test(config);
          return { isDirectRoot: true, indexPath: join(gitdir, "index"), standardSha1Index };
        }
      }
    }
    return { isDirectRoot: true, standardSha1Index: false };
  }
  if (meta.isDirectory() && !meta.isSymbolicLink()) {
    const config = await readFile(join(dotGit, "config"), "utf8").catch(() => undefined);
    if (config === undefined) return { isDirectRoot: false, standardSha1Index: false };
    if (/^\s*(?:worktree\s*=|\[include)/im.test(config)) {
      return { isDirectRoot: false, standardSha1Index: false };
    }
    const standardSha1Index = !hasIndexOverride && !/^\s*\[extensions\]/im.test(config);
    return { isDirectRoot: true, indexPath: join(dotGit, "index"), standardSha1Index };
  }
  return { isDirectRoot: false, standardSha1Index: false };
}

const DIRC_SIGNATURE = 0x44495243;
const ENTRY_FLAG_ASSUME_VALID = 0x8000;
const ENTRY_FLAG_EXTENDED = 0x4000;
const ENTRY_FLAG_STAGE_MASK = 0x3000;
const ENTRY_EXT_SKIP_WORKTREE = 0x4000;
const ENTRY_EXT_INTENT_TO_ADD = 0x2000;
const ENTRY_EXT_KNOWN_MASK = ENTRY_EXT_SKIP_WORKTREE | ENTRY_EXT_INTENT_TO_ADD;
const MODE_TYPE_MASK = 0o170000;
const MODE_DIR = 0o040000;
const MAX_V4_VARINT_BYTES = 10;

/**
 * Parses a standard SHA-1 Git v2/v3/v4 binary index into the same `paths` + `tracked` map that
 * `git ls-files -v --stage -z -- .` produces. Returns `undefined` for split/sparse/unsupported
 * or checksum-mismatched indexes so callers fall back to `git ls-files`.
 */
export function parseGitIndexStageEntries(
  buf: Buffer,
): { paths: string[]; tracked: Map<string, GitStageEntry> } | undefined {
  const hashLen = 20;
  const end = buf.length - hashLen;
  if (end < 12 || buf.readUInt32BE(0) !== DIRC_SIGNATURE) return undefined;
  const version = buf.readUInt32BE(4);
  if (version !== 2 && version !== 3 && version !== 4) return undefined;
  const entryCount = buf.readUInt32BE(8);

  const trailing = buf.subarray(end);
  let allZeroHash = true;
  for (let i = 0; i < hashLen; i++) {
    if (trailing[i] !== 0) {
      allZeroHash = false;
      break;
    }
  }
  if (!allZeroHash) {
    const digest = createHash("sha1").update(buf.subarray(0, end)).digest();
    if (Buffer.compare(digest, trailing) !== 0) return undefined;
  }

  const paths: string[] = [];
  const tracked = new Map<string, GitStageEntry>();
  let offset = 12;
  let prevPathBuf: Buffer = Buffer.alloc(0);

  for (let i = 0; i < entryCount; i++) {
    const entryStart = offset;
    const flagsOffset = entryStart + 40 + hashLen;
    if (flagsOffset + 2 > end) return undefined;

    const mode = buf.readUInt32BE(entryStart + 24);
    if ((mode & MODE_TYPE_MASK) === MODE_DIR) return undefined;

    const oid = buf.subarray(entryStart + 40, entryStart + 40 + hashLen).toString("hex");
    const flags = buf.readUInt16BE(flagsOffset);
    const assumeValid = (flags & ENTRY_FLAG_ASSUME_VALID) !== 0;
    const extended = (flags & ENTRY_FLAG_EXTENDED) !== 0;
    const stage = (flags & ENTRY_FLAG_STAGE_MASK) >> 12;

    offset = flagsOffset + 2;
    let skipWorktree = false;
    let intentToAdd = false;
    if (extended) {
      if (version < 3 || offset + 2 > end) return undefined;
      const extFlags = buf.readUInt16BE(offset);
      if (extFlags & ~ENTRY_EXT_KNOWN_MASK) return undefined;
      skipWorktree = (extFlags & ENTRY_EXT_SKIP_WORKTREE) !== 0;
      intentToAdd = (extFlags & ENTRY_EXT_INTENT_TO_ADD) !== 0;
      offset += 2;
    }

    let rawPath: string;
    if (version === 4) {
      if (offset >= end) return undefined;
      let byte = buf[offset++];
      let strip = byte & 0x7f;
      let varintBytes = 1;
      while (byte & 0x80) {
        if (offset >= end || varintBytes >= MAX_V4_VARINT_BYTES) return undefined;
        byte = buf[offset++];
        varintBytes++;
        strip = (strip + 1) * 128 + (byte & 0x7f);
      }
      if (strip > prevPathBuf.length) return undefined;
      const nul = buf.indexOf(0, offset);
      if (nul < 0 || nul >= end) return undefined;
      const suffix = buf.subarray(offset, nul);
      offset = nul + 1;
      const keepLen = prevPathBuf.length - strip;
      const pathBuf =
        keepLen === 0
          ? Buffer.from(suffix)
          : Buffer.concat([prevPathBuf.subarray(0, keepLen), suffix]);
      prevPathBuf = pathBuf;
      rawPath = pathBuf.toString("utf8");
    } else {
      const nul = buf.indexOf(0, offset);
      if (nul < 0 || nul >= end) return undefined;
      rawPath = buf.toString("utf8", offset, nul);
      offset = nul + 1;
      const rem = (offset - entryStart) & 7;
      if (rem !== 0) offset += 8 - rem;
      if (offset > end) return undefined;
    }

    if (!rawPath) continue;
    const modeStr = mode.toString(8);
    const cleanCandidate =
      !assumeValid &&
      !skipWorktree &&
      !intentToAdd &&
      stage === 0 &&
      (mode === 0o100644 || mode === 0o100755);
    const existing = tracked.get(rawPath);
    if (!existing) {
      tracked.set(rawPath, {
        mode: modeStr,
        oid,
        cleanCandidate,
        sizeHint: buf.readUInt32BE(entryStart + 36),
      });
      paths.push(rawPath);
    } else {
      existing.cleanCandidate = false;
    }
  }

  while (offset < end) {
    if (offset + 8 > end) return undefined;
    const extSig = buf.toString("ascii", offset, offset + 4);
    const extLen = buf.readUInt32BE(offset + 4);
    const extEnd = offset + 8 + extLen;
    if (extEnd > end) return undefined;
    if (extSig === "link" || extSig === "sdir") return undefined;
    offset = extEnd;
  }
  if (offset !== end) return undefined;

  return { paths, tracked };
}

async function readIndexFileRaw(
  indexPath: string,
  readBytes: boolean,
): Promise<{ indexSig?: string; buf?: Buffer }> {
  let handle;
  try {
    handle = await open(indexPath, "r");
  } catch {
    return {};
  }
  try {
    const meta = await handle.stat({ bigint: true });
    if (!meta.isFile()) return {};
    const indexSig = `${meta.dev}:${meta.ino}:${meta.size}:${meta.mtimeNs}:${meta.ctimeNs}`;
    if (!readBytes) return { indexSig };
    return { indexSig, buf: await handle.readFile() };
  } catch {
    return {};
  } finally {
    await handle.close();
  }
}

/**
 * Captures the Git index stage metadata and working-tree/untracked status in parallel.
 * Returns `undefined` when `cwd` is not a Git repository; rethrows all other Git errors
 * (such as dubious ownership refusals) so callers keep fail-closed semantics.
 */
export async function readGitWorkspaceSnapshot(
  cwd: string,
  knownPrefix?: string,
  excludes: readonly string[] = [],
): Promise<GitWorkspaceSnapshot | undefined> {
  if (!(await mightBeGitRepo(cwd))) return undefined;

  let resolvedPrefix = knownPrefix;
  let directIndexPath: string | undefined;
  let canParseIndexDirectly = false;
  if (resolvedPrefix === undefined || resolvedPrefix === "") {
    const direct = await probeDirectGitRoot(cwd);
    if (resolvedPrefix === undefined && direct.isDirectRoot) resolvedPrefix = "";
    if (resolvedPrefix === "" && direct.indexPath) {
      directIndexPath = direct.indexPath;
      canParseIndexDirectly = direct.standardSha1Index;
    }
  }

  const magic = excludes.length > 0;
  const statusBaseArgs = [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--no-renames",
    "--ignored=no",
    "--ignore-submodules=none",
    "--",
  ];
  const statusArgs = magic
    ? [...statusBaseArgs, ":(literal).", ...excludes.map((path) => `:(exclude,literal)${path}`)]
    : [...statusBaseArgs, "."];

  // Capture `.git/index` stat+bytes before launching `git status` (~1ms), then parse the binary
  // entries while `git status` runs in the worker pool so parsing overlaps with process startup.
  const rawIndex = directIndexPath
    ? await readIndexFileRaw(directIndexPath, canParseIndexDirectly)
    : {};
  const indexSigBefore = rawIndex.indexSig;

  const statusPromise = hostGitExec.exec("git", statusArgs, {
    cwd,
    lane: "turn",
    env: { ...GIT_READ_ENV, GIT_LITERAL_PATHSPECS: magic ? "0" : "1" },
    windowsHide: true,
    encoding: "utf8",
    maxBuffer: LIST_MAX_BUFFER,
    timeout: GIT_TIMEOUT_MS,
  });
  const prefixPromise =
    resolvedPrefix === undefined
      ? hostGitExec.exec("git", ["rev-parse", "--show-prefix"], {
          cwd,
          lane: "turn",
          env: GIT_READ_ENV,
          windowsHide: true,
          encoding: "utf8",
          maxBuffer: 64 * 1024,
          timeout: GIT_TIMEOUT_MS,
        })
      : undefined;

  const parsedDirect = rawIndex.buf ? parseGitIndexStageEntries(rawIndex.buf) : undefined;
  const stagePromise = parsedDirect
    ? undefined
    : hostGitExec.exec("git", ["ls-files", "-v", "--stage", "-z", "--", "."], {
        cwd,
        lane: "turn",
        env: { ...GIT_READ_ENV, GIT_LITERAL_PATHSPECS: "1" },
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: LIST_MAX_BUFFER,
        timeout: GIT_TIMEOUT_MS,
      });

  const [stageSettled, statusSettled, prefixSettled] = await Promise.allSettled([
    stagePromise ?? Promise.resolve(undefined),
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

  let paths: string[];
  let tracked: Map<string, GitStageEntry>;
  if (parsedDirect) {
    paths = parsedDirect.paths;
    tracked = parsedDirect.tracked;
  } else {
    paths = [];
    tracked = new Map<string, GitStageEntry>();
    const stageStdout = String(stageSettled.value?.stdout ?? "");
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
  }

  const statusDirty = new Set<string>();
  const statusPaths: string[] = [];
  const untrackedSeen = new Set<string>();
  let hasStagedChanges = false;
  let hasTrailingSlashEntry = false;
  const caseInsensitive = process.platform === "win32";
  const normalizedPrefix = caseInsensitive ? prefix.toLowerCase() : prefix;
  const statusParts = String(statusSettled.value.stdout).split("\0");
  for (let i = 0; i < statusParts.length; i++) {
    const record = statusParts[i];
    if (!record || record.length < 4 || record[2] !== " ") continue;
    const x = record[0];
    const y = record[1];
    const statusPath = record.slice(3);
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      // Porcelain v1 `-z` emits `XY TO\0FROM\0` for renames/copies.
      i++;
    }
    if (x === "!" && y === "!") continue;
    if (x !== " " && x !== "?") hasStagedChanges = true;
    let relPath: string;
    if (prefix) {
      if (statusPath.length <= prefix.length) continue;
      const head = statusPath.slice(0, prefix.length);
      if ((caseInsensitive ? head.toLowerCase() : head) !== normalizedPrefix) continue;
      relPath = statusPath.slice(prefix.length);
      if (!relPath) continue;
    } else {
      relPath = statusPath;
    }
    if (relPath.endsWith("/")) hasTrailingSlashEntry = true;
    if (!statusDirty.has(relPath)) {
      statusDirty.add(relPath);
      statusPaths.push(relPath);
    }
    if (x === "?" && y === "?" && !tracked.has(relPath) && !untrackedSeen.has(relPath)) {
      untrackedSeen.add(relPath);
      paths.push(relPath);
    }
  }

  return {
    prefix,
    paths,
    tracked,
    statusDirty,
    statusPaths,
    hasStagedChanges,
    hasTrailingSlashEntry,
    indexSigBefore,
  };
}

/**
 * Returns the subset of `cleanPaths` that have a non-unspecified/non-unset `filter`, `ident`,
 * or `working-tree-encoding` Git attribute. Such files are read eagerly from disk rather than
 * relying on raw Git blob reconstruction.
 */
/**
 * The paths whose stored bytes can differ from the file's. With `tracked`, the paths of the index,
 * no process runs when no attributes file asks for that.
 */
export async function findGitFilteredPaths(
  cwd: string,
  cleanPaths: readonly string[],
  signal?: AbortSignal,
  tracked?: { has(path: string): boolean },
): Promise<Set<string>> {
  const filtered = new Set<string>();
  // Git also sees ignored .gitattributes files, configured attributes and index fallbacks.
  // A clean filter can change bytes without changing their length.
  if (!cleanPaths.length) return filtered;
  if (tracked && !(await contentAttributesMayApply(cwd, cleanPaths, tracked))) return filtered;

  for (let start = 0; start < cleanPaths.length;) {
    signal?.throwIfAborted();
    let end = start;
    let estOutputBytes = 0;
    while (end < cleanPaths.length && end - start < CHECK_ATTR_MAX_BATCH) {
      // Each path emits 3 `path\0attr\0value\0` records; bound conservatively below 32 MiB maxBuffer.
      const pathEst = 3 * (Buffer.byteLength(cleanPaths[end], "utf8") + 64);
      if (end > start && estOutputBytes + pathEst > CHECK_ATTR_TARGET_OUT_BYTES) break;
      estOutputBytes += pathEst;
      end++;
    }
    const batch = cleanPaths.slice(start, end);
    start = end;
    const result = await hostGitExec.exec(
      "git",
      ["check-attr", "--stdin", "-z", "filter", "ident", "working-tree-encoding"],
      {
        cwd,
        lane: "turn",
        env: GIT_READ_ENV,
        input: `${batch.join("\0")}\0`,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: CHECK_ATTR_MAX_BUFFER,
        timeout: GIT_TIMEOUT_MS,
        signal,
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
      lane: "turn",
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
