import { useMemo, useRef, useSyncExternalStore } from "react";
import {
  hasUnsentComposerDraft,
  subscribeComposerDraftPresence,
} from "../../../features/sessions/model/draftCache";
import { isHiddenDiscussion } from "../../../features/sessions/model/discussionVisibility";
import { type Session } from "../../../features/sessions/model/session";
import { type SessionSummary } from "../../../features/sessions/data/sessionStore";
import {
  historyWithLiveSessions,
  summaryFromSession,
} from "../../../features/sessions/data/sessionHistory";
import { sameProjectPath } from "../../../features/projects/model/recents";
import { projectName } from "../../../shared/lib/paths";
import {
  liveAgentsFromSessions,
  workingProjectPaths,
  type LiveAgent,
} from "../../../features/sessions/model/liveAgents";
import type { SessionWait } from "../../../features/sessions/model/sessionWait";
import { remoteLiveAgents } from "../../../features/connections/model/remoteRailSessions";
import { useProjectBranches } from "../../../features/source-control/hooks/useProjectBranches";
import { sessionSummariesEqual, stringArraysEqual } from "../../model/sidebarEquality";

export interface HistoryListsDeps {
  history: SessionSummary[];
  sessions: Session[];
  sidebarCwd: string;
  projectBranches: ReturnType<typeof useProjectBranches>;
  orchestrationRuns: Parameters<typeof historyWithLiveSessions>[4];
  unopenedRemote: Parameters<typeof remoteLiveAgents>[0];
  /** Conversations other windows run; their projects count as busy here too. */
  otherWindowAgents: readonly LiveAgent[];
  /** The waiting map session rows read, Host waits included. */
  sessionWaits: ReadonlyMap<string, SessionWait>;
}

export interface HistoryLists {
  projectHistory: SessionSummary[];
  sidebarHistory: SessionSummary[];
  openProjectSessions: SessionSummary[];
  busyProjectPaths: string[];
}

/** Session-list derivations for the sidebar and project views. Memos and
 * render-synced refs only; history fetching stays in Workspace. */
export function useHistoryLists(deps: HistoryListsDeps): HistoryLists {
  const { history, sessions, sidebarCwd, projectBranches, orchestrationRuns, unopenedRemote } =
    deps;
  const { otherWindowAgents, sessionWaits } = deps;
  // `history` now spans every visited project; consumers that expect the
  // current project only get this slice.
  const projectHistory = useMemo(
    () => history.filter((entry) => sameProjectPath(entry.cwd, sidebarCwd)),
    [history, sidebarCwd],
  );

  // Open conversations whose composer holds unsent text; re-renders only when the set changes.
  const composerDraftKey = useSyncExternalStore(
    subscribeComposerDraftPresence,
    () =>
      sessions
        .filter((session) => hasUnsentComposerDraft(session.id))
        .map((session) => session.id)
        .join("\0"),
    () => "",
  );
  const composerDraftIds = useMemo(
    () => new Set(composerDraftKey ? composerDraftKey.split("\0") : []),
    [composerDraftKey],
  );

  const nextSidebarHistory = useMemo(
    () =>
      historyWithLiveSessions(
        history,
        sessions,
        sidebarCwd,
        {
          ...(projectBranches?.current ? { branch: projectBranches.current } : {}),
          ...(sidebarCwd && sidebarCwd !== "~" ? { repo: projectName(sidebarCwd) } : {}),
        },
        orchestrationRuns,
        composerDraftIds,
      ),
    [history, projectBranches, sessions, sidebarCwd, orchestrationRuns, composerDraftIds],
  );
  const sidebarHistoryRef = useRef(nextSidebarHistory);
  if (!sessionSummariesEqual(sidebarHistoryRef.current, nextSidebarHistory)) {
    sidebarHistoryRef.current = nextSidebarHistory;
  }
  const sidebarHistory = sidebarHistoryRef.current;

  const nextOpenProjectSessions = useMemo(
    () =>
      sessions
        .filter(
          (session) =>
            !isHiddenDiscussion(session) &&
            !session.orchestrationLeadId &&
            sameProjectPath(session.cwd, sidebarCwd),
        )
        .map((session) =>
          summaryFromSession(session, {
            ...(projectBranches?.current ? { branch: projectBranches.current } : {}),
            ...(sidebarCwd && sidebarCwd !== "~" ? { repo: projectName(sidebarCwd) } : {}),
          }),
        ),
    [projectBranches, sessions, sidebarCwd],
  );
  const openProjectSessionsRef = useRef(nextOpenProjectSessions);
  if (!sessionSummariesEqual(openProjectSessionsRef.current, nextOpenProjectSessions)) {
    openProjectSessionsRef.current = nextOpenProjectSessions;
  }
  const openProjectSessions = openProjectSessionsRef.current;

  // The waits map carries the Host's wait for a tab bound to a Host session, so a chat held by
  // delegated tasks on another machine reads the same here as in its session row.
  const nextBusyProjectPaths = useMemo(
    () =>
      workingProjectPaths([
        ...liveAgentsFromSessions(sessions, undefined, sessionWaits),
        ...remoteLiveAgents(unopenedRemote),
        ...otherWindowAgents,
      ]),
    [sessions, sessionWaits, unopenedRemote, otherWindowAgents],
  );
  const busyProjectPathsRef = useRef(nextBusyProjectPaths);
  if (!stringArraysEqual(busyProjectPathsRef.current, nextBusyProjectPaths)) {
    busyProjectPathsRef.current = nextBusyProjectPaths;
  }
  const busyProjectPaths = busyProjectPathsRef.current;
  return { projectHistory, sidebarHistory, openProjectSessions, busyProjectPaths };
}
