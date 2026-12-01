import {
  localHostRevision,
  localHostSessionRows,
  refreshLocalHostSessions,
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

function visibleRows(query: SessionListQuery): SessionSummary[] {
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
  for (const entry of localHostSessionRows().values()) {
    const summary = entry.summary;
    // Delegated children and background work belong to their parent conversation, and an idle
    // inbox discussion to its item.
    if (summary.delegationParent || summary.backgroundOwner || isHiddenDiscussionRow(summary))
      continue;
    const row = hostRowSummary(entry);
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
  return rows.sort((a, b) => activityOf(b) - activityOf(a) || (a.id < b.id ? -1 : +(a.id > b.id)));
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

/** Moves when a list-visible session field changes; re-reads the Host to find out. */
export async function sessionListFeedRevision(): Promise<number> {
  await refreshLocalHostSessions();
  return localHostRevision();
}
