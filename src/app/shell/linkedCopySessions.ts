import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { compareSessionSummaries } from "../../features/sessions/model/compareSessionSummaries";
import { sessionOwnerKey } from "../../features/sessions/model/sessionNavigation";
import type { RemoteRailSession } from "../../features/connections/model/remoteRailSessions";
import type { ProjectLinks } from "../../features/projects/model/projectRepositories";
import { isRemoteProjectPath, sameProjectPath } from "../../features/projects/model/recents";
import { isListedConversation } from "../../shared/model/host-contracts/delegation";
import { pathKey } from "../../shared/lib/paths";
import { isProjectPasswordLocked } from "../../features/group-lock/model/groupLock";
import { isProjectLocked } from "../../features/group-lock/public/projectLock";
import { remoteSessionSummary } from "./sidebarSessionCollections";

/**
 * A project that is one repository on several machines lists the sessions of all its copies as
 * one list, whichever copy is open. Each machine still owns its sessions: a session's actions go
 * to the Host of its own copy.
 */

/**
 * A copy the user has locked away, by the password lock or by a group lock. Every list, count,
 * search, keyboard step and bulk action asks this one question. `lock` is the lock snapshot the
 * answer was read from: a memoizing caller passes it so a changed lock asks again.
 */
export function isCopyLocked(path: string, _lock?: unknown): boolean {
  return isProjectPasswordLocked(path) || isProjectLocked(path);
}

/** The other copies of the open project, leaving out the ones the user has locked away. */
export function otherProjectCopies(
  links: ProjectLinks,
  cwd: string,
  isLocked: (path: string, lock?: unknown) => boolean = isCopyLocked,
  lock?: unknown,
): string[] {
  if (!cwd || cwd === "~") return [];
  return links.copiesOf(cwd).filter((copy) => !sameProjectPath(copy, cwd) && !isLocked(copy, lock));
}

/** This computer's copy among them, whose sessions come from the local store. */
export function localProjectCopy(copies: readonly string[]): string | undefined {
  return copies.find((copy) => !isRemoteProjectPath(copy));
}

export type CopySessions = {
  sessions: SessionSummary[];
  /** Copies whose machine has not answered: their rows are the last known list. */
  stale: ReadonlySet<string>;
  /** Remote copies' sessions their machine reports running, and waiting for input. A local
   * copy's live state is this computer's own and comes from its busy and approval sets. */
  busy: ReadonlySet<string>;
  needsInput: ReadonlySet<string>;
};

// Keep one projection per rail snapshot. Copy paths and local rows can change independently.
const copyProjections = new WeakMap<
  readonly RemoteRailSession[],
  { key: string; localRows: readonly SessionSummary[]; result: CopySessions }
>();

/**
 * The other copies' conversations, drafts included like the open copy's list. A remote copy's
 * come from the list its machine last gave the rail, a local copy's from this computer's store.
 */
export function copySessions(
  copies: readonly string[],
  remoteRows: readonly RemoteRailSession[],
  localRows: readonly SessionSummary[],
  showBackground = false,
): CopySessions {
  const key = JSON.stringify([showBackground, copies]);
  const previous = copyProjections.get(remoteRows);
  if (previous?.key === key && previous.localRows === localRows) return previous.result;

  const sessions: SessionSummary[] = [];
  const stale = new Set<string>();
  const busy = new Set<string>();
  const needsInput = new Set<string>();
  const seen = new Set<string>();
  const add = (session: SessionSummary) => {
    const key = sessionOwnerKey(session);
    if (seen.has(key)) return;
    seen.add(key);
    sessions.push(session);
  };
  for (const copy of copies) {
    if (!isRemoteProjectPath(copy)) {
      for (const row of localRows) {
        if (
          sameProjectPath(row.cwd, copy) &&
          isListedConversation(row, showBackground) &&
          !row.orchestrationLeadId
        )
          add(row);
      }
      continue;
    }
    for (const { project, session, fresh } of remoteRows) {
      if (!sameProjectPath(project, copy) || !isListedConversation(session, showBackground))
        continue;
      if (!fresh) stale.add(pathKey(copy));
      // A cached list's status is not trusted: only a fresh answer marks live work.
      if (fresh && session.needsInput) needsInput.add(session.id);
      else if (fresh && session.status === "running") busy.add(session.id);
      add(remoteSessionSummary(session, copy));
    }
  }
  const result = { sessions: sessions.sort(compareSessionSummaries), stale, busy, needsInput };
  copyProjections.set(remoteRows, { key, localRows, result });
  return result;
}
