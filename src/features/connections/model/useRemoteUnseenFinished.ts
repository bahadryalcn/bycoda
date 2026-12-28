import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useStableValue } from "../../../shared/hooks/useStableValue";
import {
  finishedSince,
  followedProjects,
  followFinishedTurns,
  subscribeHostReadState,
  viewedRevisions,
} from "./hostReadState";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import { hostClockOffset } from "./hostClock";
import {
  hostReadMarks,
  isListedRailSession,
  nextRemoteUnseenFinished,
  type HostReadMarks,
  type RemoteRailSession,
} from "./remoteRailSessions";

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

const sameMarks = (a: HostReadMarks, b: HostReadMarks) =>
  sameIds(a.unseen, b.unseen) && sameIds(a.read, b.read);

/**
 * Listed sessions that finished and nobody looked at yet. The Host's `unread` mark decides, so
 * opening one on any computer clears it here too; `marks` tells open tabs the same. A Host too old
 * for the mark falls back to what this window saw end, kept until opened or dismissed.
 */
export function useRemoteUnseenFinished(
  listed: readonly RemoteRailSession[],
  /** Projects whose machine answered, also those without a session. */
  freshProjects: readonly string[],
  loadedHostIds: ReadonlySet<string>,
  focusedHostId?: string,
): { unseen: ReadonlySet<string>; marks: HostReadMarks; dismiss: (hostId: string) => void } {
  const viewed = useSyncExternalStore(subscribeHostReadState, viewedRevisions);
  const followed = useSyncExternalStore(subscribeHostReadState, followedProjects);
  const marks = useStableValue(
    useMemo(
      () =>
        hostReadMarks(listed, (project) => finishedSince(project, followed), viewed, focusedHostId),
      [listed, focusedHostId, followed, viewed],
    ),
    sameMarks,
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Stores since when each listed project's marks are followed, so its older history stays quiet.
  useEffect(() => {
    for (const project of freshProjects) {
      if (finishedSince(project) !== Infinity) continue;
      if (!isRemoteProjectPath(project)) {
        followFinishedTurns(project, 0);
        continue;
      }
      // Without a session there is nothing to mark yet; the list that brings one comes back here.
      const row = listed.find((entry) => entry.project === project);
      if (row)
        void hostClockOffset(project, row.session.id).then(
          (offset) => followFinishedTurns(project, offset),
          () => {}, // The next list asks again.
        );
    }
  }, [listed, freshProjects]);

  const [unmarkedUnseen, setUnmarkedUnseen] = useState<ReadonlySet<string>>(() => new Set());
  const tracked = useRef<{
    running: ReadonlySet<string>;
    unseen: ReadonlySet<string>;
  }>({ running: new Set(), unseen: new Set() });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Follows, read by read, which running sessions of a Host without the mark ended since its list before.
  useEffect(() => {
    const next = nextRemoteUnseenFinished({
      // This computer's tabs remember for themselves what its own Host does not mark.
      listed: listed.filter(
        ({ project, session }) =>
          session.unread === undefined &&
          isRemoteProjectPath(project) &&
          isListedRailSession(session),
      ),
      previousRunningIds: tracked.current.running,
      previousUnseenIds: tracked.current.unseen,
      loadedHostIds,
      focusedHostId,
    });
    tracked.current = { running: next.runningIds, unseen: next.unseenIds };
    setUnmarkedUnseen((current) => (sameIds(current, next.unseenIds) ? current : next.unseenIds));
  }, [listed, loadedHostIds, focusedHostId]);
  const dismiss = useCallback((hostId: string) => {
    if (!tracked.current.unseen.has(hostId)) return;
    const next = new Set(tracked.current.unseen);
    next.delete(hostId);
    tracked.current = { ...tracked.current, unseen: next };
    setUnmarkedUnseen(next);
  }, []);
  const unseen = useMemo(
    () => (unmarkedUnseen.size ? new Set([...marks.unseen, ...unmarkedUnseen]) : marks.unseen),
    [marks, unmarkedUnseen],
  );
  return { unseen, marks, dismiss };
}
