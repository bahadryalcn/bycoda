import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { errorText } from "../../../shared/lib/errors";
import type {
  HostSession,
  HostSessionSummary,
  MachineChanges,
  MachineChangesRequest,
  SessionSync,
} from "./protocol";
import { remoteBackoffDelay, withBackoffJitter } from "./remotePollingPolicy";
import { cachedRemoteCapabilities, mayStartTunnel, remoteRequest } from "./connections";
import { startPerformanceSpan } from "../../../shared/lib/performanceTrace";
import {
  isBackgroundPollingSuspended,
  obsoleteTransportFailure,
  startHealthRequest,
  readRemoteConnection,
  subscribeBackgroundPollingState,
  subscribeRemoteRecovered,
} from "./remoteHealth";
import { blocksSending } from "./remoteConnection";
import {
  isMachineFocused,
  subscribeMachineFocused,
  UNFOCUSED_OFFLINE_CHECK_MS,
} from "./machineFocus";
import { nativeConnectionFailureCode } from "./remoteFailure";
import {
  captureConnectionGeneration,
  environmentForMachine,
  subscribeConnectionInvalidated,
} from "./remoteLifecycle";
import {
  EnvironmentRuntime,
  type RuntimeStreamMetadata,
} from "../../../shared/lib/host-runtime/environmentRuntime";
import {
  SessionSummarySchema,
  SessionViewSchema,
  SessionSyncSchema,
  WS_LIMITS,
} from "../../../shared/model/host-contracts";
import { createTauriHostConnection } from "../../../platform/tauri/hostConnection";
import {
  STREAM_REWIND_KEPT_CAPABILITY,
  STREAM_TAIL_CAPABILITY,
  createStreamDeltaState,
  expandStreamDelta,
  rememberStreamDelta,
  rememberStreamSnapshot,
  type StreamDeltaState,
} from "./sessionStreamDelta";
import {
  PROJECT_DELTA_CAPABILITY,
  applyProjectDelta,
  projectStreamList,
  type ProjectStreamState,
} from "./projectSessionDelta";
import { z } from "zod";
import { cancelQueuedSessionSyncs, setFocusedSyncSessions } from "./coldSyncGate";

export type MachineChannelDemand = {
  active?: { projectId: string; sessionId: string; lastActiveAt: number };
  inlineSync?: boolean;
  sessions?: readonly { sessionId: string; revision: number; sourceEpoch?: string }[];
  projects?: readonly { projectId: string; known?: string }[];
  git?: readonly { cwd: string; known?: string }[];
  tasksKnown?: string;
};
/**
 * `deferred`: the consumer could not apply the inline delta because an HTTP
 * read is in flight; that read (or its queued follow-up) will commit the
 * revision, so the stream continues instead of resyncing.
 */
export type MachineChannelApplicationReceipt = { appliedRevision: number } | { deferred: true };
export type MachineChannelApplicationContext = { isCurrent(): boolean };
export type MachineChannelListener = (
  changes: MachineChanges,
  application?: MachineChannelApplicationContext,
) => void | MachineChannelApplicationReceipt | Promise<void | MachineChannelApplicationReceipt>;

type Subscriber = {
  demand: MachineChannelDemand | (() => MachineChannelDemand);
  listener: MachineChannelListener;
  onError?: (error: unknown) => void;
  responseSequence: number;
  committedRevisions: Map<string, number>;
  streamEpochs: Map<string, string>;
};
type Channel = {
  subscribers: Set<Subscriber>;
  /** Consecutive polls that answered "nothing changed" at once. */
  unchangedStreak?: number;
  timer?: ReturnType<typeof setTimeout>;
  stopped: boolean;
  failures: number;
  instanceId?: string;
  polling: boolean;
  /** The held poll that owns `polling`; a reset detaches it so a new poll can start at once. */
  activePoll?: object;
  subscriptionId: string;
  epoch: number;
  refreshPending: boolean;
  recentProjects: Map<string, number>;
  demandVersion: number;
  demandRefresh?: Promise<void>;
  sentDemand?: string;
  requestSequence: number;
  responseSequence: number;
  wsFailed?: boolean;
  /** Re-arms WebSocket after a fallback; HTTP keeps serving until it fires. */
  wsRetryTimer?: ReturnType<typeof setTimeout>;
  /** Fallbacks since WebSocket last stayed ready; sets the next retry delay. */
  wsRetryAttempts?: number;
  wsRoute?: { runtime: EnvironmentRuntime; release(): void };
  /** Watches the route's readiness so a stuck WebSocket falls back to HTTP. */
  wsWatch?: ReturnType<typeof setInterval>;
  wsSubscriptions: Map<string, () => void>;
  /** Cancels a pending wake waiting for an evicted WS subscription close to free a slot. */
  wsSlotWake?: () => void;
  /** Streams that failed in their consumer; they stay on HTTP until the route resets. */
  wsExcluded?: Set<string>;
  /** Paused while background polling is suspended for this machine; resumes on recovery or opt-in. */
  suspended?: boolean;
};
const channels = new Map<string, Channel>();
type NativeRoute = {
  runtime: EnvironmentRuntime;
  environmentId: string;
  accessEpoch: string;
  refs: number;
};
const nativeRoutes = new Map<string, NativeRoute>();

/** Shared logical scope for channel demand and optional unary callers in this window. */
export function acquireRemoteHostRuntime(
  machineId: string,
): { runtime: EnvironmentRuntime; release(): void } | undefined {
  const environmentId = environmentForMachine(machineId);
  if (
    !environmentId ||
    !cachedRemoteCapabilities(environmentId)?.includes("transport.ws.sessions.v2")
  )
    return undefined;
  const accessEpoch = String(captureConnectionGeneration(environmentId));
  let route = nativeRoutes.get(machineId);
  if (route && (route.environmentId !== environmentId || route.accessEpoch !== accessEpoch)) {
    nativeRoutes.delete(machineId);
    void route.runtime.close().catch(() => {});
    route = undefined;
  }
  if (!route) {
    if (nativeRoutes.size >= 64) throw new Error("Host runtime route limit reached");
    route = {
      environmentId,
      accessEpoch,
      refs: 0,
      runtime: new EnvironmentRuntime(
        { environmentId, principalId: `native:${machineId}`, accessEpoch },
        createTauriHostConnection(machineId, {
          // Asked again for every native call: a route opened while the machine answered must not
          // dial a second tunnel beside the reconnect once it is down.
          get allowConnect() {
            return mayStartTunnel(machineId, false, false);
          },
        }),
      ),
    };
    nativeRoutes.set(machineId, route);
  }
  route.refs++;
  const retained = route;
  let released = false;
  return {
    runtime: retained.runtime,
    release: () => {
      if (released) return;
      released = true;
      if (--retained.refs || nativeRoutes.get(machineId) !== retained) return;
      nativeRoutes.delete(machineId);
      void retained.runtime.close().catch(() => {});
    },
  };
}

function releaseWs(channel: Channel) {
  if (channel.wsWatch) clearInterval(channel.wsWatch);
  channel.wsWatch = undefined;
  channel.wsSlotWake?.();
  channel.wsSlotWake = undefined;
  for (const release of channel.wsSubscriptions.values()) release();
  channel.wsSubscriptions.clear();
  channel.wsRoute?.release();
  channel.wsRoute = undefined;
}
/** Slots reserved under `maxSubscriptionsPerSocket` for sibling streams (models, PRs, video, delegation). */
const CHANNEL_WS_HEADROOM = 8;
const CHANNEL_WS_PROJECT_CEILING = Math.max(
  0,
  WS_LIMITS.maxSubscriptionsPerSocket - CHANNEL_WS_HEADROOM,
);
/** A WS route that is not ready (connecting or retry-wait) this long is abandoned for HTTP. */
const WS_NOT_READY_MS = 5_000;
/** First WebSocket retry after a fallback; it doubles per fallback up to the cap. */
const WS_RETRY_BASE_MS = 30_000;
const WS_RETRY_MAX_MS = 300_000;
/** A route this long ready again counts as recovered: the retry ladder starts over. */
const WS_STABLE_MS = 10_000;

function channelSuspended(machineId: string): boolean {
  return isBackgroundPollingSuspended(environmentForMachine(machineId));
}

function clearWsRetry(channel: Channel) {
  if (channel.wsRetryTimer) clearTimeout(channel.wsRetryTimer);
  channel.wsRetryTimer = undefined;
}
/** Leave the HTTP fallback and let the next demand reconcile reopen the WebSocket. */
function rearmWs(channel: Channel) {
  clearWsRetry(channel);
  channel.wsFailed = false;
}
/** Bounded exponential retry: a fallback that HTTP absorbed never raises a recovery event. */
function scheduleWsRetry(machineId: string, channel: Channel) {
  clearWsRetry(channel);
  if (channelSuspended(machineId)) {
    channel.suspended = true;
    return;
  }
  const attempts = channel.wsRetryAttempts ?? 0;
  channel.wsRetryAttempts = attempts + 1;
  const delay = withBackoffJitter(Math.min(WS_RETRY_MAX_MS, WS_RETRY_BASE_MS * 2 ** attempts));
  channel.wsRetryTimer = setTimeout(() => {
    channel.wsRetryTimer = undefined;
    if (channel.stopped || channels.get(machineId) !== channel || !channel.wsFailed) return;
    if (channelSuspended(machineId)) {
      channel.suspended = true;
      return;
    }
    rearmWs(channel);
    // A held poll must be replaced to hand the covered streams to WebSocket; an
    // idle channel opens it on its next poll, which keeps its own failure back-off.
    if (channel.polling) refreshDemand(machineId, channel);
    else {
      transportDemand(machineId, channel);
      schedule(machineId, channel);
    }
  }, delay);
}
/** Same fallback for a WS error and for a route that never becomes ready. */
function failWs(
  machineId: string,
  channel: Channel,
  error: unknown,
  notify = ![
    "RPC_WS_UNAVAILABLE",
    "RPC_WS_INTERRUPTED",
    "RPC_WS_DEADLINE",
    "RPC_WS_OVERLOAD",
    "RPC_WS_DETACHED",
  ].includes(nativeConnectionFailureCode(error) ?? ""),
) {
  if (channel.stopped || channel.wsFailed) return;
  channel.wsFailed = true;
  releaseWs(channel);
  scheduleWsRetry(machineId, channel);
  // Read transport fallback is not an outage if HTTP still answers. Identity,
  // admission and malformed-data errors remain visible immediately.
  for (const subscriber of notify ? channel.subscribers : []) {
    try {
      subscriber.onError?.(error);
    } catch {
      /* consumer isolation */
    }
  }
  schedule(machineId, channel);
}
/** A consumer-level stream failure: the machine link itself is fine. */
export class MachineChannelStreamError extends Error {
  constructor(cause: unknown) {
    super(errorText(cause), { cause });
    this.name = "MachineChannelStreamError";
  }
}
/** A consumer error is not a transport failure: only its own stream falls back to HTTP. */
function failWsStream(
  machineId: string,
  channel: Channel,
  key: string,
  error: unknown,
  allowUnregistered = false,
) {
  if (channel.stopped || channel.wsFailed) return;
  if (!allowUnregistered && !channel.wsSubscriptions.has(key)) return;
  (channel.wsExcluded ??= new Set()).add(key);
  channel.wsSubscriptions.get(key)?.();
  channel.wsSubscriptions.delete(key);
  for (const subscriber of channel.subscribers) {
    try {
      subscriber.onError?.(new MachineChannelStreamError(error));
    } catch {
      /* consumer isolation */
    }
  }
  schedule(machineId, channel);
}
function watchWsRoute(machineId: string, channel: Channel) {
  if (channel.wsWatch) clearInterval(channel.wsWatch);
  let notReadySince: number | undefined;
  let readySince: number | undefined;
  channel.wsWatch = setInterval(() => {
    const transport = channel.wsRoute?.runtime.state?.transport;
    if (transport === "ready") {
      readySince ??= Date.now();
      if (Date.now() - readySince >= WS_STABLE_MS) channel.wsRetryAttempts = 0;
    } else readySince = undefined;
    if (!transport || transport === "ready") {
      notReadySince = undefined;
      return;
    }
    notReadySince ??= Date.now();
    if (Date.now() - notReadySince >= WS_NOT_READY_MS) {
      console.warn(`[remote] Host WebSocket stayed ${transport}; falling back to HTTP`);
      // A slow network route can still be served over HTTP. Report the load as
      // failed only if that fallback fails; admission failures remain immediate.
      failWs(
        machineId,
        channel,
        new Error("Host WebSocket did not become ready"),
        transport === "blocked" || transport === "closed",
      );
    }
  }, 1_000);
}
/** Git cursors a host answers per poll. */
const GIT_CURSOR_LIMIT = 32;
let channelSequence = 0;
let stopWake: (() => void) | undefined;

function startWake() {
  if (stopWake) return;
  const wake = (
    environmentId?: string,
    reset = false,
    networkBack = false,
    /** The wake only says a machine answered again; it is no news about the route's access. */
    recovery = false,
  ) => {
    for (const [machineId, channel] of channels) {
      const environment = environmentForMachine(machineId);
      if (environmentId && environment && environment !== environmentId) continue;
      if (channelSuspended(machineId)) {
        channel.suspended = true;
        clearWsRetry(channel);
        if (channel.timer) {
          clearTimeout(channel.timer);
          channel.timer = undefined;
        }
        if (reset) {
          releaseWs(channel);
          const route = nativeRoutes.get(machineId);
          if (route) {
            nativeRoutes.delete(machineId);
            void route.runtime.close().catch(() => {});
          }
          rearmWs(channel);
          channel.wsRetryAttempts = 0;
          channel.wsExcluded = undefined;
          channel.epoch++;
          channel.refreshPending = true;
          channel.activePoll = undefined;
          channel.polling = false;
        }
        continue;
      }
      // A window focus is no news about a down machine nobody works in; its rare check stands.
      if (
        !environmentId &&
        !networkBack &&
        channel.failures &&
        environment &&
        !isMachineFocused(environment)
      )
        continue;
      if (reset) {
        // A recovery event can follow any short error. A route that is connected and ready is
        // not stale, and closing it would turn that error into a disconnect and a new dial.
        // Only a route that is not ready (blocked, closed, retrying) or whose access changed
        // is torn down; the next reconcile opens a fresh one.
        if (!(recovery && channel.wsRoute?.runtime.state?.transport === "ready")) {
          releaseWs(channel);
          const route = nativeRoutes.get(machineId);
          if (route && !(recovery && route.runtime.state?.transport === "ready")) {
            nativeRoutes.delete(machineId);
            void route.runtime.close().catch(() => {});
          }
          rearmWs(channel);
          channel.wsRetryAttempts = 0;
          channel.wsExcluded = undefined;
        }
        channel.epoch++;
        channel.refreshPending = true;
        // The held poll cannot be cancelled; the epoch bump discards its late result and
        // detaching it lets the snapshot poll start now instead of after its hold ends.
        channel.activePoll = undefined;
        channel.polling = false;
      } else if (networkBack && channel.wsFailed) {
        // The network is back: retry WebSocket now instead of waiting for its timer.
        // Focus wakes keep the fallback; only a real network return re-arms it.
        rearmWs(channel);
        channel.wsRetryAttempts = 0;
      }
      channel.failures = 0;
      if (channel.timer) clearTimeout(channel.timer);
      channel.timer = undefined;
      if (channel.polling && !reset) refreshDemand(machineId, channel);
      schedule(machineId, channel);
    }
  };
  const onVisibility = () => {
    if (!document.hidden) wake();
  };
  const unsubscribe = subscribeRemoteRecovered((environmentId) =>
    wake(environmentId, true, false, true),
  );
  const stopInvalidation = subscribeConnectionInvalidated((environmentId) =>
    wake(environmentId, true),
  );
  const onWake = () => wake();
  const onOnline = () => wake(undefined, false, true);
  const stopFocus = subscribeMachineFocused((environmentId) => wake(environmentId));
  const stopPollingState = subscribeBackgroundPollingState(() => {
    for (const [machineId, channel] of channels) {
      if (channelSuspended(machineId)) {
        channel.suspended = true;
        clearWsRetry(channel);
        if (channel.timer) {
          clearTimeout(channel.timer);
          channel.timer = undefined;
        }
        if (channel.wsRoute && channel.wsRoute.runtime.state?.transport !== "ready")
          releaseWs(channel);
      } else if (channel.suspended) {
        channel.suspended = false;
        channel.failures = 0;
        rearmWs(channel);
        channel.wsRetryAttempts = 0;
        channel.refreshPending = true;
        if (channel.polling) refreshDemand(machineId, channel);
        else if (!channel.timer) {
          // Defer one tick so a synchronous `subscribeRemoteRecovered` wake in the same
          // `notifyRemoteRecovered` call replaces this timer instead of opening WS twice.
          channel.timer = setTimeout(() => {
            channel.timer = undefined;
            if (channel.stopped || channel.polling || !channel.subscribers.size) return;
            if (channelSuspended(machineId)) {
              channel.suspended = true;
              return;
            }
            if (!hasHttpDemand(transportDemand(machineId, channel), channel)) return;
            void poll(machineId, channel);
          }, 0);
        }
      }
    }
  });
  const stopAppForeground =
    typeof window !== "undefined" ? subscribeAppForeground(onWake) : undefined;
  if (typeof window !== "undefined") {
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
  }
  stopWake = () => {
    unsubscribe();
    stopInvalidation();
    stopFocus();
    stopPollingState();
    if (typeof window !== "undefined") {
      stopAppForeground?.();
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
    }
    stopWake = undefined;
  };
}

function mergedDemand(channel: Channel): MachineChangesRequest {
  const sessions = new Map<string, number>();
  const sessionEpochs = new Map<string, string | undefined>();
  const projects = new Map<string, string | undefined>();
  const git = new Map<string, string | undefined>();
  const taskEtags = new Set<string>();
  let inlineSync = false;
  const inlineSessionIds = new Set<string>();
  const activeSessions = new Map<string, number>();
  const activeProjectIds = new Set<string>();
  for (const { demand: source } of channel.subscribers) {
    const demand = typeof source === "function" ? source() : source;
    if (demand.active) {
      const { projectId, sessionId, lastActiveAt } = demand.active;
      activeProjectIds.add(projectId);
      channel.recentProjects.set(
        projectId,
        Math.max(channel.recentProjects.get(projectId) ?? 0, lastActiveAt),
      );
      activeSessions.set(sessionId, Math.max(activeSessions.get(sessionId) ?? 0, lastActiveAt));
    }
    inlineSync ||= demand.inlineSync === true;
    for (const session of demand.sessions ?? []) {
      if (!sessionEpochs.has(session.sessionId))
        sessionEpochs.set(session.sessionId, session.sourceEpoch);
      else if (sessionEpochs.get(session.sessionId) !== session.sourceEpoch)
        sessionEpochs.set(session.sessionId, undefined);
      if (demand.inlineSync === true) inlineSessionIds.add(session.sessionId);
      sessions.set(
        session.sessionId,
        Math.min(sessions.get(session.sessionId) ?? session.revision, session.revision),
      );
    }
    for (const project of demand.projects ?? []) {
      if (!projects.has(project.projectId)) projects.set(project.projectId, project.known);
      else if (projects.get(project.projectId) !== project.known)
        projects.set(project.projectId, undefined);
    }
    for (const checkout of demand.git ?? []) {
      if (!git.has(checkout.cwd)) git.set(checkout.cwd, checkout.known);
      else if (git.get(checkout.cwd) !== checkout.known) git.set(checkout.cwd, undefined);
    }
    if (demand.tasksKnown !== undefined) taskEtags.add(demand.tasksKnown);
  }
  // Recency is advisory metadata. Keep every active project and bound inactive history.
  if (channel.recentProjects.size > 512) {
    const inactive = [...channel.recentProjects]
      .filter(([id]) => !activeProjectIds.has(id))
      .sort((a, b) => a[1] - b[1]);
    for (const [id] of inactive) {
      if (channel.recentProjects.size <= 512) break;
      channel.recentProjects.delete(id);
    }
  }
  return {
    subscriptionId: channel.subscriptionId,
    ...(activeSessions.size
      ? {
          activeSessions: [...activeSessions].map(([sessionId, lastActiveAt]) => ({
            sessionId,
            lastActiveAt,
          })),
        }
      : {}),
    ...(channel.recentProjects.size
      ? {
          activeProjects: [...channel.recentProjects]
            .filter(([id]) => projects.has(id))
            .map(([projectId, lastActiveAt]) => ({ projectId, lastActiveAt })),
        }
      : {}),
    ...(inlineSync ? { inlineSync: true, inlineSessionIds: [...inlineSessionIds] } : {}),
    ...(channel.instanceId && !channel.refreshPending ? { instanceId: channel.instanceId } : {}),
    sessions: [...sessions].map(([sessionId, revision]) => ({
      sessionId,
      revision: channel.refreshPending ? 0 : revision,
      ...(!channel.refreshPending && sessionEpochs.get(sessionId)
        ? { sourceEpoch: sessionEpochs.get(sessionId) }
        : {}),
    })),
    projects: [...projects].map(([projectId, known]) => ({
      projectId,
      ...(known && !channel.refreshPending ? { known } : {}),
    })),
    ...(git.size
      ? {
          // Past the host's limit the rest keep their own refresh triggers.
          git: [...git].slice(0, GIT_CURSOR_LIMIT).map(([cwd, known]) => ({
            cwd,
            ...(known && !channel.refreshPending ? { known } : {}),
          })),
        }
      : {}),
    ...(taskEtags.size
      ? { tasksKnown: !channel.refreshPending && taskEtags.size === 1 ? [...taskEtags][0] : "" }
      : {}),
    waitMs: 20_000,
  };
}

const projectSnapshotSchema = z.strictObject({
  etag: z.string(),
  sessions: z.array(SessionSummarySchema),
});
// The transport already validated JSON; retain the domain shape checks without
// recursively walking opaque session and block extensions again.
const streamObjectSchema = z.record(z.string(), z.unknown());
const streamViewSchema = SessionViewSchema.extend({ session: streamObjectSchema });
const streamDeltaSchema = SessionSyncSchema.options[2].extend({
  value: SessionSyncSchema.options[2].shape.value.extend({ session: streamObjectSchema }),
  blocks: z.array(streamObjectSchema),
});
function sessionSnapshot(data: unknown, sessionId: string, tail = false): HostSession {
  const value = streamViewSchema.parse(data);
  const session = value.session;
  if (
    session.id !== sessionId ||
    typeof session.title !== "string" ||
    typeof session.cwd !== "string" ||
    typeof session.harness !== "string" ||
    typeof session.model !== "string" ||
    typeof session.runtimeMode !== "string" ||
    typeof session.modelSettings !== "object" ||
    session.modelSettings === null ||
    Array.isArray(session.modelSettings) ||
    Object.values(session.modelSettings).some((value) => typeof value !== "string") ||
    !Array.isArray(session.blocks) ||
    session.blocks.some(
      (block) =>
        typeof block !== "object" ||
        block === null ||
        Array.isArray(block) ||
        typeof block.id !== "string" ||
        typeof block.role !== "string" ||
        typeof block.text !== "string",
    ) ||
    (value.history && !tail) ||
    value.historyLoading
  )
    throw new Error("Host stream is incompatible with a full transcript consumer");
  // Neutral read metadata is strict; feature-owned Session/Block extensions
  // remain opaque. The required full-transcript fields above are checked here.
  return value as unknown as HostSession;
}
function replacementDelta(value: HostSession, base: number): SessionSync {
  const { blocks, ...session } = value.session;
  const { blockRevisions: _blockRevisions, ...metadata } = value;
  return {
    kind: "delta",
    // A tail snapshot is a window: only the window and what follows it are authoritative.
    ...(value.history ? { partial: true as const } : {}),
    base,
    value: { ...metadata, session },
    blocks,
    blockIds: blocks.map((block) => block.id),
  };
}
type SessionStreamUpdate =
  | { kind: "snapshot"; value: HostSession }
  | Extract<SessionSync, { kind: "delta" }>;
function sessionStreamUpdate(
  data: unknown,
  id: string,
  metadata: RuntimeStreamMetadata,
  /** Present for a tail stream: what this stream's earlier events established. */
  tail?: StreamDeltaState,
): SessionStreamUpdate {
  if (metadata.kind === "snapshot") {
    const value = sessionSnapshot(data, id, !!tail);
    if (metadata.revision !== undefined && metadata.revision !== value.revision)
      throw new Error("Host snapshot revision changed");
    if (tail) rememberStreamSnapshot(tail, value.session.blocks, value.session);
    return { kind: "snapshot", value };
  }
  const delta = streamDeltaSchema.parse(tail ? expandStreamDelta(data, tail) : data) as Extract<
    SessionSync,
    { kind: "delta" }
  >;
  if (
    delta.kind !== "delta" ||
    (delta.partial && !tail) ||
    delta.base !== metadata.baseRevision ||
    delta.value.revision !== metadata.revision ||
    delta.value.revision <= delta.base ||
    new Set(delta.blockIds).size !== delta.blockIds.length
  )
    throw new Error("Invalid full transcript delta");
  sessionSnapshot(
    { ...delta.value, session: { ...delta.value.session, blocks: delta.blocks } },
    id,
    !!tail,
  );
  const blockIds = new Set(delta.blockIds);
  if (
    new Set(delta.blocks.map((block) => block.id)).size !== delta.blocks.length ||
    delta.blocks.some((block) => typeof block.id !== "string" || !blockIds.has(block.id))
  )
    throw new Error("Invalid changed transcript blocks");
  if (tail)
    rememberStreamDelta(
      tail,
      delta.blockIds,
      delta.blocks as { id: string; text: string }[],
      delta.value.session,
    );
  return delta as unknown as Extract<SessionSync, { kind: "delta" }>;
}

/** Reconcile logical WS interests and leave other feature demand on bounded HTTP. */
function transportDemand(machineId: string, channel: Channel): MachineChangesRequest {
  for (const subscriber of channel.subscribers) {
    const current =
      typeof subscriber.demand === "function" ? subscriber.demand() : subscriber.demand;
    const sessions = new Set(current.sessions?.map((session) => session.sessionId));
    for (const id of subscriber.committedRevisions.keys())
      if (!sessions.has(id)) subscriber.committedRevisions.delete(id);
    for (const id of subscriber.streamEpochs.keys())
      if (!sessions.has(id)) subscriber.streamEpochs.delete(id);
  }
  const demand = mergedDemand(channel);
  setFocusedSyncSessions(
    machineId,
    demand.activeSessions?.map((session) => session.sessionId) ?? [],
  );
  const environmentId = environmentForMachine(machineId);
  const enabled =
    !channel.wsFailed &&
    !channelSuspended(machineId) &&
    environmentId &&
    cachedRemoteCapabilities(environmentId)?.includes("transport.ws.sessions.v2");
  const desired = new Set<string>();
  const projectPriority = new Map<string, number>();
  if (enabled) {
    const activeSessions = new Map(
      (demand.activeSessions ?? []).map((entry) => [entry.sessionId, entry.lastActiveAt]),
    );
    const orderedSessions = [...(demand.inlineSessionIds ?? [])].sort(
      (a, b) => (activeSessions.get(b) ?? 0) - (activeSessions.get(a) ?? 0),
    );
    for (const sessionId of orderedSessions) desired.add(`session:${sessionId}`);
    const orderedProjects = [...demand.projects].sort(
      (a, b) =>
        (channel.recentProjects.get(b.projectId) ?? 0) -
        (channel.recentProjects.get(a.projectId) ?? 0),
    );
    for (const [index, project] of orderedProjects.entries()) {
      const key = `project:${project.projectId}`;
      desired.add(key);
      projectPriority.set(key, index);
    }
    for (const key of channel.wsExcluded ?? []) desired.delete(key);
  }
  for (const [key, release] of channel.wsSubscriptions)
    if (!desired.has(key)) {
      release();
      channel.wsSubscriptions.delete(key);
    }
  if (desired.size && !channel.wsRoute) {
    channel.wsRoute = acquireRemoteHostRuntime(machineId);
    if (channel.wsRoute) watchWsRoute(machineId, channel);
  }
  if (!desired.size && channel.wsRoute) {
    if (channel.wsWatch) clearInterval(channel.wsWatch);
    channel.wsWatch = undefined;
    channel.wsSlotWake?.();
    channel.wsSlotWake = undefined;
    channel.wsRoute.release();
    channel.wsRoute = undefined;
  }
  const route = channel.wsRoute;
  if (route) {
    const reservedCount = () =>
      typeof route.runtime.reservedSubscriptionCount === "number"
        ? route.runtime.reservedSubscriptionCount
        : route.runtime.subscriptionCount;
    const evictLowestProject = (): boolean => {
      let victim: string | undefined;
      let worstRank = -1;
      for (const existing of channel.wsSubscriptions.keys()) {
        if (!existing.startsWith("project:")) continue;
        const rank = projectPriority.get(existing) ?? Number.MAX_SAFE_INTEGER;
        if (rank > worstRank) {
          worstRank = rank;
          victim = existing;
        }
      }
      if (!victim) return false;
      channel.wsSubscriptions.get(victim)?.();
      channel.wsSubscriptions.delete(victim);
      return true;
    };
    const scheduleSlotWake = () => {
      if (channel.wsSlotWake || typeof route.runtime.onceSubscriptionSlotFreed !== "function")
        return;
      channel.wsSlotWake = route.runtime.onceSubscriptionSlotFreed(() => {
        channel.wsSlotWake = undefined;
        if (channel.stopped || channels.get(machineId) !== channel) return;
        transportDemand(machineId, channel);
      });
    };
    for (const key of desired) {
      if (channel.wsSubscriptions.has(key)) continue;
      const id = key.slice(key.indexOf(":") + 1);
      const kind = key.startsWith("session:") ? "session" : "project";
      if (kind === "project") {
        // Keep headroom under the 64-subscription ceiling for active sessions and sibling streams;
        // overflow projects stay on the batched HTTP machine.changes poll without rejections.
        if (reservedCount() >= CHANNEL_WS_PROJECT_CEILING) continue;
      } else if (reservedCount() >= WS_LIMITS.maxSubscriptionsPerSocket) {
        if (evictLowestProject()) scheduleSlotWake();
        if (reservedCount() >= WS_LIMITS.maxSubscriptionsPerSocket) continue;
      }
      const tail =
        kind === "session" &&
        !!environmentId &&
        !!cachedRemoteCapabilities(environmentId)?.includes(STREAM_TAIL_CAPABILITY);
      const tailState = tail ? createStreamDeltaState() : undefined;
      // An older Host refuses the unknown target option; one without the capability resends
      // the whole rewind archive with every streamed delta.
      const rewindKept =
        tail &&
        !!environmentId &&
        !!cachedRemoteCapabilities(environmentId)?.includes(STREAM_REWIND_KEPT_CAPABILITY);
      const projectDelta =
        kind === "project" &&
        !!environmentId &&
        !!cachedRemoteCapabilities(environmentId)?.includes(PROJECT_DELTA_CAPABILITY);
      let projectState: ProjectStreamState<HostSessionSummary> | undefined;
      const onError = (error: unknown) => {
        const code = nativeConnectionFailureCode(error);
        // Subscription identity/capacity/ownership rejections belong to this single stream:
        // keep healthy sibling streams on WS and fall only this stream back to HTTP.
        if (code && code !== "RPC_WS_SUBSCRIPTION") failWs(machineId, channel, error);
        else failWsStream(machineId, channel, key, error);
      };
      let release: () => void;
      try {
        release =
          kind === "session"
            ? route.runtime.retain(
                {
                  kind: "session",
                  sessionId: id,
                  ...(tail ? { tail: true as const } : {}),
                  ...(rewindKept ? { rewindKept: true as const } : {}),
                },
                {
                  parse: (data, metadata) => sessionStreamUpdate(data, id, metadata, tailState),
                  commit: async (update, input) => {
                    const subscribers = [...channel.subscribers];
                    for (const subscriber of subscribers) {
                      if (!input.isCurrent() || channel.stopped)
                        throw new Error("Stale Host subscription consumer");
                      if (!channel.subscribers.has(subscriber)) continue;
                      const current =
                        typeof subscriber.demand === "function"
                          ? subscriber.demand()
                          : subscriber.demand;
                      const session = current.sessions?.find((session) => session.sessionId === id);
                      if (!session) continue;
                      const value = update.value;
                      const epochChanged =
                        subscriber.streamEpochs.get(id) !== input.cursor.epoch ||
                        (!!update.value.sourceEpoch &&
                          update.value.sourceEpoch !== session.sourceEpoch);
                      if (epochChanged && update.kind !== "snapshot")
                        throw new Error("Host stream epoch requires a snapshot");
                      const committed = subscriber.committedRevisions.get(id);
                      const base = epochChanged
                        ? 0
                        : committed !== undefined && committed >= session.revision
                          ? committed
                          : session.revision;
                      if (
                        current.inlineSync === true &&
                        ((!epochChanged && value.revision < base) ||
                          (update.kind === "delta" &&
                            (update.base !== base ||
                              (committed !== undefined && session.revision > committed))))
                      )
                        throw new Error("Host delta requires a fresh application baseline");
                      const receipt = await subscriber.listener(
                        {
                          instanceId: channel.instanceId ?? `ws:${environmentId}`,
                          reset: epochChanged,
                          checkedSessions: [id],
                          checkedProjects: [],
                          projects: [],
                          sessions: [
                            {
                              sessionId: id,
                              revision: value.revision,
                              ...(value.sourceEpoch ? { sourceEpoch: value.sourceEpoch } : {}),
                              ...(current.inlineSync === true
                                ? {
                                    sync:
                                      update.kind === "snapshot"
                                        ? replacementDelta(update.value, base)
                                        : update,
                                  }
                                : {}),
                            },
                          ],
                        },
                        {
                          isCurrent: () =>
                            input.isCurrent() &&
                            !channel.stopped &&
                            channel.subscribers.has(subscriber),
                        },
                      );
                      if (!input.isCurrent())
                        throw new Error("Host subscription changed during application");
                      // A deferred delta is applied by the consumer's follow-up read, which
                      // advances its own revision: forget the stale baseline so the next
                      // delta is checked against what the consumer actually holds.
                      if (current.inlineSync === true && receipt && "deferred" in receipt)
                        subscriber.committedRevisions.delete(id);
                      if (current.inlineSync === true && !(receipt && "deferred" in receipt)) {
                        if (
                          !receipt ||
                          !Number.isSafeInteger(receipt.appliedRevision) ||
                          receipt.appliedRevision < value.revision
                        )
                          throw new Error("Host transcript was not committed by this consumer");
                        subscriber.committedRevisions.set(id, receipt.appliedRevision);
                      }
                      subscriber.streamEpochs.set(id, input.cursor.epoch);
                    }
                  },
                  closed: async () => {
                    const subscribers = [...channel.subscribers];
                    for (const subscriber of subscribers) {
                      const current =
                        typeof subscriber.demand === "function"
                          ? subscriber.demand()
                          : subscriber.demand;
                      if (current.sessions?.some((session) => session.sessionId === id))
                        await subscriber.listener({
                          instanceId: channel.instanceId ?? `ws:${environmentId}`,
                          reset: false,
                          checkedSessions: [id],
                          checkedProjects: [],
                          projects: [],
                          sessions: [{ sessionId: id, revision: 0, deleted: true }],
                        });
                    }
                  },
                  onError,
                },
              )
            : route.runtime.retain(
                {
                  kind: "project",
                  projectId: id,
                  ...(projectDelta ? { delta: true as const } : {}),
                },
                {
                  parse: (data, metadata) => {
                    if (metadata.kind === "snapshot") {
                      const value = projectSnapshotSchema.parse(data);
                      const sessions = value.sessions as HostSessionSummary[];
                      return {
                        etag: value.etag,
                        sessions,
                        next:
                          projectDelta && metadata.revision !== undefined
                            ? {
                                revision: metadata.revision,
                                rows: new Map(sessions.map((row) => [row.id, row])),
                                ids: sessions.map((row) => row.id),
                              }
                            : undefined,
                      };
                    }
                    if (!projectDelta) throw new Error("Host sent an unrequested project delta");
                    const { etag, next } = applyProjectDelta(
                      projectState,
                      data,
                      metadata.baseRevision,
                      metadata.revision,
                      (row) => SessionSummarySchema.parse(row) as HostSessionSummary,
                    );
                    return { etag, sessions: projectStreamList(next), next };
                  },
                  commit: async (value, input) => {
                    const subscribers = [...channel.subscribers];
                    for (const subscriber of subscribers) {
                      if (!input.isCurrent() || channel.stopped)
                        throw new Error("Stale Host subscription consumer");
                      const current =
                        typeof subscriber.demand === "function"
                          ? subscriber.demand()
                          : subscriber.demand;
                      if (!current.projects?.some((project) => project.projectId === id)) continue;
                      await subscriber.listener({
                        instanceId: channel.instanceId ?? `ws:${environmentId}`,
                        reset: false,
                        checkedSessions: [],
                        checkedProjects: [id],
                        sessions: [],
                        projects: [
                          {
                            projectId: id,
                            etag: value.etag,
                            sessions: value.sessions as HostSessionSummary[],
                          },
                        ],
                      });
                      if (!input.isCurrent())
                        throw new Error("Host subscription changed during application");
                    }
                    // Remember the list only once it is applied, so a rejected event
                    // never becomes the baseline of the next delta.
                    projectState = value.next;
                  },
                  onError,
                },
              );
      } catch (error) {
        // Capacity exhaustion is not a broken stream: leave remaining lower-priority keys on HTTP.
        if (error instanceof Error && error.message === "Host subscription limit reached") {
          scheduleSlotWake();
          break;
        }
        const code = nativeConnectionFailureCode(error);
        if (code && code !== "RPC_WS_SUBSCRIPTION") failWs(machineId, channel, error);
        else failWsStream(machineId, channel, key, error, true);
        break;
      }
      channel.wsSubscriptions.set(key, release);
    }
  }
  const sessions = demand.sessions.filter(
    (session) => !channel.wsSubscriptions.has(`session:${session.sessionId}`),
  );
  const projects = demand.projects.filter(
    (project) => !channel.wsSubscriptions.has(`project:${project.projectId}`),
  );
  return {
    ...demand,
    sessions,
    projects,
    inlineSessionIds: demand.inlineSessionIds?.filter((id) =>
      sessions.some((session) => session.sessionId === id),
    ),
  };
}
function hasHttpDemand(demand: MachineChangesRequest, channel: Channel): boolean {
  return (
    !channel.wsSubscriptions.size ||
    !!(
      demand.sessions.length ||
      demand.projects.length ||
      demand.tasksKnown !== undefined ||
      demand.git?.length ||
      demand.activeSessions?.length ||
      demand.activeProjects?.length
    )
  );
}

/** Longest back-off between polls that keep answering "nothing changed" at once. */
const UNCHANGED_REPLY_MAX_MS = 1_000;

function demandKey(demand: MachineChangesRequest): string {
  // Cursor advances and active timestamps are answers/activity, not new interests.
  // Including them would turn a streamed response into another urgent request.
  return JSON.stringify({
    sessions: demand.sessions.map(({ sessionId }) => sessionId),
    projects: demand.projects.map(({ projectId }) => projectId),
    git: demand.git?.map(({ cwd }) => cwd),
    tasks: demand.tasksKnown !== undefined,
    inlineSync: demand.inlineSync === true,
    inlineSessionIds: demand.inlineSessionIds,
    activeSessions: demand.activeSessions?.map(({ sessionId }) => sessionId),
    activeProjects: demand.activeProjects?.map(({ projectId }) => projectId),
  });
}

function deliver(channel: Channel, changes: MachineChanges, reset: boolean, sequence: number) {
  const delivered = reset && !changes.reset ? { ...changes, reset: true } : changes;
  const checkedSessions = changes.checkedSessions && new Set(changes.checkedSessions);
  const checkedProjects = changes.checkedProjects && new Set(changes.checkedProjects);
  const subscribers = [...channel.subscribers];
  for (const subscriber of subscribers) {
    try {
      if (sequence < subscriber.responseSequence) continue;
      if (reset) {
        subscriber.committedRevisions.clear();
        subscriber.streamEpochs.clear();
      }
      if (!reset && checkedSessions && checkedProjects) {
        const demand =
          typeof subscriber.demand === "function" ? subscriber.demand() : subscriber.demand;
        const hasDemand = demand.sessions?.length || demand.projects?.length;
        if (
          hasDemand &&
          demand.tasksKnown === undefined &&
          !demand.git?.length &&
          !demand.sessions?.some(({ sessionId }) => checkedSessions.has(sessionId)) &&
          !demand.projects?.some(({ projectId }) => checkedProjects.has(projectId))
        )
          continue;
      }
      subscriber.responseSequence = sequence;
      void Promise.resolve(subscriber.listener(delivered)).catch((error) => {
        try {
          subscriber.onError?.(error);
        } catch {
          /* consumer isolation */
        }
      });
    } catch {
      /* one consumer cannot interrupt others */
    }
  }
}

/** Update the native union immediately without starting a second held poll. */
function refreshDemand(machineId: string, channel: Channel) {
  if (channelSuspended(machineId)) {
    channel.suspended = true;
    return;
  }
  const key = demandKey(transportDemand(machineId, channel));
  if (key === channel.sentDemand) return;
  channel.demandVersion++;
  if (channel.demandRefresh || !channel.polling || channel.stopped) return;
  channel.epoch++;
  const run = async () => {
    let version: number;
    do {
      version = channel.demandVersion;
      const epoch = channel.epoch;
      const sequence = ++channel.requestSequence;
      const demand = transportDemand(machineId, channel);
      channel.sentDemand = demandKey(demand);
      const changes = await remoteRequest<MachineChanges>(machineId, "machine.changes", {
        ...demand,
        waitMs: 0,
      });
      if (channel.stopped || epoch !== channel.epoch) return;
      if (
        !changes ||
        typeof changes.instanceId !== "string" ||
        !Array.isArray(changes.sessions) ||
        !Array.isArray(changes.projects)
      )
        throw new Error("Invalid machine changes response");
      if (sequence < channel.responseSequence && channel.instanceId !== changes.instanceId) return;
      const reset =
        channel.refreshPending ||
        changes.reset ||
        (!!channel.instanceId && channel.instanceId !== changes.instanceId);
      channel.instanceId = changes.instanceId;
      channel.responseSequence = Math.max(sequence, channel.responseSequence);
      channel.refreshPending = false;
      channel.failures = 0;
      deliver(channel, changes, reset, sequence);
    } while (!channel.stopped && channel.subscribers.size && version !== channel.demandVersion);
  };
  channel.demandRefresh = run()
    .catch((error) => {
      const subscribers = [...channel.subscribers];
      if (!channel.stopped)
        for (const subscriber of subscribers) {
          try {
            subscriber.onError?.(error);
          } catch {
            /* isolate consumers */
          }
        }
    })
    .finally(() => {
      channel.demandRefresh = undefined;
      // A subscription can change between the run's last await and this cleanup.
      if (channel.polling && !channel.stopped) refreshDemand(machineId, channel);
    });
}

function schedule(machineId: string, channel: Channel, delay = 0) {
  if (channel.stopped || channel.polling || channel.timer || !channel.subscribers.size) return;
  if (channelSuspended(machineId)) {
    channel.suspended = true;
    return;
  }
  channel.suspended = false;
  if (!hasHttpDemand(transportDemand(machineId, channel), channel)) return;
  channel.timer = setTimeout(() => {
    channel.timer = undefined;
    void poll(machineId, channel);
  }, delay);
}

async function poll(machineId: string, channel: Channel) {
  if (channel.stopped || channel.polling || !channel.subscribers.size) return;
  if (channelSuspended(machineId)) {
    channel.suspended = true;
    return;
  }
  channel.suspended = false;
  channel.polling = true;
  const self = {};
  channel.activePoll = self;
  const epoch = channel.epoch;
  const refreshing = channel.refreshPending;
  const done = startPerformanceSpan("remote-control");
  const startedAt = Date.now();
  const pollStarted = startHealthRequest();
  let delay = 0;
  try {
    const sequence = ++channel.requestSequence;
    const demand = transportDemand(machineId, channel);
    if (!hasHttpDemand(demand, channel)) return;
    channel.sentDemand = demandKey(demand);
    const changes = await remoteRequest<MachineChanges>(machineId, "machine.changes", demand);
    if (channel.stopped || epoch !== channel.epoch) return;
    if (
      !changes ||
      typeof changes.instanceId !== "string" ||
      !Array.isArray(changes.sessions) ||
      !Array.isArray(changes.projects)
    )
      throw new Error("Invalid machine changes response");
    const reset =
      refreshing ||
      changes.reset ||
      (!!channel.instanceId && channel.instanceId !== changes.instanceId);
    channel.instanceId = changes.instanceId;
    channel.responseSequence = Math.max(sequence, channel.responseSequence);
    channel.failures = 0;
    // Replies with nothing in them that keep coming back at once mean the host
    // cannot hold the poll open; re-arming every 100 ms would spin. Back off
    // across such a streak, up to a second; any change or a held poll resets it.
    if (
      !reset &&
      !changes.sessions.length &&
      !changes.projects.length &&
      !changes.tasks &&
      !changes.git?.length &&
      Date.now() - startedAt < UNCHANGED_REPLY_MAX_MS
    ) {
      channel.unchangedStreak = (channel.unchangedStreak ?? 0) + 1;
      delay = Math.min(UNCHANGED_REPLY_MAX_MS, 100 * 2 ** (channel.unchangedStreak - 1));
    } else channel.unchangedStreak = 0;
    channel.refreshPending = false;
    deliver(channel, changes, reset, sequence);
  } catch (error) {
    if (channel.stopped || epoch !== channel.epoch) return;
    const environmentId = environmentForMachine(machineId);
    if (environmentId && obsoleteTransportFailure(environmentId, error, pollStarted)) return;
    const subscribers = [...channel.subscribers];
    for (const subscriber of subscribers) {
      try {
        subscriber.onError?.(error);
      } catch {
        /* isolate consumers */
      }
    }
    channel.failures = Math.min(6, channel.failures + 1);
    if (channelSuspended(machineId)) {
      channel.suspended = true;
      releaseWs(channel);
      clearWsRetry(channel);
      return;
    }
    // A machine nobody works in is not asked every 30 s while it stays down. One that is only
    // busy still answers, and no recovery would wake this channel for it.
    delay =
      environmentId &&
      !isMachineFocused(environmentId) &&
      blocksSending(readRemoteConnection(environmentId).status)
        ? UNFOCUSED_OFFLINE_CHECK_MS
        : withBackoffJitter(remoteBackoffDelay(channel.failures));
  } finally {
    done();
    // A detached poll no longer owns `polling` or the schedule: the newer poll does.
    if (channel.activePoll === self) {
      channel.activePoll = undefined;
      channel.polling = false;
      schedule(machineId, channel, epoch !== channel.epoch ? 0 : delay || 100);
    }
  }
}

/** Share one long-poll per remote machine among visible session and list consumers. */
export function subscribeRemoteMachineChannel(
  machineId: string,
  demand: MachineChannelDemand | (() => MachineChannelDemand),
  listener: MachineChannelListener,
  onError?: (error: unknown) => void,
): () => void {
  let channel = channels.get(machineId);
  if (!channel) {
    channel = {
      subscribers: new Set(),
      stopped: false,
      failures: 0,
      polling: false,
      epoch: 0,
      refreshPending: false,
      recentProjects: new Map(),
      demandVersion: 0,
      requestSequence: 0,
      responseSequence: 0,
      wsSubscriptions: new Map(),
      subscriptionId: `renderer-${++channelSequence}-${Math.random().toString(36).slice(2)}`,
    };
    channels.set(machineId, channel);
    startWake();
  }
  const subscriber: Subscriber = {
    demand,
    listener,
    onError,
    responseSequence: 0,
    committedRevisions: new Map(),
    streamEpochs: new Map(),
  };
  channel.subscribers.add(subscriber);
  if (channel.timer) clearTimeout(channel.timer);
  channel.timer = undefined;
  if (channel.polling) refreshDemand(machineId, channel);
  schedule(machineId, channel);
  return () => {
    channel!.subscribers.delete(subscriber);
    if (channel!.subscribers.size) {
      if (channel!.polling) refreshDemand(machineId, channel!);
      return;
    }
    channel!.stopped = true;
    cancelQueuedSessionSyncs(machineId);
    releaseWs(channel!);
    clearWsRetry(channel!);
    if (channel!.timer) clearTimeout(channel!.timer);
    channel!.timer = undefined;
    channels.delete(machineId);
    if (!channels.size) stopWake?.();
    // Release the native cross-window union even when the last listener closes.
    if (channel!.sentDemand !== undefined)
      void remoteRequest(machineId, "machine.changes", {
        subscriptionId: channel!.subscriptionId,
        sessions: [],
        projects: [],
        waitMs: 0,
      }).catch(() => {});
  };
}

export function resetRemoteMachineChannelsForTests() {
  for (const channel of channels.values()) {
    channel.stopped = true;
    releaseWs(channel);
    clearWsRetry(channel);
    if (channel.timer) clearTimeout(channel.timer);
  }
  channels.clear();
  for (const route of nativeRoutes.values()) void route.runtime.close().catch(() => {});
  nativeRoutes.clear();
  stopWake?.();
}
