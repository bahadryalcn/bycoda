import { useSyncExternalStore } from "react";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import { cachedRemoteSessionSummaries } from "../../connections/public/connections";
import { localHostSessionRows, subscribeLocalHost } from "../../connections/public/localHost";
import { HARNESSES, sessionDisplayTitle, type HarnessId } from "../model/session";
import { selectSessionById, useSessionsSelector } from "../model/sessionsStore";

type Found = { title?: string; harness?: string } | undefined;
const shownTitle = (found: Found) =>
  found?.title ? sessionDisplayTitle(found.title, found.harness as HarnessId) : undefined;
const knownHarness = (found: Found) => HARNESSES.find((id) => id === found?.harness);

/** One fact about another session, from the open sessions or the list of the project's computer. */
function useSessionFact<T extends string>(
  sessionId: string,
  cwd: string | undefined,
  read: (found: Found) => T | undefined,
): T | undefined {
  const open = useSessionsSelector((sessions) => read(selectSessionById(sessions, sessionId)));
  const listed = useSyncExternalStore(subscribeLocalHost, () =>
    read(localHostSessionRows().get(sessionId)?.summary),
  );
  if (open || listed) return open || listed;
  if (!cwd || !isRemoteProjectPath(cwd)) return undefined;
  // shortcut: the remote list is read, not followed; subscribe to it if a stale name shows up.
  return read(cachedRemoteSessionSummaries(cwd).find((row) => row.id === sessionId));
}

/**
 * The title of another session by id, from the open sessions or this computer's list.
 * `cwd` is the project that refers to it: a remote project reads its last listed sessions.
 * Undefined when unknown.
 */
export const useSessionTitle = (sessionId: string, cwd?: string): string | undefined =>
  useSessionFact(sessionId, cwd, shownTitle);

/** The provider of another session, found like its title. Undefined when unknown. */
export const useSessionHarness = (sessionId: string, cwd?: string): HarnessId | undefined =>
  useSessionFact(sessionId, cwd, knownHarness);
