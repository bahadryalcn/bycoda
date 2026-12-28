import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  getDeletedSessionsRevision,
  isSessionDeleted,
  subscribeDeletedSessions,
} from "../../../features/sessions/data/sessionStore";
import { type Session, sessionNeedsInput } from "../../../features/sessions/model/session";
import { useUnseenFinishedSessions } from "../../../features/sessions/hooks/useUnseenFinishedSessions";
import {
  delegationParentOf,
  isDelegatedChildOf,
} from "../../../features/sessions/model/delegatedAgents";
import {
  sessionWait,
  sessionWaitsEqual,
  type SessionWait,
} from "../../../features/sessions/model/sessionWait";
import {
  liveAgentsFromSessions,
  waitingProjectPaths,
  withoutSettledAgents,
  type LiveAgent,
} from "../../../features/sessions/model/liveAgents";
import {
  useRemoteSessionLifecycleLists,
  useSessionLifecycleList,
} from "../../../features/sessions/hooks/useSessionLifecycle";
import {
  localListedAgents,
  remoteLiveAgents,
  remoteSessionWait,
  unopenedLocalSessions,
  withListedInput,
  type HostReadMarks,
  type ListedInput,
  type RemoteRailSession,
} from "../../../features/connections/model/remoteRailSessions";
import {
  knownRemoteMachine,
  remoteSessionFor,
  remoteTabBindingsReadable,
} from "../../../features/connections/model/connections";
import { useRemoteSessionBindings } from "../../../features/connections/model/useRemoteSessionBinding";
import { parseRemotePath } from "../../../features/connections/model/remoteProjects";
import { remoteExecutionEnvironment } from "../../../features/connections/model/sessionMachineTarget";
import { isProjectLockedIn } from "../../../features/group-lock/model/lockState";
import type { useLockSnapshot } from "../../../features/group-lock/hooks/useGroupLock";
import {
  liveAgentsEqual,
  stringArraysEqual,
  stringRecordsEqual,
} from "../../model/sidebarEquality";
import { useWindowLiveAgents } from "../../model/useWindowLiveAgents";
import { setsEqual } from "../helpers/appHelpers";
import type { WorkspaceTab } from "../../../features/workspace/model/layout";
import { openSessionIds } from "../helpers/sessionHelpers";

/**
 * Keeps the previous reference while `equal` says the rebuilt value has the same content.
 * Held in state (adjusted during render) rather than a ref so render stays pure.
 */
function useStableState<T>(next: T, equal: (previous: T, next: T) => boolean): T {
  const [kept, setKept] = useState(next);
  if (kept === next || equal(kept, next)) return kept;
  setKept(next);
  return next;
}

/** The remote Host machine whose lifecycle records cover a session in `cwd`; undefined when local. */
function remoteLifecycleMachine(cwd: string): string | undefined {
  const environmentId = parseRemotePath(cwd)?.environmentId;
  return environmentId ? knownRemoteMachine(environmentId)?.id : undefined;
}

/** Session ids that are busy, plus their orchestration leads. */
export function useBusySessionIds(sessions: Session[]): Set<string> {
  const nextBusySessionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const session of sessions) {
      if (session.busy || session.continuingElsewhere) {
        ids.add(session.id);
        if (session.orchestrationLeadId) ids.add(session.orchestrationLeadId);
      }
    }
    return ids;
  }, [sessions]);
  return useStableState(nextBusySessionIds, setsEqual);
}

/**
 * Waiting status per session id: busy with background work, idle with delegated
 * children running, or idle with a pending Host wake source. Listed host sessions
 * are keyed by their host id too, so rows without a tab read the same map; a tab
 * takes its row's Host wait and wake sources, and decides for its own id.
 */
export function computeSessionWaits(
  sessions: readonly Session[],
  listed: readonly RemoteRailSession[] = [],
  now = Date.now(),
): Map<string, SessionWait> {
  return withTabWaits(sessions, listedWaits(listed, now), now);
}

type ListedWaits = {
  byId: ReadonlyMap<string, RemoteRailSession["session"]>;
  waits: ReadonlyMap<string, SessionWait>;
};

/** The listed half of `computeSessionWaits`, which a change in an open session does not touch. */
function listedWaits(listed: readonly RemoteRailSession[], now: number): ListedWaits {
  const byId = new Map(listed.map(({ session }) => [session.id, session]));
  const waits = new Map<string, SessionWait>();
  for (const [id, row] of byId) {
    const wait = remoteSessionWait(row, now);
    if (wait) waits.set(id, wait);
  }
  return { byId, waits };
}

function withTabWaits(
  sessions: readonly Session[],
  { byId: listedById, waits: waitsById }: ListedWaits,
  now: number,
): Map<string, SessionWait> {
  const childrenByParent = new Map<string, Session[]>();
  for (const session of sessions) {
    const parentId = delegationParentOf(session)?.parentSessionId;
    if (!parentId) continue;
    const list = childrenByParent.get(parentId);
    if (list) list.push(session);
    else childrenByParent.set(parentId, [session]);
  }
  const waits = new Map<string, SessionWait>();
  for (const session of sessions) {
    const children = (childrenByParent.get(session.id) ?? []).filter((child) =>
      isDelegatedChildOf(child, session),
    );
    const hostId = remoteSessionFor(session.id) ?? session.id;
    const wait = sessionWait(session, children, listedById.get(hostId), now);
    if (wait) waits.set(session.id, wait);
  }
  const openIds = new Set(sessions.map((session) => session.id));
  for (const [id, wait] of waitsById) if (!openIds.has(id)) waits.set(id, wait);
  return waits;
}

/** The next time a listed wake source expires, after `now`. */
function nextWakeExpiry(listedRemote: readonly RemoteRailSession[], now: number) {
  let next: number | undefined;
  for (const { session } of listedRemote)
    for (const source of session.wakeSources ?? [])
      if (
        source.until !== undefined &&
        source.until > now &&
        (next === undefined || source.until < next)
      )
        next = source.until;
  return next;
}

/** setTimeout fires at once above 2^31-1 ms, so re-check at least this often. */
const MAX_WAKE_RECHECK_MS = 60_000;

/** Delay until a wake expiry is re-read; capped so far expiries re-arm instead of overflowing. */
export function wakeRecheckDelay(expiry: number, now: number): number {
  return Math.min(Math.max(0, expiry - now) + 1, MAX_WAKE_RECHECK_MS);
}

function waitMapsEqual(a: ReadonlyMap<string, SessionWait>, b: ReadonlyMap<string, SessionWait>) {
  if (a.size !== b.size) return false;
  for (const [id, wait] of a) if (!sessionWaitsEqual(wait, b.get(id) ?? null)) return false;
  return true;
}

/** Ref-stable map of sessions in the "Waiting" state; unchanged while no wait changes.
 * Re-reads itself when a wake source's `until` passes, so no stale Waiting stays up. */
export function useSessionWaits(
  sessions: Session[],
  listedRemote: readonly RemoteRailSession[] = [],
): ReadonlyMap<string, SessionWait> {
  const [now, setNow] = useState(() => Date.now());
  const listed = useMemo(() => listedWaits(listedRemote, now), [listedRemote, now]);
  const next = useMemo(() => withTabWaits(sessions, listed, now), [sessions, listed, now]);
  const expiry = useMemo(() => nextWakeExpiry(listedRemote, now), [listedRemote, now]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Re-arm the timer until the next wake source expires so Activity updates even without session events.
  useEffect(() => {
    if (expiry === undefined) return;
    const timer = setTimeout(() => setNow(Date.now()), wakeRecheckDelay(expiry, Date.now()));
    return () => clearTimeout(timer);
  }, [expiry, now]);
  return useStableState(next, waitMapsEqual);
}

/** Session ids waiting on the user (approval or question), plus their orchestration leads.
 * A list newer than a tab's transcript decides for that tab. */
export function useApprovalSessionIds(
  sessions: Session[],
  listedInputs: ReadonlyMap<string, ListedInput>,
): Set<string> {
  const nextApprovalSessionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const session of sessions) {
      const listed = listedInputs.get(session.id);
      if (listed ? listed !== "none" : sessionNeedsInput(session)) {
        ids.add(session.id);
        if (session.orchestrationLeadId) ids.add(session.orchestrationLeadId);
      }
    }
    return ids;
  }, [sessions, listedInputs]);
  return useStableState(nextApprovalSessionIds, setsEqual);
}

export type SessionRowStatus = {
  busy: Set<string>;
  approval: Set<string>;
  waits: ReadonlyMap<string, SessionWait>;
};

/**
 * Session rows read this window's own sets plus the summaries other windows publish for the
 * conversations they run, so a conversation working in a detached window shows here too.
 */
export function withOtherWindowAgents(
  local: SessionRowStatus,
  otherWindowAgents: readonly LiveAgent[],
): SessionRowStatus {
  if (!otherWindowAgents.length) return local;
  const busy = new Set(local.busy);
  const approval = new Set(local.approval);
  const waits = new Map(local.waits);
  for (const agent of otherWindowAgents) {
    if (agent.needsApproval) approval.add(agent.id);
    else if (agent.waiting) waits.set(agent.id, agent.waiting);
    else if (!agent.done) busy.add(agent.id);
  }
  return { busy, approval, waits };
}

/** All sessions and Standalone chats list Host ids. A tab can start before the next list arrives. */
export function withRemoteRowStatus(
  local: SessionRowStatus,
  listed: readonly RemoteRailSession[],
  sessionFor: (shellId: string) => string | undefined,
): SessionRowStatus {
  const busy = new Set(local.busy);
  const approval = new Set(local.approval);
  const waits = new Map(local.waits);
  for (const id of local.busy) {
    const hostId = sessionFor(id);
    if (hostId) busy.add(hostId);
  }
  for (const id of local.approval) {
    const hostId = sessionFor(id);
    if (hostId) approval.add(hostId);
  }
  for (const [id, wait] of local.waits) {
    const hostId = sessionFor(id);
    if (hostId && !waits.has(hostId)) waits.set(hostId, wait);
  }
  for (const { session, fresh } of listed) {
    if (!fresh) continue;
    if (session.needsInput) approval.add(session.id);
    else if (session.status === "running") busy.add(session.id);
  }
  return { busy, approval, waits };
}

/** Ref-stable row status; each set keeps its reference while its content is unchanged. */
export function useSessionRowStatus(
  busy: Set<string>,
  approval: Set<string>,
  waits: ReadonlyMap<string, SessionWait>,
  otherWindowAgents: readonly LiveAgent[],
  listedRemote: readonly RemoteRailSession[] | undefined,
  unseen: ReadonlySet<string>,
  remoteUnseen: ReadonlySet<string>,
): SessionRowStatus & { done: Set<string> } {
  const bindings = useRemoteSessionBindings();
  const next = useMemo(() => {
    const local = withOtherWindowAgents({ busy, approval, waits }, otherWindowAgents);
    return listedRemote ? withRemoteRowStatus(local, listedRemote, bindings.sessionFor) : local;
  }, [busy, approval, waits, otherWindowAgents, listedRemote, bindings]);
  // An unopened completion already has a Host id. A mounted tab publishes its shell id.
  const done = useMemo(() => {
    const ids = new Set(remoteUnseen);
    for (const id of unseen) {
      ids.add(id);
      const hostId = bindings.sessionFor(id);
      if (hostId) ids.add(hostId);
    }
    return ids;
  }, [bindings, unseen, remoteUnseen]);
  return {
    done: useStableState(done, setsEqual),
    busy: useStableState(next.busy, setsEqual),
    approval: useStableState(next.approval, setsEqual),
    waits: useStableState(next.waits, waitMapsEqual),
  };
}

/** Finished sessions the user has not looked at yet. Wraps useUnseenFinishedSessions. */
export function useUnseenFinishedIds(
  sessions: Session[],
  busySessionIds: Set<string>,
  activeSessionId: Parameters<typeof useUnseenFinishedSessions>[2],
  marks: HostReadMarks,
): Set<string> {
  const bindings = useRemoteSessionBindings();
  const hostMark = useMemo(
    () => (sessionId: string) => {
      const hostId = bindings.sessionFor(sessionId) ?? sessionId;
      return marks.unseen.has(hostId) ? true : marks.read.has(hostId) ? false : undefined;
    },
    [bindings, marks],
  );
  return useUnseenFinishedSessions(sessions, busySessionIds, activeSessionId, hostMark);
}

export interface LiveAgentStatusDeps {
  sessions: Session[];
  tabs: WorkspaceTab[];
  /** Every listed host session of the rail's remote projects, opened here or not. */
  listedRemoteSessions: readonly RemoteRailSession[];
  /** Sessions of this computer's Host, opened here or not. */
  listedLocalSessions: readonly RemoteRailSession[];
  listedInputs: ReadonlyMap<string, ListedInput>;
  projectedRemoteHostIds: ReadonlyMap<string, string>;
  unseenFinishedIds: Set<string>;
  unopenedRemote: Parameters<typeof remoteLiveAgents>[0];
  remoteUnseenFinishedIds: Parameters<typeof remoteLiveAgents>[1];
  lockSnapshot: ReturnType<typeof useLockSnapshot>;
  liveAgentsEnabled: boolean;
}

/** Live agents rail list: local sessions plus unopened remote sessions, filtered by group lock and window ownership.
 * Also returns the waiting map that session rows read, so both agree. */
export function useLiveAgentStatus({
  sessions,
  tabs,
  listedRemoteSessions,
  listedLocalSessions,
  listedInputs,
  projectedRemoteHostIds,
  unseenFinishedIds,
  unopenedRemote,
  remoteUnseenFinishedIds,
  lockSnapshot,
  liveAgentsEnabled,
}: LiveAgentStatusDeps) {
  const sessionWaits = useSessionWaits(
    sessions,
    useMemo(
      // A Host that stopped answering holds nothing: its last waits are not shown as current.
      () => [...listedRemoteSessions, ...listedLocalSessions.filter((row) => row.fresh)],
      [listedRemoteSessions, listedLocalSessions],
    ),
  );
  const bindings = useRemoteSessionBindings();
  const { activitySessions, activityRemote } = useMemo(() => {
    const stale = new Set<string>();
    if (projectedRemoteHostIds.size && remoteTabBindingsReadable()) {
      for (const [shellId, hostId] of projectedRemoteHostIds)
        if (bindings.sessionFor(shellId) !== hostId) stale.add(shellId);
    }
    if (!stale.size) return { activitySessions: sessions, activityRemote: unopenedRemote };
    // After rebinding a tab, use the new Host summary until its transcript replaces the old one.
    const rebound = new Set<string>();
    const current = sessions.filter((session) => {
      if (!stale.has(session.id)) return true;
      const bound = bindings.sessionFor(session.id);
      if (bound) rebound.add(`${remoteExecutionEnvironment(session)}\0${bound}`);
      return false;
    });
    return {
      activitySessions: current,
      activityRemote: rebound.size
        ? [
            ...unopenedRemote,
            ...listedRemoteSessions.filter(({ project, session }) =>
              rebound.has(`${parseRemotePath(project)?.environmentId}\0${session.id}`),
            ),
          ]
        : unopenedRemote,
    };
  }, [bindings, listedRemoteSessions, projectedRemoteHostIds, sessions, unopenedRemote]);
  const openHostIds = useStableState(
    useMemo(
      () => new Set(sessions.map((session) => bindings.sessionFor(session.id) ?? session.id)),
      [bindings, sessions],
    ),
    setsEqual,
  );
  const unopenedLocal = useMemo(
    () => unopenedLocalSessions(listedLocalSessions, openHostIds),
    [listedLocalSessions, openHostIds],
  );
  // Apart from the open sessions: a change in one of those must not go through every listed row.
  const remoteListedAgents = useMemo(
    () => remoteLiveAgents(activityRemote, remoteUnseenFinishedIds),
    [activityRemote, remoteUnseenFinishedIds],
  );
  const localAgents = useMemo(
    () => localListedAgents(unopenedLocal, remoteUnseenFinishedIds),
    [unopenedLocal, remoteUnseenFinishedIds],
  );
  const nextLiveAgents = useMemo(
    () => [
      ...withListedInput(
        liveAgentsFromSessions(activitySessions, unseenFinishedIds, sessionWaits),
        listedInputs,
        activitySessions,
      ),
      ...remoteListedAgents,
      ...localAgents,
    ],
    [
      activitySessions,
      unseenFinishedIds,
      sessionWaits,
      listedInputs,
      remoteListedAgents,
      localAgents,
    ],
  );
  const stableLiveAgents = useStableState(nextLiveAgents, liveAgentsEqual);
  // Switching tabs rebuilds this record with the same entries; keep its identity for its readers.
  const ownedLiveSessionKeys = useStableState(
    useMemo(() => {
      const mounted = new Set(activitySessions.map((session) => session.id));
      return Object.fromEntries(
        [...openSessionIds(tabs)]
          .filter((id) => mounted.has(id))
          .map((id) => [id, bindings.sessionFor(id) ?? id]),
      );
    }, [activitySessions, bindings, tabs]),
    stringRecordsEqual,
  );
  const windowLiveAgents = useWindowLiveAgents(stableLiveAgents, ownedLiveSessionKeys);
  // This computer's conversations without a tab here: another window runs them, or only the Host
  // does. Unopened remote ones have their own rows; sessions mounted here report their own status.
  const otherWindowAgents = useStableState(
    useMemo(() => {
      const mounted = new Set(sessions.map((session) => session.id));
      return windowLiveAgents.filter((agent) => !agent.listedRemote && !mounted.has(agent.id));
    }, [sessions, windowLiveAgents]),
    liveAgentsEqual,
  );
  // Settled records live on the Host that owns each session: this computer's or a remote one.
  const trackLifecycle = liveAgentsEnabled || windowLiveAgents.some((agent) => agent.waiting);
  const { views: localLifecycle } = useSessionLifecycleList(trackLifecycle);
  const remoteMachineIds = [
    ...new Set(windowLiveAgents.flatMap((agent) => remoteLifecycleMachine(agent.cwd) ?? [])),
  ].sort();
  const { lists: remoteLifecycle } = useRemoteSessionLifecycleLists(
    trackLifecycle && remoteMachineIds.length ? JSON.stringify(remoteMachineIds) : "",
  );
  // Another window keeps advertising a conversation it still holds after this one deleted it.
  const deletedRevision = useSyncExternalStore(
    subscribeDeletedSessions,
    getDeletedSessionsRevision,
  );
  const visibleAgents = useMemo(() => {
    if (!trackLifecycle) return [];
    const unlocked = windowLiveAgents.filter(
      (agent) => !isProjectLockedIn(lockSnapshot, agent.cwd) && !isSessionDeleted(agent.id),
    );
    return withoutSettledAgents(unlocked, (agent) => {
      if (!parseRemotePath(agent.cwd)) return localLifecycle.get(agent.id);
      const machineId = remoteLifecycleMachine(agent.cwd);
      const views = machineId ? remoteLifecycle.get(machineId) : undefined;
      return views?.get(agent.id) ?? views?.get(remoteSessionFor(agent.id) ?? "");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the revision invalidates the module-level deleted set read
  }, [
    windowLiveAgents,
    lockSnapshot,
    trackLifecycle,
    localLifecycle,
    remoteLifecycle,
    deletedRevision,
  ]);
  const liveAgents = useMemo(
    () => (liveAgentsEnabled ? visibleAgents : []),
    [liveAgentsEnabled, visibleAgents],
  );
  const waitingPaths = useStableState(
    useMemo(() => waitingProjectPaths(visibleAgents), [visibleAgents]),
    stringArraysEqual,
  );
  return {
    stableLiveAgents,
    liveAgents,
    otherWindowAgents,
    unopenedLocal,
    ownedLiveSessionKeys,
    sessionWaits,
    waitingPaths,
  };
}
