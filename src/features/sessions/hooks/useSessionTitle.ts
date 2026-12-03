import { useSyncExternalStore } from "react";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import { cachedRemoteSessionSummaries } from "../../connections/public/connections";
import { localHostSessionRows, subscribeLocalHost } from "../../connections/public/localHost";
import { sessionDisplayTitle, type HarnessId } from "../model/session";
import { selectSessionById, useSessionsSelector } from "../model/sessionsStore";

const shownTitle = (found: { title?: string; harness?: string } | undefined) =>
  found?.title ? sessionDisplayTitle(found.title, found.harness as HarnessId) : undefined;

/**
 * The title of another session by id, from the open sessions or this computer's list.
 * `cwd` is the project that refers to it: a remote project reads its last listed sessions.
 * Undefined when unknown.
 */
export function useSessionTitle(sessionId: string, cwd?: string): string | undefined {
  const open = useSessionsSelector((sessions) =>
    shownTitle(selectSessionById(sessions, sessionId)),
  );
  const listed = useSyncExternalStore(subscribeLocalHost, () =>
    shownTitle(localHostSessionRows().get(sessionId)?.summary),
  );
  if (open || listed) return open || listed;
  if (!cwd || !isRemoteProjectPath(cwd)) return undefined;
  // shortcut: the remote list is read, not followed; subscribe to it if a stale name shows up.
  return shownTitle(cachedRemoteSessionSummaries(cwd).find((row) => row.id === sessionId));
}
