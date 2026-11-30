import { pathKey, sameProjectPath } from "../../../shared/lib/paths";

/**
 * One row of the project's session list in the order it is drawn. Two computers can hold the same
 * session id, so a row is its id together with the project path of the computer that owns it.
 */
export type SessionNavigationItem = { id: string; cwd: string };

/** Identity of a session across computers: the same id on two computers is two sessions. */
export function sessionOwnerKey(session: Pick<SessionNavigationItem, "id" | "cwd">): string {
  return `${pathKey(session.cwd)}\0${session.id}`;
}

/**
 * The row one step from `current` in the drawn order, wrapping at both ends. A current session
 * that is not listed steps to the first row going down and to the last going up.
 */
export function adjacentSession(
  items: readonly SessionNavigationItem[],
  current: SessionNavigationItem | null,
  delta: number,
): SessionNavigationItem | null {
  if (items.length === 0) return null;
  // A tab can run in a checkout of the project, so fall back to the id when no owner matches.
  const at = current
    ? (() => {
        const owned = items.findIndex(
          (item) => item.id === current.id && sameProjectPath(item.cwd, current.cwd),
        );
        return owned >= 0 ? owned : items.findIndex((item) => item.id === current.id);
      })()
    : -1;
  if (at < 0) return delta < 0 ? items[items.length - 1] : items[0];
  return items[(at + (delta < 0 ? -1 : 1) + items.length) % items.length] ?? null;
}
