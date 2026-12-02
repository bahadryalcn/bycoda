import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { getGroupLockView, subscribeGroupLock } from "../../../features/group-lock/model/groupLock";
import { isProjectLockedIn } from "../../../features/group-lock/model/lockState";
import { startLeaseHeartbeat } from "../../../platform/tauri/leaseHeartbeat";
import { sessionWorkCwd, type Session } from "../../../features/sessions/model/session";
import { useShellSessionsSelector } from "../../../features/sessions/model/sessionsStore";

const HISTORY_HEARTBEAT_MS = 15_000;

export function historySourceProjection(sessions: Session[], locked: (cwd: string) => boolean) {
  return sessions
    .flatMap((source) => {
      const cwd = sessionWorkCwd(source);
      if (
        source.cwd.startsWith("remote://") ||
        (source.cwd === "~" && source.remoteExecutionEnvironmentId) ||
        source.id.length > 512 ||
        locked(source.cwd) ||
        locked(cwd)
      )
        return [];
      const history =
        !source.inboxAsk &&
        !source.orchestrationLeadId &&
        source.id.length <= 200 &&
        !cwd.startsWith("~");
      return [
        {
          sessionId: source.id,
          cwd,
          projectCwd: source.cwd,
          ...(history ? {} : { history: false }),
        },
      ];
    })
    .slice(0, 1000);
}
/** Publishes checkout scope for native requests to the window that owns the session tab. */
export function useHistorySourceRegistration() {
  const queued = useRef(Promise.resolve());
  const lock = useSyncExternalStore(subscribeGroupLock, getGroupLockView).lock;
  // Reads no blocks: streamed text frames cannot change it.
  const projection = useShellSessionsSelector((sessions) =>
    JSON.stringify(historySourceProjection(sessions, (cwd) => isProjectLockedIn(lock, cwd))),
  );
  // Parsed once per change; the 15 s heartbeat reuses it instead of re-parsing.
  const sources = useMemo(
    () => JSON.parse(projection) as ReturnType<typeof historySourceProjection>,
    [projection],
  );
  const publish = useCallback((sources: unknown[]) => {
    queued.current = queued.current
      .catch(() => undefined)
      .then(async () => {
        await invoke("control_history_sources", { sources });
      });
    void queued.current.catch(() => undefined);
  }, []);
  // The periodic send is the Host lease heartbeat (entries expire after 45 s without it), so it stays.
  const refresh = useEffectEvent(() => {
    publish(sources);
  });
  useEffect(() => {
    publish(sources);
  }, [sources, publish]);
  useEffect(() => {
    // The worker clock keeps the lease on time while the window is hidden; unmount withdraws it at once.
    const stop = startLeaseHeartbeat(() => refresh(), HISTORY_HEARTBEAT_MS);
    return () => {
      stop();
      publish([]);
    };
  }, [publish]);
}
