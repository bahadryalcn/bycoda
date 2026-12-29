import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { INLINE_VISUAL_ID } from "../../src/features/sessions/model/inlineVisual";
import { INLINE_VISUAL_DIRECTORY } from "./inline-visual-store";

/** A file this young may belong to a write whose transcript block is not saved yet. */
export const INLINE_VISUAL_RECLAIM_GRACE_MS = 60 * 60 * 1000;

/** Maximum aged orphan visual files inspected/removed in one maintenance pass. */
export const INLINE_VISUAL_SWEEP_LIMIT = 256;

type VisualBearing = { blocks: readonly { inlineVisual?: unknown }[] };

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
    if (visual?.version === 2 && typeof visual.id === "string" && INLINE_VISUAL_ID.test(visual.id))
      ids.add(visual.id);
  }
  return [...ids];
}

function visualIdFromFilename(name: string): string | null {
  if (!name.endsWith(".json")) return null;
  const stem = name.slice(0, -".json".length);
  return INLINE_VISUAL_ID.test(stem) ? stem : null;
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
  now?: number;
}): Promise<{ removed: string[]; retained: string[] }> {
  const referenced = new Set(input.remaining.flatMap(inlineVisualIds));
  const now = input.now ?? Date.now();
  const removed: string[] = [];
  const retained: string[] = [];
  for (const id of new Set(input.deletedIds)) {
    if (referenced.has(id)) {
      retained.push(id);
      continue;
    }
    const path = join(input.dataDir, INLINE_VISUAL_DIRECTORY, `${id}.json`);
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!info) continue;
    if (info.mtimeMs > now - INLINE_VISUAL_RECLAIM_GRACE_MS) {
      retained.push(id);
      continue;
    }
    await rm(path, { force: true });
    removed.push(id);
  }
  return { removed, retained };
}

/**
 * Runs only after a successful permanent delete. A failed scan of the remaining
 * sessions removes nothing, because ownership would then be unproven.
 * shortcut: scans every session per delete; add a reference index if deletes get slow.
 */
export async function retireDeletedSessionVisuals(
  store: { sessions(): Promise<{ session: VisualBearing }[]> },
  dataDir: string,
  deletedIds: readonly string[],
  options?: { now?: number },
): Promise<{ removed: string[]; retained: string[] }> {
  if (deletedIds.length === 0) return { removed: [], retained: [] };
  const remaining = (await store.sessions()).map((item) => item.session);
  return reclaimDeletedInlineVisuals({ dataDir, deletedIds, remaining, now: options?.now });
}

/**
 * Bounded, restart-safe maintenance sweep over `inline-visuals/`.
 * Reclaims aged v2 `<sha256>.json` files left behind when a session was deleted inside the
 * grace window or when a process crashed between writing the visual file and saving the
 * transcript. Never removes files when the session scan fails or is incomplete, when any
 * live or archived session references the id, or when a concurrent write refreshed the file.
 */
export async function sweepOrphanInlineVisuals(
  store: { sessions(): Promise<{ session: VisualBearing }[]> },
  dataDir: string,
  options?: {
    now?: () => number;
    limit?: number;
    stopped?: () => boolean;
  },
): Promise<InlineVisualSweepResult> {
  const stopped = options?.stopped ?? (() => false);
  const nowFn = options?.now ?? Date.now;
  const limit = Math.max(1, options?.limit ?? INLINE_VISUAL_SWEEP_LIMIT);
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

  const now = nowFn();
  const cutoff = now - INLINE_VISUAL_RECLAIM_GRACE_MS;
  const agedCandidates: { id: string; path: string; mtimeMs: number }[] = [];
  const retained: string[] = [];
  let scanned = 0;

  for (const entry of entries) {
    if (stopped()) return { scanned, removed: [], retained, skipped: true };
    if (!entry.isFile()) continue;
    const id = visualIdFromFilename(entry.name);
    if (!id) continue;
    scanned += 1;
    const path = join(dir, entry.name);
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!info || !info.isFile()) continue;
    if (info.mtimeMs > cutoff) {
      retained.push(id);
      continue;
    }
    agedCandidates.push({ id, path, mtimeMs: info.mtimeMs });
  }

  if (agedCandidates.length === 0) {
    return { scanned, removed: [], retained, skipped: false };
  }

  // Oldest orphans first, bounded per pass so maintenance stays fast.
  agedCandidates.sort((a, b) => a.mtimeMs - b.mtimeMs);
  const batch = agedCandidates.slice(0, limit);

  const sessionRows = await store.sessions();
  if (stopped()) {
    return { scanned, removed: [], retained, skipped: true };
  }
  if (
    !Array.isArray(sessionRows) ||
    sessionRows.some((item) => !item?.session || !Array.isArray(item.session.blocks))
  ) {
    return {
      scanned,
      removed: [],
      retained: [...retained, ...batch.map((item) => item.id)],
      skipped: true,
    };
  }

  const referenced = new Set(sessionRows.flatMap((item) => inlineVisualIds(item.session)));
  const removed: string[] = [];

  for (const candidate of batch) {
    if (stopped()) break;
    if (referenced.has(candidate.id)) {
      retained.push(candidate.id);
      continue;
    }
    // Re-check file metadata right before removal so a concurrent write that refreshed
    // this content-addressed visual (bumping mtime into the grace window) is never deleted.
    const latest = await stat(candidate.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!latest || !latest.isFile()) continue;
    if (
      latest.mtimeMs !== candidate.mtimeMs ||
      latest.mtimeMs > nowFn() - INLINE_VISUAL_RECLAIM_GRACE_MS
    ) {
      retained.push(candidate.id);
      continue;
    }
    await rm(candidate.path, { force: true });
    removed.push(candidate.id);
  }

  return { scanned, removed, retained, skipped: false };
}
