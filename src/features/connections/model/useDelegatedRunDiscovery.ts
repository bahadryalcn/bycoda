import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import {
  foregroundPollingDelay,
  foregroundPollsVisible,
  subscribeForegroundPolling,
} from "../../../shared/lib/foregroundPolling";
import { featureHost } from "./hostFeatureClient";
import { DESKTOP_LIVE_CAPABILITY } from "./desktopLive";
import { loadRemoteSession, remoteRequest } from "./connections";
import { getSessions, setSessions, useSession } from "../../sessions/public/sessionsStore";
import type { Session } from "../../sessions";
import { looksLikeProject } from "../../projects/public/recents";
import { discoverDelegatedRuns, type DelegatedDiscoveryPort } from "./delegatedRunDiscovery";
import type { HostSession, HostSessionSummary } from "./protocol";
import { isUserConversation } from "../../../shared/model/host-contracts/delegation";
import { classifyRemoteError, isConnectionFailure } from "./remoteFailure";
import { useEnvironmentReadable } from "./remoteHealth";
import { remoteBackoffDelay } from "./remotePollingPolicy";
import { parseRemotePath } from "./remoteProjects";
import { captureRemoteSessionActions } from "./remoteSessionActions";
import { useHostSessionBinding } from "./useHostSessionBinding";

/** A busy or unreachable machine is not this background check's failure to
 * show: the next poll retries it, and the machine's connection notice explains
 * a lost connection. Only a failure of the check itself is reported. */
export function delegatedDiscoveryFailure(error: unknown): string | undefined {
  const failure = classifyRemoteError(error);
  if (failure.kind === "temporary" || isConnectionFailure(failure)) return undefined;
  return failure.message;
}

/** The last list answer per Host project and parent. Discovery polls every few seconds;
 * with the etag the Host answers "unchanged" instead of scanning the project again. */
const listed = new Map<string, { etag: string; sessions: HostSessionSummary[] }>();
type ListAnswer =
  | HostSessionSummary[]
  | { unchanged: true; etag: string }
  | { etag: string; sessions: HostSessionSummary[] };

export async function listDelegatedRunSummaries(
  machineId: string,
  projectId: string,
  parentSessionId: string,
): Promise<HostSessionSummary[]> {
  const key = `${machineId}\0${projectId}\0${parentSessionId}`;
  const previous = listed.get(key);
  const answer = await remoteRequest<ListAnswer>(machineId, "sessions.list", {
    projectId,
    parentSessionId,
    known: previous?.etag ?? "",
  });
  // An older Host ignores `known` and answers with the plain list.
  if (Array.isArray(answer)) return answer;
  if ("unchanged" in answer) return previous?.sessions ?? [];
  listed.delete(key);
  listed.set(key, { etag: answer.etag, sessions: answer.sessions });
  while (listed.size > 32) listed.delete(listed.keys().next().value!);
  return answer.sessions;
}

const port: DelegatedDiscoveryPort = {
  host: (cwd) => featureHost(cwd, DESKTOP_LIVE_CAPABILITY),
  list: listDelegatedRunSummaries,
  read: (machineId, id, known) => loadRemoteSession(machineId, id, known, { deferPreviews: true }),
};

/** How long children read after the first may wait to share one store commit. */
const LIVE_BATCH_MS = 100;
const FINISHED_BATCH_MS = 1_000;

/** The store's row for each child as discovery last put it there. A live sheet or a local edit may
 * have replaced it since; an unchanged row stays when its chat is shown again. */
const published = new WeakMap<Session, Session>();

export function useDelegatedRunDiscovery(parentId: string, visible: boolean) {
  const parent = useSession(parentId);
  const [failure, setFailure] = useState<{ parentId: string; cwd: string; message: string }>();
  const [retry, setRetry] = useState(0);
  const cwd = parent?.cwd;
  const remoteEnvironmentId = cwd ? parseRemotePath(cwd)?.environmentId : undefined;
  const environmentReadable = useEnvironmentReadable(remoteEnvironmentId);
  // An unsent conversation is unknown to the Host: nothing to poll until its first turn creates it.
  const created = useHostSessionBinding(parent)?.created !== false;
  const eligible = !!parent && isUserConversation(parent) && created;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Refresh this visible owner's delegated conversation tree with its serving Host until the pane closes.
  useEffect(() => {
    if (
      !isTauri() ||
      !visible ||
      !eligible ||
      !cwd ||
      !looksLikeProject(cwd) ||
      !environmentReadable
    )
      return;
    let current = true;
    let running = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let batchTimer: ReturnType<typeof setTimeout> | undefined;
    let batchLive = false;
    const known = new Map<string, HostSession>();
    const nestedListed = new Map<string, number>();
    const online = () => typeof navigator === "undefined" || navigator.onLine !== false;
    const active = () => current && online() && foregroundPollsVisible();
    const clearScheduled = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const nextDelay = () =>
      failures > 0 ? remoteBackoffDelay(failures) : foregroundPollingDelay(5_000);
    const schedule = () => {
      clearScheduled();
      if (!active() || running) return;
      timer = setTimeout(() => {
        timer = undefined;
        load().catch(report);
      }, nextDelay());
    };
    const report = (error: unknown) => {
      const message = delegatedDiscoveryFailure(error);
      if (current && message !== undefined) setFailure({ parentId, cwd, message });
    };
    const load = async () => {
      if (!active() || running) return;
      clearScheduled();
      running = true;
      try {
        const before = new Map(getSessions().map((session) => [session.id, session]));
        const snapshot = before.get(parentId);
        if (!snapshot || snapshot.cwd !== cwd) return;
        // Each child is offered once per load, so one removed after it was shown stays removed.
        const offered = new Set<string>();
        const pending: Session[] = [];
        const flush = () => {
          clearTimeout(batchTimer);
          batchTimer = undefined;
          if (!current || !pending.length) return;
          const changed = pending.splice(0);
          setSessions((sessions) => {
            const present = new Map(sessions.map((session) => [session.id, session]));
            if (present.get(parentId)?.cwd !== snapshot.cwd) return sessions;
            // A sheet's live owner publishes its own snapshots. A background poll
            // must neither roll those back nor resurrect a child removed while
            // the rest of this parent's children were being read.
            const updates = new Map(
              changed
                .filter(
                  (child) =>
                    before.get(child.id) === present.get(child.id) &&
                    !captureRemoteSessionActions(child.id)?.current(),
                )
                .map((child) => [child.id, child]),
            );
            if (!updates.size) return sessions;
            const next = sessions.map((session) => {
              const update = updates.get(session.id);
              updates.delete(session.id);
              // Discovery mirrors Host-owned children. Their running state comes from
              // continuingElsewhere, even when an older shell still carries native busy.
              if (!update) return session;
              const merged = { ...session, ...update, busy: undefined };
              published.set(update, merged);
              return merged;
            });
            for (const child of updates.values()) published.set(child, child);
            return [...next, ...updates.values()];
          });
        };
        const offer = (child: Session) => {
          if (!current || offered.has(child.id)) return;
          offered.add(child.id);
          if (before.has(child.id) && published.get(child) === before.get(child.id)) return;
          pending.push(child);
        };
        try {
          const children = await discoverDelegatedRuns(
            snapshot,
            port,
            known,
            () => current,
            nestedListed,
            (child) => {
              offer(child);
              // Show the first read immediately and gather the rest: every commit lays the
              // transcript out again, and a long chat owns hundreds of finished children.
              // A running child waits at most LIVE_BATCH_MS, however many finished ones are pending.
              if (offered.size === 1) return flush();
              const live = !!child.continuingElsewhere;
              if (!pending.length || (batchTimer !== undefined && (batchLive || !live))) return;
              clearTimeout(batchTimer);
              batchLive = live;
              batchTimer = setTimeout(flush, live ? LIVE_BATCH_MS : FINISHED_BATCH_MS);
            },
          );
          for (const child of children) offer(child);
        } finally {
          // In-flight siblings finish before discovery rejects. Keep their progress.
          flush();
        }
        if (!current) return;
        failures = 0;
        setFailure(undefined);
      } catch (error) {
        failures = Math.min(4, failures + 1);
        report(error);
      } finally {
        running = false;
        schedule();
      }
    };
    let wasVisible = foregroundPollsVisible();
    const stopPolling = subscribeForegroundPolling((resumed) => {
      const nowVisible = foregroundPollsVisible();
      if (!active()) clearScheduled();
      else if (resumed && !wasVisible && failures === 0) void load().catch(report);
      else if (!timer) schedule();
      wasVisible = nowVisible;
    });
    const onOnline = () => {
      failures = 0;
      void load().catch(report);
    };
    const onOffline = () => clearScheduled();
    if (typeof window !== "undefined") {
      window.addEventListener("online", onOnline);
      window.addEventListener("offline", onOffline);
    }
    if (active()) load().catch(report);
    return () => {
      current = false;
      clearTimeout(batchTimer);
      clearScheduled();
      stopPolling();
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onOnline);
        window.removeEventListener("offline", onOffline);
      }
    };
  }, [parentId, cwd, visible, eligible, environmentReadable, retry]);
  return {
    error: failure?.parentId === parentId && failure.cwd === cwd ? failure.message : undefined,
    retry: () => setRetry((value) => value + 1),
  };
}
