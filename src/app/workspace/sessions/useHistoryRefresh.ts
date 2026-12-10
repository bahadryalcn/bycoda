import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import {
  isRemoteProjectPath,
  normalizeProjectPath,
} from "../../../features/projects/model/recents";
import {
  localHostIndexed,
  subscribeLocalHost,
} from "../../../features/connections/public/localHost";
import { replaceProjectHistory } from "../../../features/sessions/data/sessionHistory";
import { watchSessionListFeed } from "../../../features/sessions/data/sessionListFeed";
import {
  listSessionsByProject,
  type SessionSummary,
} from "../../../features/sessions/data/sessionStore";

export interface HistoryRefreshDeps {
  sidebarCwd: string;
  sidebarCwdRef: MutableRefObject<string>;
  loadedProjectsRef: MutableRefObject<ReadonlySet<string>>;
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
  setLoadedProjects: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setHistoryErrorCwd: Dispatch<SetStateAction<string | null>>;
}

export interface HistoryRefresh {
  refreshHistory: (cwd: string) => Promise<void>;
}

/**
 * Project history revalidation (`refreshHistory`), its refresh-on-cwd-change
 * effect and the adopted-session listener that refreshes the current project.
 */
export function useHistoryRefresh({
  sidebarCwd,
  sidebarCwdRef,
  loadedProjectsRef,
  setHistory,
  setLoadedProjects,
  setHistoryErrorCwd,
}: HistoryRefreshDeps): HistoryRefresh {
  const refreshSequence = useRef(0);
  const refreshHistory = useCallback(async (cwd: string) => {
    if (!cwd) return;
    const key = normalizeProjectPath(cwd);
    setHistoryErrorCwd((prev) => (prev === key ? null : prev));
    if (isRemoteProjectPath(cwd)) return;
    const sequence = ++refreshSequence.current;
    // `history` holds every visited project's rows and the sidebar filters it
    // by cwd, so a project loaded once paints from cache on the way back and
    // revalidates quietly underneath the cards already on screen. Whether the
    // first load is still pending is derived from `loadedProjects`, not
    // tracked here — a status set from this effect lands a render too late to
    // suppress the empty state.
    try {
      const rows = await listSessionsByProject(cwd);
      if (sequence !== refreshSequence.current || cwd !== sidebarCwdRef.current) return;
      setHistory((current) => replaceProjectHistory(current, cwd, rows));
      setLoadedProjects((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
    } catch {
      if (sequence !== refreshSequence.current || cwd !== sidebarCwdRef.current) return;
      // A failed revalidate keeps the cached cards rather than replacing a
      // good list with an error.
      if (!loadedProjectsRef.current.has(key)) setHistoryErrorCwd(key);
    }
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads the selected project's session list from the Host index when the sidebar switches projects.
  useEffect(() => {
    void refreshHistory(sidebarCwd);
  }, [sidebarCwd, refreshHistory]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reloads the open local or projectless session list once this computer's Host finishes indexing or updates its session index.
  useEffect(
    () =>
      subscribeLocalHost(() => {
        const cwd = sidebarCwdRef.current;
        if (!cwd || isRemoteProjectPath(cwd) || !localHostIndexed()) return;
        void refreshHistory(cwd);
      }),
    [refreshHistory, sidebarCwdRef],
  );

  const watchLocalFeed = !!sidebarCwd && !isRemoteProjectPath(sidebarCwd);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps this computer's Host session index polling while a local or projectless project is open in the sidebar.
  useEffect(() => {
    if (!watchLocalFeed) return;
    return watchSessionListFeed(() => undefined);
  }, [watchLocalFeed]);
  return { refreshHistory };
}
