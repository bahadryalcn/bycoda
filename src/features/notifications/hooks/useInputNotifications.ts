import { useEffect, useRef } from "react";
import { clearRequest, type AnnouncedRequest } from "../model/announcedRequests";
import {
  announceSessionRequest,
  pendingInputNotifications,
  transcriptRequest,
} from "../model/notifications";
import type { Session } from "../../sessions/model/session";

/** `hadBlocks`: the transcript was read here while it showed the request. */
type NotifiedRequest = AnnouncedRequest & { tabId: string; hadBlocks: boolean };

export function useInputNotifications(sessions: Session[], activeSessionId: string | undefined) {
  const inputNotifications = pendingInputNotifications(sessions);
  const notifiedInputsRef = useRef(new Map<string, NotifiedRequest>());
  useEffect(() => {
    const notified = notifiedInputsRef.current;
    for (const [key, request] of notified) {
      const pending = inputNotifications.get(key);
      if (pending) {
        if (pending.session.blocks.length > 0) request.hadBlocks = true;
        continue;
      }
      const session = sessions.find((entry) => entry.id === request.tabId);
      // A transcript that lost its blocks is being read again; one that is no longer loaded here
      // still asks.
      if (session && (session.historyLoading || (request.hadBlocks && !session.blocks.length)))
        continue;
      notified.delete(key);
      if (session) void clearRequest(request);
    }
    const notifiedSessions = new Set<string>();
    for (const entry of inputNotifications) {
      const [key, { session, event }] = entry;
      if (notified.has(key) || notifiedSessions.has(session.id)) continue;
      notifiedSessions.add(session.id);
      // Coalesce this render's banners per session, but leave other requests
      // eligible for the next update (including resolution of the first one).
      notified.set(key, {
        ...transcriptRequest(session, event),
        tabId: session.id,
        hadBlocks: session.blocks.length > 0,
      });
      void announceSessionRequest(session, event, session.id === activeSessionId);
    }
  }, [activeSessionId, inputNotifications, sessions]);
}
