import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useLocalLifecycleMachine } from "./useLocalLifecycleMachine";
import {
  applyLifecycleListRead,
  applyLifecycleViewRead,
  beginLifecycleRead,
  rememberSessionLifecycle,
  seedSessionLifecycle,
  sameView,
  sessionLifecycleClient,
  setAutoSettleSettings,
  useSessionLifecycleSnapshot,
  useSessionLifecycleView,
} from "../model/sessionLifecycleClient";
import { subscribeSharedRead } from "../model/sharedLifecycleRead";
import { PendingLifecycle } from "../model/pendingLifecycle";
import {
  markLifecycleReported,
  readLifecycleMarks,
  resetLifecycleReported,
  saveLifecycleMarks,
} from "../model/lifecycleMarksCache";
import {
  readMachineIdAvailability,
  subscribeAvailability,
} from "../../connections/public/machineAvailability";
import { isUnsupportedRemoteRoute } from "../../connections/public/remoteFailure";
import type { AutoSettleSettings, SessionLifecycleView } from "../model/sessionLifecycle";

const POLL_SETTLING_MS = 3000;
const REFRESH_LIST_MS = 60_000;
const RETRY_REMOTE_LIST_DELAYS_MS = [3_000, 10_000] as const;

/**
 * Loads the lifecycle of one session of this computer's Host and keeps it fresh while a settle
 * waits for the turn. Undefined while unknown, for other Hosts, or on an older Host.
 */
export function useSessionLifecycle(
  sessionId: string,
  local: boolean,
): SessionLifecycleView | undefined {
  const machineId = useLocalLifecycleMachine();
  const view = useSessionLifecycleView(sessionId);
  const state = view?.state;
  useEffect(() => {
    if (!local || !machineId) return;
    let cancelled = false;
    const load = () => {
      const readAt = beginLifecycleRead();
      return sessionLifecycleClient(machineId)
        .get(sessionId)
        .then((next) => {
          if (!cancelled) applyLifecycleViewRead(next, readAt);
        })
        .catch(() => undefined); // -- an older Host without settle support shows no control.
    };
    load();
    if (state !== "settling") return () => void (cancelled = true);
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_SETTLING_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [local, machineId, sessionId, state]);
  return local && machineId ? view : undefined;
}

/**
 * Keeps the settled records of this computer's Host fresh for the sidebar shelf and settings:
 * on mount, when the window regains focus and every minute (automatic settling runs hourly).
 */
export function useSessionLifecycleList(enabled = true) {
  const machineId = useLocalLifecycleMachine();
  // What this Host last reported stands in until it answers; a repeated call changes nothing.
  if (enabled && machineId) seedSessionLifecycle(machineId);
  useEffect(() => {
    if (!enabled || !machineId) return;
    return subscribeSharedRead(
      `list:${machineId}`,
      (isCurrent) => {
        const readAt = beginLifecycleRead();
        return sessionLifecycleClient(machineId)
          .list()
          .then((list) => {
            if (!isCurrent()) return;
            markLifecycleReported(machineId);
            applyLifecycleListRead(list, readAt);
            rememberSessionLifecycle(machineId);
          })
          .catch(() => undefined); // -- an older Host has no shelf; every session stays in the list.
      },
      { intervalMs: REFRESH_LIST_MS, refreshOnFocus: true },
    );
  }, [enabled, machineId]);
  return { machineId, ...useSessionLifecycleSnapshot() };
}

let remoteLists: ReadonlyMap<string, ReadonlyMap<string, SessionLifecycleView>> = new Map();
let shownRemoteLists = remoteLists;
const pendingRemote = new Map<string, PendingLifecycle>();
const remoteRevisions = new Map<string, number>();
const remoteListeners = new Set<() => void>();

/** Unchanged records keep their objects; a list that changes nothing publishes and saves nothing. */
function publishRemoteList(machineId: string, incoming: ReadonlyMap<string, SessionLifecycleView>) {
  const previous = remoteLists.get(machineId);
  const records = new Map<string, SessionLifecycleView>();
  for (const [id, view] of incoming) {
    const current = previous?.get(id);
    records.set(id, current && sameView(current, view) ? current : view);
  }
  if (
    previous &&
    previous.size === records.size &&
    [...records].every(([id, view]) => previous.get(id) === view)
  )
    return;
  remoteLists = new Map(remoteLists).set(machineId, records);
  saveLifecycleMarks(machineId, records.values());
  showRemoteList(machineId);
}

const seededRemoteMachines = new Set<string>();

/**
 * A Host never read in this run starts from the marks it last reported on this desktop, so an
 * offline or slow computer still draws its settled sessions on the shelf. Its first answer
 * replaces them. Idempotent, and read-only for subscribers: they see the result on this read.
 */
function seedRemoteLists(machineIds: readonly string[]) {
  for (const machineId of machineIds) {
    if (seededRemoteMachines.has(machineId)) continue;
    seededRemoteMachines.add(machineId);
    if (remoteLists.has(machineId)) continue;
    const stored = readLifecycleMarks(machineId);
    if (!stored) continue;
    const records = new Map(stored.records.map((view) => [view.sessionId, view] as const));
    remoteLists = new Map(remoteLists).set(machineId, records);
    shownRemoteLists = new Map(shownRemoteLists).set(
      machineId,
      pendingRemote.get(machineId)?.project(records) ?? records,
    );
  }
}
function showRemoteList(machineId: string) {
  const records = remoteLists.get(machineId);
  if (!records) return;
  shownRemoteLists = new Map(shownRemoteLists).set(
    machineId,
    pendingRemote.get(machineId)?.project(records) ?? records,
  );
  for (const listener of remoteListeners) listener();
}

function subscribeRemoteLists(listener: () => void) {
  remoteListeners.add(listener);
  return () => remoteListeners.delete(listener);
}

const subscribeNothing = () => () => {};

/** Forgets every remote Host's list, as at a fresh start. Tests only. */
export function resetRemoteSessionLifecycleLists() {
  remoteLists = new Map();
  shownRemoteLists = remoteLists;
  seededRemoteMachines.clear();
  resetLifecycleReported();
  pendingRemote.clear();
  remoteRevisions.clear();
}

async function changeRemoteLifecycle(
  machineId: string,
  sessionId: string,
  undo: boolean,
  running = false,
  beforeWrite?: () => void,
) {
  const client = sessionLifecycleClient(machineId, false, beforeWrite);
  const pending = pendingRemote.get(machineId) ?? new PendingLifecycle();
  pendingRemote.set(machineId, pending);
  await pending.change(
    sessionId,
    undo ? "active" : running ? "settling" : "settled",
    async () => {
      const view = await (undo ? client.unsettle(sessionId) : client.settle(sessionId));
      remoteRevisions.set(machineId, (remoteRevisions.get(machineId) ?? 0) + 1);
      publishRemoteList(machineId, new Map(remoteLists.get(machineId)).set(sessionId, view));
      return view;
    },
    () => showRemoteList(machineId),
  );
}

/** The header, project shelf and recent list share a lifecycle snapshot per owning Host. */
export function useRemoteSessionLifecycleLists(machineKey: string) {
  const machineIds = machineKey ? (JSON.parse(machineKey) as string[]) : [];
  seedRemoteLists(machineIds);
  const lists = useSyncExternalStore(
    machineKey ? subscribeRemoteLists : subscribeNothing,
    () => shownRemoteLists,
  );
  // Only a Host with a settling session polls fast; the others keep their own cadence.
  const pendingKey = JSON.stringify(
    machineIds.filter((machineId) =>
      [...(lists.get(machineId)?.values() ?? [])].some((view) => view.state === "settling"),
    ),
  );
  const subscriptions = useRef(new Map<string, { pending: boolean; stop: () => void }>());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe to lifecycle reads for the visible remote Hosts; a Host's subscription is replaced only when its own pace changes.
  useEffect(() => {
    const active = subscriptions.current;
    const wanted = new Set(machineKey ? (JSON.parse(machineKey) as string[]) : []);
    const pending = new Set(JSON.parse(pendingKey) as string[]);
    for (const [machineId, entry] of active) {
      if (wanted.has(machineId) && entry.pending === pending.has(machineId)) continue;
      entry.stop();
      active.delete(machineId);
    }
    for (const machineId of wanted) {
      if (active.has(machineId)) continue;
      const busy = pending.has(machineId);
      let wasAvailable = readMachineIdAvailability(machineId).available;
      const stop = subscribeSharedRead(
        `remote-lifecycle-list:${machineId}:${busy}`,
        async (isCurrent) => {
          if (!readMachineIdAvailability(machineId).available) return;
          const revision = remoteRevisions.get(machineId);
          try {
            const { records } = await sessionLifecycleClient(machineId, false).list();
            if (isCurrent() && revision === remoteRevisions.get(machineId)) {
              markLifecycleReported(machineId);
              publishRemoteList(machineId, new Map(records.map((view) => [view.sessionId, view])));
            }
          } catch (error) {
            // An older Host without `sessions.lifecycle.list` has no settled shelf; mark its list
            // known-empty in memory so its rows do not stay held back waiting for marks.
            if (isUnsupportedRemoteRoute(error)) {
              if (
                isCurrent() &&
                revision === remoteRevisions.get(machineId) &&
                !remoteLists.has(machineId)
              ) {
                remoteLists = new Map(remoteLists).set(machineId, new Map());
                showRemoteList(machineId);
              }
              return;
            }
            throw error;
          }
        },
        {
          intervalMs: busy ? POLL_SETTLING_MS : REFRESH_LIST_MS,
          refreshOnFocus: true,
          retryDelaysMs: RETRY_REMOTE_LIST_DELAYS_MS,
          subscribeRefresh: (onRefresh) =>
            subscribeAvailability(() => {
              const available = readMachineIdAvailability(machineId).available;
              const recovered = available && !wasAvailable;
              wasAvailable = available;
              if (recovered) onRefresh();
            }),
        },
      );
      active.set(machineId, { pending: busy, stop });
    }
  }, [machineKey, pendingKey]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Release every Host subscription when the hook unmounts.
  useEffect(() => {
    const active = subscriptions.current;
    return () => {
      for (const entry of active.values()) entry.stop();
      active.clear();
    };
  }, []);
  return { lists, change: changeRemoteLifecycle };
}

/**
 * The Host's automatic settling and archiving windows; undefined while unknown or on an older Host.
 * `archiveAfterDays` is undefined on a Host without automatic archiving; `change` sets only the
 * windows it names and the Host keeps the saved value of any other.
 */
export function useAutoSettleSetting() {
  const { machineId, autoSettle } = useSessionLifecycleList();
  const change = useCallback(
    async (settings: Partial<AutoSettleSettings>) => {
      if (!machineId) return;
      setAutoSettleSettings(await sessionLifecycleClient(machineId).configure(settings));
    },
    [machineId],
  );
  return machineId && autoSettle
    ? { afterDays: autoSettle.afterDays, archiveAfterDays: autoSettle.archiveAfterDays, change }
    : undefined;
}
