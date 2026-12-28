import { useState } from "react";
import { nextCrewManagedSessions } from "../../features/crews/model/crewPresentation";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import {
  compareSessionSummaries,
  filterSessionsByArchive,
  filterSessionsByQuery,
} from "../../features/sessions/data/sessionHistory";
import { useSessionRankSignals } from "../../features/sessions/hooks/useSessionRankSignals";
import type { useSettledShelf } from "../../features/sessions/hooks/useSettledShelf";
import {
  filterAssistantManagedSessions,
  filterSessionsByHarness,
  filterSessionsByStatus,
  filterSessionsByTime,
  filterSettledSessions,
  type SessionSidebarFilters,
} from "../../features/sessions/model/sessionFilters";
import {
  buildSessionList,
  mergeFolderSessionSummaries,
  type SessionFolder,
} from "../../features/sessions/model/sessionFolders";
import { orderLooseRows, type SessionOrder } from "../../features/sessions/model/sessionOrder";
import {
  reminderSessionIdWith,
  type SessionReminder,
} from "../../features/sessions/model/sessionReminders";
import { sessionStatusOrder } from "../../features/sessions/model/sessionStatusOrder";
import { fuzzyIncludes, prepareFuzzyQuery } from "../../shared/lib/fuzzy";
import { useRemoteSessionBindings } from "../../features/connections/public/useRemoteSessionBinding";
import { sameProjectPath } from "../../features/projects/model/recents";
import {
  firstSessionPerId,
  holdBackUnknownSettled,
  sessionRowKey,
  ungroupedAcrossOwners,
  unionSessions,
} from "./linkedProjectList";
import { flattenSessionList } from "./sessionListWindow";
import { folderCandidates } from "./sidebarSessionCollections";

const EMPTY_SESSIONS: SessionSummary[] = [];

type SessionListOptions = Pick<ReturnType<typeof useSettledShelf>, "isSettled" | "settledState"> & {
  shelveSettled: ReturnType<typeof useSettledShelf>["shelve"];
  cwd: string;
  remoteProject: boolean;
  projectSessions: SessionSummary[];
  openSessions: readonly SessionSummary[];
  copySessions: SessionSummary[];
  localCopyPath: string | undefined;
  holdsUnreadOwners: boolean;
  sessionFolders: SessionFolder[];
  sessionFilters: SessionSidebarFilters;
  now: number;
  liveBusyIds: Set<string>;
  liveApprovalIds: Set<string>;
  unseenFinishedIds: Set<string>;
  waitingIds: ReadonlySet<string>;
  deferredSearchQuery: string;
  activeListedSessionId: Parameters<typeof useSessionRankSignals>[2];
  draftAliasOf?: (sessionId: string) => string | undefined;
  reminders: readonly SessionReminder[];
  reminderSessionsCollapsed: boolean;
  pinnedSessionsCollapsed: boolean;
  pinnedOrder: SessionOrder["pinned"];
};

export function useSidebarSessionList({
  cwd,
  remoteProject,
  projectSessions,
  openSessions,
  copySessions,
  localCopyPath,
  holdsUnreadOwners,
  sessionFolders,
  sessionFilters,
  isSettled,
  settledState,
  shelveSettled,
  now,
  liveBusyIds,
  liveApprovalIds,
  unseenFinishedIds,
  waitingIds,
  deferredSearchQuery,
  activeListedSessionId,
  draftAliasOf,
  reminders,
  reminderSessionsCollapsed,
  pinnedSessionsCollapsed,
  pinnedOrder,
}: SessionListOptions) {
  const { sessionFor } = useRemoteSessionBindings();
  const reminderSessionId = (row: SessionSummary) => reminderSessionIdWith(row, sessionFor);
  const [crewManaged, setCrewManaged] = useState<{
    cwd: string;
    ids: Set<string>;
  }>({
    cwd: "",
    ids: new Set(),
  });
  const onCrewManagedChange = (path: string, ids: string[]) => {
    setCrewManaged((previous) => nextCrewManagedSessions(previous, path, ids));
  };
  const listedSessions = (() => {
    const own = mergeFolderSessionSummaries(
      projectSessions,
      folderCandidates(remoteProject, openSessions, sessionFilters.showBackground),
      sessionFolders,
    ).filter(
      (session) =>
        !session.orchestrationLeadId &&
        // The header's worktree choice scopes Changes only; every session stays listed.
        !(crewManaged.cwd === cwd && crewManaged.ids.has(session.id)),
    );
    // The project's other copies list beside the open copy's rows: the same set from either.
    const copyTabs = localCopyPath
      ? folderCandidates(
          false,
          openSessions.filter((session) => sameProjectPath(session.cwd, localCopyPath)),
          sessionFilters.showBackground,
        )
      : EMPTY_SESSIONS;
    return unionSessions(own, mergeFolderSessionSummaries(copySessions, copyTabs, sessionFolders));
  })();
  const filteredSessions = (() => {
    const filtered = filterSessionsByStatus(
      filterSessionsByTime(
        filterSessionsByHarness(
          filterAssistantManagedSessions(
            filterSettledSessions(
              filterSessionsByArchive(listedSessions, sessionFilters.showArchived),
              sessionFilters.showSettled,
              isSettled,
            ),
            sessionFilters.assistantManaged,
          ),
          sessionFilters.hiddenHarnesses,
        ),
        sessionFilters.time,
        now,
      ),
      sessionFilters.status,
      liveBusyIds,
      liveApprovalIds,
      unseenFinishedIds,
    );
    // An owner whose settled marks are unread keeps its quiet history out of a linked project's list.
    const shown = holdsUnreadOwners
      ? holdBackUnknownSettled(
          filtered,
          settledState,
          (session) =>
            !!session.pinned ||
            !!session.draft ||
            liveBusyIds.has(session.id) ||
            liveApprovalIds.has(session.id) ||
            unseenFinishedIds.has(session.id) ||
            waitingIds.has(session.id),
        )
      : filtered;
    return sessionsInRecencyOrder(shown);
  })();
  const visibleSessions = (() => {
    // The inline filter matches title, model, branch and the names of the groups holding a session.
    const textMatches = filterSessionsByQuery(filteredSessions, deferredSearchQuery);
    const groupMatches =
      sessionFolders.length && deferredSearchQuery.trim()
        ? sessionIdsInMatchingFolders(sessionFolders, deferredSearchQuery)
        : null;
    if (!groupMatches?.size) return textMatches;
    const textMatched = new Set(textMatches);
    return filteredSessions.filter(
      (session) => groupMatches.has(session.id) || textMatched.has(session),
    );
  })();

  const rank = useSessionRankSignals(
    visibleSessions,
    unseenFinishedIds,
    activeListedSessionId,
    draftAliasOf,
  );
  // Keep the complete loaded collection in the model; the shared window bounds the mounted rows.
  const { reminderIds, ungrouped, compareStatus } = (() => {
    const reminderIds = new Set(reminders.map((reminder) => reminder.sessionId));
    const loose = sessionFolders.length
      ? ungroupedAcrossOwners(
          filteredSessions,
          new Set(sessionFolders.flatMap((folder) => folder.sessionIds)),
        )
      : filteredSessions;
    const compareStatus = sessionStatusOrder(liveApprovalIds, liveBusyIds, {
      ...rank,
      now,
      waitingIds,
    });
    return {
      reminderIds,
      compareStatus,
      ungrouped: pinnedOrder?.length ? orderLooseRows(loose, pinnedOrder) : loose,
    };
  })();
  const sessionListEntries = (() => {
    let ungroupedVisible = ungrouped;
    if (ungrouped === filteredSessions) ungroupedVisible = visibleSessions;
    else if (visibleSessions !== filteredSessions) {
      const matches = new Set(visibleSessions);
      ungroupedVisible = ungrouped.filter((session) => matches.has(session));
    }
    // Folders take the first row of an id. A reminder belongs to one particular
    // Host, even when another copy has a row with that same id.
    const ordinary = (row: SessionSummary) => !reminderIds.has(reminderSessionId(row));
    const first = firstSessionPerId(visibleSessions);
    const builtList = buildSessionList(
      reminderIds.size ? first.filter(ordinary) : first,
      sessionFolders,
      reminderIds.size ? ungroupedVisible.filter(ordinary) : ungroupedVisible,
      pinnedSessionsCollapsed,
      undefined,
      compareStatus,
    );
    if (reminderIds.size) {
      const times = new Map(reminders.map((item) => [item.sessionId, item.dueAt]));
      const sessions = visibleSessions
        .filter((row) => !ordinary(row))
        .sort(
          (a, b) =>
            compareStatus(a, b) ||
            times.get(reminderSessionId(a))! - times.get(reminderSessionId(b))!,
        );
      if (sessions.length)
        builtList.unshift({ kind: "reminders", collapsed: reminderSessionsCollapsed, sessions });
    }
    // The Settled filter lists settled sessions in place instead of on the shelf.
    return sessionFilters.showSettled ? builtList : shelveSettled(builtList);
  })();
  const sessionRows = flattenSessionList(
    sessionListEntries,
    Boolean(deferredSearchQuery.trim()),
    sessionRowKey,
  );
  return { listedSessions, visibleSessions, reminderIds, sessionRows, onCrewManagedChange };
}

// Filters produce fresh arrays of the same immutable summaries. Compare their contents before sorting.
const sessionRecency = new WeakMap<
  SessionSummary,
  { source: SessionSummary[]; ordered: SessionSummary[] }
>();

function sessionsInRecencyOrder(rows: SessionSummary[]): SessionSummary[] {
  const first = rows[0];
  if (rows.length < 2) return rows;
  const previous = sessionRecency.get(first);
  if (
    previous?.source.length === rows.length &&
    rows.every((row, i) => row === previous.source[i])
  ) {
    return previous.ordered;
  }
  const ordered = [...rows].sort(compareSessionSummaries);
  sessionRecency.set(first, { source: rows, ordered });
  return ordered;
}

/** Every session inside a group (or a subgroup of one) whose name matches the filter. */
function sessionIdsInMatchingFolders(folders: SessionFolder[], query: string): Set<string> {
  const ids = new Set<string>();
  const prepared = prepareFuzzyQuery(query);
  const childrenOf = new Map<string, SessionFolder[]>();
  for (const folder of folders) {
    if (folder.parentId) {
      const siblings = childrenOf.get(folder.parentId);
      if (siblings) siblings.push(folder);
      else childrenOf.set(folder.parentId, [folder]);
    }
  }
  const addAll = (folder: SessionFolder, seen: Set<string>) => {
    if (seen.has(folder.id)) return;
    seen.add(folder.id);
    for (const id of folder.sessionIds) ids.add(id);
    for (const child of childrenOf.get(folder.id) ?? []) addAll(child, seen);
  };
  for (const folder of folders) {
    if (fuzzyIncludes(prepared, folder.name)) addAll(folder, new Set());
  }
  return ids;
}
