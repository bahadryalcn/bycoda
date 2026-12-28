import { useEffect, useRef, useState } from "react";
import { isWindowFocused, subscribeAttention } from "../../notifications/public/attention";
import { sessionNeedsInput } from "../../sessions/public/session";
import { forgetViewed, noteViewed } from "./hostReadState";
import type { HostSession } from "./protocol";

/** How long a finished or asking session stays on screen before it counts as looked at. */
const SETTLE_MS = 500;

/**
 * Tells the owning Host when the owner looks at an unread session in the desktop window,
 * mirroring mobile `useSessionViewed` so read state stays in sync across devices.
 *
 * A turn that is writing is not acknowledged: every output moves its revision (streamed text does
 * not even reach this snapshot), so the Host would refuse the old one, and the next output would
 * mark the session unread again anyway. Its end, or its question, is acknowledged.
 */
export function useDesktopSessionViewed({
  visible,
  online,
  snapshot,
  request,
}: {
  visible: boolean;
  online: boolean;
  snapshot: HostSession | undefined;
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>;
}): void {
  const [focused, setFocused] = useState(isWindowFocused);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to window focus changes so background tabs never mark themselves read.
  useEffect(() => {
    const sync = () => setFocused(isWindowFocused());
    sync();
    return subscribeAttention(sync);
  }, []);

  const requestRef = useRef(request);
  requestRef.current = request;
  const attempted = useRef<string | null>(null);
  const occupied = useRef(false);
  const waiting = useRef<(() => void) | null>(null);
  const opening = useRef(true);

  const sessionId = snapshot?.session.id;
  const projectId = snapshot?.projectId;
  const revision = snapshot?.revision;
  const unread = snapshot?.unread;
  const forceUnread = snapshot?.forceUnread;
  const writing =
    !!snapshot && snapshot.status === "running" && !sessionNeedsInput(snapshot.session);
  const authorityGeneration = snapshot?.authorityGeneration;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Debounces Host unread acknowledgement while the session is visible in the focused window.
  useEffect(() => {
    if (!visible || !focused || !online) {
      opening.current = true;
      attempted.current = null;
      return;
    }
    if (!sessionId || !projectId || revision === undefined || unread === undefined) return;
    if (!unread) {
      opening.current = false;
      return;
    }
    if (forceUnread && !opening.current) return;
    if (writing) {
      // A mark the owner sets from now on, while this stays open, is kept.
      if (!forceUnread) opening.current = false;
      return;
    }
    const identity = `${sessionId}:${revision}`;
    if (attempted.current === identity) return;

    const acknowledge = () => {
      if (occupied.current) {
        // The session moved on while its last view is being told: this one follows it.
        waiting.current = acknowledge;
        return;
      }
      attempted.current = identity;
      opening.current = false;
      occupied.current = true;
      noteViewed(sessionId, revision);
      void requestRef
        .current("sessions.update", {
          projectId,
          sessionId,
          unread: false,
          expectedRevision: revision,
          ...(authorityGeneration !== undefined ? { authorityGeneration } : {}),
        })
        .catch(() => {
          // A newer revision will retry naturally; keep the current identity so a rejected
          // write never loops in the background.
          forgetViewed(sessionId, revision);
        })
        .finally(() => {
          occupied.current = false;
          const next = waiting.current;
          waiting.current = null;
          next?.();
        });
    };

    const timer = setTimeout(acknowledge, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      // Hidden, or moved on again: that view no longer describes what is on screen.
      waiting.current = null;
    };
  }, [
    visible,
    focused,
    online,
    sessionId,
    projectId,
    revision,
    unread,
    forceUnread,
    writing,
    authorityGeneration,
  ]);
}
