import { useEffect, useRef, useState } from "react";
import { isWindowFocused, subscribeAttention } from "../../notifications/public/attention";
import type { HostSession } from "./protocol";

/** Debounce for an output pause before acknowledging what was shown on this computer. */
const SETTLE_MS = 500;
/**
 * A running turn marks the session unread again with nearly every output, so while it runs
 * the acknowledgement repeats at most this often. Leaving the tab or the turn settling flushes
 * what was shown right away.
 */
export const DESKTOP_RUNNING_ACK_MS = 30_000;

/**
 * Tells the owning Host when the owner looks at an unread session in the desktop window,
 * mirroring mobile `useSessionViewed` so read state stays in sync across devices.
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
  const opening = useRef(true);
  const lastAck = useRef(0);
  const firstRunningShown = useRef(0);
  const deferred = useRef<(() => void) | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Flushes any deferred running acknowledgement when the session pane unmounts.
  useEffect(
    () => () => {
      const flush = deferred.current;
      deferred.current = null;
      flush?.();
    },
    [],
  );

  const sessionId = snapshot?.session.id;
  const projectId = snapshot?.projectId;
  const revision = snapshot?.revision;
  const unread = snapshot?.unread;
  const forceUnread = snapshot?.forceUnread;
  const status = snapshot?.status;
  const authorityGeneration = snapshot?.authorityGeneration;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Debounces Host unread acknowledgement while the session is visible in the focused window.
  useEffect(() => {
    if (!visible || !focused || !online) {
      const flush = deferred.current;
      deferred.current = null;
      flush?.();
      opening.current = true;
      attempted.current = null;
      firstRunningShown.current = 0;
      return;
    }
    deferred.current = null;
    if (!sessionId || !projectId || revision === undefined || unread === undefined) return;
    if (!unread) {
      opening.current = false;
      firstRunningShown.current = 0;
      return;
    }
    if (forceUnread && !opening.current) return;
    const identity = `${sessionId}:${revision}`;
    if (attempted.current === identity) return;

    const acknowledge = () => {
      if (occupied.current) return;
      attempted.current = identity;
      opening.current = false;
      occupied.current = true;
      lastAck.current = Date.now();
      firstRunningShown.current = 0;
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
        })
        .finally(() => {
          occupied.current = false;
        });
    };

    const running = status === "running";
    const throttled = running && lastAck.current > 0;
    let delay = SETTLE_MS;
    if (throttled) {
      delay = Math.max(SETTLE_MS, lastAck.current + DESKTOP_RUNNING_ACK_MS - Date.now());
    } else if (running) {
      const now = Date.now();
      if (!firstRunningShown.current) firstRunningShown.current = now;
      delay = Math.max(0, firstRunningShown.current + SETTLE_MS - now);
    } else {
      firstRunningShown.current = 0;
    }
    if (running) deferred.current = acknowledge;
    const timer = setTimeout(() => {
      deferred.current = null;
      acknowledge();
    }, delay);
    return () => clearTimeout(timer);
  }, [
    visible,
    focused,
    online,
    sessionId,
    projectId,
    revision,
    unread,
    forceUnread,
    status,
    authorityGeneration,
  ]);
}
