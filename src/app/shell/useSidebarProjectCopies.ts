import { useSyncExternalStore } from "react";
import {
  isProjectPasswordLocked,
  subscribeGroupLock,
} from "../../features/group-lock/model/groupLock";
import type { ProjectLinks } from "../../features/projects/model/projectRepositories";
import type { RemoteRailSession } from "../../features/connections/model/remoteRailSessions";
import {
  knownRemoteMachine,
  subscribeRemoteMachineList,
} from "../../features/connections/model/connections";
import { parseRemotePath } from "../../features/connections/model/remoteProjects";
import { isCopyLocked, otherProjectCopies } from "./linkedCopySessions";

const emptyProjectList = () => "[]";

export function useHasUnlockedWaitingProject(paths?: Iterable<string>): boolean {
  return useSyncExternalStore(
    subscribeGroupLock,
    () => Array.from(paths ?? []).some((path) => !isCopyLocked(path)),
    () => false,
  );
}

/** Linked rows react to lock changes even if the repository links stay the same. */
export function useSidebarProjectCopies(
  links: ProjectLinks,
  cwd: string,
  enabled: boolean,
): string[] {
  const snapshot = useSyncExternalStore(
    subscribeGroupLock,
    () => (enabled ? JSON.stringify(otherProjectCopies(links, cwd)) : emptyProjectList()),
    emptyProjectList,
  );
  return JSON.parse(snapshot) as string[];
}

/** Settled-list subscriptions use password policy; hidden groups use the copy policy above. */
export function useSidebarLifecycleProjects(
  cwd: string,
  global: boolean,
  rows: readonly RemoteRailSession[],
  extraProjects: readonly string[] = [],
): string[] {
  // Include cached (`fresh: false`) remote projects too so stored settled marks seed immediately
  // on startup or while a remote machine is offline instead of pouring settled rows into All sessions.
  const projects = global
    ? [
        ...new Set([
          ...rows.map((row) => row.project),
          ...extraProjects.filter((path) => parseRemotePath(path) !== null),
        ]),
      ]
    : [cwd];
  const snapshot = useSyncExternalStore(
    subscribeGroupLock,
    () => JSON.stringify(projects.filter((path) => !isProjectPasswordLocked(path))),
    emptyProjectList,
  );
  return JSON.parse(snapshot) as string[];
}

/** Resolve lifecycle owners from the same machine inventory used to route actions. */
export function useSidebarLifecycleOwners(
  projects: readonly string[],
): ReadonlyMap<string, string> {
  const environments = new Set(
    [...new Set(projects)].map((path) => parseRemotePath(path)?.environmentId),
  );
  const snapshot = useSyncExternalStore(
    subscribeRemoteMachineList,
    () => {
      const owners: [string, string][] = [];
      for (const environment of environments) {
        if (!environment) continue;
        const machine = knownRemoteMachine(environment);
        if (machine) owners.push([environment, machine.id]);
      }
      return JSON.stringify(owners);
    },
    emptyProjectList,
  );
  return new Map<string, string>(JSON.parse(snapshot));
}
