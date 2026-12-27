import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { resolve } from "node:path";

export type SnapshotGit = (
  cwd: string,
  args: string[],
  index?: string,
  input?: string,
  magic?: boolean,
) => Promise<Buffer>;

export type SnapshotConfig = {
  sparseCheckout: boolean;
  splitIndex: boolean;
  /** Whether Git takes the executable bit from the file; undefined when Git could not say. */
  fileMode?: boolean;
  /** The configuration moves the attributes to another file or tree, or this is not known. */
  customAttributes: boolean;
  /** Other files take part, some only on a certain branch: the settings hold for this moment. */
  includes?: true;
};

export type SnapshotRepoProbe =
  | { hasHead: true; headOid: string; headTreeOid: string; realIndexPath: string }
  | { hasHead: false; headOid: null; headTreeOid: null; realIndexPath: null };

export type GitIndexInspection =
  | { seedable: true; matchesHeadTree: boolean }
  | { seedable: false; reason: string };

export type DetailedGitIndexInspection =
  | { seedable: true; matchesHeadTree: boolean; hasIntentToAdd: boolean }
  | { seedable: false; reason: string };

export type CopySeededIndexDetailedResult = {
  seeded: boolean;
  matchesHeadTree: boolean;
  hasIntentToAdd: boolean;
  indexSig?: string;
};

const EMPTY_TREE_SHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const EMPTY_TREE_SHA256 = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";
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
const OID_HEX_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

function isGitExitNo(error: unknown): boolean {
  const candidate = error as { code?: unknown; killed?: boolean; signal?: unknown };
  return candidate?.code === 1 && !candidate.killed && !candidate.signal;
}

function isPoolCancellation(error: unknown): boolean {
  const candidate = error as { code?: unknown; killed?: boolean; signal?: unknown };
  return Boolean(
    candidate?.killed ||
    candidate?.signal ||
    candidate?.code === "ETIMEDOUT" ||
    candidate?.code === "ABORT_ERR" ||
    candidate?.code === "ECANCELED",
  );
}

/** Git's boolean words; undefined for anything else. A key without a value is true. */
function configBoolean(value: string | undefined): boolean | undefined {
  const word = value?.trim().toLowerCase();
  if (word === undefined || /^(?:true|yes|on)$/.test(word)) return true;
  if (/^(?:false|no|off|)$/.test(word)) return false;
  return /^[+-]?\d+$/.test(word) ? Number(word) !== 0 : undefined;
}

/** Parses `git config -z --get-regexp` output; later entries override earlier ones. */
export function parseSnapshotConfig(stdout: Buffer): SnapshotConfig {
  const config: SnapshotConfig = {
    sparseCheckout: false,
    splitIndex: false,
    fileMode: true,
    customAttributes: false,
  };
  for (const record of stdout.toString("utf8").split("\0")) {
    if (!record) continue;
    const sep = record.indexOf("\n");
    const key = (sep < 0 ? record : record.slice(0, sep)).toLowerCase();
    const value = configBoolean(sep < 0 ? undefined : record.slice(sep + 1));
    if (key === "core.sparsecheckout") config.sparseCheckout = value ?? false;
    else if (key === "core.splitindex") config.splitIndex = value ?? false;
    else if (key === "core.filemode") config.fileMode = value;
    else if (key === "core.attributesfile" || key === "attr.tree") config.customAttributes = true;
    else if (key.startsWith("include")) config.includes = true;
  }
  return config;
}

/** Reads the settings a checkpoint depends on in one Git call with safe fallback. */
export async function readSnapshotConfig(
  cwd: string,
  runGit: SnapshotGit,
): Promise<SnapshotConfig> {
  try {
    const out = await runGit(cwd, [
      "config",
      "-z",
      "--get-regexp",
      "^(core\\.(sparsecheckout|splitindex|filemode|attributesfile)|attr\\.tree|include(if\\..*)?\\.path)$",
    ]);
    return parseSnapshotConfig(out);
  } catch (error) {
    if (isGitExitNo(error)) return parseSnapshotConfig(Buffer.alloc(0));
    if (isPoolCancellation(error)) throw error;
    // A Git that cannot answer this gets the two questions that decide whether a checkpoint works.
    const [sparseOut, splitOut] = await Promise.all([
      runGit(cwd, ["config", "--bool", "core.sparseCheckout"]).catch(() => Buffer.alloc(0)),
      runGit(cwd, ["config", "--bool", "core.splitIndex"]).catch(() => Buffer.alloc(0)),
    ]);
    return {
      sparseCheckout: sparseOut.toString().trim() === "true",
      splitIndex: splitOut.toString().trim() === "true",
      customAttributes: true,
    };
  }
}

function isOwnershipRefusal(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const stderr = String((error as { stderr?: unknown })?.stderr ?? "");
  return message.includes("dubious ownership") || stderr.includes("dubious ownership");
}

export function indexSignature(meta: {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}): string {
  return `${meta.dev}:${meta.ino}:${meta.size}:${meta.mtimeNs}:${meta.ctimeNs}`;
}

/** Resolves the real index path, `HEAD` commit OID, and `HEAD^{tree}` in a single `git rev-parse`. */
export async function probeSnapshotRepo(
  cwd: string,
  runGit: SnapshotGit,
): Promise<SnapshotRepoProbe> {
  try {
    const out = await runGit(cwd, [
      "rev-parse",
      "--git-path",
      "index",
      "HEAD^{commit}",
      "HEAD^{tree}",
    ]);
    const lines = out
      .toString("utf8")
      .replace(/\r?\n$/, "")
      .split(/\r?\n/);
    const headTreeOid = lines.pop()?.trim() ?? "";
    const headOid = lines.pop()?.trim() ?? "";
    const indexPath = lines.join("\n").trim();
    if (!indexPath || !OID_HEX_RE.test(headOid) || !OID_HEX_RE.test(headTreeOid)) {
      return { hasHead: false, headOid: null, headTreeOid: null, realIndexPath: null };
    }
    return { hasHead: true, headOid, headTreeOid, realIndexPath: resolve(cwd, indexPath) };
  } catch (error) {
    if (isGitExitNo(error)) {
      return { hasHead: false, headOid: null, headTreeOid: null, realIndexPath: null };
    }
    if (isPoolCancellation(error) || isOwnershipRefusal(error)) throw error;
    // Unborn HEAD exits 128 on `HEAD^{commit}` (unknown revision). Confirm via `--verify --quiet`
    // which exits 1 for unborn HEAD while still throwing on corrupt repositories or non-Git folders.
    try {
      const out = await runGit(cwd, [
        "rev-parse",
        "--git-path",
        "index",
        "--verify",
        "--quiet",
        "HEAD^{tree}",
      ]);
      const lines = out
        .toString("utf8")
        .replace(/\r?\n$/, "")
        .split(/\r?\n/);
      const headTreeOid = lines.pop()?.trim() ?? "";
      const indexPath = lines.join("\n").trim();
      if (!indexPath || !OID_HEX_RE.test(headTreeOid)) {
        return { hasHead: false, headOid: null, headTreeOid: null, realIndexPath: null };
      }
      const headOut = await runGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
      const headOid = headOut.toString("utf8").trim();
      if (!OID_HEX_RE.test(headOid)) {
        return { hasHead: false, headOid: null, headTreeOid: null, realIndexPath: null };
      }
      return { hasHead: true, headOid, headTreeOid, realIndexPath: resolve(cwd, indexPath) };
    } catch (fallbackError) {
      if (isGitExitNo(fallbackError)) {
        return { hasHead: false, headOid: null, headTreeOid: null, realIndexPath: null };
      }
      throw fallbackError;
    }
  }
}

function inspectCacheTree(
  buf: Buffer,
  start: number,
  end: number,
  hashLen: number,
  expectedEntryCount: number,
  headTreeOid: string,
): boolean {
  let offset = start;
  const pending: number[] = [1];
  let isRoot = true;

  while (pending.length > 0) {
    const remaining = pending[pending.length - 1];
    if (remaining === 0) {
      pending.pop();
      continue;
    }
    pending[pending.length - 1] = remaining - 1;

    const nul = buf.indexOf(0, offset);
    if (nul < 0 || nul >= end) return false;
    if (isRoot && nul !== offset) return false;

    const lf = buf.indexOf(0x0a, nul + 1);
    if (lf < 0 || lf >= end) return false;
    const meta = buf.toString("ascii", nul + 1, lf);
    const space = meta.indexOf(" ");
    if (space <= 0 || space === meta.length - 1) return false;
    const entryCountStr = meta.slice(0, space);
    const subtreeCountStr = meta.slice(space + 1);
    if (!/^-?\d+$/.test(entryCountStr) || !/^\d+$/.test(subtreeCountStr)) return false;
    const entryCount = Number(entryCountStr);
    const subtreeCount = Number(subtreeCountStr);
    if (!Number.isSafeInteger(entryCount) || !Number.isSafeInteger(subtreeCount)) return false;
    // Any invalidated node (-1) means the index does not match a fully valid cached tree.
    if (entryCount < 0) return false;

    const oidStart = lf + 1;
    const oidEnd = oidStart + hashLen;
    if (oidEnd > end || subtreeCount > end - oidEnd) return false;
    if (isRoot) {
      if (entryCount !== expectedEntryCount) return false;
      if (buf.subarray(oidStart, oidEnd).toString("hex") !== headTreeOid) return false;
      isRoot = false;
    }
    offset = oidEnd;
    if (subtreeCount > 0) pending.push(subtreeCount);
  }

  return !isRoot && offset === end;
}

/**
 * Inspects a Git v2/v3/v4 binary index in memory, including whether any intent-to-add entry exists.
 */
export function inspectGitIndexDetailed(
  buf: Buffer,
  headTreeOid: string,
): DetailedGitIndexInspection {
  if (!OID_HEX_RE.test(headTreeOid)) return { seedable: false, reason: "invalid-oid" };
  const hashLen = headTreeOid.length / 2;
  const algorithm = hashLen === 32 ? "sha256" : "sha1";
  const end = buf.length - hashLen;
  if (end < 12) return { seedable: false, reason: "truncated-header" };
  if (buf.readUInt32BE(0) !== DIRC_SIGNATURE) return { seedable: false, reason: "bad-signature" };

  const version = buf.readUInt32BE(4);
  if (version !== 2 && version !== 3 && version !== 4) {
    return { seedable: false, reason: "unsupported-version" };
  }
  const entryCount = buf.readUInt32BE(8);

  const trailing = buf.subarray(end);
  // Git's `index.skipHash = true` (enabled by `feature.manyFiles = true`) writes an
  // all-zero trailing hash; verify the digest whenever a non-zero hash is present.
  let allZeroHash = true;
  for (let i = 0; i < hashLen; i++) {
    if (trailing[i] !== 0) {
      allZeroHash = false;
      break;
    }
  }
  if (!allZeroHash) {
    const digest = createHash(algorithm).update(buf.subarray(0, end)).digest();
    if (Buffer.compare(digest, trailing) !== 0) {
      return { seedable: false, reason: "checksum-mismatch" };
    }
  }

  let offset = 12;
  let hasIntentToAdd = false;
  const fixedBeforeFlags = 40 + hashLen;

  for (let i = 0; i < entryCount; i++) {
    const entryStart = offset;
    const flagsOffset = entryStart + fixedBeforeFlags;
    if (flagsOffset + 2 > end) return { seedable: false, reason: "truncated-entry" };

    const mode = buf.readUInt32BE(entryStart + 24);
    if ((mode & MODE_TYPE_MASK) === MODE_DIR) {
      return { seedable: false, reason: "sparse-directory-entry" };
    }

    const flags = buf.readUInt16BE(flagsOffset);
    if (flags & ENTRY_FLAG_ASSUME_VALID) return { seedable: false, reason: "assume-unchanged" };
    if (flags & ENTRY_FLAG_STAGE_MASK) return { seedable: false, reason: "unmerged-entry" };

    offset = flagsOffset + 2;
    if (flags & ENTRY_FLAG_EXTENDED) {
      if (version < 3) return { seedable: false, reason: "invalid-v2-extended" };
      if (offset + 2 > end) return { seedable: false, reason: "truncated-extended-flags" };
      const extFlags = buf.readUInt16BE(offset);
      if (extFlags & ENTRY_EXT_SKIP_WORKTREE) return { seedable: false, reason: "skip-worktree" };
      if (extFlags & ~ENTRY_EXT_KNOWN_MASK) return { seedable: false, reason: "unknown-ext-flag" };
      if (extFlags & ENTRY_EXT_INTENT_TO_ADD) hasIntentToAdd = true;
      offset += 2;
    }

    if (version === 4) {
      let varintBytes = 0;
      while (true) {
        if (offset >= end || varintBytes >= MAX_V4_VARINT_BYTES) {
          return { seedable: false, reason: "invalid-v4-varint" };
        }
        const byte = buf[offset++];
        varintBytes++;
        if ((byte & 0x80) === 0) break;
      }
      const nul = buf.indexOf(0, offset);
      if (nul < 0 || nul >= end) return { seedable: false, reason: "unterminated-path" };
      offset = nul + 1;
    } else {
      const nul = buf.indexOf(0, offset);
      if (nul < 0 || nul >= end) return { seedable: false, reason: "unterminated-path" };
      offset = nul + 1;
      const rem = (offset - entryStart) & 7;
      if (rem !== 0) offset += 8 - rem;
      if (offset > end) return { seedable: false, reason: "truncated-padding" };
    }
  }

  let matchesHeadTree = false;
  while (offset < end) {
    if (offset + 8 > end) return { seedable: false, reason: "truncated-extension-header" };
    const extSig = buf.toString("ascii", offset, offset + 4);
    const extLen = buf.readUInt32BE(offset + 4);
    const extStart = offset + 8;
    const extEnd = extStart + extLen;
    if (extEnd > end) return { seedable: false, reason: "truncated-extension-body" };

    if (extSig === "link") return { seedable: false, reason: "split-index" };
    if (extSig === "sdir") return { seedable: false, reason: "sparse-index" };
    if (extSig === "TREE" && !hasIntentToAdd) {
      matchesHeadTree = inspectCacheTree(buf, extStart, extEnd, hashLen, entryCount, headTreeOid);
    }
    offset = extEnd;
  }

  if (offset !== end) return { seedable: false, reason: "trailing-garbage" };

  if (entryCount === 0 && !hasIntentToAdd) {
    const emptyTree = hashLen === 32 ? EMPTY_TREE_SHA256 : EMPTY_TREE_SHA1;
    if (headTreeOid === emptyTree) matchesHeadTree = true;
  }

  return { seedable: true, matchesHeadTree, hasIntentToAdd };
}

/**
 * Inspects a Git v2/v3/v4 binary index in memory to decide whether it can seed a
 * private checkpoint index without running `git ls-files -v`, and whether its valid
 * cache-tree already equals `headTreeOid` (allowing `git read-tree` to be skipped).
 */
export function inspectGitIndex(buf: Buffer, headTreeOid: string): GitIndexInspection {
  const result = inspectGitIndexDetailed(buf, headTreeOid);
  return result.seedable ? { seedable: true, matchesHeadTree: result.matchesHeadTree } : result;
}

/** Floor nanosecond timestamps to milliseconds so a seeded index is never newer than the real one. */
function floorNsToSeconds(ns: bigint): number {
  return Number(ns / 1_000_000n) / 1000;
}

/**
 * Verifies from one open file descriptor that the real Git index still matches `expectedIndexSig`
 * and is clean/seedable with no intent-to-add entries, allowing a clean root checkout to reuse
 * `HEAD^{tree}` directly without copying the index or running `add -A` / `write-tree`.
 */
export async function verifyCleanIndexUnchanged(
  realIndexPath: string,
  headTreeOid: string,
  expectedIndexSig: string,
): Promise<boolean> {
  const handle = await open(realIndexPath, "r");
  let buf: Buffer;
  try {
    const meta = await handle.stat({ bigint: true });
    if (!meta.isFile() || indexSignature(meta) !== expectedIndexSig) return false;
    buf = await handle.readFile();
  } finally {
    await handle.close();
  }
  const inspection = inspectGitIndexDetailed(buf, headTreeOid);
  return inspection.seedable && !inspection.hasIntentToAdd;
}

/**
 * Reads, validates and copies the real Git index from one open file descriptor so stat
 * timestamps and bytes come from the same file version without a copy/stat TOCTOU race.
 */
export async function copySeededIndexDetailed(
  realIndexPath: string,
  targetIndexPath: string,
  headTreeOid: string,
): Promise<CopySeededIndexDetailedResult> {
  const handle = await open(realIndexPath, "r");
  let buf: Buffer;
  let atimeSec: number;
  let mtimeSec: number;
  let indexSig: string;
  try {
    const meta = await handle.stat({ bigint: true });
    if (!meta.isFile()) {
      return { seeded: false, matchesHeadTree: false, hasIntentToAdd: false };
    }
    atimeSec = floorNsToSeconds(meta.atimeNs);
    mtimeSec = floorNsToSeconds(meta.mtimeNs);
    indexSig = indexSignature(meta);
    buf = await handle.readFile();
  } finally {
    await handle.close();
  }

  const inspection = inspectGitIndexDetailed(buf, headTreeOid);
  if (!inspection.seedable) {
    return { seeded: false, matchesHeadTree: false, hasIntentToAdd: false };
  }

  const out = await open(targetIndexPath, "wx");
  try {
    await out.writeFile(buf);
    // Keep the real index's timestamp (never rounded forward): git treats entries modified
    // at or after it as racily clean and re-hashes them instead of trusting the stat cache.
    await out.utimes(atimeSec, mtimeSec);
  } finally {
    await out.close();
  }
  return {
    seeded: true,
    matchesHeadTree: inspection.matchesHeadTree,
    hasIntentToAdd: inspection.hasIntentToAdd,
    indexSig,
  };
}

export async function copySeededIndex(
  realIndexPath: string,
  targetIndexPath: string,
  headTreeOid: string,
): Promise<{ seeded: boolean; matchesHeadTree: boolean }> {
  const result = await copySeededIndexDetailed(realIndexPath, targetIndexPath, headTreeOid);
  return { seeded: result.seeded, matchesHeadTree: result.matchesHeadTree };
}
