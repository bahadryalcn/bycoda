import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { INLINE_VISUAL_ID, toolInlineVisual } from "../../src/features/sessions/model/inlineVisual";
import { INLINE_VISUAL_DIRECTORY, withInlineVisualLock } from "./inline-visual-store";

/** A file this young may belong to a write whose transcript block is not saved yet. */
export const INLINE_VISUAL_RECLAIM_GRACE_MS = 60 * 60 * 1000;

/** Maximum aged orphan visual files removed in one maintenance pass. */
export const INLINE_VISUAL_SWEEP_LIMIT = 256;

/** Upper bound on unreferenced candidate files stat'd per maintenance pass. */
export const INLINE_VISUAL_SWEEP_SCAN_LIMIT = 4096;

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
  storeScope?<T>(work: () => Promise<T>): Promise<T>;
};

export type InlineVisualRetentionStore = {
  sessions(): Promise<{ session: VisualBearing }[]>;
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

async function collectDbReferences(
  db: SqliteLike,
  candidates: ReadonlySet<string>,
  referenced: Set<string>,
  stopped: () => boolean,
): Promise<boolean> {
  const run = async () => {
    const tables = await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    const existing = new Set(tables.map((row) => String(row.name)));
    for (const { table, column } of DB_REFERENCE_TABLES) {
      if (stopped()) return false;
      if (!existing.has(table)) continue;
      const rows = await db
        .prepare(`SELECT "${column}" AS text FROM "${table}" WHERE "${column}" IS NOT NULL`)
        .all();
      for (const row of rows) {
        if (typeof row.text === "string" && row.text.length >= 64) {
          collectCandidateIdsFromText(row.text, candidates, referenced);
        }
      }
    }
    return true;
  };
  return db.storeScope ? db.storeScope(run) : run();
}

async function collectExportReferences(
  dataDir: string,
  candidates: ReadonlySet<string>,
  referenced: Set<string>,
  stopped: () => boolean,
): Promise<boolean> {
  const exportDirs = [
    join(dataDir, "handoff-history", "exports"),
    join(dataDir, "handoff-history", "blobs"),
  ];
  for (const dir of exportDirs) {
    if (stopped()) return false;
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
      const text = await readFile(join(dir, entry.name), "utf8");
      collectCandidateIdsFromText(text, candidates, referenced);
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
 * shortcut: scans every session per delete; add a reference index if deletes get slow.
 */
export async function retireDeletedSessionVisuals(
  store: InlineVisualRetentionStore,
  dataDir: string,
  deletedIds: readonly string[],
  options?: { now?: number },
): Promise<{ removed: string[]; retained: string[] }> {
  if (deletedIds.length === 0) return { removed: [], retained: [] };
  const candidates = new Set(deletedIds);
  const remaining = (await store.sessions()).map((item) => item.session);
  const additionalReferenced = new Set<string>();
  if (store.db) {
    await collectDbReferences(store.db, candidates, additionalReferenced, () => false);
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
 * Reclaims aged v2 `<sha256>.json` files left behind when a session was deleted inside the
 * grace window or when a process crashed between writing the visual file and saving the
 * transcript. Filters referenced visuals across all stores before bounding removals,
 * serializes removal with store writes per visual id, and removes nothing if any reference
 * source fails or is incomplete.
 */
export async function sweepOrphanInlineVisuals(
  store: InlineVisualRetentionStore,
  dataDir: string,
  options?: {
    now?: () => number;
    limit?: number;
    maxScan?: number;
    stopped?: () => boolean;
    extraReferenceSources?: readonly (() => Promise<Iterable<string>> | Iterable<string>)[];
    /** Internal test hook invoked after the pre-lock check and before acquiring the per-id lock. */
    beforeRemove?: (id: string) => Promise<void> | void;
  },
): Promise<InlineVisualSweepResult> {
  const stopped = options?.stopped ?? (() => false);
  const nowFn = options?.now ?? Date.now;
  const limit = Math.max(1, options?.limit ?? INLINE_VISUAL_SWEEP_LIMIT);
  const maxScan = Math.max(limit, options?.maxScan ?? INLINE_VISUAL_SWEEP_SCAN_LIMIT);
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

  const candidateIds = new Set(files.map((item) => item.id));

  // Scan every reference source FIRST (fail-closed: if any source throws or is malformed,
  // remove nothing). Filtering references before applying the removal limit ensures any number
  // of referenced files never stalls cleanup of orphans.
  const sessionRows = await store.sessions();
  if (stopped()) {
    return { scanned: 0, removed: [], retained: [], skipped: true };
  }
  if (
    !Array.isArray(sessionRows) ||
    sessionRows.some((item) => !item?.session || !Array.isArray(item.session.blocks))
  ) {
    return {
      scanned: files.length,
      removed: [],
      retained: files.map((item) => item.id),
      skipped: true,
    };
  }

  const referenced = new Set<string>();
  for (const item of sessionRows) {
    for (const id of inlineVisualIds(item.session)) {
      if (candidateIds.has(id)) referenced.add(id);
    }
  }

  if (store.db) {
    const ok = await collectDbReferences(store.db, candidateIds, referenced, stopped);
    if (!ok) {
      return { scanned: 0, removed: [], retained: [], skipped: true };
    }
  }

  const exportsOk = await collectExportReferences(dataDir, candidateIds, referenced, stopped);
  if (!exportsOk) {
    return { scanned: 0, removed: [], retained: [], skipped: true };
  }

  if (options?.extraReferenceSources) {
    for (const source of options.extraReferenceSources) {
      if (stopped()) return { scanned: 0, removed: [], retained: [], skipped: true };
      const ids = await source();
      for (const id of ids) {
        if (typeof id === "string" && candidateIds.has(id)) referenced.add(id);
      }
    }
  }

  const now = nowFn();
  const cutoff = now - INLINE_VISUAL_RECLAIM_GRACE_MS;
  const retained: string[] = [];
  const unreferenced: { id: string; path: string }[] = [];
  for (const file of files) {
    if (referenced.has(file.id)) {
      retained.push(file.id);
    } else {
      unreferenced.push(file);
    }
  }

  // Bound the stat scan over unreferenced candidates so a large burst of fresh orphans cannot
  // block a maintenance pass.
  const agedUnreferenced: { id: string; path: string; mtimeMs: number }[] = [];
  let scanned = 0;
  for (const candidate of unreferenced) {
    if (stopped()) return { scanned, removed: [], retained, skipped: true };
    if (scanned >= maxScan) break;
    scanned += 1;
    const info = await stat(candidate.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!info || !info.isFile()) continue;
    if (info.mtimeMs > cutoff) {
      retained.push(candidate.id);
      continue;
    }
    agedUnreferenced.push({ id: candidate.id, path: candidate.path, mtimeMs: info.mtimeMs });
  }

  if (agedUnreferenced.length === 0) {
    return { scanned, removed: [], retained, skipped: false };
  }

  // Limit removals AFTER filtering references so oldest orphans are always reclaimed.
  agedUnreferenced.sort((a, b) => a.mtimeMs - b.mtimeMs);
  const batch = agedUnreferenced.slice(0, limit);
  const removed: string[] = [];

  for (const candidate of batch) {
    if (stopped()) break;
    if (options?.beforeRemove) {
      await options.beforeRemove(candidate.id);
    }
    const outcome = await withInlineVisualLock(dataDir, candidate.id, async () => {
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
