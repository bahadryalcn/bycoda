import { loadProjectGroups } from "../../projects/public/projectGroups";
import { getGroupLockView } from "./groupLock";

let last: { groups: string | null; assignments: string | null; readable: boolean } | undefined;

/** The saved groups and their members can be read whole. An unreadable group could be a hidden one. */
function groupsReadable(): boolean {
  try {
    const groups = localStorage.getItem("bycoda.projectGroups");
    const assignments = localStorage.getItem("bycoda.projectGroupAssignments");
    if (last?.groups !== groups || last.assignments !== assignments) {
      last = { groups, assignments, readable: false };
      const rows: unknown = JSON.parse(groups ?? "[]");
      const members: unknown = JSON.parse(assignments ?? "{}");
      last.readable =
        Array.isArray(rows) &&
        loadProjectGroups().length === rows.length &&
        !!members &&
        typeof members === "object" &&
        !Array.isArray(members);
    }
    return last.readable;
  } catch {
    return false;
  }
}

/** What this computer hides or locks is known. */
export function concealmentKnown(): boolean {
  return getGroupLockView().storageAvailable && groupsReadable();
}

/**
 * Some project is hidden or locked on this computer now, or nobody can tell. A project that is
 * archived or no longer listed is not concealed, unless its group is.
 */
export function projectsConcealed(): boolean {
  return !concealmentKnown() || getGroupLockView().lock.lockedProjectKeys.size > 0;
}
