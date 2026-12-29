import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { INLINE_VISUAL_ID, toolInlineVisual } from "../../src/features/sessions/model/inlineVisual";
import { INLINE_VISUAL_DIRECTORY, withInlineVisualLock } from "./inline-visual-store";

/** A file this young may belong to a write whose transcript block is not saved yet. */
export const INLINE_VISUAL_RECLAIM_GRACE_MS = 60 * 60 * 1000;

/** Maximum aged orphan visual files removed in one maintenance pass. */
export const INLINE_VISUAL_SWEEP_LIMIT = 256;

/** Upper bound on files stat'd per maintenance pass when searching for aged candidates. */
export const INLINE_VISUAL_SWEEP_SCAN_LIMIT = 4096;

/** Rows inspected per paged `readScope` slice so large tables never bloat memory or block writes. */
export const INLINE_VISUAL_DB_PAGE_SIZE = 64;

const VISUAL_ID_PATTERN = /[0-9a-f]{64}/g;

const DB_REFERENCE_TABLES: readonly { table: string; column: string }[] = [
  { table: "sessions", column: "snapshot" },
  { table: "session_journal_blocks", column: "payload" },
  { table: "events", column: "payload" },
  { table: "side_threads", column: "state" },
  { table: "assistant_threads", column: "value" },
  { table: "assistant_messages", column: "value" },
  { table: "composer_drafts", column: "draft_json" },
  { table: "assistant_draft_backups", column: "text" },
  { table: "session_queues", column: "payload" },
  { table: "sync_records", column: "value" },
];

type VisualBlock = {
  inlineVisual?: unknown;
  role?: unknown;
  streaming?: unknown;
  tool?: {
    kind?: string;
    title?: string;
    status?: string;
    detail?: string;
    outputTruncated?: boolean;
  };
};

type VisualBearing = { blocks: readonly VisualBlock[] };

type SqliteLike = {
  prepare(sql: string): { all(...params: unknown[]): Promise<Record<string, unknown>[]> };
  readScope?<T>(work: () => Promise<T>): Promise<T>;
  storeScope?<T>(work: () => Promise<T>): Promise<T>;
  dataMutationVersion?: number;
};

export type InlineVisualRetentionStore = {
  sessions(): Promise<{ session: VisualBearing }[]>;
  pendingSessionValues?(): { session: VisualBearing }[];
  db?: SqliteLike;
};

export type InlineVisualSweepResult = {
  scanned: number;
  removed: string[];
  retained: string[];
  skipped: boolean;
};

/** Store-backed visual ids a session references. Legacy v1 snapshots carry no file. */
export function inlineVisualIds(session: VisualBearing): string[] {
  const ids = new Set<string>();
  for (const block of session.blocks) {
    const visual = block.inlineVisual as { version?: unknown; id?: unknown } | undefined;
    if (
      visual?.version === 2 &&
      typeof visual.id === "string" &&
      INLINE_VISUAL_ID.test(visual.id)
    ) {
      ids.add(visual.id);
      continue;
    }
    const tool = block.tool;
    if (tool && !tool.outputTruncated) {
      const fromTool = toolInlineVisual(tool.kind, tool.title, tool.status, tool.detail);
      if (fromTool?.version === 2 && INLINE_VISUAL_ID.test(fromTool.id)) {
        ids.add(fromTool.id);
      }
    }
  }
  return [...ids];
}

function visualIdFromFilename(name: string): string | null {
  if (!name.endsWith(".json")) return null;
  const stem = name.slice(0, -".json".length);
  return INLINE_VISUAL_ID.test(stem) ? stem : null;
}

function collectCandidateIdsFromText(
  text: string,
  candidates: ReadonlySet<string>,
  referenced: Set<string>,
): void {
  VISUAL_ID_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(VISUAL_ID_PATTERN)) {
    const id = match[0];
    if (candidates.has(id)) referenced.add(id);
  }
}

function collectPendingReferences(
  store: InlineVisualRetentionStore,
  candidates: ReadonlySet<string>,
  referenced: Set<string>,
): void {
  if (!store.pendingSessionValues) return;
  for (const item of store.pendingSessionValues()) {
    if (!item?.session || !Array.isArray(item.session.blocks)) continue;
    for (const id of inlineVisualIds(item.session)) {
      if (candidates.has(id)) referenced.add(id);
    }
  }
}

function runDbRead<T>(db: SqliteLike, work: () => Promise<T>): Promise<T> {
  if (db.readScope) return db.readScope(work);
  if (db.storeScope) return db.storeScope(work);
  return work();
}

function allCandidatesFound(
  candidates: ReadonlySet<string>,
  referenced: ReadonlySet<string>,
): boolean {
  for (const id of candidates) {
    if (!referenced.has(id)) return false;
  }
  return true;
}

/**
 * Scans reference-bearing SQLite tables in bounded `rowid` pages inside `db.readScope`
 * (outside the writer queue), retaining only matched visual IDs in memory.
 */
async function collectDbReferencesPaged(
  db: SqliteLike,
  candidates: ReadonlySet<string>,
  referenced: Set<string>,
  options: {
    stopped: () => boolean;
    pageSize: number;
    onDbPage?: (table: string, page: number) => Promise<void> | void;
  },
): Promise<boolean> {
  if (allCandidatesFound(candidates, referenced)) return true;
  const tables = await runDbRead(db, () =>
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all(),
  );
  const existing = new Set(tables.map((row) => String(row.name)));
  for (const { table, column } of DB_REFERENCE_TABLES) {
    if (options.stopped()) return false;
    if (allCandidatesFound(candidates, referenced)) return true;
    if (!existing.has(table)) continue;
    let afterRowId = 0;
    let page = 0;
    for (;;) {
      if (options.stopped()) return false;
      const rows = await runDbRead(db, () =>
        db
          .prepare(
            `SELECT rowid AS _rowid, "${column}" AS text FROM "${table}"
             WHERE rowid>? ORDER BY rowid ASC LIMIT ?`,
          )
          .all(afterRowId, options.pageSize),
      );
      if (rows.length === 0) break;
      page += 1;
      for (const row of rows) {
        if (typeof row.text === "string" && row.text.length >= 64) {
          collectCandidateIdsFromText(row.text, candidates, referenced);
        }
      }
      afterRowId = Number(rows[rows.length - 1]!._rowid);
      if (options.onDbPage) {
        await options.onDbPage(table, page);
      }
      if (allCandidatesFound(candidates, referenced)) return true;
      if (rows.length < options.pageSize) break;
    }
  }
  return true;
}

/**
 * Scans `handoff-history/exports/*.json`, `handoff-history/blobs/*.json`, and legacy
 * `handoff-history/*.json` archives (still read by `HandoffHistoryStore.read()` when no
 * manifest exists), keeping only matched visual IDs in memory.
 */
async function collectExportReferences(
  dataDir: string,
  candidates: ReadonlySet<string>,
  referenced: Set<string>,
  stopped: () => boolean,
): Promise<boolean> {
  if (allCandidatesFound(candidates, referenced)) return true;
  const targets: readonly { dir: string; skipManifest: boolean }[] = [
    { dir: join(dataDir, "handoff-history", "exports"), skipManifest: false },
    { dir: join(dataDir, "handoff-history", "blobs"), skipManifest: false },
    { dir: join(dataDir, "handoff-history"), skipManifest: true },
  ];
  for (const { dir, skipManifest } of targets) {
    if (stopped()) return false;
    if (allCandidatesFound(candidates, referenced)) return true;
    const entries = await readdir(dir, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      },
    );
    if (!entries) continue;
    for (const entry of entries) {
      if (stopped()) return false;
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      if (skipManifest && entry.name.endsWith(".manifest.json")) continue;
      const text = await readFile(join(dir, entry.name), "utf8");
      collectCandidateIdsFromText(text, candidates, referenced);
      if (allCandidatesFound(candidates, referenced)) return true;
    }
  }
  return true;
}

/**
 * Removes the deleted session's visual files that no remaining session references.
 * A file stays when any remaining session (archived ones included) references it, or
 * when it is still inside the grace window.
 */
export async function reclaimDeletedInlineVisuals(input: {
  dataDir: string;
  deletedIds: readonly string[];
  remaining: readonly VisualBearing[];
  additionalReferenced?: ReadonlySet<string>;
  now?: number;
}): Promise<{ removed: string[]; retained: string[] }> {
  const referenced = new Set(input.remaining.flatMap(inlineVisualIds));
  if (input.additionalReferenced) {
    for (const id of input.additionalReferenced) referenced.add(id);
  }
  const now = input.now ?? Date.now();
  const removed: string[] = [];
  const retained: string[] = [];
  for (const id of new Set(input.deletedIds)) {
    if (referenced.has(id)) {
      retained.push(id);
      continue;
    }
    const path = join(input.dataDir, INLINE_VISUAL_DIRECTORY, `${id}.json`);
    const outcome = await withInlineVisualLock(input.dataDir, id, async () => {
      const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!info) return "missing" as const;
      if (info.mtimeMs > now - INLINE_VISUAL_RECLAIM_GRACE_MS) {
        return "retained" as const;
      }
      await rm(path, { force: true });
      return "removed" as const;
    });
    if (outcome === "retained") retained.push(id);
    else if (outcome === "removed") removed.push(id);
  }
  return { removed, retained };
}

/**
 * Runs only after a successful permanent delete. A failed scan of the remaining
 * sessions or auxiliary stores removes nothing, because ownership would then be unproven.
 */
export async function retireDeletedSessionVisuals(
  store: InlineVisualRetentionStore,
  dataDir: string,
  deletedIds: readonly string[],
  options?: { now?: number },
): Promise<{ removed: string[]; retained: string[] }> {
  if (deletedIds.length === 0) return { removed: [], retained: [] };
  const candidates = new Set(deletedIds);
  const additionalReferenced = new Set<string>();
  let remaining: VisualBearing[] = [];
  if (store.db) {
    collectPendingReferences(store, candidates, additionalReferenced);
    await collectDbReferencesPaged(store.db, candidates, additionalReferenced, {
      stopped: () => false,
      pageSize: INLINE_VISUAL_DB_PAGE_SIZE,
    });
  } else {
    remaining = (await store.sessions()).map((item) => item.session);
  }
  await collectExportReferences(dataDir, candidates, additionalReferenced, () => false);
  return reclaimDeletedInlineVisuals({
    dataDir,
    deletedIds,
    remaining,
    additionalReferenced,
    now: options?.now,
  });
}

/**
 * Bounded, restart-safe maintenance sweep over `inline-visuals/`.
 * Skips all DB/export scans when no aged unreferenced candidate file exists. When aged files
 * exist, reads reference-bearing SQLite tables in bounded `rowid` pages via `db.readScope`
 * (outside the writer queue), keeps only matched visual IDs in memory, filters references
 * before bounding removals, re-verifies on concurrent DB mutations, and serializes removal
 * with store writes per visual id.
 */
export async function sweepOrphanInlineVisuals(
  store: InlineVisualRetentionStore,
  dataDir: string,
  options?: {
    now?: () => number;
    limit?: number;
    maxScan?: number;
    pageSize?: number;
    stopped?: () => boolean;
    extraReferenceSources?: readonly (() => Promise<Iterable<string>> | Iterable<string>)[];
    /** Internal test hook invoked after each paged DB slice. */
    onDbPage?: (table: string, page: number) => Promise<void> | void;
    /** Internal test hook invoked after the pre-lock check and before acquiring the per-id lock. */
    beforeRemove?: (id: string) => Promise<void> | void;
  },
): Promise<InlineVisualSweepResult> {
  const stopped = options?.stopped ?? (() => false);
  const nowFn = options?.now ?? Date.now;
  const limit = Math.max(1, options?.limit ?? INLINE_VISUAL_SWEEP_LIMIT);
  const maxScan = Math.max(limit, options?.maxScan ?? INLINE_VISUAL_SWEEP_SCAN_LIMIT);
  const pageSize = Math.max(1, options?.pageSize ?? INLINE_VISUAL_DB_PAGE_SIZE);
  const dir = join(dataDir, INLINE_VISUAL_DIRECTORY);

  const entries = await readdir(dir, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (!entries || stopped()) {
    return { scanned: 0, removed: [], retained: [], skipped: Boolean(entries && stopped()) };
  }

  const files: { id: string; path: string }[] = [];
  for (const entry of entries) {
    if (stopped()) return { scanned: 0, removed: [], retained: [], skipped: true };
    if (!entry.isFile()) continue;
    const id = visualIdFromFilename(entry.name);
    if (!id) continue;
    files.push({ id, path: join(dir, entry.name) });
  }
  if (files.length === 0) {
    return { scanned: 0, removed: [], retained: [], skipped: false };
  }

  // Filter in-memory pending session references first (zero DB I/O), then stat candidates to
  // find aged files. If no file is older than the grace window, skip all DB/export scans.
  const allFileIds = new Set(files.map((item) => item.id));
  const pendingReferenced = new Set<string>();
  collectPendingReferences(store, allFileIds, pendingReferenced);

  const now = nowFn();
  const cutoff = now - INLINE_VISUAL_RECLAIM_GRACE_MS;
  const retained: string[] = [];
  const agedCandidates: { id: string; path: string; mtimeMs: number }[] = [];
  let scanned = 0;

  for (const file of files) {
    if (stopped()) return { scanned, removed: [], retained, skipped: true };
    if (pendingReferenced.has(file.id)) {
      retained.push(file.id);
      continue;
    }
    if (scanned >= maxScan) break;
    scanned += 1;
    const info = await stat(file.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!info || !info.isFile()) continue;
    if (info.mtimeMs > cutoff) {
      retained.push(file.id);
      continue;
    }
    agedCandidates.push({ id: file.id, path: file.path, mtimeMs: info.mtimeMs });
  }

  if (agedCandidates.length === 0) {
    return { scanned, removed: [], retained, skipped: false };
  }

  const scanReferences = async (
    targetIds: ReadonlySet<string>,
    referenced: Set<string>,
    onDbPage?: (table: string, page: number) => Promise<void> | void,
  ): Promise<"ok" | "stopped" | "malformed"> => {
    collectPendingReferences(store, targetIds, referenced);
    if (store.db) {
      const ok = await collectDbReferencesPaged(store.db, targetIds, referenced, {
        stopped,
        pageSize,
        onDbPage,
      });
      if (!ok) return "stopped";
    } else {
      const sessionRows = await store.sessions();
      if (stopped()) return "stopped";
      if (
        !Array.isArray(sessionRows) ||
        sessionRows.some((item) => !item?.session || !Array.isArray(item.session.blocks))
      ) {
        return "malformed";
      }
      for (const item of sessionRows) {
        for (const id of inlineVisualIds(item.session)) {
          if (targetIds.has(id)) referenced.add(id);
        }
      }
    }

    const exportsOk = await collectExportReferences(dataDir, targetIds, referenced, stopped);
    if (!exportsOk) return "stopped";

    if (options?.extraReferenceSources) {
      for (const source of options.extraReferenceSources) {
        if (stopped()) return "stopped";
        const ids = await source();
        for (const id of ids) {
          if (typeof id === "string" && targetIds.has(id)) referenced.add(id);
        }
      }
    }
    return "ok";
  };

  const candidateIds = new Set(agedCandidates.map((item) => item.id));
  const referenced = new Set<string>();
  let verifiedMutationVersion = store.db?.dataMutationVersion;

  const firstPass = await scanReferences(candidateIds, referenced, options?.onDbPage);
  if (firstPass !== "ok") {
    return {
      scanned,
      removed: [],
      retained: [...retained, ...agedCandidates.map((item) => item.id)],
      skipped: true,
    };
  }

  // Filter references BEFORE applying the removal limit so any number of older referenced files
  // never stalls cleanup of orphans.
  const unreferencedAged: { id: string; path: string; mtimeMs: number }[] = [];
  for (const candidate of agedCandidates) {
    if (referenced.has(candidate.id)) {
      retained.push(candidate.id);
    } else {
      unreferencedAged.push(candidate);
    }
  }
  if (unreferencedAged.length === 0) {
    return { scanned, removed: [], retained, skipped: false };
  }

  unreferencedAged.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let batch = unreferencedAged.slice(0, limit);

  // Re-check pending sessions and, if any DB write committed while we were paging, run a bounded
  // verification pass for the candidate batch so a reference added mid-sweep keeps its file.
  const batchIds = new Set(batch.map((item) => item.id));
  collectPendingReferences(store, batchIds, referenced);
  if (store.db && store.db.dataMutationVersion !== verifiedMutationVersion) {
    verifiedMutationVersion = store.db.dataMutationVersion;
    const remainingIds = new Set(batch.filter((item) => !referenced.has(item.id)).map((c) => c.id));
    if (remainingIds.size > 0) {
      const verifiedReferenced = new Set<string>();
      const verifyPass = await scanReferences(remainingIds, verifiedReferenced);
      collectPendingReferences(store, remainingIds, verifiedReferenced);
      if (verifyPass !== "ok" || store.db.dataMutationVersion !== verifiedMutationVersion) {
        return {
          scanned,
          removed: [],
          retained: [...retained, ...batch.map((item) => item.id)],
          skipped: true,
        };
      }
      for (const id of verifiedReferenced) referenced.add(id);
    }
  }

  batch = batch.filter((candidate) => {
    if (referenced.has(candidate.id)) {
      retained.push(candidate.id);
      return false;
    }
    return true;
  });

  const removed: string[] = [];
  for (const candidate of batch) {
    if (stopped()) break;
    if (options?.beforeRemove) {
      await options.beforeRemove(candidate.id);
    }
    const outcome = await withInlineVisualLock(dataDir, candidate.id, async () => {
      // Fail closed if a pending session or new DB write appeared right before removal.
      const single = new Set([candidate.id]);
      const lateRef = new Set<string>();
      collectPendingReferences(store, single, lateRef);
      if (
        lateRef.has(candidate.id) ||
        (store.db && store.db.dataMutationVersion !== verifiedMutationVersion)
      ) {
        return "retained" as const;
      }
      // Re-check file metadata inside the per-id lock shared with `storeInlineVisual` so a
      // concurrent rewrite can never be deleted between the last stat and `rm()`.
      const latest = await stat(candidate.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (!latest || !latest.isFile()) return "missing" as const;
      if (
        latest.mtimeMs !== candidate.mtimeMs ||
        latest.mtimeMs > nowFn() - INLINE_VISUAL_RECLAIM_GRACE_MS
      ) {
        return "retained" as const;
      }
      await rm(candidate.path, { force: true });
      return "removed" as const;
    });
    if (outcome === "retained") retained.push(candidate.id);
    else if (outcome === "removed") removed.push(candidate.id);
  }

  return { scanned, removed, retained, skipped: false };
}
