import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { compareSessionSummaries } from "../../features/sessions/model/compareSessionSummaries";
import type { RemoteRailSession } from "../../features/connections/model/remoteRailSessions";
import type { ProjectLinks } from "../../features/projects/model/projectRepositories";
import { isRemoteProjectPath, sameProjectPath } from "../../features/projects/model/recents";
import { isListedConversation } from "../../shared/model/host-contracts/delegation";
import { pathKey } from "../../shared/lib/paths";
import type { SessionListRow } from "./sessionListWindow";
import { remoteSessionSummary } from "./sidebarSessionCollections";

/**
 * A project that is one repository on several machines lists the sessions of
 * all its copies together. Each machine still owns its sessions: the open
 * copy's list keeps every action, and the other copies' sessions join it as
 * rows that open on their own machine.
 */

/** The other copies of the open project, leaving out the ones the user has locked away. */
export function otherProjectCopies(
  links: ProjectLinks,
  cwd: string,
  isLocked: (path: string) => boolean,
): string[] {
  if (!cwd || cwd === "~") return [];
  return links.copiesOf(cwd).filter((copy) => !sameProjectPath(copy, cwd) && !isLocked(copy));
}

/** This computer's copy among them, whose sessions come from the local store. */
export function localProjectCopy(copies: readonly string[]): string | undefined {
  return copies.find((copy) => !isRemoteProjectPath(copy));
}

export type CopySessions = {
  sessions: SessionSummary[];
  /** Copies whose machine has not answered: their rows are the last known list. */
  stale: ReadonlySet<string>;
  /** Remote copies' sessions their machine reports running, and waiting for input. A local
   * copy's live state is this computer's own and comes from its busy and approval sets. */
  busy: ReadonlySet<string>;
  needsInput: ReadonlySet<string>;
};

/**
 * The other copies' conversations. A remote copy's come from the list its
 * machine last gave the rail, a local copy's from this computer's store.
 */
export function copySessions(
  copies: readonly string[],
  remoteRows: readonly RemoteRailSession[],
  localRows: readonly SessionSummary[],
  showBackground = false,
): CopySessions {
  const sessions: SessionSummary[] = [];
  const stale = new Set<string>();
  const busy = new Set<string>();
  const needsInput = new Set<string>();
  const seen = new Set<string>();
  const add = (session: SessionSummary) => {
    const key = copySessionKey(session);
    if (seen.has(key)) return;
    seen.add(key);
    sessions.push(session);
  };
  for (const copy of copies) {
    if (!isRemoteProjectPath(copy)) {
      for (const row of localRows) {
        if (
          sameProjectPath(row.cwd, copy) &&
          isListedConversation(row, showBackground) &&
          !row.orchestrationLeadId &&
          !row.draft
        )
          add(row);
      }
      continue;
    }
    for (const { project, session, fresh } of remoteRows) {
      if (
        !sameProjectPath(project, copy) ||
        session.draft ||
        !isListedConversation(session, showBackground)
      )
        continue;
      if (!fresh) stale.add(pathKey(copy));
      // A cached list's status is not trusted: only a fresh answer marks live work.
      if (fresh && session.needsInput) needsInput.add(session.id);
      else if (fresh && session.status === "running") busy.add(session.id);
      add(remoteSessionSummary(session, copy));
    }
  }
  return { sessions: sessions.sort(compareSessionSummaries), stale, busy, needsInput };
}

export function copySessionKey(session: Pick<SessionSummary, "cwd" | "id">): string {
  return `copy:${pathKey(session.cwd)}\0${session.id}`;
}

export function isCopyRow(row: SessionListRow): boolean {
  return row.kind === "session" && row.section === "copy";
}

function copyRow(session: SessionSummary, groupSection?: "pinned"): SessionListRow {
  return {
    kind: "session",
    key: copySessionKey(session),
    session,
    section: "copy",
    depth: 0,
    ...(groupSection ? { groupSection } : {}),
  };
}

/**
 * Places the other copies' sessions in the open copy's list, so the project's
 * list reads the same from either machine. A pinned copy session joins the
 * Pinned block after the open copy's own pins; the block appears for it when
 * the open copy has none. Every other copy session goes among the loose rows,
 * after the last one that is not older than it. Reminders, folders and the
 * settled shelf belong to the open copy, and its own order stays untouched.
 */
export function mergeCopyRows(
  rows: readonly SessionListRow[],
  copies: readonly SessionSummary[],
  pinned: { collapsed: boolean; expandCollapsed: boolean } = {
    collapsed: false,
    expandCollapsed: false,
  },
): SessionListRow[] {
  if (copies.length === 0) return rows as SessionListRow[];
  const pinnedCopies = copies.filter((session) => session.pinned).sort(compareSessionSummaries);
  const looseRows = mergeLooseCopyRows(
    rows,
    copies.filter((session) => !session.pinned),
  );
  return pinnedCopies.length > 0 ? mergePinnedCopyRows(looseRows, pinnedCopies, pinned) : looseRows;
}

function mergePinnedCopyRows(
  rows: readonly SessionListRow[],
  copies: readonly SessionSummary[],
  { collapsed, expandCollapsed }: { collapsed: boolean; expandCollapsed: boolean },
): SessionListRow[] {
  const header = rows.findIndex((row) => row.kind === "group" && row.entry.kind === "pinned");
  const existing = header < 0 ? undefined : rows[header];
  const entry =
    existing?.kind === "group" && existing.entry.kind === "pinned"
      ? existing.entry
      : { kind: "pinned" as const, collapsed, sessions: [], folders: [] };
  // The header counts and reports the status of every pinned session, the copies' included.
  const group: SessionListRow = {
    kind: "group",
    key: "group:pinned",
    entry: { ...entry, sessions: [...entry.sessions, ...copies] },
  };
  const children =
    entry.collapsed && !expandCollapsed ? [] : copies.map((session) => copyRow(session, "pinned"));
  if (header >= 0) {
    let end = header + 1;
    while (end < rows.length && rowInPinned(rows[end])) end += 1;
    return [
      ...rows.slice(0, header),
      group,
      ...rows.slice(header + 1, end),
      ...children,
      ...rows.slice(end),
    ];
  }
  // Where the open copy's own Pinned block would be: above its loose rows.
  let at = rows.findIndex(
    (row) =>
      row.kind === "session" &&
      row.depth === 0 &&
      (row.section === "ungrouped" || row.section === "copy"),
  );
  if (at < 0) at = rows.findIndex((row) => row.kind === "group" && row.entry.kind === "settled");
  if (at < 0) at = rows.length;
  return [...rows.slice(0, at), group, ...children, ...rows.slice(at)];
}

function rowInPinned(row: SessionListRow): boolean {
  return (row.kind === "session" || row.kind === "folder") && row.groupSection === "pinned";
}

function mergeLooseCopyRows(
  rows: readonly SessionListRow[],
  copies: readonly SessionSummary[],
): SessionListRow[] {
  if (copies.length === 0) return rows as SessionListRow[];
  const loose = (row: SessionListRow) => row.kind === "session" && row.section === "ungrouped";
  const first = rows.findIndex(loose);
  let end = first;
  if (first < 0) {
    // No loose rows: the copies go where they would be, above the settled shelf.
    const shelf = rows.findIndex((row) => row.kind === "group" && row.entry.kind === "settled");
    end = shelf < 0 ? rows.length : shelf;
  } else {
    while (end < rows.length && loose(rows[end])) end += 1;
  }
  const start = first < 0 ? end : first;
  const merged: SessionListRow[] = rows.slice(start, end);
  for (const session of [...copies].sort(compareSessionSummaries)) {
    let at = 0;
    for (let index = merged.length - 1; index >= 0; index -= 1) {
      const row = merged[index];
      if (row.kind !== "session") continue;
      const newerOrEqual = isCopyRow(row)
        ? true
        : compareSessionSummaries(
            { ...row.session, pinned: false },
            { ...session, pinned: false },
          ) <= 0;
      if (newerOrEqual) {
        at = index + 1;
        break;
      }
    }
    merged.splice(at, 0, copyRow(session));
  }
  return [...rows.slice(0, start), ...merged, ...rows.slice(end)];
}
