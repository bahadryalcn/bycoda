import { workVisibility, type WorkVisibilityLoader } from "../domains/projects/work-visibility";
import type { ServerBindings } from "./bindings";

/** Both owner transports identify the paired credential by hash. */
export function loadWorkVisibility(
  dependencies: Pick<ServerBindings, "engine" | "desktop">,
): WorkVisibilityLoader {
  return async ({ principalId }) => {
    if (!principalId) return;
    const { store } = dependencies.engine;
    const authority = await store.deviceAuthorityByHash(principalId);
    if (authority?.kind !== "phone" || authority.localDesktop) return;
    const projects = await store.directoryProjects();
    const live = dependencies.desktop.live;
    return workVisibility(
      live.projectDirectory(projects, store.environmentId, live.groupLock.access(principalId)),
    );
  };
}
