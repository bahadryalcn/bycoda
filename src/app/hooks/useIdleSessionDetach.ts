import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { OrchestrationRun } from "../../features/orchestration/model/orchestration";
import { remoteSessionFor } from "../../features/connections/model/connections";
import { remoteSessionProjectKey } from "../../features/connections/model/sessionMachineTarget";
import { isDelegatedChildOf } from "../../features/sessions/model/delegatedAgents";
import type { Session } from "../../features/sessions/model/session";
import { leafIds, type WorkspaceTab } from "../../features/workspace/model/layout";
import { isRemoteProjectPath } from "../../shared/lib/paths";

const SESSION_DETACH_DELAY_MS = 250;

/**
 * Closing a remote tab, or opening its Host session in another tab, removes the shell's
 * binding. Nothing updates the shell after that, so its last run state never ends and
 * Activity would list the conversation again beside its new tab or Host row.
 */
function lostRemoteBinding(session: Session): boolean {
  return (
    !session.orchestrationLeadId &&
    isRemoteProjectPath(remoteSessionProjectKey(session)) &&
    !remoteSessionFor(session.id)
  );
}

export function useIdleSessionDetach({
  sessions,
  sessionsRef,
  tabs,
  tabsRef,
  retainedSessionIds,
  orchestrationRuns,
  liveAgentsEnabled,
  unseenFinishedIds,
  openingSessionIds,
  loadedSessionCache,
  skipForgetSessionIds,
  setSessions,
}: {
  sessions: Session[];
  sessionsRef: RefObject<Session[]>;
  tabs: WorkspaceTab[];
  tabsRef: RefObject<WorkspaceTab[]>;
  /** Feature-owned panes retain their conversations independently of workspace tabs. */
  retainedSessionIds?: readonly string[];
  orchestrationRuns: OrchestrationRun[];
  liveAgentsEnabled: boolean;
  unseenFinishedIds: ReadonlySet<string>;
  openingSessionIds: RefObject<Set<string>>;
  loadedSessionCache: RefObject<Map<string, Session>>;
  skipForgetSessionIds: RefObject<Set<string>>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
}) {
  // Dropping a session re-renders the whole app, so it waits until a switch
  // has painted, and a burst of switches pays for it once.
  const detachInputs = useRef({ orchestrationRuns, liveAgentsEnabled, retainedSessionIds });
  detachInputs.current = { orchestrationRuns, liveAgentsEnabled, retainedSessionIds };
  const unseenFinishedRef = useRef(unseenFinishedIds);
  unseenFinishedRef.current = unseenFinishedIds;
  const detachTimer = useRef<number | null>(null);
  const detachIdleSessions = useCallback(() => {
    detachTimer.current = null;
    const sessions = sessionsRef.current;
    const { orchestrationRuns, liveAgentsEnabled, retainedSessionIds } = detachInputs.current;
    const visibleIds = new Set(tabsRef.current.flatMap((tab) => leafIds(tab.layout)));
    for (const sessionId of retainedSessionIds ?? []) visibleIds.add(sessionId);
    // Inbox owns these panes independently of project tabs. Keep their drafts
    // and attachments mounted when the panel closes or switches items.
    for (const session of sessions) {
      if (session.inboxAsk) visibleIds.add(session.id);
    }
    // Internal workers stay attached to the lead, even while idle between
    // turns. They must not be discarded merely because they have no tab.
    for (const session of sessions) {
      if (
        session.orchestrationLeadId &&
        (visibleIds.has(session.orchestrationLeadId) ||
          orchestrationRuns.some(
            (run) =>
              run.leadId === session.orchestrationLeadId &&
              ["active", "paused"].includes(run.status),
          ))
      )
        visibleIds.add(session.id);
    }
    const keepUnseen = liveAgentsEnabled;
    const isAttached = (session: Session) =>
      visibleIds.has(session.id) ||
      openingSessionIds.current.has(session.id) ||
      skipForgetSessionIds.current.has(session.id) ||
      ((session.busy ||
        session.continuingElsewhere ||
        (keepUnseen && unseenFinishedRef.current.has(session.id))) &&
        !lostRemoteBinding(session));
    // Resolve worker retention first: an idle worker can itself own delegated
    // children. Their cards and open sheets must survive between discovery polls.
    // Twice: a kept child keeps its own subagents (one level, the Host's limit).
    for (let depth = 0; depth < 2; depth++) {
      const attachedParents = sessions.filter(isAttached);
      for (const session of sessions) {
        if (attachedParents.some((parent) => isDelegatedChildOf(session, parent)))
          visibleIds.add(session.id);
      }
    }
    for (const sessionId of visibleIds) {
      openingSessionIds.current.delete(sessionId);
      loadedSessionCache.current.delete(sessionId);
    }
    const idleDetached = sessions.filter((session) => !isAttached(session));
    if (idleDetached.length === 0) return;
    // The Host owns the provider processes; dropping a renderer copy releases nothing there.
    setSessions((prev) => prev.filter(isAttached));
  }, [
    sessionsRef,
    tabsRef,
    openingSessionIds,
    loadedSessionCache,
    skipForgetSessionIds,
    setSessions,
  ]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Schedules the detach timer after a session, tab or owner change has painted.
  useEffect(() => {
    if (detachTimer.current != null) return;
    detachTimer.current = window.setTimeout(detachIdleSessions, SESSION_DETACH_DELAY_MS);
  }, [
    sessions,
    tabs,
    liveAgentsEnabled,
    orchestrationRuns,
    retainedSessionIds,
    detachIdleSessions,
  ]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clears the pending detach timer when the workspace unmounts.
  useEffect(
    () => () => {
      if (detachTimer.current != null) window.clearTimeout(detachTimer.current);
    },
    [],
  );
}
