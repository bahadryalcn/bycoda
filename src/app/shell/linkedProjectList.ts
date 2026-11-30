import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import {
  sessionOwnerKey,
  type SessionNavigationItem,
} from "../../features/sessions/model/sessionNavigation";
import type { SettledState } from "../../features/sessions/model/settledOwner";
import { sameProjectPath } from "../../shared/lib/paths";
import type { SessionListRow } from "./sessionListWindow";

/**
 * The pure rules of a project's session list when its repository is on several computers. The
 * list is one collection of every unlocked copy's conversations; which copy is open changes only
 * which rows carry the open copy's full actions.
 */

/** Row identity for the window and its scroll: the same on every computer's selection. */
export const sessionRowKey = (session: Pick<SessionSummary, "id" | "cwd">) =>
  `session:${sessionOwnerKey(session)}`;

/** Whether this session is one of the open list's own rows; the other copies' rows act through their own Host. */
export const ownedHere = (session: Pick<SessionSummary, "cwd">, copies: readonly string[]) =>
  !copies.some((copy) => sameProjectPath(copy, session.cwd));

/**
 * The open copy's rows followed by the other copies' rows. A session is listed once per owner:
 * the same id on two computers is two rows.
 */
export function unionSessions(
  own: readonly SessionSummary[],
  foreign: readonly SessionSummary[],
): SessionSummary[] {
  if (foreign.length === 0) return own as SessionSummary[];
  const seen = new Set(own.map(sessionOwnerKey));
  const rows = [...own];
  for (const session of foreign) {
    const key = sessionOwnerKey(session);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(session);
  }
  return rows;
}

/** The union of live-status id sets, keeping the first set itself when nothing is added. */
export function unionIds(first: Set<string>, ...more: readonly ReadonlySet<string>[]): Set<string> {
  const extra = more.filter((ids) => ids.size > 0);
  if (extra.length === 0) return first;
  const ids = new Set(first);
  for (const set of extra) for (const id of set) ids.add(id);
  return ids;
}

/**
 * An owner whose settled marks are not read yet must not pour its whole history into the list as
 * if every session were active. Its rows wait, except the ones the owner needs to see now.
 */
export function holdBackUnknownSettled(
  rows: SessionSummary[],
  stateOf: (session: SessionSummary) => SettledState,
  keep: (session: SessionSummary) => boolean,
): SessionSummary[] {
  let held = false;
  const kept = rows.filter((session) => {
    if (stateOf(session) !== "unknown" || keep(session)) return true;
    held = true;
    return false;
  });
  return held ? kept : rows;
}

/** The sessions the drawn rows hold, in drawn order, each with its owner. */
export function navigationItemsOf(rows: readonly SessionListRow[]): SessionNavigationItem[] {
  const items: SessionNavigationItem[] = [];
  for (const row of rows) {
    if (row.kind === "session") items.push({ id: row.session.id, cwd: row.session.cwd });
  }
  return items;
}

/** The ids of the open list's own rows, which are the only ones selection and bulk actions reach. */
export function ownNavigationIds(
  items: readonly SessionNavigationItem[],
  copies: readonly string[],
): string[] {
  return items.filter((item) => ownedHere(item, copies)).map((item) => item.id);
}

export type OwnerGroup = { cwd: string; sessions: SessionSummary[] };

/**
 * Folders and reminders name sessions by id alone, so they take the first session of that id
 * (the open copy's before another copy's). The rows of a later session with the same id stay
 * loose. Returns `sessions` itself when no id repeats.
 */
export function firstSessionPerId(sessions: SessionSummary[]): SessionSummary[] {
  const seen = new Set<string>();
  let repeated = false;
  const first = sessions.filter((session) => {
    if (!seen.has(session.id)) {
      seen.add(session.id);
      return true;
    }
    repeated = true;
    return false;
  });
  return repeated ? first : sessions;
}

/** Sessions no folder holds; a folder holds the first session of an id, not a later namesake. */
export function ungroupedAcrossOwners(
  sessions: SessionSummary[],
  folderMemberIds: ReadonlySet<string>,
): SessionSummary[] {
  const taken = new Set<string>();
  return sessions.filter((session) => {
    if (!folderMemberIds.has(session.id) || taken.has(session.id)) return true;
    taken.add(session.id);
    return false;
  });
}

/** Sessions grouped by their owner, keeping the order of first appearance. */
export function groupByOwner(sessions: readonly SessionSummary[]): OwnerGroup[] {
  const groups: OwnerGroup[] = [];
  for (const session of sessions) {
    const group = groups.find((entry) => sameProjectPath(entry.cwd, session.cwd));
    if (group) group.sessions.push(session);
    else groups.push({ cwd: session.cwd, sessions: [session] });
  }
  return groups;
}
