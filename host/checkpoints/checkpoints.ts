import { createHash, randomUUID } from "node:crypto";
import { watch as fsWatch, type BigIntStats, type FSWatcher } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { forEachConcurrent } from "../../src/shared/lib/concurrent";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { createLogger } from "../diagnostics/logger";
import {
  collectGitTimings,
  emptyGitTimings,
  gitTimingFields,
  hostGitExec,
  type GitTimings,
  withGitDeadline,
} from "../git/git-exec-pool";
import { readGit } from "../git/git-read-retry";
import type {
  CheckpointFileDiff,
  CheckpointStatus,
} from "../../src/features/sessions/model/checkpoint-types";
import { isMissing, safeGitPath, workspacePath } from "../workspaces/workspace";
import { hashManifest, manifestChunks } from "./checkpoint-manifest-io";
import { CheckpointLeases } from "./checkpoint-leases";
import {
  captureBeginDirtyBaseline,
  discoverBeginGitPaths,
  verifyDirectory,
  verifyExistingAncestor,
  verifyGitPath,
} from "./checkpoint-begin-git";
import { readCheckpointBeforeBlobs, type CheckpointBlobTarget } from "./checkpoint-blobs";
import { diffLineStats } from "./checkpoint-diff-stats";
import { resolveGitHeadFast, resolveGitToplevelFast } from "./checkpoint-git-root";
import { snapshotConfig, snapshotRepo, writeCheckpointRef } from "./checkpoint-git-files";
import { writeCheckoutTree } from "./checkpoint-tree";
import {
  copySeededIndexDetailed,
  verifyCleanIndexUnchanged,
  type CopySeededIndexDetailedResult,
  type SnapshotConfig,
  type SnapshotRepoProbe,
} from "./checkpoint-snapshot-git";
import {
  activeManifestDirectories,
  readPersistedActiveIndex,
  writePersistedActiveIndex,
} from "./manifest-index";
import {
  SessionFileRevert,
  assertFileRevertAuthority,
  fileRevertGeneration,
  isUnrevertablePathError,
  type FileRevertAuthority,
  type FileRevertBeginReuse,
  type FileRevertGitStatusSummary,
  type FileRevertScanPolicy,
} from "../sessions/session-file-revert";

type Blob = { oid: string; mode: string } | null;
type Pair = {
  before: Blob;
  after: Blob;
  exact: boolean;
  rawBefore?: string;
  rawAfter?: string;
  modeBefore?: number;
  /** Why exact bytes were not recorded; such a file is listed but never undoable. */
  uncaptured?: string;
};
type Record = {
  cwd: string;
  head: string | null;
  active?: {
    id: string;
    tree: string;
    dirty: { [path: string]: string };
    modes?: { [path: string]: number };
    claimed?: string[];
    /** Set when the baseline stored exact bytes for only some already-dirty files. */
    partial?: { reason: string; base: string | null };
  };
  /** Exact completed lease eligible for cleanup after a crash before release. */
  settledTurnId?: string;
  shared: boolean;
  error?: string;
  noGit?: boolean;
  files: { [path: string]: Pair };
};
const MAX_FILES = 2000;
const MAX_BYTES = 8 * 1024 * 1024;
/** Total exact bytes the baseline keeps for files that were already dirty. */
const MAX_BASELINE_BYTES = 64 * 1024 * 1024;
/** Avoid large synchronous JSON parses in the Host event loop during discovery. */
const WORKER_MANIFEST_MIN_BYTES = 256 * 1024;
const KNOWN_SESSIONS_LIMIT = 32_768;
// Keep libuv thread-pool queuing bounded (2x default 4-thread pool) so startup scans
// do not stall unrelated filesystem calls behind dozens of queued stats.
const INDEX_STAT_CONCURRENCY = 8;
const SMALL_MANIFEST_LOAD_CONCURRENCY = 8;
const VERIFY_WAIT_MS = 5_000;
const MAX_DIRTY_WATCH_SESSIONS = 256;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const RECORD_CACHE_LIMIT = 4;
const RECORD_CACHE_BYTES = 96 * 1024 * 1024;
const RECORD_CACHE_TTL_MS = 30_000;
const SUMMARY_CACHE_LIMIT = 64;
const SUMMARY_CLAIM_LIMIT = 128;
const TOKEN_GENERATION_CACHE_LIMIT = 16;
const SIGNATURE_DIFF_STATS_CACHE_LIMIT = 1_024;
const SIGNATURE_TOKEN_CACHE_LIMIT = 128;
const SLOW_CHECKPOINT_READ_MS = 500;
const SLOW_CHECKPOINT_WRITE_MS = 2_000;
const SLOW_CHECKPOINT_QUEUE_MS = 200;
const ADD_ARGV_MAX_PATHS = 200;
const ADD_ARGV_MAX_CHARS = 6_000;
const RETIRE_PATHSPEC_MAX_PATHS = 100;
const RETIRE_PATHSPEC_MAX_CHARS = 6_000;
const RETIRE_SCOPED_MAX_BATCHES = 2;
const GIT_ADD_ROOT_LIMIT = 64;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const TOO_LARGE = "Checkpoint file is too large";
const checkpointLog = createLogger("host.checkpoints");
/** A file over the per-file bound; callers turn it into an uncaptured entry, not a failed checkpoint. */
class CheckpointTooLarge extends Error {
  constructor() {
    super(TOO_LARGE);
  }
}
/** Git refuses the checkout because another user owns it; the owner can trust it. */
export class CheckpointUntrusted extends Error {
  constructor() {
    super("Git does not trust this folder because another user owns it");
  }
}
const refusedByOwnership = (error: unknown) => errorText(error).includes("dubious ownership");
const mib = (bytes: number) => `${bytes / (1024 * 1024)} MB`;
const UNCAPTURED_LARGE = `its contents exceed the ${mib(MAX_BYTES)} checkpoint limit`;
type FileImage = { raw: string; mode: number } | null;
const imageBlob = (value: FileImage): Blob => {
  if (!value) return null;
  const bytes = Buffer.from(value.raw, "base64");
  return {
    oid: createHash("sha1")
      .update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]))
      .digest("hex"),
    mode: value.mode & 0o111 ? "100755" : "100644",
  };
};
/** Opaque identity of the authoritative captured delta, including its completed turn. */
const checkpointToken = (record: Record, generation?: number) =>
  hashManifest([
    record.cwd,
    record.head,
    record.settledTurnId ?? null,
    record.files,
    ...(generation === undefined ? [] : [["authorityGeneration", generation]]),
  ]);
const id = (v: unknown) => {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(v))
    throw new Error("Invalid checkpoint ID");
  return v;
};
const same = (a: Blob, b: Blob) => a?.oid === b?.oid && a?.mode === b?.mode;
const isLocalWindowsPath = (p: string) =>
  process.platform === "win32" && (/^[A-Za-z]:[\\/]/.test(p) || /^\\\\\?\\[A-Za-z]:[\\/]/.test(p));
const rootIdentityKey = (meta: BigIntStats) => `${meta.dev}:${meta.ino}`;
const rootMtimeKey = (meta: BigIntStats) => `${meta.mtimeNs}:${meta.ctimeNs}`;
const manifestSignature = (meta: {
  dev: bigint | number;
  ino: bigint | number;
  mtimeNs?: bigint;
  ctimeNs?: bigint;
  mtimeMs: bigint | number;
  ctimeMs: bigint | number;
  size: bigint | number;
}) =>
  `${meta.dev}:${meta.ino}:${meta.mtimeNs ?? meta.mtimeMs}:${meta.ctimeNs ?? meta.ctimeMs}:${meta.size}`;
type OperationMode = "shared" | "exclusive";
type OperationEntry = { roots: string[]; mode: OperationMode; settled: Promise<void> };
type RecordCacheEntry = {
  signature: string;
  record: Record;
  size: number;
  timer: ReturnType<typeof setTimeout>;
};
type ManifestSummary = {
  signature: string;
  cwd: string;
  head: string | null;
  shared: boolean;
  activeId?: string;
  recentClaims?: ReadonlySet<string>;
  error?: string;
  timer: ReturnType<typeof setTimeout>;
};
type StageTimings = {
  op: string;
  startedAt: number;
  fastPath: boolean;
  sessionQueueMs: number;
  rootResolveMs: number;
  overlapQueueMs: number;
  readMs: number;
  computeMs: number;
  fileHistoryMs?: number;
  /** Waiting for the first git commands; high when the computer is slow to start processes. */
  probeMs?: number;
  retireMs?: number;
  overlapMs?: number;
  statsMs?: number;
  baselineMs?: number;
  snapshotMs?: number;
  saveMs?: number;
  git: GitTimings;
};
type QueueContext = {
  previous?: Record;
  waited: boolean;
  timings?: StageTimings;
};
type SnapshotPrecomputed = {
  config: SnapshotConfig;
  probe: SnapshotRepoProbe;
  hostOwnedRoot: boolean;
  hostOwnedExcludes: string[];
  status?: FileRevertGitStatusSummary;
  /** A private index that already holds the checkout, see `addBesideStatus`. */
  addedIndex?: Promise<string | undefined>;
};
const summaryToRecord = (summary: ManifestSummary): Record => ({
  cwd: summary.cwd,
  head: summary.head,
  shared: summary.shared,
  ...(summary.error !== undefined ? { error: summary.error } : {}),
  ...(summary.activeId !== undefined
    ? { active: { id: summary.activeId, tree: "", dirty: Object.create(null) } }
    : {}),
  files: Object.create(null),
});
async function waitForCheckpoint<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? new Error("Aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
function base64DecodedLength(encoded: string): number {
  const len = encoded.length;
  if (len === 0) return 0;
  let padding = 0;
  if (encoded.charCodeAt(len - 1) === 0x3d) padding++;
  if (len > 1 && encoded.charCodeAt(len - 2) === 0x3d) padding++;
  return Math.floor((len * 3) / 4) - padding;
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const overlap = (a: string, b: string) => {
  const normalize = (p: string) => {
    const s = p
      .replace(/\\/g, "/")
      .replace(/^\/\/\?\//, "")
      .replace(/\/$/, "");
    return process.platform === "win32" ? s.toLowerCase() : s;
  };
  a = normalize(a);
  b = normalize(b);
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
};
/**
 * All Git work of a turn's baseline together, as the prompt waits for it. Past this the turn runs
 * without an undo point and says so.
 */
const BEGIN_GIT_MS = 45_000;
const HEAD_GIT_MS = 10_000;
/** `magic`: pathspecs carry explicit magic (each one `literal`), so the global literal mode is off. */
async function git(
  cwd: string,
  args: string[],
  index?: string,
  input?: string,
  magic = false,
  signal?: AbortSignal,
): Promise<Buffer> {
  const options = {
    cwd,
    lane: "turn" as const,
    input,
    encoding: "buffer" as const,
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 20 * 1024 * 1024,
    signal,
    env: {
      GIT_LITERAL_PATHSPECS: magic ? "0" : "1",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      ...(index ? { GIT_INDEX_FILE: index } : {}),
    },
  };
  const command = ["--no-pager", ...args];
  const { stdout } = await (args[0] === "config" || args[0] === "rev-parse"
    ? readGit(command, options, true)
    : hostGitExec.exec("git", command, options));
  return stdout;
}
const addCheckout = (cwd: string, index: string, excludes: string[]) =>
  git(
    cwd,
    ["add", "-A", "--", ":(literal).", ...excludes.map((path) => `:(exclude,literal)${path}`)],
    index,
    undefined,
    true,
  );
const removeIndex = (index: string) =>
  Promise.all([rm(index, { force: true }), rm(index + ".lock", { force: true })]);
const repositoryPrefix = (cwd: string, signal?: AbortSignal) =>
  git(cwd, ["rev-parse", "--show-prefix"], undefined, undefined, false, signal).then((value) =>
    value.toString().trimEnd(),
  );
/** Files whose stats are computed at once; each one runs several git processes. */
const STATUS_CONCURRENCY = 4;
const head = async (cwd: string, signal?: AbortSignal) => {
  signal?.throwIfAborted();
  if (!(await hasGit(cwd))) return null;
  signal?.throwIfAborted();
  return git(cwd, ["rev-parse", "--verify", "HEAD"], undefined, undefined, false, signal).then(
    (v) => v.toString().trim(),
    (error: unknown) => {
      if (signal?.aborted) throw error;
      return null;
    },
  );
};
/**
 * Paths (of `paths`) whose entry in `tree` differs from `base`: those were
 * already modified or untracked when the turn began. Literal pathspecs come
 * from the environment; batches keep the command line short on Windows.
 */
async function dirtyAtBegin(cwd: string, base: string | null, tree: string, paths: string[]) {
  const dirty = new Set<string>();
  for (let offset = 0; offset < paths.length; offset += 100) {
    const out = await git(cwd, [
      "diff",
      "--relative",
      "--name-only",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "-z",
      base ?? EMPTY_TREE,
      tree,
      "--",
      ...paths.slice(offset, offset + 100),
    ]);
    for (const path of out.toString().split("\0")) if (path) dirty.add(path);
  }
  return dirty;
}

/**
 * Starts the private snapshot index from a validated copy of the real one, so
 * `add -A` trusts its stat cache and hashes only changed files instead of the
 * whole worktree. When the real index's valid cache-tree already equals
 * `HEAD^{tree}`, `read-tree --reset HEAD` is skipped; otherwise it resets staged
 * entries to HEAD while preserving clean entries' stat cache. Not used when an
 * entry is assume-unchanged, skip-worktree, unmerged, sparse, or with a split
 * index; the caller then starts fresh.
 */
async function seedIndex(
  cwd: string,
  index: string,
  probe: { splitIndex: boolean; realIndexPath: string; headTreeOid: string },
  skipReadTreeWhenNoStaged?: (copied: CopySeededIndexDetailedResult) => boolean,
): Promise<{ seeded: boolean; matchesHeadTree: boolean; provenNoStagedChanges: boolean }> {
  if (probe.splitIndex) {
    return { seeded: false, matchesHeadTree: false, provenNoStagedChanges: false };
  }
  try {
    const copied = await copySeededIndexDetailed(probe.realIndexPath, index, probe.headTreeOid);
    if (!copied.seeded) {
      return { seeded: false, matchesHeadTree: false, provenNoStagedChanges: false };
    }
    const provenNoStagedChanges =
      !copied.matchesHeadTree && Boolean(skipReadTreeWhenNoStaged?.(copied));
    if (!copied.matchesHeadTree && !provenNoStagedChanges) {
      // Reset only the disposable index, without -u. A merge checks working
      // files and rejects staged paths edited again, forcing a second read-tree.
      await git(cwd, ["read-tree", "--reset", "HEAD"], index);
    }
    return {
      seeded: true,
      matchesHeadTree: copied.matchesHeadTree,
      provenNoStagedChanges,
    };
  } catch {
    return { seeded: false, matchesHeadTree: false, provenNoStagedChanges: false };
  }
}

/** Capture old IDs too, so cleanup cannot delete a ref replaced during capture. */
async function checkpointRefDeletes(cwd: string, session: string, keep?: string) {
  const prefix = `refs/bycoda/checkpoints/${session}/`;
  return (await git(cwd, ["for-each-ref", "--format=%(refname) %(objectname)", prefix]))
    .toString()
    .split(/\r?\n/)
    .filter((row) => row.startsWith(prefix) && !(keep && row.startsWith(`${prefix}${keep}/`)))
    .map((row) => `delete ${row}\n`)
    .join("");
}

async function dropCheckpointRefs(cwd: string, deletes: string) {
  if (deletes) await git(cwd, ["update-ref", "--no-deref", "--stdin"], undefined, deletes);
}

function batchGitPathspecs(
  paths: readonly string[],
  maxPaths: number,
  maxChars: number,
): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const path of paths) {
    const cost = path.length + 1;
    if (current.length > 0 && (current.length >= maxPaths || chars + cost > maxChars)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(path);
    chars += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Committed tree entries of `paths` at `commit`, in one process per batch of paths
 * (a file missing there maps to null). Literal pathspecs come from the environment;
 * batches keep the command line short on Windows.
 */
async function committedEntries(
  cwd: string,
  commit: string,
  paths: string[],
  signal?: AbortSignal,
) {
  const entries = new Map<string, Blob>(paths.map((path) => [path, null]));
  for (const batch of batchGitPathspecs(
    paths,
    RETIRE_PATHSPEC_MAX_PATHS,
    RETIRE_PATHSPEC_MAX_CHARS,
  )) {
    const out = await git(
      cwd,
      ["ls-tree", "-z", commit, "--", ...batch],
      undefined,
      undefined,
      false,
      signal,
    );
    for (const line of out.toString().split("\0")) {
      const tab = line.indexOf("\t");
      if (tab < 0) continue;
      const [mode, , oid] = line.slice(0, tab).split(" ");
      const path = line.slice(tab + 1);
      if (entries.has(path)) entries.set(path, { mode, oid });
    }
  }
  return entries;
}

async function hasGit(cwd: string) {
  if (process.env.GIT_DIR) return true;
  for (let path = cwd; ; path = dirname(path)) {
    const marker = await lstat(join(path, ".git")).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return undefined;
      throw e;
    });
    if (marker) return true;
    if (dirname(path) === path) return false;
  }
}

/** Persistent session-owned snapshots. Session and overlapping checkout gates
 * cover capture/undo races without holding independent repositories. */
export class HostCheckpoints {
  private sessionTails = new Map<string, Promise<unknown>>();
  /** Checkouts whose last turn began with changes that only `git add` could store. */
  private readonly gitAddRoots = new Set<string>();
  private queuedStatuses = new Map<
    string,
    {
      cwd: string;
      generation?: number;
      controller: AbortController;
      readers: number;
      pending: Promise<CheckpointStatus & { expectedCheckpoint?: string }>;
    }
  >();
  private operations = new Set<OperationEntry>();
  private canonicalRoots = new Map<string, Promise<string>>();
  private discovery?: Promise<void>;
  private knownSessions = new Map<string, string>();
  private legacyActive = new Map<string, string>();
  private persistedIndexLoaded = false;
  private persistedIndexDirty = false;
  private activeWatcher?: FSWatcher;
  private closed = false;
  private watchedRootKey?: string;
  private watchedRootMtime?: string;
  private watchReady = false;
  private watchNeedsFullScan = true;
  private watchDirtySessions = new Set<string>();
  private watchEventSeq = 0;
  private recordCache = new Map<string, RecordCacheEntry>();
  private summaryCache = new Map<string, ManifestSummary>();
  // Bound by the manifest cache. The same Git OID can have different raw bytes
  // in another checkpoint (line endings or clean filters).
  private diffStatsCache = new WeakMap<Pair, { additions: number; deletions: number }>();
  // Shared per immutable Record instance and authority generation; invalidated on
  // save, delete, in-place retirement, cache eviction, and fresh disk loads.
  private tokenCache = new WeakMap<Record, Map<number | undefined, string>>();
  // Verified on-disk manifest signature attached to immutable read-only records so
  // tiny derived values (line counts, SHA-256 tokens) survive the 30s recordCache TTL
  // without keeping large base64 payloads in memory.
  private recordSignatures = new WeakMap<Record, { session: string; signature: string }>();
  private signatureDiffStatsCache = new Map<string, { additions: number; deletions: number }>();
  private signatureTokenCache = new Map<string, string>();
  private leases: CheckpointLeases;
  private fileHistory: SessionFileRevert;
  constructor(
    private root: string,
    leaseRoot = join(root, ".active-leases"),
    private readonly authority?: FileRevertAuthority,
    hostOwned: readonly string[] = [],
    scanPolicy?: FileRevertScanPolicy,
  ) {
    this.leases = new CheckpointLeases(leaseRoot);
    this.fileHistory = new SessionFileRevert(root, undefined, authority, hostOwned, scanPolicy);
  }
  /** Clears cached non-git over-limit state so an explicit retry scans the folder immediately. */
  clearNonGitScanLimit(cwd?: string): Promise<void> {
    return this.fileHistory.clearNonGitScanLimit(cwd);
  }
  /** Run after the session's provider and desktop writers are retired. */
  retireDeletedSessionHistory(session: string, cwd: string) {
    return this.queue(session, [cwd], async () => {
      if (await this.leases.hasSession(session))
        throw new Error("Checkpoint lease is still present; file history retained");
      const record = await this.load(session);
      if (record?.active || record?.error)
        throw new Error("Checkpoint outcome is unresolved; file history retained");
      // A session usually outlives its worktree; a removed checkout keeps its recorded path.
      const checkout = await realpath(cwd).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      const retired = await this.fileHistory.retireDeletedSession(
        session,
        checkout ?? resolve(cwd),
        !checkout,
      );
      // Only after the undo history was retired: any earlier refusal keeps the refs too.
      if (record) await this.forgetRecord(session, record);
      return retired;
    });
  }
  /**
   * Deletes a deleted session's private refs and checkpoint manifest. Caller holds the
   * session queue and has proven no lease, active turn or unresolved error remains. The
   * session directory stays when file-history evidence is still in it. A failing ref
   * delete throws before the manifest goes, so the refs stay discoverable.
   */
  private async forgetRecord(session: string, record: Record) {
    const present = await stat(record.cwd).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        // A removed checkout took its repository, and the refs inside it, along.
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
    if (present && (await hasGit(record.cwd)))
      await dropCheckpointRefs(record.cwd, await checkpointRefDeletes(record.cwd, session));
    const dir = this.dir(session);
    const leftovers = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const name of leftovers)
      if (name === "manifest.json" || name === "manifest.json.tmp" || name.startsWith("index-"))
        await rm(join(dir, name), { force: true });
    await rmdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOTEMPTY" && error.code !== "ENOENT" && error.code !== "EEXIST")
        throw error;
    });
    this.legacyActive.delete(session);
    this.knownSessions.delete(session);
    this.watchDirtySessions.add(session);
    this.persistedIndexDirty = true;
    this.recordSignatures.delete(record);
    this.tokenCache.delete(record);
    this.clearSessionDerivedCaches(session);
    this.dropCachedRecord(session);
  }
  /** Lightweight default turn hooks: no private Git index, tree or refs. Call
   * with the actual user block ID, which differs from the provider run ID. Resolves with the
   * reason when the turn runs without a complete baseline. */
  beginFilesTurn(
    session: string,
    cwd: string,
    turn: string,
    userBlockId = turn,
    /** The turn was stopped: end the baseline scan instead of reading every remaining file. */
    abandoned?: () => boolean,
    options?: { retryScan?: boolean },
  ): Promise<string | undefined> {
    const run = async () => {
      cwd = await realpath(cwd);
      await this.leases.publish(session, turn, cwd);
      try {
        await this.fileHistory.begin(session, cwd, turn, userBlockId, abandoned, options);
        const previous = await this.load(session);
        const checkedHead =
          previous?.cwd === cwd && !previous.active
            ? await this.retireResolved(session, previous)
            : undefined;
        const isGit = await hasGit(cwd);
        const currentHead = !isGit
          ? null
          : checkedHead && checkedHead === previous?.head
            ? checkedHead
            : // The scan above may have used up the bound, and `head` reads a timeout as "no commit".
              await withGitDeadline(HEAD_GIT_MS, () => head(cwd));
        const files = previous?.cwd === cwd ? previous.files : Object.create(null);
        // A new clean turn can review its own files without authorizing older
        // ambiguous aggregate entries. Preserve their restriction per file.
        if (
          previous &&
          (previous.shared || previous.error || previous.active || previous.head !== currentHead)
        )
          for (const pair of Object.values(files) as Pair[]) pair.exact = false;
        await this.save(session, {
          cwd,
          head: currentHead,
          files,
          shared: false,
          noGit: !isGit,
          active: { id: turn, tree: "", dirty: Object.create(null), modes: Object.create(null) },
        });
        return this.fileHistory.baselineFailure(session, turn);
      } catch (error) {
        await this.leases.release(session, turn);
        throw error;
      }
    };
    return this.queue(session, [cwd], () => withGitDeadline(BEGIN_GIT_MS, run));
  }
  finishFilesTurn(
    session: string,
    cwd: string,
    turn: string,
    _interrupted = false,
    /** The turn never reached its provider, so it changed nothing: skip the second workspace scan. */
    untouched = false,
  ) {
    return this.queue(session, [cwd], async () => {
      try {
        const captured = await this.fileHistory.finish(
          session,
          cwd,
          turn,
          await this.leases.shared(session, turn),
          untouched,
        );
        const record = await this.load(session);
        if (record?.active?.id === turn && record.cwd === (await realpath(cwd))) {
          for (const [path, revision] of Object.entries(captured?.files ?? {})) {
            const old = record.files[path];
            record.files[path] = {
              before: old ? old.before : imageBlob(revision.before),
              after: imageBlob(revision.after),
              rawBefore: old ? old.rawBefore : revision.before?.raw,
              rawAfter: revision.after?.raw,
              modeBefore: old ? old.modeBefore : revision.before?.mode,
              exact:
                !revision.conflict &&
                (!old || (old.exact && old.rawAfter === revision.before?.raw)),
            };
            if (same(record.files[path].before, record.files[path].after))
              delete record.files[path];
          }
          record.shared = captured?.shared ?? true;
          record.settledTurnId = turn;
          delete record.active;
          await this.save(session, record);
        }
      } catch (error) {
        // Without a settled record the turn would read as still recording.
        const record = await this.load(session).catch(() => undefined);
        if (record?.active?.id === turn) {
          record.error = errorText(error);
          record.settledTurnId = turn;
          delete record.active;
          await this.save(session, record);
        }
        throw error;
      } finally {
        await this.leases.release(session, turn);
      }
    });
  }
  prepareFilesTurn(session: string, cwd: string, turn: string, paths: string[]) {
    return this.queue(session, [cwd], () => this.fileHistory.prepare(session, cwd, turn, paths));
  }
  claimFilesProof(
    session: string,
    cwd: string,
    turn: string,
    callId: string,
    changes: import("../../src/integrations/harness/core/types").HarnessFileChange[],
  ) {
    return this.queue(session, [cwd], () =>
      this.fileHistory.claimProof(session, cwd, turn, callId, changes),
    );
  }
  async filesRevertPlan(
    session: string,
    cwd: string,
    userBlockId: string,
    authorityGeneration?: number,
  ) {
    const generation = fileRevertGeneration(authorityGeneration);
    await assertFileRevertAuthority(this.authority, session, generation);
    return this.queue(
      session,
      [cwd],
      () => this.fileHistory.plan(session, cwd, userBlockId, generation),
      false,
      "shared",
      "filesRevertPlan",
    );
  }
  async filesRevert(
    session: string,
    cwd: string,
    userBlockId: string,
    planToken?: string,
    authorityGeneration?: number,
  ) {
    const generation = fileRevertGeneration(authorityGeneration);
    await assertFileRevertAuthority(this.authority, session, generation);
    return this.queue(session, [cwd], async () => {
      await assertFileRevertAuthority(this.authority, session, generation);
      const restored = new Map<string, FileImage>();
      let failure: unknown;
      const result = await this.fileHistory
        .revert(
          session,
          cwd,
          userBlockId,
          planToken,
          (path, value) => restored.set(path, value),
          generation,
        )
        .catch((error) => {
          failure = error;
          return undefined;
        });
      const record = await this.load(session);
      if (restored.size && record && record.cwd === (await realpath(cwd))) {
        for (const [path, value] of restored) {
          const pair = record.files[path];
          if (!pair) continue;
          pair.after = imageBlob(value);
          pair.rawAfter = value?.raw;
          if (same(pair.before, pair.after)) delete record.files[path];
        }
        await this.save(session, record);
      }
      if (failure) throw failure;
      return result!;
    });
  }
  forgetFilesFromMessage(session: string, cwd: string, userBlockId: string) {
    return this.queue(session, [cwd], () =>
      this.fileHistory.forgetFromMessage(session, cwd, userBlockId),
    );
  }
  private createTimings(op: string): StageTimings {
    return {
      op,
      startedAt: monotonicNow(),
      fastPath: false,
      sessionQueueMs: 0,
      rootResolveMs: 0,
      overlapQueueMs: 0,
      readMs: 0,
      computeMs: 0,
      git: emptyGitTimings(),
    };
  }
  private timingOutcome(error: unknown, signal?: AbortSignal): "error" | "aborted" | "untrusted" {
    if (error instanceof CheckpointUntrusted) return "untrusted";
    if (signal?.aborted) return "aborted";
    return "error";
  }
  private finishTimings(timings: StageTimings, outcome: "ok" | "error" | "aborted" | "untrusted") {
    const totalMs = Math.round(elapsedSince(timings.startedAt));
    const overlapQueueMs = Math.round(timings.overlapQueueMs);
    const slowMs =
      timings.op === "status" ||
      timings.op === "fileDiff" ||
      timings.op === "cleanupSafe" ||
      timings.op === "filesRevertPlan"
        ? SLOW_CHECKPOINT_READ_MS
        : SLOW_CHECKPOINT_WRITE_MS;
    if (totalMs < slowMs && overlapQueueMs < SLOW_CHECKPOINT_QUEUE_MS) return;
    const sessionQueueMs = Math.round(timings.sessionQueueMs);
    checkpointLog.warn("slow checkpoint operation", {
      op: timings.op,
      outcome,
      fastPath: timings.fastPath,
      totalMs,
      queueMs: sessionQueueMs + overlapQueueMs,
      sessionQueueMs,
      rootResolveMs: Math.round(timings.rootResolveMs),
      overlapQueueMs,
      readMs: Math.round(timings.readMs),
      computeMs: Math.round(timings.computeMs),
      ...(timings.fileHistoryMs !== undefined
        ? { fileHistoryMs: Math.round(timings.fileHistoryMs) }
        : {}),
      ...(timings.probeMs !== undefined ? { probeMs: Math.round(timings.probeMs) } : {}),
      ...(timings.retireMs !== undefined ? { retireMs: Math.round(timings.retireMs) } : {}),
      ...(timings.overlapMs !== undefined ? { overlapMs: Math.round(timings.overlapMs) } : {}),
      ...(timings.statsMs !== undefined ? { statsMs: Math.round(timings.statsMs) } : {}),
      ...(timings.baselineMs !== undefined ? { baselineMs: Math.round(timings.baselineMs) } : {}),
      ...(timings.snapshotMs !== undefined ? { snapshotMs: Math.round(timings.snapshotMs) } : {}),
      ...(timings.saveMs !== undefined ? { saveMs: Math.round(timings.saveMs) } : {}),
      ...gitTimingFields(timings.git),
    });
  }
  private serializeSession<T>(
    session: string,
    timings: StageTimings | undefined,
    work: (sessionQueueMs: number) => Promise<T>,
  ): Promise<T> {
    const queuedAt = monotonicNow();
    const run = async () => {
      const sessionQueueMs = elapsedSince(queuedAt);
      id(session);
      return await (timings
        ? collectGitTimings(timings.git, () => work(sessionQueueMs))
        : work(sessionQueueMs));
    };
    // Any intervening operation (including a writer) ends the contiguous read group.
    this.queuedStatuses.delete(session);
    const previous = this.sessionTails.get(session) ?? Promise.resolve();
    const result = previous.then(run, run);
    const settled = result.catch(() => undefined);
    this.sessionTails.set(session, settled);
    void settled.then(
      () => {
        if (this.sessionTails.get(session) === settled) this.sessionTails.delete(session);
      },
      () => undefined,
    );
    return result;
  }
  private resolveRoots(paths: string[], canonicalized = false): Promise<string[]> {
    return Promise.all(
      paths.map(async (cwd) => {
        const canonical = canonicalized ? cwd : await realpath(cwd).catch(() => resolve(cwd));
        const cached = this.canonicalRoots.get(canonical);
        if (cached) return cached;
        const lookup = (async () => {
          const fast = await resolveGitToplevelFast(canonical);
          if (fast.kind === "root") return { root: fast.root, cacheable: true };
          if (fast.kind === "none") return { root: canonical, cacheable: false };
          const top = (
            (await hasGit(canonical))
              ? await git(canonical, ["rev-parse", "--show-toplevel"]).catch(() => undefined)
              : undefined
          )
            ?.toString()
            .trim();
          return { root: top ? await realpath(top) : canonical, cacheable: !!top };
        })();
        const root = lookup.then((value) => value.root);
        this.canonicalRoots.set(canonical, root);
        // Cold concurrent sessions share resolution; failures and unversioned
        // folders must not retain an identity that could change after git init.
        void lookup.then(
          ({ cacheable }) => {
            if (!cacheable && this.canonicalRoots.get(canonical) === root)
              this.canonicalRoots.delete(canonical);
          },
          () => {
            if (this.canonicalRoots.get(canonical) === root) this.canonicalRoots.delete(canonical);
          },
        );
        while (this.canonicalRoots.size > 64)
          this.canonicalRoots.delete(this.canonicalRoots.keys().next().value!);
        return root;
      }),
    );
  }
  private async withOverlapGate<T>(
    paths: string[],
    mode: OperationMode,
    op: (waited: boolean) => Promise<T>,
    timings?: StageTimings,
    signal?: AbortSignal,
    canonicalized = false,
  ): Promise<T> {
    const resolveStartedAt = monotonicNow();
    const roots = await this.resolveRoots(paths, canonicalized);
    if (timings) timings.rootResolveMs += elapsedSince(resolveStartedAt);
    let release!: () => void;
    const settled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blockers = [...this.operations].filter(
      (entry) =>
        (mode === "exclusive" || entry.mode === "exclusive") &&
        roots.some((root) => entry.roots.some((other) => overlap(root, other))),
    );
    const entry: OperationEntry = { roots, mode, settled };
    this.operations.add(entry);
    try {
      if (blockers.length) {
        const waitStartedAt = monotonicNow();
        await waitForCheckpoint(Promise.all(blockers.map((entry) => entry.settled)), signal);
        if (timings) timings.overlapQueueMs += elapsedSince(waitStartedAt);
      } else {
        signal?.throwIfAborted();
      }
      return await op(blockers.length > 0);
    } finally {
      this.operations.delete(entry);
      release();
    }
  }
  private queue<T>(
    session: string,
    cwds: string[],
    op: (context: QueueContext) => Promise<T>,
    includePrevious = false,
    mode: OperationMode = "exclusive",
    opName?: string,
  ): Promise<T> {
    const timings = opName ? this.createTimings(opName) : undefined;
    return this.serializeSession(session, timings, async (sessionQueueMs) => {
      if (timings) timings.sessionQueueMs = sessionQueueMs;
      try {
        let previous: Record | undefined;
        if (includePrevious) {
          const readStartedAt = monotonicNow();
          previous = await this.load(session);
          if (timings) timings.readMs += elapsedSince(readStartedAt);
        }
        const paths = [...new Set([...cwds, ...(previous ? [previous.cwd] : [])])];
        const result = await this.withOverlapGate(
          paths,
          mode,
          async (waited) => {
            const computeStartedAt = monotonicNow();
            try {
              return await op({ previous, waited, timings });
            } finally {
              if (timings) timings.computeMs += elapsedSince(computeStartedAt);
            }
          },
          timings,
        );
        if (timings) this.finishTimings(timings, "ok");
        return result;
      } catch (error) {
        if (timings) this.finishTimings(timings, this.timingOutcome(error));
        throw error;
      }
    });
  }
  private dir(session: string) {
    return join(this.root, id(session));
  }
  private getLru<V>(cache: Map<string, V>, key: string): V | undefined {
    const value = cache.get(key);
    if (value === undefined) return undefined;
    cache.delete(key);
    cache.set(key, value);
    return value;
  }
  private setLru<V>(cache: Map<string, V>, key: string, value: V, limit: number) {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > limit) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  private clearSessionDerivedCaches(session: string) {
    const prefix = `${session}\0`;
    for (const key of this.signatureDiffStatsCache.keys()) {
      if (key.startsWith(prefix)) this.signatureDiffStatsCache.delete(key);
    }
    for (const key of this.signatureTokenCache.keys()) {
      if (key.startsWith(prefix)) this.signatureTokenCache.delete(key);
    }
  }
  private async cachedCheckpointToken(record: Record, generation?: number): Promise<string> {
    let byGeneration = this.tokenCache.get(record);
    const cached = byGeneration?.get(generation);
    if (cached !== undefined) return cached;
    const identity = this.recordSignatures.get(record);
    const sigKey =
      identity !== undefined
        ? `${identity.session}\0${identity.signature}\0${generation === undefined ? "" : String(generation)}`
        : undefined;
    if (sigKey !== undefined) {
      const sigCached = this.getLru(this.signatureTokenCache, sigKey);
      if (sigCached !== undefined) {
        if (!byGeneration) {
          byGeneration = new Map();
          this.tokenCache.set(record, byGeneration);
        }
        if (byGeneration.size >= TOKEN_GENERATION_CACHE_LIMIT) {
          const oldest = byGeneration.keys().next().value;
          byGeneration.delete(oldest);
        }
        byGeneration.set(generation, sigCached);
        return sigCached;
      }
    }
    const token = await checkpointToken(record, generation);
    if (!byGeneration) {
      byGeneration = new Map();
      this.tokenCache.set(record, byGeneration);
    }
    if (byGeneration.size >= TOKEN_GENERATION_CACHE_LIMIT) {
      const oldest = byGeneration.keys().next().value;
      byGeneration.delete(oldest);
    }
    byGeneration.set(generation, token);
    if (sigKey !== undefined) {
      this.setLru(this.signatureTokenCache, sigKey, token, SIGNATURE_TOKEN_CACHE_LIMIT);
    }
    return token;
  }
  private dropCachedRecord(session: string) {
    const existing = this.recordCache.get(session);
    if (existing) {
      clearTimeout(existing.timer);
      this.tokenCache.delete(existing.record);
      this.recordCache.delete(session);
    }
    const summary = this.summaryCache.get(session);
    if (summary) {
      clearTimeout(summary.timer);
      this.summaryCache.delete(session);
    }
  }
  private touchRecordCache(session: string, entry: RecordCacheEntry) {
    clearTimeout(entry.timer);
    const timer = setTimeout(() => {
      if (this.recordCache.get(session)?.signature === entry.signature) {
        this.tokenCache.delete(entry.record);
        this.recordCache.delete(session);
      }
    }, RECORD_CACHE_TTL_MS);
    timer.unref?.();
    entry.timer = timer;
    this.recordCache.delete(session);
    this.recordCache.set(session, entry);
  }
  private cacheRecord(session: string, signature: string, record: Record, size: number) {
    this.dropCachedRecord(session);
    if (size > RECORD_CACHE_BYTES || record.active) return;
    const timer = setTimeout(() => {
      if (this.recordCache.get(session)?.signature === signature) {
        this.tokenCache.delete(record);
        this.recordCache.delete(session);
      }
    }, RECORD_CACHE_TTL_MS);
    timer.unref?.();
    this.recordCache.set(session, { signature, record, size, timer });
    let bytes = 0;
    for (const entry of this.recordCache.values()) bytes += entry.size;
    while (this.recordCache.size > RECORD_CACHE_LIMIT || bytes > RECORD_CACHE_BYTES) {
      const oldest = this.recordCache.keys().next().value;
      if (oldest === undefined) break;
      bytes -= this.recordCache.get(oldest)!.size;
      this.dropCachedRecord(oldest);
    }
  }
  private touchSummaryCache(session: string, entry: ManifestSummary) {
    clearTimeout(entry.timer);
    const timer = setTimeout(() => {
      if (this.summaryCache.get(session)?.signature === entry.signature)
        this.summaryCache.delete(session);
    }, RECORD_CACHE_TTL_MS);
    timer.unref?.();
    entry.timer = timer;
    this.summaryCache.delete(session);
    this.summaryCache.set(session, entry);
  }
  private cacheSummary(session: string, signature: string, record: Record) {
    this.dropCachedRecord(session);
    const timer = setTimeout(() => {
      if (this.summaryCache.get(session)?.signature === signature)
        this.summaryCache.delete(session);
    }, RECORD_CACHE_TTL_MS);
    timer.unref?.();
    this.summaryCache.set(session, {
      signature,
      cwd: record.cwd,
      head: record.head,
      shared: record.shared,
      ...(record.active ? { activeId: record.active.id } : {}),
      // Keep membership only for a bounded tail. A miss falls back to the full record.
      recentClaims: Array.isArray(record.active?.claimed)
        ? new Set(
            record.active.claimed
              .slice(-SUMMARY_CLAIM_LIMIT)
              .filter((path) => typeof path === "string" && path.length <= 1024),
          )
        : undefined,
      ...(record.error !== undefined ? { error: record.error } : {}),
      timer,
    });
    while (this.summaryCache.size > SUMMARY_CACHE_LIMIT) {
      const oldest = this.summaryCache.keys().next().value;
      if (oldest === undefined) break;
      const evicted = this.summaryCache.get(oldest);
      if (evicted) clearTimeout(evicted.timer);
      this.summaryCache.delete(oldest);
    }
  }
  private async cachedSummaryFor(session: string): Promise<ManifestSummary | undefined> {
    const summary = this.summaryCache.get(session);
    if (!summary) return undefined;
    const meta = await stat(join(this.dir(session), "manifest.json"), { bigint: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      },
    );
    if (!meta || manifestSignature(meta) !== summary.signature) {
      this.dropCachedRecord(session);
      return undefined;
    }
    this.touchSummaryCache(session, summary);
    return summary;
  }
  private async load(session: string): Promise<Record | undefined> {
    try {
      const record = JSON.parse(
        await readFile(join(this.dir(session), "manifest.json"), "utf8"),
      ) as Record;
      record.files = Object.assign(Object.create(null), record.files);
      if (record.active) {
        record.active.dirty = Object.assign(Object.create(null), record.active.dirty);
        record.active.modes = Object.assign(Object.create(null), record.active.modes);
      }
      return record;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
  }
  private async loadReadOnly(session: string): Promise<Record | undefined> {
    const manifestPath = join(this.dir(session), "manifest.json");
    const meta = await stat(manifestPath, { bigint: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      },
    );
    if (!meta) {
      this.dropCachedRecord(session);
      return undefined;
    }
    const signature = manifestSignature(meta);
    const cached = this.recordCache.get(session);
    if (cached && cached.signature === signature) {
      this.touchRecordCache(session, cached);
      return cached.record;
    }
    const summary = this.summaryCache.get(session);
    if (summary && summary.signature === signature) {
      this.touchSummaryCache(session, summary);
      return summaryToRecord(summary);
    }
    const record = await this.load(session);
    if (!record) {
      this.dropCachedRecord(session);
      return undefined;
    }
    const afterMeta = await stat(manifestPath, { bigint: true }).catch(() => undefined);
    if (afterMeta && manifestSignature(afterMeta) === signature) {
      if (this.knownSessions.has(session) || this.knownSessions.size < KNOWN_SESSIONS_LIMIT) {
        if (this.persistedIndexLoaded && this.knownSessions.get(session) !== signature)
          this.persistedIndexDirty = true;
        this.knownSessions.set(session, signature);
      }
      if (record.active) {
        if (this.persistedIndexLoaded && this.legacyActive.get(session) !== record.cwd)
          this.persistedIndexDirty = true;
        this.legacyActive.set(session, record.cwd);
      } else if (this.legacyActive.delete(session) && this.persistedIndexLoaded) {
        this.persistedIndexDirty = true;
      }
      if (record.active || record.error) {
        this.cacheSummary(session, signature, record);
      } else {
        this.recordSignatures.set(record, { session, signature });
        this.cacheRecord(session, signature, record, Number(meta.size));
      }
    }
    return record;
  }
  private async save(session: string, record: Record) {
    const dir = this.dir(session);
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, "manifest.json.tmp");
    const target = join(dir, "manifest.json");
    await writeFile(tmp, manifestChunks(record));
    const tmpMeta = await stat(tmp, { bigint: true }).catch(() => undefined);
    await rename(tmp, target);
    if (record.active) this.legacyActive.set(session, record.cwd);
    else this.legacyActive.delete(session);
    this.recordSignatures.delete(record);
    this.tokenCache.delete(record);
    this.clearSessionDerivedCaches(session);
    this.dropCachedRecord(session);
    this.persistedIndexDirty = true;
    // Another Host may replace the file after rename. Stamp our in-memory signature
    // only when post-rename dev/ino/size/mtime still prove it is the exact file we wrote.
    const targetMeta = tmpMeta
      ? await stat(target, { bigint: true }).catch(() => undefined)
      : undefined;
    if (
      tmpMeta &&
      targetMeta &&
      tmpMeta.dev === targetMeta.dev &&
      tmpMeta.ino === targetMeta.ino &&
      tmpMeta.size === targetMeta.size &&
      tmpMeta.mtimeNs === targetMeta.mtimeNs
    ) {
      const targetSig = manifestSignature(targetMeta);
      if (record.active || record.error) this.cacheSummary(session, targetSig, record);
      // Preserve the settled image for the first review. Reads still verify the
      // on-disk signature and undo always bypasses this cache.
      else {
        this.recordSignatures.set(record, { session, signature: targetSig });
        this.cacheRecord(session, targetSig, record, Number(targetMeta.size));
      }
      if (this.knownSessions.has(session) || this.knownSessions.size < KNOWN_SESSIONS_LIMIT) {
        this.knownSessions.set(session, targetSig);
      }
    } else {
      this.knownSessions.delete(session);
      this.watchDirtySessions.add(session);
    }
  }
  close(): void {
    this.closed = true;
    this.stopActiveWatcher();
    this.signatureDiffStatsCache.clear();
    this.signatureTokenCache.clear();
    for (const session of this.recordCache.keys()) this.dropCachedRecord(session);
    for (const session of this.summaryCache.keys()) this.dropCachedRecord(session);
  }
  private stopActiveWatcher() {
    if (this.activeWatcher) {
      try {
        this.activeWatcher.close();
      } catch {
        // Ignore watcher close errors during teardown or replacement.
      }
      this.activeWatcher = undefined;
    }
    this.watchedRootKey = undefined;
    this.watchedRootMtime = undefined;
    this.watchReady = false;
    this.watchNeedsFullScan = true;
    this.watchDirtySessions.clear();
  }
  private async startActiveWatcher(rootMeta: BigIntStats): Promise<void> {
    if (process.platform !== "win32") return;
    const realRoot = await realpath(this.root).catch(() => resolve(this.root));
    if (this.closed || !isLocalWindowsPath(realRoot)) return;
    try {
      const watcher = fsWatch(realRoot, { recursive: true, persistent: false }, (_event, name) => {
        if (!name) {
          // Buffer overflow (ERROR_NOTIFY_ENUM_DIR) or nameless event: fail closed to full scan.
          this.watchEventSeq++;
          this.watchNeedsFullScan = true;
          this.watchDirtySessions.clear();
          return;
        }
        const sep = name.search(/[\\/]/);
        const top = sep < 0 ? name : name.slice(0, sep);
        if (!top) {
          this.watchEventSeq++;
          this.watchNeedsFullScan = true;
          this.watchDirtySessions.clear();
          return;
        }
        // Internal dot-prefixed stores (.active-leases, .active-index) are never session manifests.
        if (top.startsWith(".")) return;
        if (!SESSION_ID_RE.test(top)) return;
        this.watchEventSeq++;
        if (this.watchNeedsFullScan) return;
        if (this.watchDirtySessions.size >= MAX_DIRTY_WATCH_SESSIONS) {
          this.watchNeedsFullScan = true;
          this.watchDirtySessions.clear();
          return;
        }
        this.watchDirtySessions.add(top);
      });
      watcher.on("error", () => {
        if (this.activeWatcher === watcher) this.stopActiveWatcher();
      });
      watcher.on("close", () => {
        if (this.activeWatcher === watcher) {
          this.activeWatcher = undefined;
          this.watchedRootKey = undefined;
          this.watchedRootMtime = undefined;
          this.watchReady = false;
          this.watchNeedsFullScan = true;
          this.watchDirtySessions.clear();
        }
      });
      this.activeWatcher = watcher;
      this.watchedRootKey = rootIdentityKey(rootMeta);
      this.watchReady = false;
      this.watchNeedsFullScan = true;
    } catch {
      this.stopActiveWatcher();
    }
  }
  private async drainWatcherEvents(): Promise<{
    rootMeta: BigIntStats | undefined;
    overflowed: boolean;
  }> {
    let rootMeta: BigIntStats | undefined;
    for (let pass = 0; pass < 4; pass++) {
      const seqBefore = this.watchEventSeq;
      rootMeta = await stat(this.root, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      // Cross libuv's check phase so every ReadDirectoryChangesW completion dequeued
      // in the poll phase that resolved `stat` has run its JS callback before inspection.
      await new Promise<void>((resolveImmediate) => setImmediate(resolveImmediate));
      if (!rootMeta || !this.activeWatcher || this.watchNeedsFullScan) {
        return { rootMeta, overflowed: false };
      }
      if (this.watchEventSeq === seqBefore) {
        return { rootMeta, overflowed: false };
      }
    }
    return { rootMeta, overflowed: true };
  }
  private async validateLargeManifests(
    large: { session: string; path: string; signature: string }[],
    targetKnown: Map<string, string>,
  ): Promise<void> {
    if (!large.length) return;
    const directories = await activeManifestDirectories(large.map((item) => item.path));
    await forEachConcurrent(large, INDEX_STAT_CONCURRENCY, async (item, index) => {
      const cwd = directories[index];
      if (cwd) this.legacyActive.set(item.session, cwd);
      else this.legacyActive.delete(item.session);
      const afterMeta = await stat(item.path, { bigint: true });
      if (manifestSignature(afterMeta) === item.signature) {
        if (targetKnown.has(item.session) || targetKnown.size < KNOWN_SESSIONS_LIMIT) {
          targetKnown.set(item.session, item.signature);
        }
      } else {
        targetKnown.delete(item.session);
        if (!this.activeWatcher) throw new Error("Checkpoint changed during index scan");
        this.watchDirtySessions.add(item.session);
      }
    });
  }
  private async validateSmallManifest(
    session: string,
    manifestPath: string,
    signature: string,
    targetKnown: Map<string, string>,
  ): Promise<void> {
    const record = await this.load(session);
    if (record?.active) {
      if (typeof record.cwd !== "string" || !record.cwd) {
        throw new SyntaxError("Invalid active checkpoint");
      }
      this.legacyActive.set(session, record.cwd);
    } else {
      this.legacyActive.delete(session);
    }
    const afterMeta = await stat(manifestPath, { bigint: true });
    if (manifestSignature(afterMeta) === signature) {
      if (targetKnown.has(session) || targetKnown.size < KNOWN_SESSIONS_LIMIT) {
        targetKnown.set(session, signature);
      }
    } else {
      targetKnown.delete(session);
      if (!this.activeWatcher) throw new Error("Checkpoint changed during index scan");
      this.watchDirtySessions.add(session);
    }
  }
  private async persistActiveIndexIfNeeded(force: boolean): Promise<void> {
    if (!force && !this.persistedIndexDirty) return;
    if (this.knownSessions.size === 0) {
      this.persistedIndexDirty = false;
      return;
    }
    this.persistedIndexDirty = false;
    await writePersistedActiveIndex(this.root, this.knownSessions, this.legacyActive).catch(
      () => undefined,
    );
    if (this.activeWatcher) {
      const postMeta = await stat(this.root, { bigint: true }).catch(() => undefined);
      if (postMeta && rootIdentityKey(postMeta) === this.watchedRootKey) {
        this.watchedRootMtime = rootMtimeKey(postMeta);
      }
    }
  }
  private async runFullActiveIndexScan(): Promise<void> {
    const loadPersisted = !this.persistedIndexLoaded;
    const [persisted, rootMeta] = await Promise.all([
      loadPersisted ? readPersistedActiveIndex(this.root) : Promise.resolve(undefined),
      stat(this.root, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }),
    ]);
    if (loadPersisted) {
      this.persistedIndexLoaded = true;
      if (persisted) {
        for (const [session, entry] of persisted) {
          if (!this.knownSessions.has(session)) {
            this.knownSessions.set(session, entry.sig);
            if (entry.active) this.legacyActive.set(session, entry.active);
            else this.legacyActive.delete(session);
          } else if (
            this.knownSessions.get(session) !== entry.sig ||
            this.legacyActive.get(session) !== entry.active
          ) {
            this.persistedIndexDirty = true;
          }
        }
        for (const session of this.knownSessions.keys()) {
          if (!persisted.has(session)) {
            this.persistedIndexDirty = true;
            break;
          }
        }
      } else {
        this.persistedIndexDirty = true;
      }
    }
    if (!rootMeta) {
      this.stopActiveWatcher();
      this.knownSessions.clear();
      this.legacyActive.clear();
      return;
    }
    if (!this.activeWatcher || this.watchedRootKey !== rootIdentityKey(rootMeta)) {
      this.stopActiveWatcher();
      await this.startActiveWatcher(rootMeta);
    }
    // Watch-before-scan: clear pending dirty flags only after the watcher is armed
    // so any write occurring during the scan lands in watchDirtySessions.
    if (this.activeWatcher) {
      this.watchNeedsFullScan = false;
      this.watchDirtySessions.clear();
    }
    const entries = await readdir(this.root, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    );
    const names = entries
      .filter((entry) => entry.isDirectory() && SESSION_ID_RE.test(entry.name))
      .map((entry) => entry.name);
    const known = new Map<string, string>();
    const small: { session: string; path: string; signature: string }[] = [];
    const large: { session: string; path: string; signature: string }[] = [];
    let changed = false;
    try {
      await forEachConcurrent(names, INDEX_STAT_CONCURRENCY, async (session) => {
        const manifestPath = join(this.dir(session), "manifest.json");
        const meta = await stat(manifestPath, { bigint: true }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
          },
        );
        const signature = meta ? manifestSignature(meta) : "missing";
        if (this.knownSessions.get(session) !== signature) {
          changed = true;
          this.knownSessions.delete(session);
          if (!meta) {
            this.legacyActive.delete(session);
            if (known.size < KNOWN_SESSIONS_LIMIT) known.set(session, signature);
          } else if (Number(meta.size) > WORKER_MANIFEST_MIN_BYTES) {
            large.push({ session, path: manifestPath, signature });
          } else {
            small.push({ session, path: manifestPath, signature });
          }
        } else if (known.size < KNOWN_SESSIONS_LIMIT) {
          known.set(session, signature);
        }
      });
      await forEachConcurrent(small, SMALL_MANIFEST_LOAD_CONCURRENCY, async (item) => {
        await this.validateSmallManifest(item.session, item.path, item.signature, known);
      });
      await this.validateLargeManifests(large, known);
    } catch (error) {
      this.watchNeedsFullScan = true;
      this.watchReady = false;
      throw error;
    }
    const existing = new Set(names);
    if (this.knownSessions.size !== known.size) changed = true;
    this.knownSessions = known;
    for (const session of this.legacyActive.keys()) {
      if (!existing.has(session)) {
        this.legacyActive.delete(session);
        changed = true;
      }
    }
    if (this.activeWatcher && names.length < KNOWN_SESSIONS_LIMIT) {
      this.watchReady = true;
      this.watchedRootMtime = rootMtimeKey(rootMeta);
    } else {
      this.watchReady = false;
      this.watchNeedsFullScan = true;
    }
    await this.persistActiveIndexIfNeeded(changed);
  }
  private async runIncrementalActiveIndexPass(): Promise<boolean> {
    const { rootMeta, overflowed } = await this.drainWatcherEvents();
    if (!rootMeta) {
      this.stopActiveWatcher();
      this.knownSessions.clear();
      this.legacyActive.clear();
      return true;
    }
    if (
      overflowed ||
      !this.activeWatcher ||
      this.watchNeedsFullScan ||
      rootIdentityKey(rootMeta) !== this.watchedRootKey
    ) {
      return false;
    }
    const dirty = new Set(this.watchDirtySessions);
    this.watchDirtySessions.clear();
    let changed = false;
    const rootMtime = rootMtimeKey(rootMeta);
    if (rootMtime !== this.watchedRootMtime) {
      const entries = await readdir(this.root, { withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        },
      );
      const currentNames = new Set(
        entries
          .filter((entry) => entry.isDirectory() && SESSION_ID_RE.test(entry.name))
          .map((entry) => entry.name),
      );
      if (currentNames.size >= KNOWN_SESSIONS_LIMIT) {
        return false;
      }
      for (const name of currentNames) {
        if (!this.knownSessions.has(name)) dirty.add(name);
      }
      for (const session of this.knownSessions.keys()) {
        if (!currentNames.has(session)) {
          this.knownSessions.delete(session);
          this.legacyActive.delete(session);
          changed = true;
        }
      }
      for (const session of this.legacyActive.keys()) {
        if (!currentNames.has(session)) {
          this.legacyActive.delete(session);
          changed = true;
        }
      }
    }
    if (dirty.size === 0) {
      this.watchedRootMtime = rootMtime;
      await this.persistActiveIndexIfNeeded(changed);
      return true;
    }
    const dirtyList = [...dirty];
    const large: { session: string; path: string; signature: string }[] = [];
    try {
      await forEachConcurrent(dirtyList, INDEX_STAT_CONCURRENCY, async (session) => {
        const dirMeta = await lstat(this.dir(session)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        });
        if (!dirMeta || !dirMeta.isDirectory()) {
          const wasKnown = this.knownSessions.delete(session);
          const wasActive = this.legacyActive.delete(session);
          if (wasKnown || wasActive) changed = true;
          return;
        }
        const manifestPath = join(this.dir(session), "manifest.json");
        const meta = await stat(manifestPath, { bigint: true }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
          },
        );
        const signature = meta ? manifestSignature(meta) : "missing";
        if (this.knownSessions.get(session) !== signature) {
          changed = true;
          this.knownSessions.delete(session);
          if (!meta) {
            this.legacyActive.delete(session);
            if (this.knownSessions.size < KNOWN_SESSIONS_LIMIT) {
              this.knownSessions.set(session, signature);
            }
          } else if (Number(meta.size) > WORKER_MANIFEST_MIN_BYTES) {
            large.push({ session, path: manifestPath, signature });
          } else {
            await this.validateSmallManifest(session, manifestPath, signature, this.knownSessions);
          }
        }
      });
      await this.validateLargeManifests(large, this.knownSessions);
    } catch (error) {
      // Fail closed on repeated calls: retain dirty markers for any session not validated.
      for (const session of dirtyList) this.watchDirtySessions.add(session);
      throw error;
    }
    this.watchedRootMtime = rootMtime;
    await this.persistActiveIndexIfNeeded(changed);
    return true;
  }
  /** Current live candidates also have leases, but mixed-version writers can
   * change old manifests without one. Validate file identity/metadata rather
   * than repeatedly opening/parsing every archived payload. Unknown/changed
   * records and all stat/read failures retain the original fail-closed path. */
  private refreshActiveIndex(verify = false): Promise<void> {
    // Watch notifications are advisory. A missing event must never authorize a
    // destructive operation or let a new turn miss a shared legacy checkpoint.
    if (this.discovery) {
      if (!verify) return this.discovery;
      return this.discovery.then(() => this.refreshActiveIndex(true));
    }
    const refresh = async () => {
      const startedAt = monotonicNow();
      // Other sessions may keep writing. A verification waits for a quiet moment before it refuses.
      for (let pass = 0; pass < 3 || (verify && elapsedSince(startedAt) < VERIFY_WAIT_MS); pass++) {
        if (pass >= 3) await delay(25);
        if (
          (!verify || pass > 0) &&
          this.watchReady &&
          !this.watchNeedsFullScan &&
          this.activeWatcher
        ) {
          const handled = await this.runIncrementalActiveIndexPass();
          if (!handled) {
            await this.runFullActiveIndexScan();
          }
        } else {
          await this.runFullActiveIndexScan();
        }
        // If watcher observed mutations while this pass was running, drain them before
        // resolving any coalesced callers so no concurrent change is skipped.
        if (!this.watchReady || (!this.watchNeedsFullScan && this.watchDirtySessions.size === 0)) {
          return;
        }
      }
      if (verify) throw new Error("Checkpoint manifests changed during overlap verification");
    };
    const result = refresh();
    this.discovery = result;
    void result
      .finally(() => {
        if (this.discovery === result) this.discovery = undefined;
      })
      .catch(() => {});
    return result;
  }
  private async activeCandidates(
    session: string,
    cwd: string,
    verify = true,
    includeLeases = true,
  ): Promise<string[]> {
    await this.refreshActiveIndex(verify);
    const candidates = new Set([
      ...[...this.legacyActive].filter(([, root]) => overlap(cwd, root)).map(([id]) => id),
      ...(includeLeases ? await this.leases.sessions("host", cwd) : []),
    ]);
    candidates.delete(session);
    return [...candidates];
  }
  private async hasActiveOverlap(
    session: string,
    cwd: string,
    verify = true,
    includeLeases = true,
  ): Promise<boolean> {
    for (const other of await this.activeCandidates(session, cwd, verify, includeLeases)) {
      const record = await this.loadReadOnly(other);
      if (!record?.active) {
        this.legacyActive.delete(other);
        continue;
      }
      if (overlap(cwd, record.cwd)) return true;
    }
    return false;
  }
  private async snapshotInputs(cwd: string): Promise<SnapshotPrecomputed> {
    const [config, probe, root, excludes] = await Promise.allSettled([
      snapshotConfig(cwd, git),
      snapshotRepo(cwd, git),
      this.fileHistory.isHostOwned(cwd, ""),
      this.fileHistory.hostOwnedWithin(cwd),
    ]);
    if (config.status === "rejected") throw config.reason;
    if (config.value.sparseCheckout)
      throw new Error("Workspace checkpoints are unavailable for sparse checkouts");
    if (probe.status === "rejected") throw probe.reason;
    if (root.status === "rejected") throw root.reason;
    if (excludes.status === "rejected") throw excludes.reason;
    return {
      config: config.value,
      probe: probe.value,
      hostOwnedRoot: root.value,
      hostOwnedExcludes: excludes.value,
    };
  }
  /**
   * Adds the whole checkout to a private index while `git status` still runs, so a turn in a
   * folder with changes waits for two Git steps in a row instead of three. Only for an index that
   * already equals `HEAD`; `undefined` leaves the work to `snapshot`.
   */
  private async addBesideStatus(
    cwd: string,
    session: string,
    { config, probe, hostOwnedRoot, hostOwnedExcludes }: SnapshotPrecomputed,
  ): Promise<string | undefined> {
    if (config.sparseCheckout || config.splitIndex || hostOwnedRoot || !probe?.hasHead)
      return undefined;
    await mkdir(this.dir(session), { recursive: true });
    const index = join(this.dir(session), `index-${randomUUID()}`);
    try {
      const copied = await copySeededIndexDetailed(probe.realIndexPath, index, probe.headTreeOid);
      if (copied.seeded && copied.matchesHeadTree) {
        await addCheckout(cwd, index, hostOwnedExcludes);
        return index;
      }
    } catch {
      // `snapshot` runs the same command again and reports its failure.
    }
    await removeIndex(index);
    return undefined;
  }
  private async snapshot(
    cwd: string,
    session: string,
    turn: string,
    phase: string,
    precomputed?: SnapshotPrecomputed,
  ) {
    const { config, probe, hostOwnedRoot, hostOwnedExcludes } =
      precomputed ?? (await this.snapshotInputs(cwd));
    if (config.sparseCheckout)
      throw new Error("Workspace checkpoints are unavailable for sparse checkouts");

    const refName = `refs/bycoda/checkpoints/${session}/${turn}/${phase}`;
    if (hostOwnedRoot && probe?.hasHead) {
      await writeCheckpointRef(cwd, refName, probe.headTreeOid, git);
      return probe.headTreeOid;
    }

    const status = precomputed?.status;
    const isRootWithoutExcludes =
      Boolean(status) && status!.prefix === "" && hostOwnedExcludes.length === 0;
    if (
      !hostOwnedRoot &&
      isRootWithoutExcludes &&
      probe?.hasHead &&
      !config.splitIndex &&
      status!.paths.length === 0 &&
      !status!.hasStagedChanges &&
      status!.indexSigBefore !== undefined &&
      (await verifyCleanIndexUnchanged(
        probe.realIndexPath,
        probe.headTreeOid,
        status!.indexSigBefore,
      ).catch(() => false))
    ) {
      await writeCheckpointRef(cwd, refName, probe.headTreeOid, git);
      return probe.headTreeOid;
    }

    if (
      isRootWithoutExcludes &&
      probe?.hasHead &&
      !config.splitIndex &&
      !status!.hasStagedChanges &&
      !status!.hasTrailingSlashEntry &&
      status!.indexSigBefore !== undefined &&
      status!.paths.length > 0 &&
      status!.paths.length <= MAX_FILES
    ) {
      const tree = await writeCheckoutTree({
        cwd,
        headTreeOid: probe.headTreeOid,
        realIndexPath: probe.realIndexPath,
        config,
        indexSig: status!.indexSigBefore,
        paths: status!.paths,
      }).catch(() => undefined);
      if (tree) {
        this.gitAddRoots.delete(cwd);
        await writeCheckpointRef(cwd, refName, tree, git);
        return tree;
      }
    }
    // The next turn here starts Git's own add early, beside its status.
    if (status?.paths.length) {
      this.gitAddRoots.add(cwd);
      if (this.gitAddRoots.size > GIT_ADD_ROOT_LIMIT)
        this.gitAddRoots.delete(this.gitAddRoots.values().next().value!);
    } else if (status) this.gitAddRoots.delete(cwd);

    const addedIndex = await precomputed?.addedIndex;
    if (addedIndex) {
      const tree = (await git(cwd, ["write-tree"], addedIndex)).toString().trim();
      await writeCheckpointRef(cwd, refName, tree, git);
      return tree;
    }

    await mkdir(this.dir(session), { recursive: true });
    const index = join(this.dir(session), `index-${randomUUID()}`);
    try {
      let seedResult = { seeded: false, matchesHeadTree: false, provenNoStagedChanges: false };
      if (probe?.hasHead) {
        seedResult = await seedIndex(
          cwd,
          index,
          {
            splitIndex: config.splitIndex,
            realIndexPath: probe.realIndexPath,
            headTreeOid: probe.headTreeOid,
          },
          isRootWithoutExcludes && !status!.hasStagedChanges && status!.indexSigBefore !== undefined
            ? (copied) => !copied.hasIntentToAdd && copied.indexSig === status!.indexSigBefore
            : undefined,
        );
        if (!seedResult.seeded) {
          await rm(index, { force: true });
          await git(cwd, ["read-tree", "HEAD"], index);
        }
      }
      // Host storage inside the checkout (database, sidecars, attachments, checkpoint data)
      // stays out of the private tree; a checkout inside Host storage adds nothing.
      if (!hostOwnedRoot) {
        const canTargetAdd =
          seedResult.seeded &&
          (seedResult.matchesHeadTree || seedResult.provenNoStagedChanges) &&
          isRootWithoutExcludes &&
          !status!.hasStagedChanges &&
          !status!.hasTrailingSlashEntry &&
          status!.paths.length > 0 &&
          status!.paths.length <= MAX_FILES;
        let added = false;
        if (canTargetAdd) {
          try {
            const paths = status!.paths;
            if (
              paths.length <= ADD_ARGV_MAX_PATHS &&
              paths.reduce((sum, p) => sum + p.length + 1, 0) <= ADD_ARGV_MAX_CHARS
            ) {
              await git(cwd, ["add", "-A", "--", ...paths], index);
            } else {
              // Keep the verified status scope without another full directory walk
              // when literal paths would exceed the command-line budget.
              await git(
                cwd,
                ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
                index,
                paths.join("\0") + "\0",
              );
            }
            added = true;
          } catch {
            // Fall back to full scan if a reported untracked path vanished or changed before add.
            added = false;
          }
        }
        if (!added) await addCheckout(cwd, index, hostOwnedExcludes);
      }
      const tree = (await git(cwd, ["write-tree"], index)).toString().trim();
      await writeCheckpointRef(cwd, refName, tree, git);
      return tree;
    } finally {
      await removeIndex(index);
    }
  }
  /** Lenient reads skip symlinks, submodules and nested repositories; Git trees still capture them. */
  private async readAfter(abs: string): Promise<{ rawAfter?: string; tooLarge?: boolean }> {
    try {
      const meta = await lstat(abs);
      if (!meta.isFile() || meta.isSymbolicLink()) return {};
      if (meta.size > MAX_BYTES) return { tooLarge: true };
      const bytes = await readFile(abs);
      return bytes.length > MAX_BYTES ? { tooLarge: true } : { rawAfter: bytes.toString("base64") };
    } catch (e) {
      if (isMissing(e)) return {};
      throw e;
    }
  }
  /** Resolves with the reason when the turn runs without a complete baseline for its message. */
  begin(
    session: string,
    cwd: string,
    turn: string,
    userBlockId = turn,
    options?: { retryScan?: boolean },
  ): Promise<string | undefined> {
    id(session);
    id(turn);
    let addedIndex: Promise<string | undefined> | undefined;
    const run = async ({ previous: queuedPrevious, waited, timings }: QueueContext) => {
      cwd = await realpath(cwd);
      const old = waited ? await this.load(session) : queuedPrevious;
      if (old?.active?.id === turn && old.cwd === cwd) {
        if (old.error) throw new Error(old.error);
        return this.fileHistory.baselineFailure(session, turn);
      }
      let previous = old;
      if (old?.active) {
        const { id: unfinished } = old.active;
        await withGitDeadline(undefined, () =>
          this.finishNow(session, old.cwd, unfinished, true, old),
        ).catch(() => undefined);
        previous = await this.load(session);
      }
      const shared = await this.leases.publish(session, turn, cwd).catch((e) => {
        throw new Error(`checkpoint-coordination: ${errorText(e)}`);
      });
      const isGit = await hasGit(cwd);
      if (!isGit) {
        const fhAt = monotonicNow();
        await this.fileHistory.begin(session, cwd, turn, userBlockId, undefined, options);
        if (timings) timings.fileHistoryMs = (timings.fileHistoryMs ?? 0) + elapsedSince(fhAt);
        if (previous?.cwd === cwd) await this.retireResolved(session, previous);
        const owned =
          previous?.cwd === cwd && Object.keys(previous.files).length > 0 ? previous : undefined;
        const record: Record = {
          cwd,
          head: owned ? owned.head : null,
          noGit: true,
          shared: shared || (owned?.shared ?? false),
          files: owned?.files ?? Object.create(null),
          active: { id: turn, tree: "", dirty: Object.create(null), modes: Object.create(null) },
        };
        // A turn whose capture failed left changes unrecorded. The error clears with this
        // record, so the files carried forward must not read as a complete checkpoint.
        if (owned?.error)
          for (const pair of Object.values(record.files) as Pair[]) {
            pair.exact = false;
            pair.uncaptured ??= `an earlier turn's checkpoint failed (${owned.error})`;
          }
        const saveAt = monotonicNow();
        await this.save(session, record);
        if (timings) timings.saveMs = (timings.saveMs ?? 0) + elapsedSince(saveAt);
        return this.fileHistory.baselineFailure(session, turn);
      }

      // Overlap read-only Git repo config/probe with fileHistory.begin() to eliminate redundant
      // `rev-parse` and `status` processes while keeping file-history startup errors unchanged.
      const [hostOwnedRoot, hostOwnedExcludes] = await Promise.all([
        this.fileHistory.isHostOwned(cwd, ""),
        this.fileHistory.hostOwnedWithin(cwd),
      ]);
      const configPromise = snapshotConfig(cwd, git).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      const probePromise = snapshotRepo(cwd, git).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      const reuseOut: FileRevertBeginReuse = {};
      // A folder without changes needs no `add` at all, so only start early where the last
      // turn found some.
      if (this.gitAddRoots.has(cwd)) {
        addedIndex = Promise.all([configPromise, probePromise]).then(([config, probe]) =>
          config.ok && probe.ok
            ? this.addBesideStatus(cwd, session, {
                config: config.value,
                probe: probe.value,
                hostOwnedRoot,
                hostOwnedExcludes,
              })
            : undefined,
        );
        void addedIndex.catch(() => undefined);
      }
      let earlyPhase:
        | Promise<{
            record: Record;
            owned: Record | undefined;
            knownHead: string | null | undefined;
            overlapSettled: PromiseSettledResult<boolean>;
            snapshotSettled: PromiseSettledResult<string>;
          }>
        | undefined;

      const runOverlapAndSnapshot = async (status?: FileRevertGitStatusSummary) => {
        const probeAt = monotonicNow();
        const [configSettled, probeSettled] = await Promise.all([configPromise, probePromise]);
        if (timings) timings.probeMs = (timings.probeMs ?? 0) + elapsedSince(probeAt);
        const knownHead = probeSettled.ok ? probeSettled.value.headOid : undefined;
        if (previous?.cwd === cwd) {
          await this.retireResolved(session, previous, undefined, knownHead);
        }
        const owned =
          previous?.cwd === cwd && Object.keys(previous.files).length > 0 ? previous : undefined;
        const record: Record = {
          cwd,
          head: owned ? owned.head : (knownHead ?? null),
          noGit: false,
          shared: shared || (owned?.shared ?? false),
          files: owned?.files ?? Object.create(null),
          active: { id: turn, tree: "", dirty: Object.create(null), modes: Object.create(null) },
        };
        // A turn whose capture failed left changes unrecorded. The error clears with this
        // record, so the files carried forward must not read as a complete checkpoint.
        if (owned?.error)
          for (const pair of Object.values(record.files) as Pair[]) {
            pair.exact = false;
            pair.uncaptured ??= `an earlier turn's checkpoint failed (${owned.error})`;
          }
        const save1At = monotonicNow();
        await this.save(session, record);
        if (timings) timings.saveMs = (timings.saveMs ?? 0) + elapsedSince(save1At);

        const overlapTask = (async () => {
          const started = monotonicNow();
          let markedShared = false;
          try {
            for (const other of await this.activeCandidates(session, cwd)) {
              const cachedSummary = await this.cachedSummaryFor(other);
              if (cachedSummary) {
                if (!cachedSummary.activeId) {
                  this.legacyActive.delete(other);
                  continue;
                }
                if (!overlap(cwd, cachedSummary.cwd)) continue;
                markedShared = true;
                if (cachedSummary.shared) continue;
              }
              const active = await this.load(other);
              if (!active?.active) {
                this.legacyActive.delete(other);
                continue;
              }
              if (!overlap(cwd, active.cwd)) continue;
              markedShared = true;
              if (!active.shared) {
                active.shared = true;
                await this.save(other, active);
              }
            }
            return markedShared;
          } finally {
            if (timings) timings.overlapMs = (timings.overlapMs ?? 0) + elapsedSince(started);
          }
        })();

        const snapshotTask = (async () => {
          const started = monotonicNow();
          try {
            if (!configSettled.ok) throw configSettled.error;
            if (!probeSettled.ok) throw probeSettled.error;
            return await this.snapshot(cwd, session, turn, "before", {
              config: configSettled.value,
              probe: probeSettled.value,
              hostOwnedRoot,
              hostOwnedExcludes,
              status,
              addedIndex,
            });
          } finally {
            if (timings) timings.snapshotMs = (timings.snapshotMs ?? 0) + elapsedSince(started);
          }
        })();

        const [overlapSettled, snapshotSettled] = await Promise.allSettled([
          overlapTask,
          snapshotTask,
        ]);
        return { record, owned, knownHead, overlapSettled, snapshotSettled };
      };

      const fhAt = monotonicNow();
      await this.fileHistory.begin(session, cwd, turn, userBlockId, undefined, {
        ...options,
        hostOwnedExcludes,
        reuseOut,
        // Once `readGitWorkspaceSnapshot` finishes (after file-history stub persistence),
        // run record save + overlap check + Git tree snapshot concurrently with `scanStat`.
        onGitSnapshotReady: (status) => {
          earlyPhase = runOverlapAndSnapshot(status);
          void earlyPhase.catch(() => undefined);
        },
      });
      if (timings) timings.fileHistoryMs = (timings.fileHistoryMs ?? 0) + elapsedSince(fhAt);

      const baselineTask = (async () => {
        const started = monotonicNow();
        try {
          const paths = hostOwnedRoot
            ? []
            : reuseOut.gitStatus
              ? reuseOut.gitStatus.paths
              : await discoverBeginGitPaths(cwd, git, async () => hostOwnedExcludes);
          // The private tree below captures every dirty file. Exact bytes are an extra kept
          // within the existing bounds; past them the baseline degrades instead of failing:
          // later edits to a file without recorded bytes are listed but never undoable.
          return await captureBeginDirtyBaseline({
            cwd,
            paths,
            maxFiles: MAX_FILES,
            maxBytes: MAX_BYTES,
            maxBaselineBytes: MAX_BASELINE_BYTES,
            isHostOwned: (dir, path) => this.fileHistory.isHostOwned(dir, path),
            prefetched: reuseOut.baseline,
          });
        } finally {
          if (timings) timings.baselineMs = (timings.baselineMs ?? 0) + elapsedSince(started);
        }
      })();

      const [phaseResult, baselineSettled] = await Promise.all([
        earlyPhase ?? runOverlapAndSnapshot(reuseOut.gitStatus),
        baselineTask.then(
          (value) => ({ status: "fulfilled" as const, value }),
          (reason: unknown) => ({ status: "rejected" as const, reason }),
        ),
      ]);
      const { record, owned, knownHead, overlapSettled, snapshotSettled } = phaseResult;
      try {
        if (overlapSettled.status === "fulfilled" && overlapSettled.value) {
          record.shared = true;
        }
        if (overlapSettled.status === "rejected") throw overlapSettled.reason;
        if (baselineSettled.status === "rejected") throw baselineSettled.reason;
        if (snapshotSettled.status === "rejected") throw snapshotSettled.reason;

        const baseline = baselineSettled.value;
        record.active!.dirty = baseline.dirty;
        record.active!.modes = baseline.modes;
        if (baseline.reason) {
          record.active!.partial = {
            reason: baseline.reason,
            base: owned ? (knownHead ?? (await head(cwd))) : record.head,
          };
        }
        record.active!.tree = snapshotSettled.value;
      } catch (e) {
        record.error = errorText(e);
      }
      const save2At = monotonicNow();
      await this.save(session, record);
      if (timings) timings.saveMs = (timings.saveMs ?? 0) + elapsedSince(save2At);
      if (record.error) throw new Error(record.error);
      return this.fileHistory.baselineFailure(session, turn);
    };
    return this.queue(
      session,
      [cwd],
      (context) => withGitDeadline(BEGIN_GIT_MS, () => run(context)),
      true,
      "exclusive",
      "begin",
    ).finally(async () => {
      const index = await addedIndex?.catch(() => undefined);
      if (index) await removeIndex(index);
    });
  }
  finish(session: string, cwd: string, turn: string, interrupted = false) {
    return this.queue(
      session,
      [cwd],
      ({ previous, waited, timings }) =>
        this.finishNow(session, cwd, turn, interrupted, waited ? undefined : previous, timings),
      true,
      "exclusive",
      "finish",
    );
  }
  claim(session: string, cwd: string, turn: string, paths: string[]) {
    return this.queue(session, [cwd], async () => {
      await this.fileHistory.claim(session, cwd, turn, paths);
      // File history needs each new image. The manifest only stores membership.
      const summary = await this.cachedSummaryFor(session);
      const record = summary ? undefined : await this.load(session);
      const root = summary?.cwd ?? record?.cwd;
      if (
        !root ||
        (summary?.activeId ?? record?.active?.id) !== turn ||
        root !== (await realpath(cwd))
      )
        return;
      const normalized: string[] = [];
      for (const path of paths) {
        let absolute: string;
        try {
          absolute = await safeGitPath(root, path);
        } catch (error) {
          if (isUnrevertablePathError(error)) continue;
          throw error;
        }
        normalized.push(relative(root, absolute).replace(/\\/g, "/"));
      }
      if (normalized.every((path) => summary?.recentClaims?.has(path))) return;
      const current = record ?? (await this.load(session));
      if (!current?.active || current.active.id !== turn || current.cwd !== root) return;
      const claimed = new Set(current.active.claimed);
      const before = claimed.size;
      for (const path of normalized) claimed.add(path);
      if (claimed.size === before) return;
      current.active.claimed = [...claimed];
      await this.save(session, current);
    });
  }
  private async finishNow(
    session: string,
    cwd: string,
    turn: string,
    interrupted: boolean,
    preloaded?: Record,
    timings?: StageTimings,
  ) {
    const record = preloaded ?? (await this.load(session));
    if (!record?.active || record.active.id !== turn || record.cwd !== (await realpath(cwd))) {
      await this.leases.release(session, turn);
      return;
    }
    const ambiguous = await this.leases.shared(session, turn);
    record.shared ||= ambiguous;
    record.shared ||= interrupted;
    // List while capturing. Only remove old refs once the new manifest is durable.
    const obsoleteRefs =
      !record.noGit && record.active.tree
        ? checkpointRefDeletes(record.cwd, session, turn).catch(() => "")
        : undefined;
    try {
      const gitBefore = new Map<string, { oid: string; raw?: string }>();
      // Only read repository metadata in parallel. Drain both tasks before releasing
      // the overlap gate, and never stage files or publish a ref if history failed.
      const historyAt = monotonicNow();
      const [history, inputs] = await Promise.allSettled([
        this.fileHistory.finish(session, cwd, turn, ambiguous, false, gitBefore).finally(() => {
          if (timings) timings.fileHistoryMs = elapsedSince(historyAt);
        }),
        !record.noGit && record.active.tree ? this.snapshotInputs(record.cwd) : undefined,
      ]);
      if (history.status === "rejected") throw history.reason;
      if (inputs.status === "rejected") throw inputs.reason;
      if (record.noGit) {
        record.shared ||= await this.leases.shared(session, turn);
        record.settledTurnId = turn;
        delete record.active;
        await this.save(session, record);
        await this.leases.release(session, turn);
        return;
      }
      if (!record.active.tree) throw new Error(record.error || "Missing turn baseline");
      const snapshotAt = monotonicNow();
      const after = await this.snapshot(record.cwd, session, turn, "after", inputs.value);
      if (timings) timings.snapshotMs = elapsedSince(snapshotAt);
      const entries: { path: string; fields: string[] }[] = [];
      if (after !== record.active.tree) {
        const raw = (
          await git(record.cwd, [
            "diff",
            "--relative",
            "--raw",
            "--no-abbrev",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "-z",
            record.active.tree,
            after,
            "--",
            ".",
          ])
        )
          .toString()
          .split("\0");
        const changed = Math.floor(raw.length / 2);
        if (changed > MAX_FILES)
          throw new Error(
            `Too many changed files for checkpoint: ${changed} files changed in one turn, the limit is ${MAX_FILES}. ` +
              "Ignore generated directories or split the work into smaller turns.",
          );
        const claimed = record.active.claimed?.length ? new Set(record.active.claimed) : undefined;
        for (let i = 0; i + 1 < raw.length; i += 2) {
          const path = raw[i + 1];
          if ((ambiguous || claimed) && !claimed?.has(path)) continue;
          entries.push({ path, fields: raw[i].replace(/^:/, "").split(" ") });
        }
      }
      // Stage into a copy: a failure must not leave a partial delta that the next
      // turn would carry forward as if it were the whole checkpoint.
      const files: Record["files"] = Object.assign(Object.create(null), record.files);
      if (entries.length) {
        const blob = (mode: string, oid: string): Blob =>
          mode === "000000" ? null : { mode, oid };
        // Without exact baseline bytes, a file that was already dirty cannot be restored exactly.
        const partial = record.active.partial;
        const dirtyCheckPaths = partial
          ? entries
              .filter(
                ({ path, fields }) =>
                  !record.files[path] &&
                  record.active!.dirty[path] === undefined &&
                  fields[0] !== "000000",
              )
              .map(({ path }) => path)
          : [];
        const unrecorded =
          partial && dirtyCheckPaths.length
            ? await dirtyAtBegin(record.cwd, partial.base, record.active.tree, dirtyCheckPaths)
            : new Set<string>();
        const validated: (
          | { path: string; before: Blob; next: Blob; rawAfter?: string; tooLarge?: boolean }
          | undefined
        )[] = [];
        await forEachConcurrent(entries, 16, async ({ path, fields }, index) => {
          const abs = await safeGitPath(record.cwd, path);
          // Host storage in the checkout is never read in this process or restored.
          if (await this.fileHistory.isHostOwned(record.cwd, path)) return;
          const next = blob(fields[1], fields[3]);
          const old = files[path];
          validated[index] = {
            path,
            before: blob(fields[0], fields[2]),
            next,
            ...(old && same(old.before, next) ? undefined : await this.readAfter(abs)),
          };
        });
        const gitBeforeTargets: CheckpointBlobTarget[] = [];
        for (const item of validated) {
          if (!item) continue;
          const old = files[item.path];
          if (
            !old &&
            record.active.dirty[item.path] === undefined &&
            !unrecorded.has(item.path) &&
            item.before &&
            item.before.mode !== "160000"
          ) {
            // File history just read clean baselines. Reuse only the same path
            // and blob from this turn, preserving the original on-disk EOLs.
            if (gitBefore.get(item.path)?.oid === item.before.oid) continue;
            gitBeforeTargets.push({
              path: item.path,
              oid: item.before.oid,
              mode: item.before.mode,
            });
          }
        }
        let prefixLookup: Promise<string> | undefined;
        const prefix = () => (prefixLookup ??= repositoryPrefix(record.cwd));
        const beforeResults = gitBeforeTargets.length
          ? await readCheckpointBeforeBlobs(record.cwd, gitBeforeTargets, MAX_BYTES, prefix)
          : undefined;
        for (const item of validated) {
          if (!item) continue;
          const { path, before, next } = item;
          const old = files[path];
          if (old && same(old.before, next)) {
            delete files[path];
            continue;
          }
          let uncaptured = old?.uncaptured;
          let rawBefore = old?.rawBefore;
          if (!old) {
            rawBefore = record.active.dirty[path];
            if (rawBefore === undefined) {
              if (unrecorded.has(path))
                uncaptured = `its original bytes were not recorded because ${partial!.reason}`;
              else if (!before) rawBefore = "";
              else if (before.mode === "160000")
                rawBefore = Buffer.from(`Subproject commit ${before.oid}\n`).toString("base64");
              else if (gitBefore.get(path)?.oid === before.oid) {
                rawBefore = gitBefore.get(path)?.raw;
                if (rawBefore === undefined)
                  uncaptured = "its original bytes could not be verified";
              } else {
                const loaded = beforeResults?.get(path);
                if (!loaded) throw new Error(`Missing checkpoint baseline blob for ${path}`);
                if (loaded.tooLarge) {
                  uncaptured = UNCAPTURED_LARGE;
                  rawBefore = undefined;
                } else rawBefore = loaded.bytes.toString("base64");
              }
            }
          }
          if (item.tooLarge) uncaptured ??= UNCAPTURED_LARGE;
          files[path] = {
            before: old ? old.before : before,
            after: next,
            modeBefore: old
              ? old.modeBefore
              : (record.active.modes?.[path] ?? (before?.mode === "100755" ? 0o755 : 0o644)),
            rawBefore,
            rawAfter: item.rawAfter,
            exact: !uncaptured && (!old || (old.exact && same(old.after, before))),
            ...(uncaptured ? { uncaptured } : {}),
          };
          if (same(files[path].before, next)) delete files[path];
        }
      }
      if (Object.keys(files).length > MAX_FILES)
        throw new Error(
          `Too many session-owned files for checkpoint: ${Object.keys(files).length} files, the limit is ${MAX_FILES}. ` +
            "Keep or undo the earlier changes, then retry.",
        );
      record.files = files;
      delete record.error;
    } catch (e) {
      record.error = errorText(e);
    }
    record.shared ||= await this.leases.shared(session, turn);
    record.settledTurnId = turn;
    delete record.active;
    const saveAt = monotonicNow();
    await this.save(session, record);
    if (timings) timings.saveMs = elapsedSince(saveAt);
    await this.leases.release(session, turn);
    // Each turn's refs keep its trees from GC. Captured contents make earlier
    // turns' trees unnecessary, unless an entry (a symlink or submodule) still
    // points at a blob without raw contents; then they are all kept.
    const blobOnly = Object.values(record.files).some(
      (pair) =>
        (pair.before && pair.rawBefore === undefined) ||
        (pair.after && pair.rawAfter === undefined),
    );
    if (!record.error && !blobOnly && obsoleteRefs)
      await dropCheckpointRefs(record.cwd, await obsoleteRefs).catch(() => undefined);
    if (record.error) throw new Error(record.error);
  }
  private async throwIfCheckpointError(record: Record): Promise<void> {
    // The bracketed codes are typed markers the review card reads; keep the legacy text before them.
    if (!record.error) return;
    // Trusted since: the turn stays unrecorded, but there is nothing left to trust.
    if (refusedByOwnership(record.error))
      await git(record.cwd, ["rev-parse", "--git-dir"]).catch((error: unknown) => {
        if (refusedByOwnership(error)) throw new CheckpointUntrusted();
      });
    throw new Error(`Workspace checkpoint failed: ${record.error} [CHECKPOINT_FAILED]`);
  }
  private async matchingWithHead(
    session: string,
    cwd: string,
    fresh = false,
  ): Promise<{ record: Record; currentHead: string | null | undefined } | undefined> {
    const record = fresh ? await this.load(session) : await this.loadReadOnly(session);
    if (!record || record.cwd !== (await realpath(cwd))) return;
    await this.throwIfCheckpointError(record);
    if (record.active)
      throw new Error("Workspace checkpoint is still recording this turn [CHECKPOINT_RECORDING]");
    const currentHead = await this.retireResolved(session, record);
    return { record, currentHead };
  }
  private async matching(session: string, cwd: string) {
    return (await this.matchingWithHead(session, cwd))?.record;
  }
  private async inspectRetirementState(
    cwd: string,
    commit: string,
    recorded: [string, Pair][],
    signal?: AbortSignal,
  ): Promise<{ pending: Set<string>; entries: Map<string, Blob> }> {
    const dirVerified = new Map<string, Promise<void>>([[cwd, Promise.resolve()]]);
    await forEachConcurrent(recorded, 16, async ([path]) => {
      signal?.throwIfAborted();
      await verifyGitPath(cwd, path, dirVerified);
    });
    const recordedPaths = recorded.map(([path]) => path);
    const pathBatches = batchGitPathspecs(
      recordedPaths,
      RETIRE_PATHSPEC_MAX_PATHS,
      RETIRE_PATHSPEC_MAX_CHARS,
    );
    // Scope diff and untracked scans to recorded paths so status does not scan the entire
    // repository on every read after HEAD moves; fall back to "." for very large checkpoints.
    const scopeBatches =
      recordedPaths.every((path) => path.length > 0) &&
      pathBatches.length <= RETIRE_SCOPED_MAX_BATCHES
        ? pathBatches
        : [["."]];
    const [trackedOutputs, otherOutputs, entries] = await Promise.all([
      Promise.all(
        scopeBatches.map((batch) =>
          git(
            cwd,
            [
              "diff",
              "--no-ext-diff",
              "--no-textconv",
              "--no-renames",
              "--relative",
              "--name-only",
              "-z",
              commit,
              "--",
              ...batch,
            ],
            undefined,
            undefined,
            false,
            signal,
          ),
        ),
      ),
      Promise.all(
        scopeBatches.map((batch) =>
          git(
            cwd,
            ["ls-files", "--others", "--exclude-standard", "-z", "--", ...batch],
            undefined,
            undefined,
            false,
            signal,
          ),
        ),
      ),
      committedEntries(cwd, commit, recordedPaths, signal),
    ]);
    const pending = new Set<string>();
    for (const out of trackedOutputs)
      for (const path of out.toString().split("\0")) if (path) pending.add(path);
    for (const out of otherOutputs)
      for (const path of out.toString().split("\0")) if (path) pending.add(path);
    return { pending, entries };
  }
  private async retireResolved(
    session: string,
    record: Record,
    signal?: AbortSignal,
    knownHead?: string | null,
  ): Promise<string | null | undefined> {
    if (record.noGit || record.active || !Object.keys(record.files).length) return undefined;
    const recorded = Object.entries(record.files);
    let currentHead: string | null;
    let inspected: { pending: Set<string>; entries: Map<string, Blob> } | undefined;
    if (knownHead !== undefined) {
      currentHead = knownHead;
      if (!currentHead || currentHead === record.head) return currentHead;
    } else {
      // Overlap authoritative `git rev-parse --verify HEAD` with scoped retirement probes when
      // the loose ref already indicates HEAD moved, saving a full sequential Git round-trip
      // while keeping Git's ownership, ref-resolution, and abort semantics authoritative.
      const headPromise = head(record.cwd, signal);
      void headPromise.catch(() => undefined);
      const fastHead = await resolveGitHeadFast(record.cwd);
      let specController: AbortController | undefined;
      let onParentAbort: (() => void) | undefined;
      let speculative:
        | Promise<
            | { ok: true; value: { pending: Set<string>; entries: Map<string, Blob> } }
            | { ok: false; error: unknown }
          >
        | undefined;
      let consumed = false;
      try {
        if (fastHead && fastHead !== record.head && !signal?.aborted) {
          specController = new AbortController();
          onParentAbort = () => specController?.abort(signal?.reason);
          signal?.addEventListener("abort", onParentAbort, { once: true });
          speculative = this.inspectRetirementState(
            record.cwd,
            fastHead,
            recorded,
            specController.signal,
          ).then(
            (value) => ({ ok: true as const, value }),
            (error: unknown) => ({ ok: false as const, error }),
          );
        }
        currentHead = await headPromise;
        if (!currentHead || currentHead === record.head) return currentHead;
        if (speculative && currentHead === fastHead) {
          consumed = true;
          const settled = await speculative;
          if (!settled.ok) throw settled.error;
          inspected = settled.value;
        }
      } finally {
        if (onParentAbort) signal?.removeEventListener("abort", onParentAbort);
        if (speculative && !consumed) {
          specController?.abort();
          await speculative;
        }
      }
    }
    // Include staged and unstaged changes. Only checkpoint membership changes;
    // the real index and working files remain untouched.
    const { pending, entries } =
      inspected ?? (await this.inspectRetirementState(record.cwd, currentHead, recorded, signal));
    const resolved: string[] = [];
    for (const [path, pair] of recorded) {
      const committed = entries.get(path) ?? null;
      if (same(pair.after, committed) || (!pending.has(path) && (pair.before || committed)))
        resolved.push(path);
    }
    if (!resolved.length || (await head(record.cwd, signal)) !== currentHead) return currentHead;
    signal?.throwIfAborted();
    this.recordSignatures.delete(record);
    this.tokenCache.delete(record);
    this.clearSessionDerivedCaches(session);
    this.dropCachedRecord(session);
    for (const path of resolved) delete record.files[path];
    await this.save(session, record);
    return currentHead;
  }
  private async restorable(
    record: Record,
    path: string,
    pair: Pair,
    dirVerified?: Map<string, Promise<void>>,
    expectedAfter?: Buffer,
  ) {
    if (
      !pair.exact ||
      [pair.before, pair.after].some((blob) => blob && !["100644", "100755"].includes(blob.mode))
    )
      return false;
    try {
      let abs: string;
      if (dirVerified) {
        if (typeof path !== "string" || path.split(/[\\/]/).includes("..")) return false;
        abs = workspacePath(record.cwd, path);
      } else {
        abs = await safeGitPath(record.cwd, path);
      }
      if (await this.fileHistory.isHostOwned(record.cwd, path)) return false;
      const meta = await lstat(abs).catch((e: NodeJS.ErrnoException) => {
        if (isMissing(e)) return undefined;
        throw e;
      });
      if (!meta) {
        if (dirVerified) await verifyExistingAncestor(record.cwd, dirname(abs), dirVerified);
        return pair.rawAfter === undefined && !pair.after;
      }
      if (!meta.isFile() || meta.isSymbolicLink() || meta.size > MAX_BYTES) return false;
      if (pair.rawAfter === undefined || !pair.after) return false;
      if (process.platform !== "win32") {
        const mode = meta.mode & 0o111 ? "100755" : "100644";
        if (mode !== pair.after.mode) return false;
      }
      const expectedSize = expectedAfter
        ? expectedAfter.length
        : base64DecodedLength(pair.rawAfter);
      if (meta.size !== expectedSize) return false;
      if (dirVerified) await verifyDirectory(record.cwd, dirname(abs), dirVerified);
      const current = await readFile(abs);
      return Buffer.compare(current, expectedAfter ?? Buffer.from(pair.rawAfter, "base64")) === 0;
    } catch {
      return false;
    }
  }
  status(
    session: string,
    cwd: string,
    authorityGeneration?: number,
    signal?: AbortSignal,
  ): Promise<CheckpointStatus & { expectedCheckpoint?: string }> {
    const generation = fileRevertGeneration(authorityGeneration);
    if (signal?.aborted) return Promise.reject(signal.reason);
    let group = this.queuedStatuses.get(session);
    if (
      !group ||
      group.cwd !== cwd ||
      group.generation !== generation ||
      group.controller.signal.aborted
    ) {
      const controller = new AbortController();
      const pending = this.readStatus(session, cwd, generation, controller.signal);
      group = { cwd, generation, controller, pending, readers: 0 };
      this.queuedStatuses.set(session, group);
      const clear = () => {
        if (this.queuedStatuses.get(session) === group) this.queuedStatuses.delete(session);
      };
      void pending.then(clear, clear);
    }
    const shared = group;
    shared.readers++;
    return waitForCheckpoint(shared.pending, signal).finally(() => {
      if (--shared.readers === 0 && signal?.aborted) shared.controller.abort(signal.reason);
    });
  }
  private readStatus(
    session: string,
    cwd: string,
    generation: number | undefined,
    signal: AbortSignal,
  ) {
    const timings = this.createTimings("status");
    // Workspace RPCs finish their root checks in separate I/O callbacks. Batch for
    // up to 2 ms before sampling, overlapping any wait for the session queue.
    const ready = delay(2);
    const pending = this.serializeSession(session, timings, async (sessionQueueMs) => {
      timings.sessionQueueMs = sessionQueueMs;
      try {
        await ready;
        signal?.throwIfAborted();
        // Close admission before sampling authority, manifest, leases or HEAD.
        if (this.queuedStatuses.get(session)?.controller.signal === signal)
          this.queuedStatuses.delete(session);
        if (generation !== undefined)
          await assertFileRevertAuthority(this.authority, session, generation);
        const preReadAt = monotonicNow();
        const preRecord = await this.loadReadOnly(session);
        timings.readMs += elapsedSince(preReadAt);
        if (!preRecord) {
          timings.fastPath = true;
          this.finishTimings(timings, "ok");
          return { files: [] };
        }
        const canonicalCwd = await realpath(cwd);
        if (preRecord.cwd !== canonicalCwd) {
          timings.fastPath = true;
          this.finishTimings(timings, "ok");
          return { files: [] };
        }
        // A settled record (no active turn) is never written by another session, so
        // prior errors and empty checkpoints need not wait behind overlapping roots.
        if (!preRecord.active) {
          if (preRecord.error) {
            timings.fastPath = true;
            const computeAt = monotonicNow();
            try {
              await this.throwIfCheckpointError(preRecord);
            } finally {
              timings.computeMs += elapsedSince(computeAt);
            }
          }
          if (!Object.keys(preRecord.files).length) {
            timings.fastPath = true;
            const computeAt = monotonicNow();
            const expectedCheckpoint = await this.cachedCheckpointToken(preRecord, generation);
            timings.computeMs += elapsedSince(computeAt);
            this.finishTimings(timings, "ok");
            return { files: [], expectedCheckpoint };
          }
        }
        const result = await this.withOverlapGate(
          [canonicalCwd],
          "shared",
          async (waited) => {
            signal?.throwIfAborted();
            if (waited && generation !== undefined)
              await assertFileRevertAuthority(this.authority, session, generation);
            let record: Record | undefined = preRecord;
            if (waited) {
              const reloadAt = monotonicNow();
              record = await this.loadReadOnly(session);
              timings.readMs += elapsedSince(reloadAt);
              if (!record || record.cwd !== (await realpath(cwd))) return { files: [] };
            }
            const computeAt = monotonicNow();
            try {
              await this.throwIfCheckpointError(record);
              if (record.active)
                throw new Error(
                  "Workspace checkpoint is still recording this turn [CHECKPOINT_RECORDING]",
                );
              type Speculative<T> = { ok: true; value: T } | { ok: false; error: unknown };
              const settle = <T>(work: Promise<T>): Promise<Speculative<T>> =>
                work.then(
                  (value) => ({ ok: true as const, value }),
                  (error: unknown) => ({ ok: false as const, error }),
                );
              const hasEntries = Object.keys(record.files).length > 0;
              const warmWatcherClean =
                this.watchReady &&
                !this.watchNeedsFullScan &&
                Boolean(this.activeWatcher) &&
                this.watchDirtySessions.size === 0;
              // Run the lightweight lease check alongside HEAD resolution when the checkpoint
              // has files and is not already shared. Only run legacy active-index overlap
              // speculatively when the watcher is already warm and clean; on cold startup,
              // defer the O(N) manifest scan unless HEAD still matches and no lease is active.
              const leaseCheck =
                hasEntries && !record.shared ? settle(this.leases.active(record.cwd)) : undefined;
              const overlapCheck =
                hasEntries && !record.shared && warmWatcherClean
                  ? settle(this.hasActiveOverlap(session, record.cwd, false, false))
                  : undefined;
              const retireAt = monotonicNow();
              const currentHead = await this.retireResolved(session, record, signal);
              timings.retireMs = (timings.retireMs ?? 0) + elapsedSince(retireAt);
              const entries = Object.entries(record.files);
              if (!entries.length)
                return {
                  files: [],
                  expectedCheckpoint: await this.cachedCheckpointToken(record, generation),
                };
              const tokenPromise = this.cachedCheckpointToken(record, generation);
              void tokenPromise.catch(() => undefined);
              const resolvedHead =
                currentHead !== undefined ? currentHead : await head(record.cwd, signal);
              let safe = !record.shared && record.head === resolvedHead;
              if (safe) {
                const overlapAt = monotonicNow();
                try {
                  const leaseResult = leaseCheck
                    ? await leaseCheck
                    : await settle(this.leases.active(record.cwd));
                  if (!leaseResult.ok) throw leaseResult.error;
                  if (leaseResult.value) {
                    safe = false;
                  } else {
                    const overlapResult = overlapCheck
                      ? await overlapCheck
                      : await settle(this.hasActiveOverlap(session, record.cwd, false, false));
                    if (!overlapResult.ok) throw overlapResult.error;
                    safe = !overlapResult.value;
                  }
                } finally {
                  timings.overlapMs = (timings.overlapMs ?? 0) + elapsedSince(overlapAt);
                }
              }
              // Bounded concurrency keeps blob reads and fallback diffs from spawning all at once,
              // and one prefix lookup serves every file that still needs `git cat-file --filters`.
              let prefixLookup: Promise<string> | undefined;
              const prefix = () => (prefixLookup ??= repositoryPrefix(record.cwd, signal));
              const dirVerified = new Map<string, Promise<void>>([[record.cwd, Promise.resolve()]]);
              // Filled by index so the result keeps the record's file order under concurrency.
              const files: CheckpointStatus["files"] = [];
              const statsAt = monotonicNow();
              try {
                await forEachConcurrent(
                  entries,
                  STATUS_CONCURRENCY,
                  async ([path, pair], index) => {
                    signal?.throwIfAborted();
                    const { stats, decodedAfter } = pair.exact
                      ? await this.statsForPairWithAfter(record, path, pair, prefix, signal)
                      : { stats: { additions: 0, deletions: 0 }, decodedAfter: undefined };
                    files[index] = {
                      path: resolve(record.cwd, path),
                      relative: path,
                      status: !pair.before ? "untracked" : !pair.after ? "deleted" : "modified",
                      exact: pair.exact,
                      undoable:
                        safe &&
                        (await this.restorable(record, path, pair, dirVerified, decodedAfter)),
                      ...stats,
                    };
                  },
                );
              } finally {
                timings.statsMs = (timings.statsMs ?? 0) + elapsedSince(statsAt);
              }
              return {
                files,
                expectedCheckpoint: await tokenPromise,
              };
            } finally {
              timings.computeMs += elapsedSince(computeAt);
            }
          },
          timings,
          signal,
          true,
        );
        this.finishTimings(timings, "ok");
        return result;
      } catch (error) {
        this.finishTimings(timings, this.timingOutcome(error, signal));
        throw error;
      }
    });
    // Only the caller may leave early. Successors still wait for the real tail.
    return pending;
  }
  /**
   * True only when the checkout still matches the state the session began from: a finished
   * checkpoint exists for this folder, it names no changed file, and the head has not moved.
   * Any failure (no record, a recording turn, a failed checkpoint) answers false, never an error.
   */
  cleanupSafe(session: string, cwd: string): Promise<boolean> {
    return this.queue(
      session,
      [cwd],
      async () => {
        const record = await this.matching(session, cwd).catch(() => undefined);
        if (!record || record.shared || record.error || record.active) return false;
        if (Object.keys(record.files).length) return false;
        return record.head === (await head(record.cwd));
      },
      false,
      "shared",
      "cleanupSafe",
    ).catch(() => false);
  }
  private async contents(
    cwd: string,
    path: string,
    blob: Blob,
    raw?: string,
    prefix?: () => Promise<string>,
    signal?: AbortSignal,
  ) {
    if (raw !== undefined) return Buffer.from(raw, "base64");
    if (!blob) return Buffer.alloc(0);
    // Gitlinks (mode 160000) point to a commit in a nested repository, not an object in this repo.
    if (blob.mode === "160000") return Buffer.from(`Subproject commit ${blob.oid}\n`);
    const size = Number(
      (
        await git(cwd, ["cat-file", "-s", blob.oid], undefined, undefined, false, signal)
      ).toString(),
    );
    if (size > MAX_BYTES) throw new CheckpointTooLarge();
    // cat-file's filter path is repository-relative, unlike our checkpoint paths.
    const repositoryPath = await (prefix?.() ?? repositoryPrefix(cwd, signal));
    return git(
      cwd,
      ["cat-file", "--filters", `--path=${repositoryPath}${path}`, blob.oid],
      undefined,
      undefined,
      false,
      signal,
    );
  }
  private async loadSides(
    cwd: string,
    path: string,
    pair: Pair,
    prefix?: () => Promise<string>,
    signal?: AbortSignal,
  ) {
    const sides = await Promise.all([
      this.contents(cwd, path, pair.before, pair.rawBefore, prefix, signal),
      this.contents(cwd, path, pair.after, pair.rawAfter, prefix, signal),
    ]).catch((e: unknown) => {
      if (e instanceof CheckpointTooLarge) return undefined;
      throw e;
    });
    // An over-bound file stays listed without counts or contents; undo refuses it.
    if (!sides)
      return {
        original: Buffer.alloc(0),
        current: Buffer.alloc(0),
        binary: false,
        tooLarge: true,
      };
    const [original, current] = sides;
    return {
      original,
      current,
      binary: original.includes(0) || current.includes(0),
      tooLarge: false,
    };
  }
  private async gitNumstat(
    original: Buffer,
    current: Buffer,
    signal?: AbortSignal,
  ): Promise<{ additions: number; deletions: number }> {
    // Git computes the actual counts on two private files; no real index is used.
    // Keep scratch under a dot-prefixed folder so recursive active-manifest watchers ignore it.
    const scratch = join(this.root, ".diff-tmp", randomUUID());
    await mkdir(scratch, { recursive: true });
    try {
      await Promise.all([
        writeFile(join(scratch, "before"), original),
        writeFile(join(scratch, "after"), current),
      ]);
      const result = await hostGitExec
        .exec(
          "git",
          [
            "diff",
            "--no-index",
            "--numstat",
            "--no-ext-diff",
            "--no-textconv",
            "--",
            join(scratch, "before"),
            join(scratch, "after"),
          ],
          { encoding: "utf8", windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024, signal },
        )
        .catch((e: { code?: number; stdout?: string }) => {
          if (e.code === 1) return { stdout: e.stdout ?? "" };
          throw e;
        });
      const fields = String(result.stdout).split("\t");
      return {
        additions: Number(fields[0]) || 0,
        deletions: Number(fields[1]) || 0,
      };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  private async statsForPairWithAfter(
    record: Record,
    path: string,
    pair: Pair,
    prefix?: () => Promise<string>,
    signal?: AbortSignal,
  ): Promise<{ stats: { additions: number; deletions: number }; decodedAfter?: Buffer }> {
    const cached = this.diffStatsCache.get(pair);
    if (cached) return { stats: cached };
    const selfContained =
      (!pair.before || pair.rawBefore !== undefined) &&
      (!pair.after || pair.rawAfter !== undefined);
    const identity = selfContained ? this.recordSignatures.get(record) : undefined;
    const sigKey =
      identity !== undefined ? `${identity.session}\0${identity.signature}\0${path}` : undefined;
    if (sigKey !== undefined) {
      const sigCached = this.getLru(this.signatureDiffStatsCache, sigKey);
      if (sigCached) {
        this.diffStatsCache.set(pair, sigCached);
        return { stats: sigCached };
      }
    }
    const loaded = await this.loadSides(record.cwd, path, pair, prefix, signal);
    const stats =
      loaded.tooLarge || loaded.binary
        ? { additions: 0, deletions: 0 }
        : (diffLineStats(loaded.original, loaded.current) ??
          (await this.gitNumstat(loaded.original, loaded.current, signal)));
    if (selfContained) {
      this.diffStatsCache.set(pair, stats);
      if (sigKey !== undefined) {
        this.setLru(this.signatureDiffStatsCache, sigKey, stats, SIGNATURE_DIFF_STATS_CACHE_LIMIT);
      }
    }
    return {
      stats,
      decodedAfter: !loaded.tooLarge && pair.rawAfter !== undefined ? loaded.current : undefined,
    };
  }
  fileDiff(
    session: string,
    cwd: string,
    path: string,
    authorityGeneration?: number,
  ): Promise<CheckpointFileDiff & { expectedCheckpoint: string }> {
    const generation = fileRevertGeneration(authorityGeneration);
    const timings = this.createTimings("fileDiff");
    return this.serializeSession(session, timings, async (sessionQueueMs) => {
      timings.sessionQueueMs = sessionQueueMs;
      try {
        if (generation !== undefined)
          await assertFileRevertAuthority(this.authority, session, generation);
        const preReadAt = monotonicNow();
        const preRecord = await this.loadReadOnly(session);
        timings.readMs += elapsedSince(preReadAt);
        const canonicalCwd = preRecord ? await realpath(cwd) : undefined;
        if (!preRecord || preRecord.cwd !== canonicalCwd) {
          timings.fastPath = true;
          throw new Error("File has no session checkpoint");
        }
        if (!preRecord.active) {
          if (preRecord.error) {
            timings.fastPath = true;
            const computeAt = monotonicNow();
            try {
              await this.throwIfCheckpointError(preRecord);
            } finally {
              timings.computeMs += elapsedSince(computeAt);
            }
          }
          if (!preRecord.files[path]) {
            timings.fastPath = true;
            throw new Error("File has no session checkpoint");
          }
        }
        const result = await this.withOverlapGate(
          [canonicalCwd],
          "shared",
          async (waited) => {
            if (waited && generation !== undefined)
              await assertFileRevertAuthority(this.authority, session, generation);
            let record: Record | undefined = preRecord;
            if (waited) {
              const reloadAt = monotonicNow();
              record = await this.loadReadOnly(session);
              timings.readMs += elapsedSince(reloadAt);
              if (!record || record.cwd !== (await realpath(cwd)))
                throw new Error("File has no session checkpoint");
            }
            const computeAt = monotonicNow();
            try {
              await this.throwIfCheckpointError(record);
              if (record.active)
                throw new Error(
                  "Workspace checkpoint is still recording this turn [CHECKPOINT_RECORDING]",
                );
              await this.retireResolved(session, record);
              const pair = record.files[path];
              if (!pair) throw new Error("File has no session checkpoint");
              if (pair.uncaptured)
                throw new Error(`Exact lines are unavailable: ${pair.uncaptured}`);
              if (!pair.exact)
                throw new Error(
                  "Exact lines are unavailable because the file changed between this session's edits",
                );
              await safeGitPath(record.cwd, path);
              const diff = await this.loadSides(record.cwd, path, pair);
              return {
                expectedCheckpoint: await this.cachedCheckpointToken(record, generation),
                path: resolve(record.cwd, path),
                relative: path,
                status: !pair.before ? "untracked" : !pair.after ? "deleted" : "modified",
                original: diff.binary ? "" : diff.original.toString(),
                current: diff.binary ? "" : diff.current.toString(),
                binary: diff.binary,
                tooLarge: diff.tooLarge,
              };
            } finally {
              timings.computeMs += elapsedSince(computeAt);
            }
          },
          timings,
          undefined,
          true,
        );
        this.finishTimings(timings, "ok");
        return result;
      } catch (error) {
        this.finishTimings(timings, this.timingOutcome(error));
        throw error;
      }
    });
  }
  change(
    session: string,
    cwd: string,
    path: string | undefined,
    undo: boolean,
    expectedCheckpoint?: string,
    authorityGeneration?: number,
  ) {
    const generation = fileRevertGeneration(authorityGeneration);
    return this.queue(
      session,
      [cwd],
      async () => {
        await assertFileRevertAuthority(this.authority, session, generation);
        const record = (await this.matchingWithHead(session, cwd, true))?.record;
        if (
          expectedCheckpoint !== undefined &&
          (!/^[a-f0-9]{64}$/.test(expectedCheckpoint) ||
            !record ||
            (await checkpointToken(record, generation)) !== expectedCheckpoint)
        )
          throw new Error(
            "The session checkpoint changed; review it again before keeping or undoing files",
          );
        if (generation !== undefined && expectedCheckpoint === undefined)
          throw new Error(
            "The session checkpoint changed; review it again before keeping or undoing files",
          );
        if (!record) return;
        const paths = path === undefined ? Object.keys(record.files) : [path];
        if (
          undo &&
          (record.shared ||
            record.head !== (await head(record.cwd)) ||
            (await this.leases.active(record.cwd)) ||
            (await this.hasActiveOverlap(session, record.cwd, true, false)))
        )
          throw new Error("Cannot safely undo: HEAD changed or a turn overlaps this checkout");
        const writes: { path: string; abs: string; pair: Pair; bytes: Buffer }[] = [];
        // Validate the whole selection before writing the first file.
        for (const path of paths) {
          const pair = record.files[path];
          // A record kept from before Host storage was excluded is never applied to it.
          if (!pair || (await this.fileHistory.isHostOwned(record.cwd, path))) continue;
          const abs = await safeGitPath(record.cwd, path);
          if (undo) {
            if (pair.uncaptured) throw new Error(`Cannot safely undo ${path}: ${pair.uncaptured}`);
            if (!(await this.restorable(record, path, pair)))
              throw new Error(`Cannot safely undo ${path}: it changed outside this session`);
            writes.push({
              path,
              abs,
              pair,
              bytes: await this.contents(record.cwd, path, pair.before, pair.rawBefore),
            });
          }
        }
        for (const write of writes) {
          if (!(await this.restorable(record, write.path, write.pair)))
            throw new Error("File changed while preparing undo");
          await assertFileRevertAuthority(this.authority, session, generation);
          if (!write.pair.before) await rm(write.abs, { force: true });
          else {
            await mkdir(dirname(write.abs), { recursive: true });
            await assertFileRevertAuthority(this.authority, session, generation);
            await writeFile(write.abs, write.bytes);
            if (process.platform !== "win32") {
              await assertFileRevertAuthority(this.authority, session, generation);
              await chmod(write.abs, write.pair.modeBefore ?? 0o644);
            }
          }
        }
        await assertFileRevertAuthority(this.authority, session, generation);
        this.recordSignatures.delete(record);
        this.tokenCache.delete(record);
        this.clearSessionDerivedCaches(session);
        this.dropCachedRecord(session);
        for (const path of paths) delete record.files[path];
        if (!Object.keys(record.files).length) {
          record.shared = false;
          record.head = await head(record.cwd);
        }
        await assertFileRevertAuthority(this.authority, session, generation);
        await this.save(session, record);
      },
      false,
      "exclusive",
      "change",
    ).then(() => this.status(session, cwd, generation));
  }
  /** `interruptedTurn`: the run the Host was running when it stopped, whose lease may exist
   * without a manifest entry (the Host died during the turn's baseline scan). */
  recover(session: string, cwd: string, interruptedTurn?: string) {
    return this.queue(
      session,
      [cwd],
      async () => {
        const record = await this.load(session);
        if (record?.active) await this.finishNow(session, cwd, record.active.id, true);
        else if (record?.settledTurnId && record.cwd === (await realpath(cwd)))
          await this.leases.release(session, record.settledTurnId);
        if (interruptedTurn && record?.active?.id !== interruptedTurn)
          await this.leases.release(session, interruptedTurn);
      },
      true,
    );
  }
}
