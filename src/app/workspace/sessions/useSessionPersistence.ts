import {
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { Session } from "../../../features/sessions/model/session";
import type { SessionSummary } from "../../../features/sessions/data/sessionStore";
import type { WorkspaceTab } from "../../../features/workspace/model/layout";
import { lastUserBlockId } from "../helpers/sessionHelpers";

export interface SessionPersistenceRefs {
  turnGen: MutableRefObject<Map<string, number>>;
  retiringTurns: MutableRefObject<Map<string, number>>;
  lastPersisted: MutableRefObject<Map<string, string>>;
  lastBoundProvider: MutableRefObject<Map<string, string>>;
  lastPersistedUserBlock: MutableRefObject<Map<string, string>>;
  observedSessions: MutableRefObject<Map<string, Session>>;
  pendingPersist: MutableRefObject<Map<string, Session>>;
}

// Turn and observation bookkeeping refs. Created at the top of Workspace because the
// session-open, import and turn-start code all read them.
export function useSessionPersistenceRefs(): SessionPersistenceRefs {
  const turnGen = useRef(new Map<string, number>());
  const retiringTurns = useRef(new Map<string, number>());
  const lastPersisted = useRef(new Map<string, string>());
  const lastBoundProvider = useRef(new Map<string, string>());
  const lastPersistedUserBlock = useRef(new Map<string, string>());
  const observedSessions = useRef(new Map<string, Session>());
  const pendingPersist = useRef(new Map<string, Session>());
  return {
    turnGen,
    retiringTurns,
    lastPersisted,
    lastBoundProvider,
    lastPersistedUserBlock,
    observedSessions,
    pendingPersist,
  };
}

export interface SessionPersistenceDeps {
  refs: SessionPersistenceRefs;
  sessions: Session[];
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  sidebarCwdRef: MutableRefObject<string>;
  removingSessionIds: MutableRefObject<Set<string>>;
  switchingWorktrees: MutableRefObject<Map<string, string>>;
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
  localHostReachable: MutableRefObject<boolean>;
}

// Tracks which sessions and provider bindings the window has already seen. It no longer
// writes transcripts: the Host persists them while it runs the turn.
export function useSessionPersistence({
  refs,
  sessions,
  removingSessionIds,
  switchingWorktrees,
}: SessionPersistenceDeps): void {
  const { lastBoundProvider, lastPersistedUserBlock, observedSessions, pendingPersist } = refs;

  // Runs on every session change `Workspace` renders, to keep the seen-state maps current.
  useEffect(() => {
    const liveIds = new Set(sessions.map((session) => session.id));
    for (const session of sessions) {
      if (removingSessionIds.current.has(session.id) || switchingWorktrees.current.has(session.id))
        continue;
      if (observedSessions.current.get(session.id) === session) continue;
      observedSessions.current.set(session.id, session);
      if (session.providerSessionId) {
        lastBoundProvider.current.set(session.id, session.providerSessionId);
      }
      const lastUserId = lastUserBlockId(session);
      if (lastUserId) lastPersistedUserBlock.current.set(session.id, lastUserId);
    }
    for (const sessionId of observedSessions.current.keys()) {
      if (liveIds.has(sessionId)) continue;
      observedSessions.current.delete(sessionId);
      pendingPersist.current.delete(sessionId);
    }
  }, [sessions]);
}
