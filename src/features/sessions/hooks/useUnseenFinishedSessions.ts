import { useEffect, useRef } from "react";
import { isLiveAgentSession } from "../model/liveAgents";
import type { Session } from "../model/session";
import { nextUnseenFinishedSessions } from "../model/sessionDone";
import { sessionTurnStatus } from "../model/sessionIssue";
import { publishUnseenFinished } from "../model/unseenFinishedStore";

export function useUnseenFinishedSessions(
  sessions: Session[],
  busySessionIds: ReadonlySet<string>,
  activeSessionId?: string,
): Set<string> {
  const busyForDoneRef = useRef(busySessionIds);
  const focusedForDoneRef = useRef(activeSessionId);
  const failedForDoneRef = useRef<ReadonlySet<string>>(new Set());
  const sessionsForDoneRef = useRef<Session[] | undefined>(undefined);
  const unseenFinishedRef = useRef<Set<string>>(new Set());
  if (
    busyForDoneRef.current !== busySessionIds ||
    focusedForDoneRef.current !== activeSessionId ||
    sessionsForDoneRef.current !== sessions
  ) {
    const failedIds = new Set<string>();
    const untrackedIds = new Set<string>();
    for (const session of sessions) {
      const status = sessionTurnStatus(session);
      if (status === "failed" || status === "usage-limited") failedIds.add(session.id);
      // Owner-stopped turns are neither unseen-done nor lifted above recent idle rows.
      if (!isLiveAgentSession(session) || status === "stopped") untrackedIds.add(session.id);
    }
    const nextUnseen = nextUnseenFinishedSessions({
      previousBusyIds: busyForDoneRef.current,
      busyIds: busySessionIds,
      previousUnseenIds: unseenFinishedRef.current,
      focusedSessionId: activeSessionId,
      untrackedIds,
      previousFailedIds: failedForDoneRef.current,
      failedIds,
    });
    const previousUnseen = unseenFinishedRef.current;
    // Keep the reference while the content is unchanged, so streaming renders do not churn consumers.
    if (
      nextUnseen.size !== previousUnseen.size ||
      [...nextUnseen].some((id) => !previousUnseen.has(id))
    ) {
      unseenFinishedRef.current = nextUnseen;
    }
    busyForDoneRef.current = busySessionIds;
    focusedForDoneRef.current = activeSessionId;
    failedForDoneRef.current = failedIds;
    sessionsForDoneRef.current = sessions;
  }
  const unseen = unseenFinishedRef.current;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the shared unseen store (read by the taskbar outside this tree) in step with the committed set; publishing during render would update other components mid-render
  useEffect(() => {
    publishUnseenFinished(unseen);
  }, [unseen]);
  return unseen;
}
