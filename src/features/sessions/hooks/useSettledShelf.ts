import { useCallback, useState } from "react";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import type { SessionSummary } from "../data/sessionStore";
import type { SessionListEntry } from "../model/sessionFolders";
import type { SessionLifecycleView } from "../model/sessionLifecycle";
import { lifecycleReported } from "../model/lifecycleMarksCache";
import { settledStateOf, type OwnerLifecycle } from "../model/settledOwner";
import {
  loadSettledSessionsCollapsed,
  saveSettledSessionsCollapsed,
  shelveSettledSessions,
} from "../model/settledShelf";
import { useSessionLifecycleList } from "./useSessionLifecycle";

/**
 * The sidebar's Settled shelf. A session is settled by the records of the Host that owns it: this
 * computer's Host for a session of a local folder, the machine's Host for one of a remote project.
 * `enabled` reads this computer's records; `remoteLists` holds each machine's last read and
 * `machineOf` names the machine of a remote project's environment. Keep `machineOf` stable.
 */
export function useSettledShelf(
  enabled: boolean,
  remoteLists?: ReadonlyMap<string, ReadonlyMap<string, SessionLifecycleView>>,
  machineOf?: (environmentId: string) => string | undefined,
) {
  const lifecycle = useSessionLifecycleList(enabled);
  const { views, autoSettle, machineId } = lifecycle;
  const [collapsed, setCollapsedState] = useState(loadSettledSessionsCollapsed);
  const settledState = useCallback(
    (session: SessionSummary) => {
      const project = parseRemotePath(session.cwd);
      const machine = project ? machineOf?.(project.environmentId) : undefined;
      const owner: OwnerLifecycle = project
        ? { views: remoteLists?.get(machine ?? ""), expected: machine !== undefined }
        : // The snapshot starts empty until the Host has answered its list (or one record).
          {
            views: enabled && (autoSettle || views.size > 0) ? views : undefined,
            expected: enabled && !!machineId,
          };
      return settledStateOf(owner, session.id, session.lastActivityAt);
    },
    [enabled, views, autoSettle, machineId, remoteLists, machineOf],
  );
  const isSettled = useCallback(
    (session: SessionSummary) => settledState(session) === "settled",
    [settledState],
  );
  /** Read when an action runs: whether the owner's marks come from its Host, not from storage. */
  const marksReported = (session: SessionSummary) => {
    const project = parseRemotePath(session.cwd);
    const owner = project ? machineOf?.(project.environmentId) : machineId;
    return !!owner && lifecycleReported(owner);
  };
  const shelve = useCallback(
    (entries: SessionListEntry[]) => shelveSettledSessions(entries, isSettled, collapsed),
    [isSettled, collapsed],
  );
  const setCollapsed = useCallback((next: boolean) => {
    setCollapsedState(next);
    saveSettledSessionsCollapsed(next);
  }, []);
  return { shelve, isSettled, settledState, marksReported, collapsed, setCollapsed, lifecycle };
}
