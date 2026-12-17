import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve, relative } from "node:path";
import { forEachConcurrent } from "../../src/shared/lib/concurrent";
import { hostGitExec } from "../git/git-exec-pool";
import type {
  CheckpointFileDiff,
  CheckpointStatus,
} from "../../src/features/sessions/model/checkpoint-types";
import { safeGitPath } from "../workspaces/workspace";
import { CheckpointLeases } from "./checkpoint-leases";
import { diffLineStats } from "./checkpoint-diff-stats";
import { activeManifestDirectories } from "./manifest-index";
import {
  SessionFileRevert,
  assertFileRevertAuthority,
  fileRevertGeneration,
  isUnrevertablePathError,
  type FileRevertAuthority,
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
const RECORD_CACHE_LIMIT = 4;
const RECORD_CACHE_BYTES = 96 * 1024 * 1024;
const RECORD_CACHE_TTL_MS = 30_000;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const TOO_LARGE = "Checkpoint file is too large";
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
  createHash("sha256")
    .update(
      JSON.stringify([
        record.cwd,
        record.head,
        record.settledTurnId ?? null,
        record.files,
        ...(generation === undefined ? [] : [["authorityGeneration", generation]]),
      ]),
    )
    .digest("hex");
const id = (v: unknown) => {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(v))
    throw new Error("Invalid checkpoint ID");
  return v;
};
const same = (a: Blob, b: Blob) => a?.oid === b?.oid && a?.mode === b?.mode;
const manifestSignature = (meta: {
  dev: number;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
}) => `${meta.dev}:${meta.ino}:${meta.mtimeMs}:${meta.ctimeMs}:${meta.size}`;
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
/** `magic`: pathspecs carry explicit magic (each one `literal`), so the global literal mode is off. */
async function git(
  cwd: string,
  args: string[],
  index?: string,
  input?: string,
  magic = false,
): Promise<Buffer> {
  const { stdout } = await hostGitExec.exec("git", ["--no-pager", ...args], {
    cwd,
    input,
    encoding: "buffer",
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 20 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_LITERAL_PATHSPECS: magic ? "0" : "1",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      ...(index ? { GIT_INDEX_FILE: index } : {}),
    },
  });
  return stdout;
}
const repositoryPrefix = (cwd: string) =>
  git(cwd, ["rev-parse", "--show-prefix"]).then((value) => value.toString().trimEnd());
/** Files whose stats are computed at once; each one runs several git processes. */
const STATUS_CONCURRENCY = 4;
const head = async (cwd: string) =>
  (await hasGit(cwd))
    ? git(cwd, ["rev-parse", "--verify", "HEAD"]).then(
        (v) => v.toString().trim(),
        () => null,
      )
    : null;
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
 * Starts the private snapshot index from a copy of the real one, so `add -A`
 * trusts its stat cache and hashes only changed files instead of the whole
 * worktree. `read-tree -m HEAD` then resets the contents to HEAD exactly as a
 * fresh `read-tree HEAD` would. Not used when an entry is assume-unchanged or
 * skip-worktree (`add -A` would trust it blindly), with a split index, or when
 * the real index cannot be merged (conflicts); the caller then starts fresh.
 */
async function seedIndex(cwd: string, index: string): Promise<boolean> {
  try {
    const split = (await git(cwd, ["config", "--bool", "core.splitIndex"]).catch(() => null))
      ?.toString()
      .trim();
    if (split === "true") return false;
    const real = resolve(
      cwd,
      (await git(cwd, ["rev-parse", "--git-path", "index"])).toString().trim(),
    );
    // `ls-files -v` tags assume-unchanged entries in lower case, skip-worktree as S.
    const listing = (await git(cwd, ["ls-files", "-v", "-z"])).toString().split("\0");
    if (listing.some((entry) => /^[a-zS]/.test(entry))) return false;
    await copyFile(real, index);
    // Keep the real index's timestamp: git treats entries modified at or after
    // it as racily clean and re-hashes them. A copy stamped "now" would let a
    // same-size edit made within the timestamp granularity pass as unchanged.
    const { atime, mtime } = await stat(real);
    await utimes(index, atime, mtime);
    await git(cwd, ["read-tree", "-m", "HEAD"], index);
    return true;
  } catch {
    return false;
  }
}

/** Deletes `session`'s checkpoint refs except those under `keep`. */
async function dropCheckpointRefs(cwd: string, session: string, keep?: string) {
  const prefix = `refs/bycoda/checkpoints/${session}/`;
  const names = (await git(cwd, ["for-each-ref", "--format=%(refname)", prefix]))
    .toString()
    .split("\n")
    .filter((name) => name && !(keep && name.startsWith(`${prefix}${keep}/`)));
  // One transaction instead of one process per ref. Names come from for-each-ref, so
  // they hold no whitespace or control characters and the line format is unambiguous.
  if (names.length)
    await git(
      cwd,
      ["update-ref", "--stdin"],
      undefined,
      names.map((n) => `delete ${n}\n`).join(""),
    );
}

/**
 * Committed tree entries of `paths` at `commit`, in one process per batch of paths
 * (a file missing there maps to null). Literal pathspecs come from the environment;
 * batches keep the command line short on Windows.
 */
async function committedEntries(cwd: string, commit: string, paths: string[]) {
  const entries = new Map<string, Blob>(paths.map((path) => [path, null]));
  for (let offset = 0; offset < paths.length; offset += 100) {
    const out = await git(cwd, [
      "ls-tree",
      "-z",
      commit,
      "--",
      ...paths.slice(offset, offset + 100),
    ]);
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
  private operations = new Set<{ roots: string[]; settled: Promise<void> }>();
  private canonicalRoots = new Map<string, Promise<string>>();
  private discovery?: Promise<void>;
  private knownSessions = new Map<string, string>();
  private legacyActive = new Map<string, string>();
  private recordCache = new Map<
    string,
    { signature: string; record: Record; size: number; timer: ReturnType<typeof setTimeout> }
  >();
  // Bound by the manifest cache. The same Git OID can have different raw bytes
  // in another checkpoint (line endings or clean filters).
  private diffStatsCache = new WeakMap<Pair, { additions: number; deletions: number }>();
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
    if (present && (await hasGit(record.cwd))) await dropCheckpointRefs(record.cwd, session);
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
    this.dropCachedRecord(session);
  }
  /** Lightweight default turn hooks: no private Git index, tree or refs. Call
   * with the actual user block ID, which differs from the provider run ID. */
  beginFilesTurn(
    session: string,
    cwd: string,
    turn: string,
    userBlockId = turn,
    /** The turn was stopped: end the baseline scan instead of reading every remaining file. */
    abandoned?: () => boolean,
    options?: { retryScan?: boolean },
  ) {
    return this.queue(session, [cwd], async () => {
      cwd = await realpath(cwd);
      await this.leases.publish(session, turn, cwd);
      try {
        await this.fileHistory.begin(session, cwd, turn, userBlockId, abandoned, options);
        const previous = await this.load(session);
        if (previous?.cwd === cwd && !previous.active) await this.retireResolved(session, previous);
        const isGit = await hasGit(cwd);
        const currentHead = isGit ? await head(cwd) : null;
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
      } catch (error) {
        await this.leases.release(session, turn);
        throw error;
      }
    });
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
    return this.queue(session, [cwd], () =>
      this.fileHistory.plan(session, cwd, userBlockId, generation),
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
  private queue<T>(
    session: string,
    cwds: string[],
    op: () => Promise<T>,
    includePrevious = false,
  ): Promise<T> {
    const run = async () => {
      id(session);
      const previous = includePrevious ? await this.load(session) : undefined;
      const paths = [...new Set([...cwds, ...(previous ? [previous.cwd] : [])])];
      const roots = await Promise.all(
        paths.map(async (cwd) => {
          const canonical = await realpath(cwd).catch(() => resolve(cwd));
          const cached = this.canonicalRoots.get(canonical);
          if (cached) return cached;
          const lookup = (async () => {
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
              if (this.canonicalRoots.get(canonical) === root)
                this.canonicalRoots.delete(canonical);
            },
          );
          while (this.canonicalRoots.size > 64)
            this.canonicalRoots.delete(this.canonicalRoots.keys().next().value!);
          return root;
        }),
      );
      let release!: () => void;
      const settled = new Promise<void>((resolve) => {
        release = resolve;
      });
      const blockers = [...this.operations].filter((entry) =>
        roots.some((root) => entry.roots.some((other) => overlap(root, other))),
      );
      const entry = { roots, settled };
      this.operations.add(entry);
      try {
        await Promise.all(blockers.map((entry) => entry.settled));
        return await op();
      } finally {
        this.operations.delete(entry);
        release();
      }
    };
    const previous = this.sessionTails.get(session) ?? Promise.resolve();
    const result = previous.then(run, run);
    const settled = result.catch(() => undefined);
    this.sessionTails.set(session, settled);
    void settled.then(() => {
      if (this.sessionTails.get(session) === settled) this.sessionTails.delete(session);
    });
    return result;
  }
  private dir(session: string) {
    return join(this.root, id(session));
  }
  private dropCachedRecord(session: string) {
    const existing = this.recordCache.get(session);
    if (!existing) return;
    clearTimeout(existing.timer);
    this.recordCache.delete(session);
  }
  private cacheRecord(session: string, signature: string, record: Record, size: number) {
    this.dropCachedRecord(session);
    if (size > RECORD_CACHE_BYTES || record.active) return;
    const timer = setTimeout(() => {
      if (this.recordCache.get(session)?.signature === signature) this.recordCache.delete(session);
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
    const meta = await stat(manifestPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!meta) {
      this.dropCachedRecord(session);
      return undefined;
    }
    const signature = manifestSignature(meta);
    const cached = this.recordCache.get(session);
    if (cached && cached.signature === signature) return cached.record;
    const record = await this.load(session);
    if (record) this.cacheRecord(session, signature, record, meta.size);
    return record;
  }
  private async save(session: string, record: Record) {
    const dir = this.dir(session);
    await mkdir(dir, { recursive: true });
    const tmp = join(dir, "manifest.json.tmp");
    const target = join(dir, "manifest.json");
    await writeFile(tmp, JSON.stringify(record));
    await rename(tmp, target);
    if (record.active) this.legacyActive.set(session, record.cwd);
    else this.legacyActive.delete(session);
    this.dropCachedRecord(session);
    // Another Host may replace the file after rename. Never stamp our object with
    // the metadata of a different writer's manifest.
    this.knownSessions.delete(session);
  }
  /** Current live candidates also have leases, but mixed-version writers can
   * change old manifests without one. Validate file identity/metadata rather
   * than repeatedly opening/parsing every archived payload. Unknown/changed
   * records and all stat/read failures retain the original fail-closed path. */
  private refreshActiveIndex(): Promise<void> {
    if (this.discovery) return this.discovery;
    const refresh = async () => {
      const entries = await readdir(this.root, { withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        },
      );
      const names = entries
        .filter((entry) => entry.isDirectory() && /^[A-Za-z0-9_-]{1,128}$/.test(entry.name))
        .map((entry) => entry.name);
      const known = new Map<string, string>();
      const large: string[] = [];
      for (let offset = 0; offset < names.length; offset += 8) {
        await Promise.all(
          names.slice(offset, offset + 8).map(async (session) => {
            const manifestPath = join(this.dir(session), "manifest.json");
            const meta = await stat(manifestPath).catch((error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return undefined;
              throw error;
            });
            const signature = meta ? manifestSignature(meta) : "missing";
            if (this.knownSessions.get(session) !== signature) {
              if (!meta) {
                this.legacyActive.delete(session);
              } else if (meta.size > WORKER_MANIFEST_MIN_BYTES) {
                large.push(session);
              } else {
                const record = await this.load(session);
                if (record?.active) this.legacyActive.set(session, record.cwd);
                else this.legacyActive.delete(session);
              }
            }
            // Names beyond the bound use uncached verification next time.
            if (known.size < 32_768) known.set(session, signature);
          }),
        );
      }
      const directories = await activeManifestDirectories(
        large.map((session) => join(this.dir(session), "manifest.json")),
      );
      large.forEach((session, index) => {
        const cwd = directories[index];
        if (cwd) this.legacyActive.set(session, cwd);
        else this.legacyActive.delete(session);
      });
      this.knownSessions = known;
      const existing = new Set(names);
      for (const session of this.legacyActive.keys())
        if (!existing.has(session)) this.legacyActive.delete(session);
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
  private async active(session: string, cwd: string) {
    const list: [string, Record][] = [];
    await this.refreshActiveIndex();
    const candidates = new Set([
      ...[...this.legacyActive].filter(([, root]) => overlap(cwd, root)).map(([id]) => id),
      ...(await this.leases.sessions("host", cwd)),
    ]);
    for (const other of candidates) {
      if (other === session) continue;
      const record = await this.load(other);
      if (record?.active && overlap(cwd, record.cwd)) list.push([other, record]);
      if (!record?.active) this.legacyActive.delete(other);
    }
    return list;
  }
  private async snapshot(cwd: string, session: string, turn: string, phase: string) {
    if (
      (await git(cwd, ["config", "--bool", "core.sparseCheckout"]).catch(() => Buffer.alloc(0)))
        .toString()
        .trim() === "true"
    )
      throw new Error("Workspace checkpoints are unavailable for sparse checkouts");
    await mkdir(this.dir(session), { recursive: true });
    const index = join(this.dir(session), `index-${randomUUID()}`);
    try {
      const hasHead = !!(await head(cwd));
      if (!(hasHead && (await seedIndex(cwd, index)))) {
        await rm(index, { force: true });
        await git(cwd, ["read-tree", hasHead ? "HEAD" : "--empty"], index);
      }
      // Host storage inside the checkout (database, sidecars, attachments, checkpoint data)
      // stays out of the private tree; a checkout inside Host storage adds nothing.
      if (!(await this.fileHistory.isHostOwned(cwd, "")))
        await git(
          cwd,
          [
            "add",
            "-A",
            "--",
            ":(literal).",
            ...(await this.fileHistory.hostOwnedWithin(cwd)).map(
              (path) => `:(exclude,literal)${path}`,
            ),
          ],
          index,
          undefined,
          true,
        );
      const tree = (await git(cwd, ["write-tree"], index)).toString().trim();
      await git(cwd, ["update-ref", `refs/bycoda/checkpoints/${session}/${turn}/${phase}`, tree]);
      return tree;
    } finally {
      await rm(index, { force: true });
      await rm(index + ".lock", { force: true });
    }
  }
  /** Lenient reads skip symlinks, submodules and nested repositories; Git trees still capture them. */
  private async raw(cwd: string, path: string, lenient = false): Promise<string | undefined> {
    const abs = await safeGitPath(cwd, path);
    // Opening and closing Host database files here would drop SQLite's locks on them.
    if (await this.fileHistory.isHostOwned(cwd, path)) {
      if (lenient) return;
      throw new Error("Host storage is never captured or restored");
    }
    try {
      const meta = await lstat(abs);
      if (!meta.isFile() || meta.isSymbolicLink()) {
        if (lenient) return;
        throw new Error("Unsupported checkpoint file");
      }
      if (meta.size > MAX_BYTES) throw new CheckpointTooLarge();
      return (await readFile(abs)).toString("base64");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
  }
  begin(
    session: string,
    cwd: string,
    turn: string,
    userBlockId = turn,
    options?: { retryScan?: boolean },
  ) {
    id(session);
    id(turn);
    return this.queue(
      session,
      [cwd],
      async () => {
        cwd = await realpath(cwd);
        const old = await this.load(session);
        if (old?.active?.id === turn && old.cwd === cwd) {
          if (old.error) throw new Error(old.error);
          return;
        }
        let previous = old;
        if (old?.active) {
          await this.finishNow(session, old.cwd, old.active.id, true).catch(() => undefined);
          previous = await this.load(session);
        }
        const shared = await this.leases.publish(session, turn, cwd).catch((e) => {
          throw new Error(`checkpoint-coordination: ${errorText(e)}`);
        });
        await this.fileHistory.begin(session, cwd, turn, userBlockId, undefined, options);
        if (previous?.cwd === cwd) await this.retireResolved(session, previous);
        const isGit = await hasGit(cwd);
        const owned =
          previous?.cwd === cwd && Object.keys(previous.files).length > 0 ? previous : undefined;
        const record: Record = {
          cwd,
          head: owned ? owned.head : isGit ? await head(cwd) : null,
          noGit: !isGit,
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
        await this.save(session, record);
        if (!isGit) return;
        try {
          // Non-Git folders retain structured-edit review; do not manufacture a tree.
          for (const [other, active] of await this.active(session, cwd)) {
            record.shared = true;
            active.shared = true;
            await this.save(other, active);
          }
          const dirty = (
            await git(cwd, ["diff", "--relative", "--name-only", "-z", "HEAD", "--", "."]).catch(
              () => Buffer.alloc(0),
            )
          )
            .toString()
            .split("\0")
            .filter(Boolean);
          const untracked = (await git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]))
            .toString()
            .split("\0")
            .filter(Boolean);
          const staged = (
            await git(cwd, ["diff", "--cached", "--relative", "--name-only", "-z", "--", "."])
          )
            .toString()
            .split("\0")
            .filter(Boolean);
          const paths = [...new Set([...dirty, ...untracked, ...staged])];
          // The private tree below captures every dirty file. Exact bytes are an extra kept
          // within the existing bounds; past them the baseline degrades instead of failing:
          // later edits to a file without recorded bytes are listed but never undoable.
          let bytes = 0;
          let stored = 0;
          let reason: string | undefined;
          for (const path of paths) {
            if (stored >= MAX_FILES) {
              reason ??= `more than ${MAX_FILES} files were already modified or untracked when the turn started`;
              break;
            }
            if (await this.fileHistory.isHostOwned(cwd, path)) continue;
            let raw: string | undefined;
            try {
              raw = await this.raw(cwd, path, true);
            } catch (e) {
              if (!(e instanceof CheckpointTooLarge)) throw e;
              reason ??= `a file that was already modified exceeds the ${mib(MAX_BYTES)} checkpoint limit`;
              continue;
            }
            if (raw === undefined) continue;
            if (bytes + raw.length > MAX_BASELINE_BYTES) {
              reason ??= `already-modified files exceed the ${mib(MAX_BASELINE_BYTES)} baseline limit`;
              continue;
            }
            bytes += raw.length;
            stored++;
            record.active!.dirty[path] = raw;
            record.active!.modes![path] = (await lstat(await safeGitPath(cwd, path))).mode & 0o777;
          }
          if (reason) record.active!.partial = { reason, base: await head(cwd) };
          record.active!.tree = await this.snapshot(cwd, session, turn, "before");
        } catch (e) {
          record.error = errorText(e);
        }
        await this.save(session, record);
        if (record.error) throw new Error(record.error);
      },
      true,
    );
  }
  finish(session: string, cwd: string, turn: string, interrupted = false) {
    return this.queue(session, [cwd], () => this.finishNow(session, cwd, turn, interrupted), true);
  }
  claim(session: string, cwd: string, turn: string, paths: string[]) {
    return this.queue(session, [cwd], async () => {
      await this.fileHistory.claim(session, cwd, turn, paths);
      const record = await this.load(session);
      if (!record?.active || record.active.id !== turn || record.cwd !== (await realpath(cwd)))
        return;
      const claimed = new Set(record.active.claimed);
      for (const path of paths) {
        let absolute: string;
        try {
          absolute = await safeGitPath(record.cwd, path);
        } catch (error) {
          if (isUnrevertablePathError(error)) continue;
          throw error;
        }
        claimed.add(relative(record.cwd, absolute).replace(/\\/g, "/"));
      }
      record.active.claimed = [...claimed];
      await this.save(session, record);
    });
  }
  private async finishNow(session: string, cwd: string, turn: string, interrupted: boolean) {
    const record = await this.load(session);
    if (!record?.active || record.active.id !== turn || record.cwd !== (await realpath(cwd))) {
      await this.leases.release(session, turn);
      return;
    }
    const ambiguous = await this.leases.shared(session, turn);
    record.shared ||= ambiguous;
    record.shared ||= interrupted;
    try {
      await this.fileHistory.finish(session, cwd, turn, ambiguous);
      if (record.noGit) {
        record.shared ||= await this.leases.shared(session, turn);
        record.settledTurnId = turn;
        delete record.active;
        await this.save(session, record);
        await this.leases.release(session, turn);
        return;
      }
      if (!record.active.tree) throw new Error(record.error || "Missing turn baseline");
      const after = await this.snapshot(record.cwd, session, turn, "after");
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
      const entries: { path: string; fields: string[] }[] = [];
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const path = raw[i + 1];
        if ((ambiguous || record.active.claimed?.length) && !record.active.claimed?.includes(path))
          continue;
        entries.push({ path, fields: raw[i].replace(/^:/, "").split(" ") });
      }
      const blob = (mode: string, oid: string): Blob => (mode === "000000" ? null : { mode, oid });
      // Without exact baseline bytes, a file that was already dirty cannot be restored exactly.
      const partial = record.active.partial;
      const unrecorded =
        partial && entries.length
          ? await dirtyAtBegin(
              record.cwd,
              partial.base,
              record.active.tree,
              entries
                .filter(
                  ({ path, fields }) =>
                    !record.files[path] &&
                    record.active!.dirty[path] === undefined &&
                    fields[0] !== "000000",
                )
                .map(({ path }) => path),
            )
          : new Set<string>();
      let prefixLookup: Promise<string> | undefined;
      const prefix = () => (prefixLookup ??= repositoryPrefix(record.cwd));
      // Stage into a copy: a failure must not leave a partial delta that the next
      // turn would carry forward as if it were the whole checkpoint.
      const files: Record["files"] = Object.assign(Object.create(null), record.files);
      for (const { path, fields } of entries) {
        await safeGitPath(record.cwd, path);
        // Host storage in the checkout is never read in this process or restored.
        if (await this.fileHistory.isHostOwned(record.cwd, path)) continue;
        const before = blob(fields[0], fields[2]),
          next = blob(fields[1], fields[3]);
        const old = files[path];
        let uncaptured = old?.uncaptured;
        let rawBefore = old?.rawBefore;
        if (!old) {
          rawBefore = record.active.dirty[path];
          if (rawBefore === undefined) {
            if (unrecorded.has(path))
              uncaptured = `its original bytes were not recorded because ${partial!.reason}`;
            else
              rawBefore = await this.contents(record.cwd, path, before, undefined, prefix).then(
                (bytes) => bytes.toString("base64"),
                (e: unknown) => {
                  if (!(e instanceof CheckpointTooLarge)) throw e;
                  uncaptured = UNCAPTURED_LARGE;
                  return undefined;
                },
              );
          }
        }
        const rawAfter = await this.raw(record.cwd, path, true).catch((e: unknown) => {
          if (!(e instanceof CheckpointTooLarge)) throw e;
          uncaptured ??= UNCAPTURED_LARGE;
          return undefined;
        });
        files[path] = {
          before: old ? old.before : before,
          after: next,
          modeBefore: old
            ? old.modeBefore
            : (record.active.modes?.[path] ?? (before?.mode === "100755" ? 0o755 : 0o644)),
          rawBefore,
          rawAfter,
          exact: !uncaptured && (!old || (old.exact && same(old.after, before))),
          ...(uncaptured ? { uncaptured } : {}),
        };
        if (same(files[path].before, next)) delete files[path];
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
    await this.save(session, record);
    await this.leases.release(session, turn);
    // Each turn's refs keep its trees from GC. Captured contents make earlier
    // turns' trees unnecessary, unless an entry (a symlink or submodule) still
    // points at a blob without raw contents; then they are all kept.
    const blobOnly = Object.values(record.files).some(
      (pair) =>
        (pair.before && pair.rawBefore === undefined) ||
        (pair.after && pair.rawAfter === undefined),
    );
    if (!record.error && !blobOnly)
      await dropCheckpointRefs(record.cwd, session, turn).catch(() => undefined);
    if (record.error) throw new Error(record.error);
  }
  private async matchingWithHead(
    session: string,
    cwd: string,
    fresh = false,
  ): Promise<{ record: Record; currentHead: string | null | undefined } | undefined> {
    const record = fresh ? await this.load(session) : await this.loadReadOnly(session);
    if (!record || record.cwd !== (await realpath(cwd))) return;
    // The bracketed codes are typed markers the review card reads; keep the legacy text before them.
    if (record.error) {
      // Trusted since: the turn stays unrecorded, but there is nothing left to trust.
      if (refusedByOwnership(record.error))
        await git(record.cwd, ["rev-parse", "--git-dir"]).catch((error: unknown) => {
          if (refusedByOwnership(error)) throw new CheckpointUntrusted();
        });
      throw new Error(`Workspace checkpoint failed: ${record.error} [CHECKPOINT_FAILED]`);
    }
    if (record.active)
      throw new Error("Workspace checkpoint is still recording this turn [CHECKPOINT_RECORDING]");
    const currentHead = await this.retireResolved(session, record);
    return { record, currentHead };
  }
  private async matching(session: string, cwd: string) {
    return (await this.matchingWithHead(session, cwd))?.record;
  }
  private async retireResolved(
    session: string,
    record: Record,
  ): Promise<string | null | undefined> {
    if (record.noGit || record.active || !Object.keys(record.files).length) return undefined;
    const currentHead = await head(record.cwd);
    if (!currentHead || currentHead === record.head) return currentHead;
    // Include staged and unstaged changes. Only checkpoint membership changes;
    // the real index and working files remain untouched.
    const pending = new Set(
      (
        await git(record.cwd, [
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--no-renames",
          "--relative",
          "--name-only",
          "-z",
          currentHead,
          "--",
          ".",
        ])
      )
        .toString()
        .split("\0")
        .filter(Boolean),
    );
    for (const path of (
      await git(record.cwd, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."])
    )
      .toString()
      .split("\0")
      .filter(Boolean))
      pending.add(path);
    const resolved: string[] = [];
    const recorded = Object.entries(record.files);
    for (const [path] of recorded) await safeGitPath(record.cwd, path);
    const entries = await committedEntries(
      record.cwd,
      currentHead,
      recorded.map(([path]) => path),
    );
    for (const [path, pair] of recorded) {
      const committed = entries.get(path) ?? null;
      if (same(pair.after, committed) || (!pending.has(path) && (pair.before || committed)))
        resolved.push(path);
    }
    if (!resolved.length || (await head(record.cwd)) !== currentHead) return currentHead;
    this.dropCachedRecord(session);
    for (const path of resolved) delete record.files[path];
    await this.save(session, record);
    return currentHead;
  }
  private async restorable(record: Record, path: string, pair: Pair) {
    if (
      !pair.exact ||
      [pair.before, pair.after].some((blob) => blob && !["100644", "100755"].includes(blob.mode))
    )
      return false;
    try {
      const abs = await safeGitPath(record.cwd, path);
      if (await this.fileHistory.isHostOwned(record.cwd, path)) return false;
      const meta = await lstat(abs).catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return undefined;
        throw e;
      });
      if (!meta) return pair.rawAfter === undefined && !pair.after;
      if (!meta.isFile() || meta.isSymbolicLink() || meta.size > MAX_BYTES) return false;
      if (pair.rawAfter === undefined || !pair.after) return false;
      if (process.platform !== "win32") {
        const mode = meta.mode & 0o111 ? "100755" : "100644";
        if (mode !== pair.after.mode) return false;
      }
      if (meta.size !== base64DecodedLength(pair.rawAfter)) return false;
      const current = await readFile(abs);
      return Buffer.compare(current, Buffer.from(pair.rawAfter, "base64")) === 0;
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
    return this.queue(session, [cwd], async () => {
      signal?.throwIfAborted();
      if (generation !== undefined)
        await assertFileRevertAuthority(this.authority, session, generation);
      const matched = await this.matchingWithHead(session, cwd);
      if (!matched) return { files: [] };
      const { record, currentHead } = matched;
      const entries = Object.entries(record.files);
      if (!entries.length)
        return { files: [], expectedCheckpoint: checkpointToken(record, generation) };
      const resolvedHead = currentHead !== undefined ? currentHead : await head(record.cwd);
      const safe =
        !record.shared &&
        record.head === resolvedHead &&
        !(await this.leases.active(record.cwd)) &&
        !(await this.active(session, record.cwd)).length;
      // Bounded concurrency keeps blob reads and fallback diffs from spawning all at once,
      // and one prefix lookup serves every file that still needs `git cat-file --filters`.
      let prefixLookup: Promise<string> | undefined;
      const prefix = () => (prefixLookup ??= repositoryPrefix(record.cwd));
      // Filled by index so the result keeps the record's file order under concurrency.
      const files: CheckpointStatus["files"] = [];
      await forEachConcurrent(entries, STATUS_CONCURRENCY, async ([path, pair], index) => {
        signal?.throwIfAborted();
        const stats = pair.exact
          ? await this.statsForPair(record.cwd, path, pair, prefix)
          : { additions: 0, deletions: 0 };
        files[index] = {
          path: resolve(record.cwd, path),
          relative: path,
          status: !pair.before ? "untracked" : !pair.after ? "deleted" : "modified",
          exact: pair.exact,
          undoable: safe && (await this.restorable(record, path, pair)),
          ...stats,
        };
      });
      return { files, expectedCheckpoint: checkpointToken(record, generation) };
    });
  }
  /**
   * True only when the checkout still matches the state the session began from: a finished
   * checkpoint exists for this folder, it names no changed file, and the head has not moved.
   * Any failure (no record, a recording turn, a failed checkpoint) answers false, never an error.
   */
  cleanupSafe(session: string, cwd: string): Promise<boolean> {
    return this.queue(session, [cwd], async () => {
      const record = await this.matching(session, cwd).catch(() => undefined);
      if (!record || record.shared || record.error || record.active) return false;
      if (Object.keys(record.files).length) return false;
      return record.head === (await head(record.cwd));
    }).catch(() => false);
  }
  private async contents(
    cwd: string,
    path: string,
    blob: Blob,
    raw?: string,
    prefix?: () => Promise<string>,
  ) {
    if (raw !== undefined) return Buffer.from(raw, "base64");
    if (!blob) return Buffer.alloc(0);
    // Gitlinks (mode 160000) point to a commit in a nested repository, not an object in this repo.
    if (blob.mode === "160000") return Buffer.from(`Subproject commit ${blob.oid}\n`);
    const size = Number((await git(cwd, ["cat-file", "-s", blob.oid])).toString());
    if (size > MAX_BYTES) throw new CheckpointTooLarge();
    // cat-file's filter path is repository-relative, unlike our checkpoint paths.
    const repositoryPath = await (prefix?.() ?? repositoryPrefix(cwd));
    return git(cwd, ["cat-file", "--filters", `--path=${repositoryPath}${path}`, blob.oid]);
  }
  private async loadSides(cwd: string, path: string, pair: Pair, prefix?: () => Promise<string>) {
    const sides = await Promise.all([
      this.contents(cwd, path, pair.before, pair.rawBefore, prefix),
      this.contents(cwd, path, pair.after, pair.rawAfter, prefix),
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
  ): Promise<{ additions: number; deletions: number }> {
    // Git computes the actual counts on two private files; no real index is used.
    const scratch = join(this.root, `diff-${randomUUID()}`);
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
          { encoding: "utf8", windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 },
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
  private async statsForPair(
    cwd: string,
    path: string,
    pair: Pair,
    prefix?: () => Promise<string>,
  ): Promise<{ additions: number; deletions: number }> {
    const cached = this.diffStatsCache.get(pair);
    if (cached) return cached;
    const loaded = await this.loadSides(cwd, path, pair, prefix);
    const stats =
      loaded.tooLarge || loaded.binary
        ? { additions: 0, deletions: 0 }
        : (diffLineStats(loaded.original, loaded.current) ??
          (await this.gitNumstat(loaded.original, loaded.current)));
    if (
      (!pair.before || pair.rawBefore !== undefined) &&
      (!pair.after || pair.rawAfter !== undefined)
    )
      this.diffStatsCache.set(pair, stats);
    return stats;
  }
  fileDiff(
    session: string,
    cwd: string,
    path: string,
    authorityGeneration?: number,
  ): Promise<CheckpointFileDiff & { expectedCheckpoint: string }> {
    const generation = fileRevertGeneration(authorityGeneration);
    return this.queue(session, [cwd], async () => {
      if (generation !== undefined)
        await assertFileRevertAuthority(this.authority, session, generation);
      const record = await this.matching(session, cwd);
      const pair = record?.files[path];
      if (!record || !pair) throw new Error("File has no session checkpoint");
      if (pair.uncaptured) throw new Error(`Exact lines are unavailable: ${pair.uncaptured}`);
      if (!pair.exact)
        throw new Error(
          "Exact lines are unavailable because the file changed between this session's edits",
        );
      await safeGitPath(record.cwd, path);
      const diff = await this.loadSides(record.cwd, path, pair);
      return {
        expectedCheckpoint: checkpointToken(record, generation),
        path: resolve(record.cwd, path),
        relative: path,
        status: !pair.before ? "untracked" : !pair.after ? "deleted" : "modified",
        original: diff.binary ? "" : diff.original.toString(),
        current: diff.binary ? "" : diff.current.toString(),
        binary: diff.binary,
        tooLarge: diff.tooLarge,
      };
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
    return this.queue(session, [cwd], async () => {
      await assertFileRevertAuthority(this.authority, session, generation);
      const record = (await this.matchingWithHead(session, cwd, true))?.record;
      if (
        expectedCheckpoint !== undefined &&
        (!/^[a-f0-9]{64}$/.test(expectedCheckpoint) ||
          !record ||
          checkpointToken(record, generation) !== expectedCheckpoint)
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
          (await this.active(session, record.cwd)).length ||
          (await this.leases.active(record.cwd)))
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
      this.dropCachedRecord(session);
      for (const path of paths) delete record.files[path];
      if (!Object.keys(record.files).length) {
        record.shared = false;
        record.head = await head(record.cwd);
      }
      await assertFileRevertAuthority(this.authority, session, generation);
      await this.save(session, record);
    }).then(() => this.status(session, cwd, generation));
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
