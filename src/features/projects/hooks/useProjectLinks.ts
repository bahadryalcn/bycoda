import { useEffect, useSyncExternalStore } from "react";
import {
  readRemoteConnection,
  subscribeRemoteConnections,
} from "../../connections/public/remoteHealth";
import {
  loadProjectRepositories,
  loadSeparatedProjects,
  projectLinks,
  refreshProjectRepositories,
  subscribeProjectRepositories,
  type ProjectLinks,
} from "../model/projectRepositories";
import type { RecentProject } from "../model/recents";

/**
 * The saved links among the given projects, without asking git again. A caller that sees
 * only part of the rail uses this: refreshing would forget the projects it leaves out.
 */
export function useSavedProjectLinks(recents: readonly RecentProject[]): ProjectLinks {
  const repositories = useSyncExternalStore(subscribeProjectRepositories, loadProjectRepositories);
  const separated = useSyncExternalStore(subscribeProjectRepositories, loadSeparatedProjects);
  return projectLinks(
    recents.map((item) => item.path),
    repositories,
    separated,
  );
}

/** Which rail projects are one repository on several machines, kept current as machines connect. */
export function useProjectLinks(recents: readonly RecentProject[]): ProjectLinks {
  const links = useSavedProjectLinks(recents);
  const paths = recents.map((item) => item.path);
  const pathList = paths.join("\n");
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps the saved repository identities in step with each project's git remote, read again when the rail's projects change and when a machine connects, since only then can it be asked.
  useEffect(() => {
    const refresh = () => {
      refreshProjectRepositories(
        pathList ? pathList.split("\n") : [],
        (machine) => readRemoteConnection(machine).status === "connected",
      ).catch(() => undefined);
    };
    refresh();
    return subscribeRemoteConnections(refresh);
  }, [pathList]);
  return links;
}
