import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import {
  localHostRevision,
  localHostSessionRows,
  refreshLocalHostSessions,
  subscribeLocalHost,
  whenLocalHostIndexed,
} from "../../connections/public/localHost";
import { isHiddenDiscussionRow } from "../model/discussionVisibility";
import { hostRowSummary, type SessionSummary } from "./sessionStore";

/** One settled record of the Host lifecycle list. */
export type SettledMark = { id: string; settledAt: number | null };

export type SessionListQuery = {
  /** Pinned rows and the rest are separate queries (index order). */
  pinned: boolean;
  /** Activity at or after this time (ms); absent means all time. */
  since?: number;
  /** Exact stored cwd values. */
  cwds?: string[];
  settled?: SettledMark[];
  /** `exclude` drops settled rows; `only` returns the Settled shelf rows. */
  settledMode?: "exclude" | "only";
  /** Case-insensitive title, model, provider, branch or folder words. */
  title?: string;
  /** true lists archived rows only; absent or false lists unarchived rows only. */
  archived?: boolean;
  /** Default 100, clamped to 1..2000. */
  limit?: number;
};

export type SessionListCursor = { activityAt: number; id: string };

export const SESSION_LIST_MAX_LIMIT = 2000;
const DEFAULT_LIMIT = 100;
/** Activity within this window after a settle mark still counts as settled. */
const SETTLED_GRACE_MS = 5000;
const MAX_TITLE_WORDS = 8;

const activityOf = (row: SessionSummary) => row.lastActivityAt ?? row.updatedAt;

/** Latest mark per id; a mark without a time (always settled) beats any timestamp. */
function mergedMarks(marks: readonly SettledMark[]): Map<string, number | null> {
  const merged = new Map<string, number | null>();
  for (const mark of marks) {
    const current = merged.get(mark.id);
    if (current === undefined) merged.set(mark.id, mark.settledAt);
    else if (current === null || mark.settledAt === null) merged.set(mark.id, null);
    else merged.set(mark.id, Math.max(current, mark.settledAt));
  }
  return merged;
}

const sortRows = (a: SessionSummary, b: SessionSummary) =>
  activityOf(b) - activityOf(a) || (a.id < b.id ? -1 : +(a.id > b.id));

const RESULT_CACHE_MAX = 32;
let cache:
  | {
      revision: number;
      source: ReadonlyMap<string, unknown>;
      size: number;
      /** Every listed row that is not hidden, built once and sorted newest activity first. */
      base: SessionSummary[];
      /** Filtered rows per query, so each page and count of one refresh share a single pass. */
      results: Map<string, SessionSummary[]>;
    }
  | undefined;

/** The rows of the current Host revision: summaries are built and sorted once per revision. */
function currentCache() {
  const source = localHostSessionRows();
  const revision = localHostRevision();
  if (cache && cache.revision === revision && cache.source === source && cache.size === source.size)
    return cache;
  const base: SessionSummary[] = [];
  for (const entry of source.values()) {
    const summary = entry.summary;
    // Delegated children and background work belong to their parent conversation, and an idle
    // inbox discussion to its item.
    if (summary.delegationParent || summary.backgroundOwner || isHiddenDiscussionRow(summary))
      continue;
    base.push(hostRowSummary(entry));
  }
  base.sort(sortRows);
  cache = { revision, source, size: source.size, base, results: new Map() };
  return cache;
}

function visibleRows(query: SessionListQuery): SessionSummary[] {
  const { base, results } = currentCache();
  const { limit: _limit, ...filter } = query;
  const key = JSON.stringify(filter);
  const cached = results.get(key);
  if (cached) return cached;
  const rows = filterRows(base, query);
  if (results.size >= RESULT_CACHE_MAX) results.clear();
  results.set(key, rows);
  return rows;
}

function filterRows(base: readonly SessionSummary[], query: SessionListQuery): SessionSummary[] {
  const marks = query.settled?.length ? mergedMarks(query.settled) : undefined;
  const mode = marks ? query.settledMode : undefined;
  // A settled-only list without marks matches nothing.
  if (query.settledMode === "only" && !marks) return [];
  const cwds = query.cwds ? new Set(query.cwds) : undefined;
  const words = (query.title ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_TITLE_WORDS);
  const rows: SessionSummary[] = [];
  for (const row of base) {
    if (!!row.archived !== !!query.archived || !!row.pinned !== query.pinned) continue;
    if (query.since !== undefined && activityOf(row) < query.since) continue;
    if (cwds && !cwds.has(row.cwd)) continue;
    if (marks && mode) {
      const settledAt = marks.get(row.id);
      const settled =
        settledAt !== undefined &&
        (settledAt === null || activityOf(row) <= settledAt + SETTLED_GRACE_MS);
      if (mode === "only" ? !settled : settled) continue;
    }
    if (words.length) {
      const haystack = [row.title, row.model, row.harness, row.branch, row.cwd, row.worktreeCwd]
        .filter(Boolean)
        .join("\n")
        .toLowerCase();
      if (!words.every((word) => haystack.includes(word))) continue;
    }
    rows.push(row);
  }
  // `base` is sorted and filtering keeps its order.
  return rows;
}

/** One keyset page of the Host's sessions, newest activity first. */
export async function listSessionPage(
  query: SessionListQuery,
  cursor: SessionListCursor | null,
): Promise<{ rows: SessionSummary[]; nextCursor: SessionListCursor | null; revision: number }> {
  await whenLocalHostIndexed();
  const limit = Math.min(SESSION_LIST_MAX_LIMIT, Math.max(1, query.limit ?? DEFAULT_LIMIT));
  let rows = visibleRows(query);
  if (cursor)
    rows = rows.filter((row) => {
      const activity = activityOf(row);
      return activity < cursor.activityAt || (activity === cursor.activityAt && row.id > cursor.id);
    });
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    rows: page,
    nextCursor: rows.length > limit && last ? { activityAt: activityOf(last), id: last.id } : null,
    revision: localHostRevision(),
  };
}

/** Matching rows grouped by cwd, ignoring `cwds` and `limit`. */
export async function countSessions(query: SessionListQuery): Promise<{
  groups: { cwd: string; count: number; latestActivityAt: number }[];
  total: number;
  revision: number;
}> {
  await whenLocalHostIndexed();
  const byCwd = new Map<string, { cwd: string; count: number; latestActivityAt: number }>();
  const rows = visibleRows({ ...query, cwds: undefined });
  for (const row of rows) {
    const group = byCwd.get(row.cwd) ?? { cwd: row.cwd, count: 0, latestActivityAt: 0 };
    group.count += 1;
    group.latestActivityAt = Math.max(group.latestActivityAt, activityOf(row));
    byCwd.set(row.cwd, group);
  }
  return {
    groups: [...byCwd.values()].sort(
      (a, b) => b.latestActivityAt - a.latestActivityAt || (a.cwd < b.cwd ? -1 : +(a.cwd > b.cwd)),
    ),
    total: rows.length,
    revision: localHostRevision(),
  };
}

/** Moves when a list-visible session field changes in this window's copy of the Host's lists. */
export function sessionListRevision(): number {
  return localHostRevision();
}

/** How often the Host's lists are re-read while someone watches them. */
const HOST_REREAD_MS = 2_000;
const watchers = new Set<() => void>();
let stopFeed: (() => void) | undefined;

/** A turn that runs or waits for an answer changes its row soon. */
function someoneWorks(): boolean {
  for (const { summary } of localHostSessionRows().values())
    if (summary.status === "running" || summary.needsInput) return true;
  return false;
}

function startFeed(): () => void {
  const tell = () => {
    for (const watcher of Array.from(watchers)) watcher();
  };
  const polling = startForegroundPolling(
    // A failed re-read tells nobody: the next one retries, and a watcher's own read reports it.
    () => refreshLocalHostSessions().then(tell, () => undefined),
    HOST_REREAD_MS,
    { urgent: someoneWorks() },
  );
  const stopIndex = subscribeLocalHost(() => {
    polling.setPeriod(HOST_REREAD_MS, someoneWorks());
    tell();
  });
  return () => {
    stopIndex();
    polling.stop();
  };
}

/**
 * Calls `listener` when the session lists may have changed: at once when this window's copy
 * changes, and after every re-read of the Host, so a watcher whose own read failed can retry.
 * While anyone watches, the Host is re-read on the shared foreground schedule: at once when
 * watching starts or the window returns, never while the window is hidden, and four times
 * slower once the user has been away for a minute, unless a listed conversation is working or
 * asking. Returns the function that stops watching.
 */
export function watchSessionListFeed(listener: () => void): () => void {
  watchers.add(listener);
  stopFeed ??= startFeed();
  return () => {
    watchers.delete(listener);
    if (watchers.size) return;
    stopFeed?.();
    stopFeed = undefined;
  };
}
