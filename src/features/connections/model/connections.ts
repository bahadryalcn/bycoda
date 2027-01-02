import { invoke } from "@tauri-apps/api/core";
import { invokeHostRequest } from "./tracedInvoke";
import { withAccountTunnelRecovery } from "./accountTunnelRecovery";
import {
  foregroundPollsVisible,
  subscribeAppForeground,
  startForegroundPolling,
} from "../../../shared/lib/foregroundPolling";
import {
  assertDesktopControlReceipts,
  requiresDesktopControlReceipts,
} from "./desktopControlCapability";
import { isColdRouteRead, runColdRouteRead } from "./coldRouteReads";
import { isPassiveRead, readDeadlineMs } from "./passiveReads";
import { joinReconnect } from "./reconnectAttempts";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RemoteDataState } from "./remoteDataState";
import {
  applySessionSync,
  type HostDescriptor,
  type HostSession,
  type HostSessionSummary,
  REMOTE_PROVIDERS,
  type RemoteMachine,
  type SessionSync,
  type SessionSyncChunk,
  type SessionSyncResponse,
} from "./protocol";
import { MachineChannelStreamError, subscribeRemoteMachineChannel } from "./remoteMachineChannel";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import { remoteProjectFor, type RemoteProject } from "./remoteProjects";
import { projectlessMachineProject, remoteSessionProjectAtKey } from "./sessionMachineTarget";
import {
  PROJECTLESS_PROJECT_ID,
  PROJECTLESS_SESSIONS_CAPABILITY,
} from "../../../shared/model/host-contracts/projectless-sessions";
import { resetSessionSyncGatesForTests, runSessionSync } from "./coldSyncGate";
import {
  createRailSessionsProjector,
  railEntryAfterFailure,
  railSessions,
  untrustedRailList,
  type RailListEntry,
  type RemoteRailSession,
} from "./remoteRailSessions";
import { blocksSending } from "./remoteConnection";
import { classifyRemoteError, isMachineConnectingRefusal, remoteErrorText } from "./remoteFailure";
import { isMachineEnabled, startNativeDisabledMachinesSync } from "./machineEnabled";
import { isMachineFocused, subscribeMachineFocused } from "./machineFocus";
import {
  bindMachineEnvironment,
  captureConnectionGeneration,
  environmentForMachine,
  readRemoteLifecycle,
  recordFeatureHealth,
  remoteFeatureForMethod,
  setConnectionPhase,
  SUPERSEDED_CONNECTION,
} from "./remoteLifecycle";
import {
  announceRemoteRecovery,
  forgetRemoteConnection,
  isBackgroundPollingSuspended,
  isLeftToRecovery,
  readRemoteConnection,
  recordRemoteConnection,
  obsoleteTransportFailure,
  startHealthRequest,
  resetRemoteConnection,
  subscribeBackgroundPollingState,
  subscribeChanges,
} from "./remoteHealth";
import {
  bindRemoteAttachmentReaders,
  canPreview,
  downloadPreview,
  withRemoteAttachmentPreviews,
} from "./remoteAttachmentPreviews";
import type { Block } from "../../sessions";
import { RemoteSessionLists } from "./remoteSessionLists";
import { applyProjectChange, noteOwnSessionRequest } from "./remoteListActivity";
import { machineStatusPollDelay, remoteBackoffDelay } from "./remotePollingPolicy";
import {
  RAIL_LOAD_TIMEOUT_MS,
  createSlotLimiter,
  startRailPoller,
  type SlotLimiter,
} from "./remoteRailPoller";
import { startPerformanceSpan } from "../../../shared/lib/performanceTrace";
import { TimeoutError, withTimeout } from "../../../shared/lib/withTimeout";
import { queueRemoteSummaryCache } from "./remoteSummaryCache";
import { forgetDeletedRemotePage } from "./remotePageCache";
import { forgetDeletedSideQuestions } from "./sideQuestions";
import { forgetDeletedSessionTasks } from "../../tasks/public/sessionTaskReceipts";
import { isLocalSyncMachine } from "./localSync";
import {
  localHostIdentity,
  localHostMachine,
  localHostProject,
  subscribeLocalHost,
} from "./localHostState";
import { sameMachineRoutes } from "./machineRoute";
import { sessionExecutionClient } from "./sessionExecutionClient";
import type { SessionExecutionClient } from "../../../shared/model/host-contracts/session-execution";
import { decodeSessionSync } from "./sessionSyncDecode";
import { NativeHostConnectionError } from "../../../platform/tauri/hostConnection";
import {
  getHostRpcMethod,
  hostRpcHasEffect,
  DEVICE_LIFECYCLE_METHODS,
  MOBILE_DEVICE_PREVIEW_METHODS,
  NATIVE_DEVICE_METHODS,
} from "../../../shared/model/host-contracts";
import {
  localHostSessionAccess,
  remoteHostSessionAccess,
  type HostSessionRequest,
  type SessionAccess,
  type HostSessionPage,
} from "./sessionAccess";

const CHANGE = "bycoda:remote-machines";
const deviceMethods = new Set<string>([
  ...NATIVE_DEVICE_METHODS,
  ...DEVICE_LIFECYCLE_METHODS,
  ...MOBILE_DEVICE_PREVIEW_METHODS,
]);
export const REMOTE_HISTORY_CHANGE = "bycoda:remote-history";
export const REMOTE_HISTORY_UPDATED = "bycoda:remote-history-updated";
export const refreshRemoteProjectSessions = () =>
  window.dispatchEvent(new Event(REMOTE_HISTORY_CHANGE));
let cachedMachines: RemoteMachine[] = [];
let machinesLoaded = false;
const inventoryListeners = new Set<() => void>();
/** The inventory projects the same native records; health/host consumers keep one cache. */
export function adoptRemoteMachineInventory(machines: RemoteMachine[]) {
  machines.forEach((machine) => bindMachineEnvironment(machine.id, machine.environmentId));
  for (const previous of cachedMachines) {
    const next = machines.find((entry) => entry.id === previous.id);
    if (
      !next ||
      next.environmentId !== previous.environmentId ||
      next.endpoint !== previous.endpoint ||
      JSON.stringify(next.ssh) !== JSON.stringify(previous.ssh)
    )
      // A removed machine is forgotten, so nothing keeps retrying or reporting it.
      (next ? resetRemoteConnection : forgetRemoteConnection)(previous.environmentId);
  }
  cachedMachines = machines;
  machinesLoaded = true;
  inventoryListeners.forEach((listener) => listener());
}
/** Hears every change to the saved machine list (read, added, edited or removed). */
export function subscribeRemoteMachineList(listener: () => void): () => void {
  inventoryListeners.add(listener);
  return () => inventoryListeners.delete(listener);
}
/** Whether the saved machine list has been read: until then a missing machine is unknown, not absent. */
export const remoteMachinesLoaded = () => machinesLoaded;
/** The saved machine with this Host identity, as last read from the native store. */
export function savedMachineForEnvironment(environmentId: string): RemoteMachine | undefined {
  return cachedMachines.find((entry) => entry.environmentId === environmentId);
}
export const OPEN_CONNECTIONS_EVENT = "bycoda:open-connections";
export const OPEN_REMOTE_PROJECT_EVENT = "bycoda:open-remote-project";
export const refreshRemoteMachines = () => window.dispatchEvent(new Event(CHANGE));
const RECONNECT = "bycoda:reconnect-machine";
let reconnectRequest: string | undefined;

/** Opens Connections settings and starts reconnecting this machine there, where
 * the SSH password and host-key prompts are answered. */
export function requestMachineReconnect(machineId: string) {
  reconnectRequest = machineId;
  window.dispatchEvent(new Event(RECONNECT));
  window.dispatchEvent(new Event(OPEN_CONNECTIONS_EVENT));
}

/** The machine a view asked to reconnect, once, if it is one of `machines`. */
export function takeReconnectRequest(machines: RemoteMachine[]): RemoteMachine | undefined {
  const machine = machines.find((entry) => entry.id === reconnectRequest);
  if (machine) reconnectRequest = undefined;
  return machine;
}

export function subscribeReconnectRequests(listener: () => void): () => void {
  window.addEventListener(RECONNECT, listener);
  return () => window.removeEventListener(RECONNECT, listener);
}

const EDIT = "bycoda:edit-machine";
let editRequest: string | undefined;

/** Opens Connections settings with this machine's definition ready to edit. */
export function requestMachineEdit(machineId: string) {
  editRequest = machineId;
  window.dispatchEvent(new Event(EDIT));
  window.dispatchEvent(new Event(OPEN_CONNECTIONS_EVENT));
}

/** The machine a view asked to edit, once, if it is one of `machines`. */
export function takeEditRequest(machines: RemoteMachine[]): RemoteMachine | undefined {
  const machine = machines.find((entry) => entry.id === editRequest);
  if (machine) editRequest = undefined;
  return machine;
}

export function subscribeEditRequests(listener: () => void): () => void {
  window.addEventListener(EDIT, listener);
  return () => window.removeEventListener(EDIT, listener);
}

const capabilitiesByEnvironment = new Map<string, string[]>();
const capabilityListeners = new Set<() => void>();
const capabilityLookups = new Map<string, Promise<string[] | undefined>>();
const capabilityFetchedAt = new Map<string, number>();
/** An `environment.describe` answer this young is reused; the machine status
 * watcher refreshes it every 15 s anyway. */
export const REMOTE_CAPABILITIES_TTL_MS = 20_000;
/** Waits before asking a machine for its capabilities again after the native slot refused a read
 * because another dial was in progress (about 20 s in all, the native reconnect budget). */
const CONNECTING_RETRY_MS = [250, 500, 1_000, 2_000, 4_000, 4_000, 4_000, 4_000];

/** Forces the next `loadRemoteCapabilities` to ask the machine again, for a
 * machine that was edited, reconnected or removed. The last answer stays
 * readable through `cachedRemoteCapabilities`. */
export function invalidateRemoteCapabilities(environmentId: string) {
  capabilityFetchedAt.delete(environmentId);
  descriptorsByEnvironment.delete(environmentId);
}

/** How long `watchMachineStatus` reuses a descriptor another caller just verified and suppresses
 * rapid focus-bounce re-checks (shorter than its 15 s status cadence). */
const MACHINE_STATUS_REUSE_MS = 10_000;
const REMOTE_PROVIDERS_SCOPE = JSON.stringify(REMOTE_PROVIDERS);
let descriptorRevision = 0;

/** Match the Host's default provider projection when sharing a full negotiation. */
function defaultDescriptor(host: HostDescriptor): HostDescriptor {
  if (!Array.isArray(host?.providers)) return host;
  return {
    ...host,
    providers: host.providers.filter((provider) => provider === "codex" || provider === "claude"),
  };
}

function describeProviderScope(params: unknown): string | undefined {
  if (params === undefined || params === null) return "";
  if (typeof params !== "object" || Array.isArray(params)) return undefined;
  const entries = Object.entries(params as Record<string, unknown>).filter(
    ([, value]) => value !== undefined,
  );
  if (entries.length === 0) return "";
  if (
    entries.length === 1 &&
    entries[0]?.[0] === "supportedProviders" &&
    Array.isArray(entries[0][1]) &&
    entries[0][1].every((entry) => typeof entry === "string")
  )
    return JSON.stringify(entries[0][1]);
  return undefined;
}

const descriptorsByEnvironment = new Map<
  string,
  { machineId: string; at: number; revision: number; descriptor: HostDescriptor }
>();
const descriptorLookups = new Map<string, Promise<HostDescriptor>>();

/** The machine's `environment.describe` answer, shared: the status poll fills it every 15 s, a
 * young answer is reused within `REMOTE_CAPABILITIES_TTL_MS`, and concurrent callers share one
 * request. For callers that read the name, identity or capabilities; `fresh` forces a new ask
 * (reconnect after a failure). The answer carries no provider filter. */
export function describeRemoteHost(
  machine: { id: string; environmentId: string },
  options: { fresh?: boolean; userInitiated?: boolean; maxAgeMs?: number } = {},
): Promise<HostDescriptor> {
  const { id, environmentId } = machine;
  const maxAgeMs = options.maxAgeMs ?? REMOTE_CAPABILITIES_TTL_MS;
  const known = descriptorsByEnvironment.get(environmentId);
  if (
    !options.fresh &&
    maxAgeMs > 0 &&
    known?.machineId === id &&
    known.descriptor.environmentId === environmentId &&
    Date.now() - known.at < maxAgeMs
  )
    return Promise.resolve(known.descriptor);
  return remoteRequest<HostDescriptor>(
    id,
    "environment.describe",
    {},
    options.fresh === true,
    options.userInitiated === true,
    environmentId,
  );
}

/** Keeps an `environment.describe` answer the caller just received for `describeRemoteHost`. */
export function recordRemoteDescriptor(
  machineId: string,
  descriptor: HostDescriptor,
  revision = ++descriptorRevision,
) {
  if (!descriptor?.environmentId) return;
  if ((descriptorsByEnvironment.get(descriptor.environmentId)?.revision ?? 0) > revision) return;
  descriptorsByEnvironment.set(descriptor.environmentId, {
    machineId,
    at: Date.now(),
    revision,
    descriptor,
  });
  recordRemoteCapabilities(descriptor.environmentId, descriptor.capabilities);
}

/** What a machine's host last advertised in `environment.describe`. */
export function cachedRemoteCapabilities(environmentId: string): string[] | undefined {
  return capabilitiesByEnvironment.get(environmentId);
}

/** The OS platform a machine's host last advertised in `environment.describe`. */
export function cachedRemotePlatform(
  environmentId: string,
): HostDescriptor["platform"] | undefined {
  return descriptorsByEnvironment.get(environmentId)?.descriptor.platform;
}

/** Machines whose Host advertised `capability` in this session; the local sync link is excluded. */
export function remoteMachinesAdvertising(capability: string): RemoteMachine[] {
  return cachedMachines.filter(
    (machine) =>
      !isLocalSyncMachine(machine) &&
      cachedRemoteCapabilities(machine.environmentId)?.includes(capability) === true,
  );
}

/** The capabilities the session list effects read, for the environments they reach, so a
 * capability change on an unrelated machine restarts none of their channels or reads. */
export function sessionCapabilityKey(environmentIds: readonly (string | undefined)[]): string {
  return environmentIds
    .map((environmentId) => {
      const advertised = environmentId ? cachedRemoteCapabilities(environmentId) : undefined;
      return [
        environmentId,
        advertised?.includes("machine.changes"),
        advertised?.includes("transport.ws.sessions.v2"),
      ].join(":");
    })
    .join("\n");
}

export function subscribeRemoteCapabilities(listener: () => void): () => void {
  capabilityListeners.add(listener);
  return () => capabilityListeners.delete(listener);
}

export function recordRemoteCapabilities(environmentId: string, advertised: unknown) {
  const next = Array.isArray(advertised)
    ? advertised.filter((entry): entry is string => typeof entry === "string")
    : [];
  capabilityFetchedAt.set(environmentId, Date.now());
  const previous = capabilitiesByEnvironment.get(environmentId);
  if (previous?.length === next.length && previous.every((entry, i) => entry === next[i])) return;
  capabilitiesByEnvironment.set(environmentId, next);
  capabilityListeners.forEach((listener) => listener());
}

/** Asks a machine for its capabilities, to learn whether its host is new enough. One attempt:
 * a refusal reaches every caller at once, so an explicit command never waits on a retry. */
export function loadRemoteCapabilities(environmentId: string): Promise<string[] | undefined> {
  const fetchedAt = capabilityFetchedAt.get(environmentId);
  if (fetchedAt !== undefined && Date.now() - fetchedAt < REMOTE_CAPABILITIES_TTL_MS)
    return Promise.resolve(cachedRemoteCapabilities(environmentId));
  const pending = capabilityLookups.get(environmentId);
  if (pending) return pending;
  const lookup = (async () => {
    const machine = await remoteMachineFor(environmentId);
    if (!machine) return undefined;
    const host = await describeRemoteHost(machine);
    recordRemoteCapabilities(environmentId, host.capabilities);
    return cachedRemoteCapabilities(environmentId);
  })().finally(() => capabilityLookups.delete(environmentId));
  capabilityLookups.set(environmentId, lookup);
  return lookup;
}

const startupDiscoveries = new Map<string, Promise<string[] | undefined>>();
/**
 * The shared first discovery of startup reads only. When the native slot refuses the probe
 * unsent because another dial is in progress, it asks again after a bounded backoff. The sleep
 * lives here, outside `loadRemoteCapabilities`: an explicit command that checks capabilities can
 * join an attempt in flight but never this wait, and fails at once on that refusal.
 */
function discoverStartupRoute(machine: {
  id: string;
  environmentId: string;
}): Promise<string[] | undefined> {
  const { id, environmentId } = machine;
  const existing = startupDiscoveries.get(environmentId);
  if (existing) return existing;
  const generation = captureConnectionGeneration(environmentId);
  const discovery = (async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await loadRemoteCapabilities(environmentId);
      } catch (reason) {
        // Only the unsent refusal of a describe is asked again; nothing that writes is replayed.
        const wait = CONNECTING_RETRY_MS[attempt];
        if (wait === undefined || !isMachineConnectingRefusal(reason)) throw reason;
        await new Promise((resolve) => setTimeout(resolve, wait));
        // The route may have changed, been paused or lost its automatic dialing while it waited.
        const same = cachedMachines.some(
          (entry) => entry.id === id && entry.environmentId === environmentId,
        );
        if (
          !same ||
          readRemoteLifecycle(environmentId).generation !== generation ||
          !mayStartTunnel(id, false, false)
        )
          throw reason;
      }
    }
  })().finally(() => startupDiscoveries.delete(environmentId));
  startupDiscoveries.set(environmentId, discovery);
  return discovery;
}
const TAB_KEY = "bycoda.remote-tabs.v2";
export const REMOTE_TAB_BINDING_CHANGE = "bycoda:remote-tab-binding";
const WORKTREE_KEY = "bycoda.remote-pending-worktrees.v1";
/** Fired on this window after a pending-worktree write. */
export const REMOTE_PENDING_WORKTREE_CHANGE = "bycoda:remote-pending-worktree";

/** The stored tab-binding JSON, for subscriptions that need a comparable snapshot. */
export function remoteTabBindingsRaw(): string | null {
  try {
    return localStorage.getItem(TAB_KEY);
  } catch {
    return null;
  }
}

/** The stored pending-worktree JSON, for subscriptions that need a comparable snapshot. */
export function remotePendingWorktreesRaw(): string | null {
  try {
    return localStorage.getItem(WORKTREE_KEY);
  } catch {
    return null;
  }
}

export function remotePendingWorktree(shellId: string): string | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(WORKTREE_KEY) ?? "{}")[shellId];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The host checkout currently used by a remote tab. */
export function remoteTabCwd(project: string, shellId?: string): string | undefined {
  if (!shellId) return undefined;
  const sessionId = remoteSessionFor(shellId);
  return (
    (sessionId ? cachedRemoteSessionSummary(project, sessionId)?.cwd : undefined) ??
    remotePendingWorktree(shellId)
  );
}

export function rememberRemotePendingWorktree(shellId: string, path?: string) {
  try {
    const all = JSON.parse(localStorage.getItem(WORKTREE_KEY) ?? "{}");
    if (path) all[shellId] = path;
    else delete all[shellId];
    localStorage.setItem(WORKTREE_KEY, JSON.stringify(all));
  } catch {
    /* selection is restored from the host once a session exists */
  }
  window.dispatchEvent(new Event(REMOTE_PENDING_WORKTREE_CHANGE));
}

let lastBindingJson: string | null = null;
let parsedBindings: Record<string, unknown> | null = null;
let shellsBySession: Map<string, string[]> | undefined;

function readRemoteTabBindings(): Record<string, unknown> | null {
  const raw = remoteTabBindingsRaw();
  if (raw === lastBindingJson) return parsedBindings;
  lastBindingJson = raw;
  parsedBindings = null;
  shellsBySession = undefined;
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value))
      parsedBindings = value as Record<string, unknown>;
  } catch {
    // A malformed or missing binding table cannot prove a remote tab is unsent.
  }
  return parsedBindings;
}

/** False when the tab bindings are missing or unreadable (e.g. cleared storage):
 * then no remote tab can be proven unsent, since its binding may be lost. */
export function remoteTabBindingsReadable(): boolean {
  return readRemoteTabBindings() !== null;
}

/** The host session a tab in a remote project shows; none for a new session. */
export function remoteSessionFor(shellId: string): string | undefined {
  const value = readRemoteTabBindings()?.[shellId];
  return typeof value === "string" ? value : undefined;
}

/** Another shell (tab) bound to this host session, if any. */
export function remoteShellBoundTo(sessionId: string, exceptShellId?: string): string | undefined {
  const all = readRemoteTabBindings();
  if (!all) return undefined;
  if (!shellsBySession) {
    shellsBySession = new Map();
    for (const [shellId, value] of Object.entries(all)) {
      if (typeof value !== "string") continue;
      const shells = shellsBySession.get(value);
      if (shells) shells.push(shellId);
      else shellsBySession.set(value, [shellId]);
    }
  }
  return shellsBySession.get(sessionId)?.find((id) => id !== exceptShellId);
}

/** Binds a shell to a host session, or unbinds it. A host session id is unique
 * to the host, so a shell binding to it takes it over from any other shell:
 * two tabs never show (and send into) the same host session through bindings.
 * A binding is local state: it announces only REMOTE_TAB_BINDING_CHANGE and
 * leaves the Host-derived session lists, their etags and the machine channel
 * subscriptions alone. Only REMOTE_HISTORY_CHANGE (an explicit refresh) drops them. */
export function rememberRemoteSession(shellId: string, sessionId?: string) {
  try {
    const all = JSON.parse(localStorage.getItem(TAB_KEY) ?? "{}");
    if (sessionId) {
      for (const [other, value] of Object.entries(all))
        if (other !== shellId && value === sessionId) delete all[other];
      all[shellId] = sessionId;
    } else delete all[shellId];
    localStorage.setItem(TAB_KEY, JSON.stringify(all));
  } catch {
    /* tab selection is best effort */
  }
  window.dispatchEvent(new Event(REMOTE_TAB_BINDING_CHANGE));
}

export {
  pendingRemoteCommand,
  pendingRemoteFollowup,
  savePendingRemoteCommand,
  clearPendingRemoteCommand,
} from "./remoteOutbox";

/** Whether a request may start a missing SSH tunnel. Once a machine is already known
 * to be down, only the coalesced reconnect coordinator (`fresh`) or what the user
 * started (`userInitiated`) may dial it; background polls fail fast instead of racing
 * the backoff ladder. A machine not known to be down (such as at startup) still connects
 * on first use. */
export function mayStartTunnel(machineId: string, fresh: boolean, userInitiated: boolean): boolean {
  const environmentId = cachedMachines.find((entry) => entry.id === machineId)?.environmentId;
  // A machine the owner turned off is only dialed when the owner asks.
  if (environmentId && !isMachineEnabled(environmentId) && !userInitiated) return false;
  if (fresh || userInitiated) return true;
  if (environmentId && readRemoteLifecycle(environmentId).paused) return false;
  return !environmentId || !blocksSending(readRemoteConnection(environmentId).status);
}

/** `fresh` makes a dropped SSH tunnel be restarted now instead of answering
 * with the error of an attempt that failed moments ago; used by the coalesced
 * recovery coordinator and manual reconnect. `userInitiated` marks a request that exists because the user
 * acted (sending, opening a project), as opposed to a background poll. */
export function remoteRequest<T>(
  machineId: string,
  method: string,
  params: unknown = {},
  fresh = false,
  userInitiated = false,
  expectedEnvironmentId?: string,
  syncCycleId?: string,
): Promise<T> {
  // Native admission must know the off list before the first remote request.
  startNativeDisabledMachinesSync();
  if (method === "commands.dispatch" && requiresDesktopControlReceipts(params))
    params = structuredClone(params);
  const machine = cachedMachines.find((entry) => entry.id === machineId);
  // Keep every request bound to the Host selected before crossing native IPC.
  // A saved machine can be replaced while an asynchronous workspace call waits.
  const expectedEnvironment = expectedEnvironmentId ?? machine?.environmentId;
  if (machine) bindMachineEnvironment(machine.id, machine.environmentId);
  const generation = machine ? captureConnectionGeneration(machine.environmentId) : undefined;
  const sameMachine = () =>
    !machine ||
    cachedMachines.some(
      (entry) => entry.id === machineId && entry.environmentId === machine.environmentId,
    );
  const current = () =>
    !machine ||
    (sameMachine() && readRemoteLifecycle(machine.environmentId).generation === generation);
  const feature = remoteFeatureForMethod(method, params);
  const definition = deviceMethods.has(method) ? getHostRpcMethod(method) : undefined;
  const deviceEffect = definition && hostRpcHasEffect(method, definition.kind);
  const originalPreviewId =
    (method === "devices.preview" || method === "devices.preview.mobile.start") &&
    params &&
    typeof params === "object" &&
    "requestId" in params &&
    typeof params.requestId === "string"
      ? params.requestId
      : null;
  const deviceUnknown = (reason: unknown, code: string, message: string) =>
    Object.assign(
      new NativeHostConnectionError({
        code,
        message,
        generation: reason instanceof NativeHostConnectionError ? reason.generation : null,
        requestId: reason instanceof NativeHostConnectionError ? reason.requestId : null,
        commandId: null,
        uncertain: true,
        unsupported: false,
      }),
      {
        method,
        retry: "never" as const,
        ...(originalPreviewId !== null ? { previewRequestId: originalPreviewId } : {}),
      },
    );
  const superseded = (reason?: unknown) =>
    deviceEffect
      ? deviceUnknown(
          reason,
          "RPC_WS_ROUTE_RETIRED",
          `${method}: The connection changed after this device request began. Its outcome is unknown. Do not repeat the request; inspect the original device or preview status.`,
        )
      : new Error(SUPERSEDED_CONNECTION);
  const send = () => {
    // When this request began, so a timeout is only counted toward "unreachable" if it
    // started after the previous counted timeout resolved (see recordRemoteConnection).
    const start = startHealthRequest();
    return withAccountTunnelRecovery(method, machine, current, () =>
      invokeHostRequest<T>(method, {
        machineId,
        method,
        params,
        ...(syncCycleId ? { syncCycleId } : {}),
        ...(expectedEnvironment ? { expectedEnvironmentId: expectedEnvironment } : {}),
        ...(fresh ? { fresh } : {}),
        ...(mayStartTunnel(machineId, fresh, userInitiated) ? {} : { allowConnect: false }),
      }),
    ).then(
      (result) => {
        // A successful answer proves the deletion, even if the connection changed meanwhile.
        forgetDeletedSideQuestions(expectedEnvironment, method, params, result);
        if (!current()) {
          // A receipt the host returned is the outcome, whatever happened to the
          // connection meanwhile: turning an accepted command (a create above all)
          // into an error would orphan the host session it made. The generation
          // check still voids every other answer, which may describe a stale host.
          if (method === "commands.dispatch" && sameMachine()) return result;
          throw superseded();
        }
        if (machine) recordRemoteConnection(machine.environmentId, undefined, start);
        if (machine && feature) {
          recordFeatureHealth(machine.environmentId, feature, true, generation);
          if (feature === "host" && readRemoteLifecycle(machine.environmentId).phase === "idle")
            setConnectionPhase(machine.environmentId, "ready");
        }
        return result;
      },
      async (reason: unknown) => {
        if (!current()) throw superseded(reason);
        // A long poll can lose its socket while ordinary reads still work. Ask
        // the existing route once, never repeat the failed request or dial SSH.
        if (
          machine &&
          method === "machine.changes" &&
          readRemoteConnection(machine.environmentId).status === "connected" &&
          remoteErrorText(reason).includes("[RPC_HOST_UNAVAILABLE]") &&
          !obsoleteTransportFailure(machine.environmentId, reason, start) &&
          isMachineEnabled(machine.environmentId) &&
          !readRemoteLifecycle(machine.environmentId).paused
        ) {
          const checkStart = startHealthRequest();
          try {
            const answer = await withTimeout(
              invokeHostRequest<{ environmentId: string }>("environment.describe", {
                machineId,
                method: "environment.describe",
                params: {},
                allowConnect: false,
                expectedEnvironmentId: machine.environmentId,
              }),
              2500,
              "Check Host",
            );
            if (current() && answer.environmentId === machine.environmentId) {
              recordRemoteConnection(machine.environmentId, undefined, checkStart);
            }
          } catch (checkError) {
            if (current() && classifyRemoteError(checkError).kind === "identity")
              recordRemoteConnection(machine.environmentId, checkError);
          }
          if (!current()) throw superseded(reason);
        }
        if (machine) recordRemoteConnection(machine.environmentId, reason, { ...start, fresh });
        if (machine && feature && !obsoleteTransportFailure(machine.environmentId, reason, start))
          recordFeatureHealth(machine.environmentId, feature, false, generation);
        // This exact bounded marker is generated by the Native HTTP decoder.
        // Host/user prose, incomplete markers and other methods remain unchanged.
        const message =
          typeof reason === "string"
            ? reason
            : reason instanceof Error
              ? reason.message
              : undefined;
        if (
          deviceEffect &&
          message ===
            `The device operation may have completed [RPC_DEVICE_OUTCOME_UNKNOWN] (${method}). Its outcome is unknown. Do not repeat the request; inspect its original device or preview status and reconnect the selected machine if access changed.`
        )
          throw deviceUnknown(reason, "RPC_DEVICE_OUTCOME_UNKNOWN", message);
        throw reason;
      },
    );
  };
  if (method === "commands.dispatch" && requiresDesktopControlReceipts(params)) {
    return (
      expectedEnvironment ? loadRemoteCapabilities(expectedEnvironment) : Promise.resolve(undefined)
    ).then((capabilities) => {
      if (!current()) throw superseded();
      assertDesktopControlReceipts(params, capabilities);
      return send();
    });
  }
  // Reads of a machine whose tunnel is missing or being dialed wait for that one dial. The turn is
  // checked again when it comes, after the wait and the queue.
  const sendInTurn = () =>
    runColdRouteRead(machineId, () => {
      if (!current()) throw superseded();
      return send();
    });
  const passive =
    machine !== undefined &&
    expectedEnvironment === machine.environmentId &&
    !fresh &&
    !userInitiated &&
    isPassiveRead(method, params);
  // While recovery owns a down machine only its own attempt makes native calls: a read joins that
  // attempt up to its own deadline, or fails here at once when none runs. Writes, owner actions
  // and the attempt itself never wait here, so none is replayed or delayed. A machine without SSH
  // still answers the describe that an owner action checks first: there is no tunnel to refuse it.
  const waitsForRecovery =
    passive &&
    (!!machine.ssh || method !== "environment.describe") &&
    isLeftToRecovery(machine.environmentId);
  const afterReconnect = () =>
    joinReconnect(expectedEnvironment!, readDeadlineMs(method)).then(sendInTurn, (reason) => {
      throw current() ? reason : superseded();
    });
  // Restored panes all need the same SSH tunnel. Discover the cold route once before their
  // independent idempotent reads instead of racing the first dial (a request that meets a dial
  // in progress is refused with SSH_CONNECTING). The same holds for a known machine whose
  // tunnel another request is dialing again.
  if (
    passive &&
    machine.ssh &&
    method !== "environment.describe" &&
    (cachedRemoteCapabilities(machine.environmentId)
      ? readRemoteConnection(machine.environmentId).status === "connecting"
      : isColdRouteRead(method, params)) &&
    mayStartTunnel(machineId, fresh, userInitiated)
  )
    return discoverStartupRoute(machine).then(sendInTurn);
  // Share compatible in-flight `environment.describe` lookups per machine generation across
  // status watchers, capability probes, reconnect attempts and session opens. Fresh or
  // user-initiated probes still start immediately so manual reconnect never waits behind a
  // passive read, while passive callers join an active dial instead of racing it.
  if (method === "environment.describe" && expectedEnvironment) {
    const scope = describeProviderScope(params);
    if (scope !== undefined) {
      const lookupGeneration = generation ?? captureConnectionGeneration(expectedEnvironment);
      const exactKey = `${machineId}\n${expectedEnvironment}\n${lookupGeneration}\n${scope}`;
      if (!fresh && !userInitiated) {
        const pending = descriptorLookups.get(exactKey);
        if (pending) return pending as Promise<T>;
        if (scope === "") {
          const full = descriptorLookups.get(exactKey + REMOTE_PROVIDERS_SCOPE);
          if (full) return full.then(defaultDescriptor) as Promise<T>;
        }
      }
      // Full negotiation and default probes use different keys but publish to the
      // same cache. Do not let an older probe replace a newer manual answer.
      const startedRevision = ++descriptorRevision;
      const lookup = (waitsForRecovery ? afterReconnect() : send())
        .then((result) => {
          const descriptor = result as HostDescriptor | undefined;
          if (
            descriptor?.environmentId === expectedEnvironment &&
            descriptorLookups.get(exactKey) === lookup
          ) {
            if (scope === "") recordRemoteDescriptor(machineId, descriptor, startedRevision);
            else if (scope === REMOTE_PROVIDERS_SCOPE)
              recordRemoteDescriptor(machineId, defaultDescriptor(descriptor), startedRevision);
          }
          return result;
        })
        .finally(() => {
          if (descriptorLookups.get(exactKey) === lookup) descriptorLookups.delete(exactKey);
        });
      descriptorLookups.set(exactKey, lookup as Promise<HostDescriptor>);
      return lookup;
    }
  }
  if (waitsForRecovery) return afterReconnect();
  // Every project list starts again when a connection returns, and one machine admits only so
  // many requests at once: past that the rest are refused as overload instead of waiting.
  const sent =
    method === "sessions.list" && machine && !fresh && !userInitiated ? sendInTurn() : send();
  if (!passive || !machine.ssh || method === "environment.describe") return sent;
  // A dial can also start between two reads. Its refusal proves this read was never sent, so it
  // waits for the outcome like the others and is sent once more.
  return sent.catch((reason: unknown) => {
    if (!isMachineConnectingRefusal(reason) || !mayStartTunnel(machineId, fresh, userInitiated))
      throw reason;
    invalidateRemoteCapabilities(machine.environmentId);
    return discoverStartupRoute(machine).then(sendInTurn);
  });
}

/** Reads in flight, by machine and then by read identity. The cap applies per machine,
 * so one machine that stops answering cannot refuse the reads of the others. */
const REMOTE_READS_PER_MACHINE = 64;
const REMOTE_READ_BUSY =
  "Host read capacity is busy: too many remote reads are in progress for this machine";
type PendingReads<T> = Map<string, Map<string, Promise<T>>>;
type SessionPageRead = {
  sync: SessionSyncResponse;
  before?: number;
  totalBlocks: number;
  revision: number;
  value: HostSession;
};
const pendingSessionSyncs: PendingReads<SessionSync> = new Map();
const pendingSessionPages: PendingReads<SessionPageRead> = new Map();
export function resetRemoteSessionReadsForTests(): void {
  pendingSessionSyncs.clear();
  pendingSessionPages.clear();
  resetSessionSyncGatesForTests();
}
/** Joins an identical read already in flight on the machine, or starts one. An entry
 * leaves the map only when its request settles. */
function sharedRead<T>(
  pending: PendingReads<T>,
  machineId: string,
  key: string,
  read: () => Promise<T>,
): Promise<T> {
  let reads = pending.get(machineId);
  const existing = reads?.get(key);
  if (existing) return existing;
  // The text carries the Host's busy marker (remoteFailure.ts): retry later, not a host error.
  if ((reads?.size ?? 0) >= REMOTE_READS_PER_MACHINE)
    return Promise.reject(new Error(REMOTE_READ_BUSY));
  if (!reads) {
    reads = new Map();
    pending.set(machineId, reads);
  }
  const operation: Promise<T> = read().finally(() => {
    const current = pending.get(machineId);
    if (current?.get(key) !== operation) return;
    current.delete(key);
    if (current.size === 0) pending.delete(machineId);
  });
  reads.set(key, operation);
  return operation;
}

/** Owner-routed API for reads and writes to the machine that owns the session. */
export function sessionAccessForMachine(
  machineId: string,
  fresh = false,
  userInitiated = false,
  expectedEnvironmentId?: string,
): SessionAccess {
  const machine = cachedMachines.find((entry) => entry.id === machineId);
  const kind = machine && isLocalSyncMachine(machine) ? "local" : "remote";
  const request: HostSessionRequest = async <T>(method: string, params: unknown) => {
    if (expectedEnvironmentId) {
      const owner = await remoteMachineFor(expectedEnvironmentId);
      if (!owner || owner.id !== machineId)
        throw new Error("The owning Host route is no longer available.");
    }
    noteOwnSessionRequest(machineId, method, params);
    const result = await remoteRequest<T>(
      machineId,
      method,
      params,
      fresh,
      userInitiated,
      expectedEnvironmentId,
    );
    forgetDeletedRemotePage(machine?.environmentId, method, params);
    forgetDeletedSessionTasks(machine?.environmentId, method, params);
    return result;
  };
  return kind === "local" ? localHostSessionAccess(request) : remoteHostSessionAccess(request);
}

/** Reads one sync, assembling it from bounded pieces when the host chunks it. */
export function sessionExecutionClientForMachine(
  machineId: string,
  environmentId: string,
  fresh = false,
  userInitiated = false,
) {
  return sessionExecutionClient(
    environmentId,
    sessionAccessForMachine(machineId, fresh, userInitiated, environmentId),
  );
}

/** Reads one sync, assembling it from bounded pieces when the host chunks it. */
async function syncRemoteSession(
  machineId: string,
  sessionId: string,
  revision?: number,
  waitMs = 0,
  known?: HostSession,
  digests = false,
  client?: SessionExecutionClient,
  partialHistory = false,
): Promise<SessionSync> {
  const done = startPerformanceSpan("remote-sync");
  try {
    const loaded = known?.session.blocks;
    const key = JSON.stringify([
      machineId,
      sessionId,
      revision,
      known?.sourceEpoch,
      partialHistory,
      known?.history?.before,
      loaded?.map((block) => block.id),
      digests,
    ]);
    // Queue before sharedRead: a waiting cold sync must not use up the machine's read capacity.
    return runSessionSync(
      machineId,
      sessionId,
      revision,
      () =>
        sharedRead(pendingSessionSyncs, machineId, key, async () => {
          const options = {
            revision,
            ...(known?.sourceEpoch ? { sourceEpoch: known.sourceEpoch } : {}),
            waitMs,
            ...(digests ? { digests: true } : {}),
            ...(partialHistory && known?.history
              ? {
                  partial: true,
                  loadedBlockIds: [...new Set((loaded ?? []).map((block) => block.id))],
                  windowStart: known.history.before,
                }
              : {}),
          };
          const response = client
            ? ((await client.syncSession({
                sessionId,
                ...options,
              })) as unknown as SessionSyncResponse)
            : await sessionAccessForMachine(machineId).sync(sessionId, options);
          return assembleSessionSync(machineId, sessionId, response, client?.environmentId);
        }),
      REMOTE_READS_PER_MACHINE,
      () => new Error(REMOTE_READ_BUSY),
    );
  } finally {
    done();
  }
}

async function assembleSessionSync(
  machineId: string,
  sessionId: string,
  response: SessionSyncResponse,
  expectedEnvironmentId?: string,
): Promise<SessionSync> {
  if (response.kind !== "chunked") return response;
  const maxTransferUnits = 32 * 1024 * 1024;
  if (
    !Number.isSafeInteger(response.length) ||
    response.length <= 0 ||
    response.length > maxTransferUnits
  )
    throw new Error("Session transfer exceeds the client safety limit");
  const pieces: string[] = [];
  let offset = 0;
  while (offset < response.length) {
    const { data } = await remoteRequest<SessionSyncChunk>(
      machineId,
      "sessions.syncChunk",
      {
        sessionId,
        transfer: response.transfer,
        offset,
      },
      false,
      false,
      expectedEnvironmentId,
    );
    if (typeof data !== "string" || data.length === 0 || data.length > response.length - offset)
      throw new Error("Session transfer returned an invalid chunk");
    pieces.push(data);
    offset += data.length;
  }
  if (offset !== response.length) throw new Error("Session transfer has an unexpected length");
  const decodeDone = startPerformanceSpan("remote-decode", {
    units: response.length,
  });
  try {
    const decoded = await decodeSessionSync(pieces, response.length);
    const decodedEpoch =
      decoded.kind === "unchanged" ? decoded.sourceEpoch : decoded.value.sourceEpoch;
    if (response.sourceEpoch !== undefined && decodedEpoch !== response.sourceEpoch)
      throw new Error("Session transfer source changed");
    decodeDone({ units: response.length });
    return decoded;
  } catch (error) {
    decodeDone();
    throw error;
  }
}

function applyRemoteSessionSync(base: HostSession | undefined, update: SessionSync): HostSession {
  const blocks =
    update.kind === "snapshot"
      ? update.value.session.blocks.length
      : update.kind === "delta"
        ? update.blockIds.length
        : 0;
  const done = startPerformanceSpan("remote-apply", { blocks });
  try {
    const result = applySessionSync(base, update);
    done({ blocks: result.session.blocks.length });
    return result;
  } catch (error) {
    done();
    throw error;
  }
}

/** Restore lazy readers for images whose paths were omitted from an adopted transcript. */
export function bindStoredAdoptedImageReaders(sessionId: string, blocks: Block[]): Block[] {
  return blocks.map((block) => {
    if (!block.attachments?.some((file) => canPreview(file) && !file.path)) return block;
    return {
      ...block,
      attachments: block.attachments.map((file) => {
        if (!canPreview(file) || file.path || file.loadPreview) return file;
        return {
          ...file,
          loadPreview: async () => {
            const machine =
              cachedMachines.find(isLocalSyncMachine) ??
              (await invoke<RemoteMachine[]>("remote_machines")).find(isLocalSyncMachine);
            if (
              !machine?.environmentId ||
              (file.hostEnvironmentId && file.hostEnvironmentId !== machine.environmentId)
            )
              throw new Error("Cannot reach the image’s owning Host.");
            return downloadPreview(
              machine.id,
              sessionId,
              file,
              (params) =>
                remoteRequest(
                  machine.id,
                  "attachments.read",
                  params,
                  false,
                  false,
                  machine.environmentId,
                ),
              true,
            );
          },
        };
      }),
    };
  });
}

/** Fetches only what changed since `known`; falls back to a full snapshot. */
export async function loadRemoteSession(
  machineId: string,
  sessionId: string,
  known?: HostSession,
  options: {
    waitMs?: number;
    onPreviews?: (snapshot: HostSession) => void;
    /** Background mirrors and preloads keep readers but do not fetch image bytes. */
    deferPreviews?: boolean;
    pages?: boolean;
    partialHistory?: boolean;
    onHistory?: (snapshot: HostSession) => void;
    isCurrent?: () => boolean;
    onHistoryError?: (error: unknown) => void;
    /** The host sends block digests and the transcript head (`sessions.digests`). */
    digests?: boolean;
    executionClient?: SessionExecutionClient;
  } = {},
): Promise<HostSession> {
  if (known?.historyLoading) return known;
  // Hosts without sessions.lazyHistory cannot safely interpret a partial
  // sync. Refresh their bounded tail page instead of requesting a full history
  // snapshot (or sending ignored partial parameters).
  if (known?.history && !options.partialHistory) {
    const tail = await readRemoteSessionPage(
      machineId,
      sessionId,
      undefined,
      undefined,
      options.digests,
      options.executionClient,
    );
    if (tail.revision === known.revision) return known;
    return {
      ...tail.value,
      history: {
        before: tail.before,
        revision: tail.revision,
        totalBlocks: tail.totalBlocks,
      },
    };
  }
  if (!known && options.pages) {
    const page = await readRemoteSessionPage(
      machineId,
      sessionId,
      undefined,
      undefined,
      options.digests,
      options.executionClient,
    );
    const snapshot = {
      ...page.value,
      history: {
        before: page.before,
        revision: page.revision,
        totalBlocks: page.totalBlocks,
      },
    };
    if (options.onPreviews && !options.deferPreviews)
      setTimeout(() => {
        if (!(options.isCurrent?.() ?? true)) return;
        void withRemoteAttachmentPreviews(machineId, snapshot, undefined, (params) =>
          remoteRequest(
            machineId,
            "attachments.read",
            params,
            false,
            false,
            options.executionClient?.environmentId,
          ),
        )
          .then(options.onPreviews)
          .catch((error) => {
            console.warn("connections operation failed", error);
          });
      }, 0);
    return snapshot;
  }
  const sync = (revision?: number, base?: HostSession) =>
    syncRemoteSession(
      machineId,
      sessionId,
      revision,
      revision === undefined ? 0 : options.waitMs,
      base,
      options.digests,
      options.executionClient,
      options.partialHistory,
    );
  const update = await sync(known?.revision, known);
  let snapshot: HostSession;
  try {
    snapshot = applyRemoteSessionSync(known, update);
  } catch {
    if (known?.history) {
      const tail = await readRemoteSessionPage(
        machineId,
        sessionId,
        undefined,
        undefined,
        options.digests,
        options.executionClient,
      );
      snapshot = {
        ...tail.value,
        history: {
          before: tail.before,
          revision: tail.revision,
          totalBlocks: tail.totalBlocks,
        },
      };
    } else snapshot = applyRemoteSessionSync(undefined, await sync(undefined, undefined));
  }
  snapshot = bindRemoteAttachmentReaders(machineId, snapshot, (params) =>
    remoteRequest(
      machineId,
      "attachments.read",
      params,
      false,
      false,
      options.executionClient?.environmentId,
    ),
  );
  if (options.deferPreviews) return snapshot;
  if (options.onPreviews) {
    void withRemoteAttachmentPreviews(machineId, snapshot, known, (params) =>
      remoteRequest(
        machineId,
        "attachments.read",
        params,
        false,
        false,
        options.executionClient?.environmentId,
      ),
    )
      .then(options.onPreviews)
      .catch((error) => {
        console.warn("connections operation failed", error);
      });
    return snapshot;
  }
  // Callers that ask for a complete snapshot also wait for its bounded previews.
  return withRemoteAttachmentPreviews(machineId, snapshot, known, (params) =>
    remoteRequest(
      machineId,
      "attachments.read",
      params,
      false,
      false,
      options.executionClient?.environmentId,
    ),
  );
}

async function readRemoteSessionPage(
  machineId: string,
  sessionId: string,
  before?: number,
  revision?: number,
  digests = false,
  client?: SessionExecutionClient,
) {
  const key = JSON.stringify([machineId, sessionId, before, revision, digests]);
  return sharedRead(pendingSessionPages, machineId, key, async () => {
    const done = startPerformanceSpan(before === undefined ? "remote-tail" : "remote-history");
    try {
      const page = client
        ? ((await client.pageSession({
            sessionId,
            before,
            revision,
            preview: true,
            ...(digests ? { digests: true } : {}),
          })) as unknown as HostSessionPage)
        : await sessionAccessForMachine(machineId).page(sessionId, before, revision, digests);
      const raw = applyRemoteSessionSync(
        undefined,
        await assembleSessionSync(machineId, sessionId, page.sync, client?.environmentId),
      );
      const value = bindRemoteAttachmentReaders(machineId, raw, (params) =>
        remoteRequest(machineId, "attachments.read", params, false, false, client?.environmentId),
      );
      done({ blocks: value.session.blocks.length, revision: page.revision });
      return { ...page, value };
    } catch (error) {
      done();
      throw error;
    }
  });
}

/**
 * Fetch the complete contents of one large block after its bounded preview. The Host may answer
 * from a newer revision when the block has not changed since `revision`.
 */
export async function loadRemoteBlock(
  machineId: string,
  sessionId: string,
  blockId: string,
  revision: number,
  client?: SessionExecutionClient,
) {
  const response = await sessionAccessForMachine(
    machineId,
    false,
    false,
    client?.environmentId,
  ).block(sessionId, blockId, revision);
  const sync = await assembleSessionSync(machineId, sessionId, response, client?.environmentId);
  if (sync.kind !== "snapshot" || sync.value.revision < revision) return undefined;
  const bound = bindRemoteAttachmentReaders(machineId, sync.value, (params) =>
    remoteRequest(machineId, "attachments.read", params, false, false, client?.environmentId),
  );
  const block = bound.session.blocks.find((entry) => entry.id === blockId);
  return block?.remoteContent ? undefined : block;
}

/** Load one explicitly requested older page. A page pinned to an old revision is discarded. */
export async function loadRemoteHistoryPage(
  machineId: string,
  sessionId: string,
  current: HostSession,
  isCurrent: () => boolean = () => true,
  client?: SessionExecutionClient,
): Promise<HostSession | undefined> {
  const cursor = current.history;
  if (cursor?.before === undefined) return current;
  const page = await readRemoteSessionPage(
    machineId,
    sessionId,
    cursor.before,
    cursor.revision,
    false,
    client,
  );
  if (!isCurrent() || page.revision !== current.revision || cursor.revision !== current.revision)
    return undefined;
  if (page.before !== undefined && page.before >= cursor.before)
    throw new Error("History cursor did not advance");
  const live = new Map(current.session.blocks.map((block) => [block.id, block]));
  const older = page.value.session.blocks.filter((block) => !live.has(block.id));
  return {
    ...current,
    history: {
      before: page.before,
      revision: current.revision,
      totalBlocks: page.totalBlocks,
    },
    session: {
      ...current.session,
      blocks: [...older, ...current.session.blocks],
    },
  };
}

/** The connected machine for an environment, from the last machine list read. */
export function knownRemoteMachine(environmentId: string): RemoteMachine | undefined {
  return cachedMachines.find((entry) => entry.environmentId === environmentId);
}

/** The connected machine for an environment, reading the list when needed. */
export async function remoteMachineFor(environmentId: string): Promise<RemoteMachine | undefined> {
  const known = knownRemoteMachine(environmentId);
  if (known || machinesLoaded) return known;
  const value = await invoke<RemoteMachine[]>("remote_machines");
  adoptRemoteMachineInventory(Array.isArray(value) ? value : []);
  return knownRemoteMachine(environmentId);
}

export async function connectMachine(
  name: string,
  url: string,
  token: string,
): Promise<RemoteMachine> {
  const machine = await invoke<RemoteMachine>("remote_connect", {
    name,
    url,
    token,
  });
  adoptRemoteMachineInventory([
    ...cachedMachines.filter((entry) => entry.id !== machine.id),
    machine,
  ]);
  invalidateRemoteCapabilities(machine.environmentId);
  machinesLoaded = true;
  window.dispatchEvent(new Event(CHANGE));
  return machine;
}

/** Saves a machine's new name or SSH address. Its id and environment id stay,
 * so every project on it keeps working. When the way in changed, the desktop
 * closes the old tunnel and the machine's connection status starts over. */
export async function updateMachine(
  machine: RemoteMachine,
  edit: {
    name: string;
    target: string;
    port: number | null;
    remotePort?: number;
    alternate?: string | null;
  },
  reconnect: boolean,
): Promise<RemoteMachine> {
  const saved = await invoke<RemoteMachine>("remote_machine_update", {
    machineId: machine.id,
    name: edit.name,
    target: edit.target,
    port: edit.port,
    remotePort: edit.remotePort ?? null,
    alternate: edit.alternate ?? null,
  });
  adoptRemoteMachineInventory(
    cachedMachines.map((entry) => (entry.id === saved.id ? saved : entry)),
  );
  invalidateRemoteCapabilities(saved.environmentId);
  if (reconnect) {
    machineOnline.delete(saved.id);
    resetRemoteConnection(saved.environmentId);
  }
  window.dispatchEvent(new Event(CHANGE));
  return saved;
}

export async function disconnectMachine(machineId: string): Promise<void> {
  await invoke("remote_disconnect", { machineId });
  const environmentId = cachedMachines.find((entry) => entry.id === machineId)?.environmentId;
  if (environmentId) invalidateRemoteCapabilities(environmentId);
  if (environmentId) forgetRemoteConnection(environmentId);
  cachedMachines = cachedMachines.filter((entry) => entry.id !== machineId);
  inventoryListeners.forEach((listener) => listener());
  window.dispatchEvent(new Event(CHANGE));
}

export function useRemoteMachines(enabled = true): {
  machines: RemoteMachine[];
  loaded: boolean;
  loading: boolean;
  error?: string;
  refresh: () => void;
} {
  const inventory = useSyncExternalStore(
    enabled ? subscribeMachineInventory : subscribeNothing,
    readMachineInventory,
    readMachineInventory,
  );
  return {
    machines: inventory.machines,
    loaded: inventory.loaded,
    // Before the first answer the list is loading, not verified empty.
    loading: enabled && (inventory.loading || (!inventory.loaded && !inventory.error)),
    ...(enabled && inventory.error ? { error: inventory.error } : {}),
    refresh: requestMachineInventoryRefresh,
  };
}

type MachineInventory = {
  machines: RemoteMachine[];
  loaded: boolean;
  loading: boolean;
  error?: string;
};
// One machine inventory read for every `useRemoteMachines` instance: a rail row
// and its connection hook share one fetch, one retry timer and one set of
// window listeners, and only a changed list or state re-renders them.
let machineInventory: MachineInventory = { machines: [], loaded: false, loading: false };
const machineInventoryListeners = new Set<() => void>();
let inventoryVersion = 0;
let inventoryPending = false;
let inventoryFailures = 0;
let inventoryRetryTimer: ReturnType<typeof setTimeout> | undefined;
let stopInventoryWindowListeners: (() => void) | undefined;
const subscribeNothing = () => () => {};

function publishMachineInventory(next: MachineInventory) {
  machineInventory = next;
  machineInventoryListeners.forEach((listener) => listener());
}

/** The stable snapshot. While nobody listens it follows the module cache, which
 * other readers (`remoteMachineFor`, connect, update) keep current. */
function readMachineInventory(): MachineInventory {
  if (
    !stopInventoryWindowListeners &&
    (machineInventory.machines !== cachedMachines || machineInventory.loaded !== machinesLoaded)
  )
    machineInventory = {
      ...machineInventory,
      machines: cachedMachines,
      loaded: machinesLoaded,
    };
  return machineInventory;
}

const sameMachines = (a: RemoteMachine[], b: RemoteMachine[]) =>
  a === b || (a.length === b.length && JSON.stringify(a) === JSON.stringify(b));

/** A foreground read (first load or an explicit refresh) shows `loading`; a
 * background one (focus, online, change events, retries) never flips it. */
function refreshMachineInventory(foreground: boolean) {
  clearTimeout(inventoryRetryTimer);
  inventoryPending = true;
  const requestVersion = ++inventoryVersion;
  if (!machineInventory.loading && (foreground || !machineInventory.loaded))
    publishMachineInventory({ ...machineInventory, loading: true });
  void invoke<RemoteMachine[]>("remote_machines")
    .then((value) => {
      if (requestVersion !== inventoryVersion) return;
      inventoryFailures = 0;
      adoptRemoteMachineInventory(Array.isArray(value) ? value : []);
      const previous = machineInventory;
      const machines = sameMachines(previous.machines, cachedMachines)
        ? previous.machines
        : cachedMachines;
      if (previous.loading || !previous.loaded || previous.error || previous.machines !== machines)
        publishMachineInventory({ machines, loaded: true, loading: false });
    })
    .catch((reason) => {
      // A temporary connection failure should not blank every remote
      // panel while a fresh machine list is requested.
      if (requestVersion !== inventoryVersion) return;
      const error = String(reason).replace(/^Error: /, "");
      const previous = machineInventory;
      if (previous.loading || previous.error !== error || previous.machines !== cachedMachines)
        publishMachineInventory({ ...previous, machines: cachedMachines, loading: false, error });
      inventoryFailures = Math.min(4, inventoryFailures + 1);
      inventoryRetryTimer = setTimeout(
        () => refreshMachineInventory(false),
        remoteBackoffDelay(inventoryFailures),
      );
    })
    .finally(() => {
      if (requestVersion === inventoryVersion) inventoryPending = false;
    });
}

/** Re-reads the shared inventory; nothing happens while no hook is enabled. */
function requestMachineInventoryRefresh() {
  if (stopInventoryWindowListeners) refreshMachineInventory(true);
}

function subscribeMachineInventory(listener: () => void) {
  machineInventoryListeners.add(listener);
  if (machineInventoryListeners.size === 1) startMachineInventory();
  return () => {
    machineInventoryListeners.delete(listener);
    if (machineInventoryListeners.size === 0) stopMachineInventory();
  };
}

function startMachineInventory() {
  readMachineInventory();
  const onChange = () => refreshMachineInventory(false);
  const wake = () => {
    if (!inventoryPending && !document.hidden) refreshMachineInventory(false);
  };
  window.addEventListener(CHANGE, onChange);
  const stopAppForeground = subscribeAppForeground(wake);
  window.addEventListener("online", wake);
  stopInventoryWindowListeners = () => {
    window.removeEventListener(CHANGE, onChange);
    stopAppForeground();
    window.removeEventListener("online", wake);
  };
  // The first listener reads the list again; the cache may be stale after a quiet period.
  refreshMachineInventory(false);
}

function stopMachineInventory() {
  stopInventoryWindowListeners?.();
  stopInventoryWindowListeners = undefined;
  clearTimeout(inventoryRetryTimer);
  // An answer still in flight is dropped; the next first listener asks again.
  inventoryVersion++;
  inventoryPending = false;
  inventoryFailures = 0;
  machineInventory = { ...machineInventory, loading: false };
}

const STATUS = "bycoda:remote-machine-status";
const machineOnline = new Map<string, boolean>();
type StatusWatcher = {
  count: number;
  /** Checks now when the machine is down; a focus change is new demand, not new evidence. */
  wake?: () => void;
  /** Removes the window listeners that resume the checks. */
  dispose?: () => void;
};
// Reconnection demand still wakes the watcher; hidden windows make no periodic status checks.
const computerOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;
const statusWatchers = new Map<string, StatusWatcher>();
subscribeMachineFocused((environmentId) => {
  const machineId = cachedMachines.find((entry) => entry.environmentId === environmentId)?.id;
  if (machineId) statusWatchers.get(machineId)?.wake?.();
});

/** Records whether a machine answered its latest request, for every view
 * that shows its connection state. `error` is why it did not. */
export function reportRemoteMachineStatus(
  machineId: string,
  online: boolean,
  error?: unknown,
  descriptor?: HostDescriptor,
) {
  const environmentId = cachedMachines.find((entry) => entry.id === machineId)?.environmentId;
  if (environmentId)
    recordRemoteConnection(environmentId, online ? undefined : (error ?? "Machine is unreachable"));
  // A busy Host or one timeout is no evidence the machine is down (the connection state
  // ignores it too). Only the run of timeouts that made the connection unreachable, or a
  // failure that is not temporary, flips it offline; otherwise the next real answer would
  // announce a recovery and reload every view of a machine that never went down.
  if (
    !online &&
    error !== undefined &&
    classifyRemoteError(error).kind === "temporary" &&
    (!environmentId || readRemoteConnection(environmentId).status !== "unreachable")
  )
    return;
  const wasOffline = machineOnline.get(machineId) === false;
  if (machineOnline.get(machineId) === online) return;
  machineOnline.set(machineId, online);
  window.dispatchEvent(new Event(STATUS));
  // Views that gave up on this machine reload as soon as it answers again.
  if (online && wasOffline) {
    if (environmentId) invalidateRemoteCapabilities(environmentId);
    if (descriptor && descriptor.environmentId === environmentId)
      recordRemoteDescriptor(machineId, defaultDescriptor(descriptor));
    announceRemoteRecovery(environmentId); // keeps a blocked or outdated state
  }
}

function watchMachineStatus(machineId: string): () => void {
  const existing = statusWatchers.get(machineId);
  if (existing) {
    existing.count++;
  } else {
    const watcher: StatusWatcher = { count: 1 };
    statusWatchers.set(machineId, watcher);
    let failures = 0;
    let seenDescriptorRev = 0;
    let forcedWake = false;
    let recentPoll = false;
    let cooldownTimer: ReturnType<typeof setTimeout> | undefined;
    const armRecentPoll = (ms: number) => {
      clearTimeout(cooldownTimer);
      recentPoll = true;
      cooldownTimer = setTimeout(() => {
        cooldownTimer = undefined;
        recentPoll = false;
      }, ms);
    };
    const clearRecentPoll = () => {
      clearTimeout(cooldownTimer);
      cooldownTimer = undefined;
      recentPoll = false;
    };
    const environmentId = () =>
      cachedMachines.find((entry) => entry.id === machineId)?.environmentId ??
      environmentForMachine(machineId);
    const suspended = () => isBackgroundPollingSuspended(environmentId());
    let wasSuspended = suspended();
    const poll = async (wake = false) => {
      const forced = forcedWake;
      forcedWake = false;
      if (!computerOnline() || suspended() || statusWatchers.get(machineId) !== watcher) return;
      const env = environmentId();
      if (wake && !forced) {
        // A down machine nobody works in stays on its slow cadence; focus wakes never redial it.
        if (failures > 0 && env && !isMachineFocused(env)) return;
        // Skip rapid focus bounces while the previous status check or failure backoff is still fresh.
        if (recentPoll) return;
      }
      const machine = cachedMachines.find((entry) => entry.id === machineId);
      const generation = machine ? captureConnectionGeneration(machine.environmentId) : undefined;
      const current = () =>
        statusWatchers.get(machineId) === watcher &&
        (!machine ||
          (cachedMachines.some(
            (entry) => entry.id === machineId && entry.environmentId === machine.environmentId,
          ) &&
            readRemoteLifecycle(machine.environmentId).generation === generation));
      // If another caller (reconnect, settings probe, capability read) already verified this
      // machine since our last poll, reuse that fresh descriptor instead of asking again.
      const known = machine ? descriptorsByEnvironment.get(machine.environmentId) : undefined;
      if (
        known &&
        known.machineId === machineId &&
        known.descriptor.environmentId === machine?.environmentId &&
        known.revision > seenDescriptorRev &&
        Date.now() - known.at < MACHINE_STATUS_REUSE_MS
      ) {
        seenDescriptorRev = known.revision;
        failures = 0;
        armRecentPoll(MACHINE_STATUS_REUSE_MS);
        reportRemoteMachineStatus(machineId, true, undefined, known.descriptor);
        polling.setPeriod(computerOnline() && !suspended() ? 15_000 : 0, false);
        return;
      }
      try {
        const host = machine
          ? await describeRemoteHost(machine, { maxAgeMs: 0 })
          : await remoteRequest<HostDescriptor>(machineId, "environment.describe");
        if (current()) {
          if (machine)
            seenDescriptorRev =
              descriptorsByEnvironment.get(machine.environmentId)?.revision ?? seenDescriptorRev;
          failures = 0;
          armRecentPoll(MACHINE_STATUS_REUSE_MS);
          reportRemoteMachineStatus(machineId, true, undefined, host);
        }
      } catch (reason) {
        if (current()) {
          reportRemoteMachineStatus(machineId, false, reason);
          // Back off only while the machine counts as down; a busy answer keeps the normal pace.
          if (machineOnline.get(machineId) === false) failures = Math.min(4, failures + 1);
          armRecentPoll(
            failures > 0
              ? machineStatusPollDelay(failures, machine?.environmentId)
              : MACHINE_STATUS_REUSE_MS,
          );
        }
      }
      if (statusWatchers.get(machineId) !== watcher) return;
      const nowSuspended = suspended();
      wasSuspended = nowSuspended;
      polling.setPeriod(
        computerOnline() && !nowSuspended
          ? machineStatusPollDelay(failures, machine?.environmentId)
          : 0,
        false,
      );
      if (!current() && !nowSuspended && foregroundPollsVisible()) {
        forcedWake = true;
        polling.refresh();
      }
    };
    const polling = startForegroundPolling(poll, computerOnline() && !wasSuspended ? 15_000 : 0, {
      immediate: false,
    });
    const resume = () => {
      if (suspended()) return;
      forcedWake = true;
      polling.refresh();
    };
    const pauseOffline = () => polling.setPeriod(0);
    const stopPollingState = subscribeBackgroundPollingState(() => {
      if (statusWatchers.get(machineId) !== watcher) return;
      const nowSuspended = suspended();
      const env = environmentId();
      if (nowSuspended) {
        wasSuspended = true;
        clearRecentPoll();
        polling.setPeriod(0);
      } else if (
        wasSuspended ||
        (failures > 0 && env && readRemoteConnection(env).status === "connected")
      ) {
        wasSuspended = false;
        failures = 0;
        clearRecentPoll();
        polling.setPeriod(computerOnline() ? 15_000 : 0, false);
        if (computerOnline()) {
          forcedWake = true;
          polling.refresh();
        }
      }
    });
    watcher.wake = () => {
      if (failures && !suspended()) resume();
    };
    window.addEventListener("online", resume);
    window.addEventListener("offline", pauseOffline);
    watcher.dispose = () => {
      clearRecentPoll();
      polling.stop();
      stopPollingState();
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", pauseOffline);
    };
    if (!wasSuspended) resume();
  }
  return () => {
    const watcher = statusWatchers.get(machineId);
    if (!watcher || --watcher.count > 0) return;
    watcher.dispose?.();
    statusWatchers.delete(machineId);
  };
}

/** Whether a machine is reachable; undefined until the first check returns. */
export function useRemoteMachineOnline(machineId?: string): boolean | undefined {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!machineId) return () => undefined;
      window.addEventListener(STATUS, notify);
      const unwatch = watchMachineStatus(machineId);
      return () => {
        window.removeEventListener(STATUS, notify);
        unwatch();
      };
    },
    [machineId],
  );
  const getSnapshot = useCallback(
    () => (machineId ? machineOnline.get(machineId) : undefined),
    [machineId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, () => undefined);
}

const historyKey = (project: string) => `bycoda.remote-history.v2:${project}`;

// Session switches look this list up many times; parse it again only when its stored text changed.
const parsedHistory = new Map<string, { raw: string; sessions: HostSessionSummary[] }>();

function cachedSessions(project: string): HostSessionSummary[] {
  const raw = localStorage.getItem(historyKey(project)) ?? "[]";
  const parsed = parsedHistory.get(project);
  if (parsed?.raw === raw) return parsed.sessions;
  let sessions: HostSessionSummary[] = [];
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value)) sessions = value as HostSessionSummary[];
  } catch {
    // A damaged cache reads as empty.
  }
  parsedHistory.set(project, { raw, sessions });
  return sessions;
}
/** Ids of the host sessions last listed for a remote project (its `remote://` path). */
export function cachedRemoteSessionIds(project: string): string[] {
  return cachedSessions(project).map((session) => session.id);
}
/** The host sessions last listed for a remote project, as its machine reported them. */
export function cachedRemoteSessionSummaries(project: string): HostSessionSummary[] {
  return cachedSessions(project);
}
export function cachedRemoteSessionSummary(project: string, sessionId: string) {
  return cachedSessions(project).find((session) => session.id === sessionId);
}

/** The last `sessions.list` answer per remote project, so the rail and the
 * open project's sidebar share one request instead of each asking. */
const sharedSessionLists = new RemoteSessionLists((machineId, projectId, known) => {
  const done = startPerformanceSpan("remote-list");
  return sessionAccessForMachine(machineId)
    .list(projectId, known)
    .then(
      (reply) => {
        done({
          sessions: Array.isArray(reply)
            ? reply.length
            : "sessions" in reply
              ? reply.sessions.length
              : 0,
        });
        return reply;
      },
      (error) => {
        done();
        throw error;
      },
    );
});
if (typeof window !== "undefined") {
  window.addEventListener(REMOTE_HISTORY_CHANGE, () => sharedSessionLists.invalidate());
  window.addEventListener(CHANGE, () => sharedSessionLists.invalidate());
}

export type RemoteProjectSessions = {
  /** Undefined when this machine is not connected on this computer. */
  machine?: RemoteMachine;
  sessions: HostSessionSummary[];
  loaded: boolean;
  /** Whether the list of machines has been read: until then `machine` is
   * undefined because it is not known yet, not because it is missing. */
  machinesLoaded: boolean;
  /** The machine did not answer and no list has arrived yet. */
  failed: boolean;
  dataState: RemoteDataState;
  refresh: () => void;
  confirmPin: (sessionId: string, pinned: boolean) => void;
};

/** Lists a remote project's host sessions, keeping the last list visible
 * while the machine is unreachable. `readable` false keeps that list without reading
 * (no request, channel or poller) until the machine can be asked again. */
export function useRemoteProjectSessions(
  project: string,
  enabled = true,
  readable = true,
): RemoteProjectSessions {
  const remote = enabled ? remoteProjectFor(project) : undefined;
  const {
    machines,
    loaded: machinesLoaded,
    error: machinesError,
    refresh: refreshMachines,
  } = useRemoteMachines(!!remote);
  const machine = remote
    ? machines.find((entry) => entry.environmentId === remote.environmentId)
    : undefined;
  const [sessionList, setSessionList] = useState(() => ({
    project,
    sessions: remote ? cachedSessions(project) : [],
  }));
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [dataState, setDataState] = useState<RemoteDataState>({
    phase: "loading",
  });
  const lastVerified = useRef<number | undefined>(undefined);
  const verifiedProject = useRef(project);
  const [refresh, setRefresh] = useState(0);
  const lastRefresh = useRef(0);
  const refreshList = useCallback(() => setRefresh((value) => value + 1), []);
  // The snapshot is a string, so a capability change on another machine renders nothing.
  const capabilityKey = useSyncExternalStore(subscribeRemoteCapabilities, () =>
    sessionCapabilityKey([remote?.environmentId]),
  );
  const hasRemote = !!remote;
  const machineId = machine?.id;
  const machineName = machine?.name;
  const projectId = remote?.projectId;
  const environmentId = remote?.environmentId;
  const remoteKey = remote?.key;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Listen for history invalidation while a remote project is open.
  useEffect(() => {
    if (!hasRemote) return;
    window.addEventListener(REMOTE_HISTORY_CHANGE, refreshList);
    return () => window.removeEventListener(REMOTE_HISTORY_CHANGE, refreshList);
  }, [hasRemote, refreshList]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe to the selected project's machine channel or its fallback poller.
  useEffect(() => {
    if (verifiedProject.current !== project) {
      verifiedProject.current = project;
      lastVerified.current = undefined;
      setLoaded(false);
    }
    setSessionList((previous) =>
      previous.project === project
        ? previous
        : { project, sessions: hasRemote ? cachedSessions(project) : [] },
    );
    setFailed(false);
    if (!machineId || !projectId || !environmentId || !remoteKey) {
      setLoaded(false);
      lastVerified.current = undefined;
      setDataState({ phase: "loading" });
      return;
    }
    // A machine that cannot be asked keeps the last list; its recovery re-runs this and reads.
    // A refresh it cut off never answers, so the list stops claiming one is running.
    if (!readable) {
      setDataState((previous) =>
        previous.phase === "refreshing"
          ? { phase: "stale", updatedAt: lastVerified.current }
          : previous,
      );
      return;
    }
    setDataState({ phase: "refreshing", updatedAt: lastVerified.current });
    let disposed = false;
    let failures = 0;
    let recovering = false;
    const fail = (reason: unknown) => {
      if (disposed) return;
      setFailed(true);
      setDataState({
        phase: "error",
        updatedAt: lastVerified.current,
        error: String(reason).replace(/^Error: /, ""),
      });
    };
    const saveList = (next: HostSessionSummary[]) => {
      recovering = false;
      if (disposed) return;
      setSessionList({ project, sessions: next });
      setLoaded(true);
      setFailed(false);
      lastVerified.current = sharedSessionLists.verifiedAt(machineId, projectId) ?? Date.now();
      setDataState((previous) =>
        previous.phase === (next.length ? "ready" : "empty") &&
        previous.updatedAt === lastVerified.current
          ? previous
          : {
              phase: next.length ? "ready" : "empty",
              updatedAt: lastVerified.current,
            },
      );
      try {
        const serialized = JSON.stringify(next);
        if (localStorage.getItem(historyKey(project)) !== serialized) {
          queueRemoteSummaryCache(historyKey(project), serialized);
          window.dispatchEvent(new Event(REMOTE_HISTORY_UPDATED));
        }
      } catch {
        /* refetch from host next time */
      }
    };
    const explicitRefresh = refresh !== lastRefresh.current;
    lastRefresh.current = refresh;
    if (cachedRemoteCapabilities(environmentId)?.includes("machine.changes")) {
      const unsubscribe = subscribeRemoteMachineChannel(
        machineId,
        () => ({
          projects: [
            {
              projectId,
              known: sharedSessionLists.known(machineId, projectId),
            },
          ],
        }),
        (changes) => {
          const changed = changes.projects.find((entry) => entry.projectId === projectId);
          const next =
            changed &&
            applyProjectChange(
              sharedSessionLists,
              { id: machineId, name: machineName ?? machineId },
              { projectId, key: remoteKey },
              changed,
              changes.reset,
            );
          if (next) saveList(next);
          else if (changed || changes.reset) {
            sharedSessionLists.invalidateProject(machineId, projectId);
            setDataState({
              phase: "refreshing",
              updatedAt: lastVerified.current,
            });
            void sharedSessionLists.load(machineId, projectId, true).then(saveList).catch(fail);
          } else if (recovering) {
            recovering = false;
            setDataState({
              phase: "refreshing",
              updatedAt: lastVerified.current,
            });
            void sharedSessionLists.load(machineId, projectId, true).then(saveList).catch(fail);
          }
        },
        (reason) => {
          // Only this list's stream was refused; the machine still answers, so
          // re-read over HTTP instead of reporting the list as unrefreshable.
          if (reason instanceof MachineChannelStreamError) {
            void sharedSessionLists.load(machineId, projectId, true).then(saveList).catch(fail);
            return;
          }
          recovering = true;
          fail(reason);
        },
      );
      void sharedSessionLists
        .load(machineId, projectId, explicitRefresh)
        .then(saveList)
        .catch(fail);
      return () => {
        disposed = true;
        unsubscribe();
      };
    }
    let firstRead = true;
    const stopFallback = startRailPoller({
      targets: [projectId],
      foregroundMs: 3_000,
      random: () => 0.5,
      environmentId: () => environmentId,
      load: async (_target, wake) => {
        const force = (firstRead && explicitRefresh) || failures > 0 || wake === true;
        firstRead = false;
        return sharedSessionLists.load(machineId, projectId, force);
      },
      onResult: (_target, next) => {
        failures = 0;
        saveList(next);
      },
      onError: (_target, reason) => {
        // Keep the cached list and back off while SSH is unavailable.
        failures = Math.min(4, failures + 1);
        fail(reason);
      },
    });
    return () => {
      disposed = true;
      stopFallback();
    };
  }, [
    project,
    hasRemote,
    projectId,
    environmentId,
    remoteKey,
    machineId,
    machineName,
    refresh,
    capabilityKey,
    readable,
  ]);
  // Effects run after render. Never expose the previous project's cards with
  // the new project's click handlers during that transition.
  const current = sessionList.project === project;
  return {
    machine,
    sessions: current ? sessionList.sessions : remote ? cachedSessions(project) : [],
    loaded: current && loaded,
    machinesLoaded,
    failed: current && failed,
    dataState: !current
      ? { phase: "loading" }
      : !machine
        ? machinesError
          ? { phase: "error", error: machinesError }
          : machinesLoaded
            ? {
                phase: "error",
                error: "Connect this project’s machine to load its sessions.",
              }
            : { phase: "loading" }
        : dataState.phase === "refreshing" &&
            !lastVerified.current &&
            sessionList.sessions.length === 0
          ? { phase: "loading" }
          : dataState,
    refresh: machine ? refreshList : refreshMachines,
    confirmPin: (sessionId, pinned) => {
      setSessionList((current) => {
        if (
          current.project !== project ||
          !current.sessions.some(
            (session) => session.id === sessionId && !!session.pinned !== pinned,
          )
        )
          return current;
        return {
          project,
          sessions: current.sessions.map((session) =>
            session.id === sessionId ? { ...session, pinned } : session,
          ),
        };
      });
    },
  };
}

/** Keeps the previous array while the new one reaches the same machines the same way. */
function useRouteStableMachines(machines: RemoteMachine[]): RemoteMachine[] {
  const [stable, setStable] = useState(machines);
  if (stable !== machines && !sameMachineRoutes(stable, machines)) setStable(machines);
  return stable;
}

/** Each remote project's last known list, its status trusted by nothing. */
function cachedRailLists(projects: readonly string[]): Map<string, RailListEntry> {
  return new Map(
    projects
      .filter((project) => remoteSessionProjectAtKey(project))
      .map((project) => [
        project,
        { list: untrustedRailList(cachedSessions(project)), fresh: false, failures: 0 },
      ]),
  );
}

function cachedRailSnapshot(projects: readonly string[]): {
  sessions: RemoteRailSession[];
  freshProjects: readonly string[];
} {
  return { sessions: railSessions(cachedRailLists(projects)), freshProjects: [] };
}

/** A rail project on a connected machine, or a local folder on this computer's own Host. */
function railProject(key: string): RemoteProject | undefined {
  if (isRemoteProjectPath(key)) return remoteSessionProjectAtKey(key);
  const identity = localHostIdentity();
  if (!identity) return undefined;
  if (key === "~")
    return {
      key,
      environmentId: identity.environmentId,
      projectId: PROJECTLESS_PROJECT_ID,
      cwd: key,
    };
  const project = localHostProject(key);
  return (
    project && {
      key,
      environmentId: identity.environmentId,
      projectId: project.id,
      cwd: project.cwd,
    }
  );
}

/** Lists the host sessions of every project on the rail, remote or local, so one that
 * runs on its machine shows up without its project being opened here. A
 * project whose machine does not answer keeps its last list. */
export function useRemoteRailSessions(
  projects: readonly string[],
  includeProjectless = false,
): {
  sessions: RemoteRailSession[];
  freshProjects: readonly string[];
} {
  const { machines: inventory } = useRemoteMachines(projects.length > 0 || includeProjectless);
  const projectlessMachines = includeProjectless
    ? inventory.filter(
        (machine) => !isLocalSyncMachine(machine) && isMachineEnabled(machine.environmentId),
      )
    : [];
  const projectlessEnvironmentIds = projectlessMachines
    .map((machine) => machine.environmentId)
    .join("\n");
  const localEnvironmentId = useSyncExternalStore(subscribeLocalHost, () =>
    projects.some((project) => !isRemoteProjectPath(project))
      ? (localHostIdentity()?.environmentId ?? "")
      : "",
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep advertised Host capabilities current as the list gains machine connections.
  useEffect(() => {
    for (const environment of [...projectlessEnvironmentIds.split("\n"), localEnvironmentId].filter(
      Boolean,
    )) {
      if (isBackgroundPollingSuspended(environment)) continue;
      void loadRemoteCapabilities(environment).catch(() => {});
    }
  }, [projectlessEnvironmentIds, localEnvironmentId]);
  const listedProjects = [
    ...projects,
    ...projectlessMachines.flatMap((machine) =>
      cachedRemoteCapabilities(machine.environmentId)?.includes(PROJECTLESS_SESSIONS_CAPABILITY)
        ? [projectlessMachineProject(machine.environmentId).key]
        : [],
    ),
  ];
  const key = listedProjects.join("\n");
  // A local folder is listed once the local Host is known and has registered it. The snapshot
  // is a string, so the Host's other changes restart nothing.
  const localProjectIds = useSyncExternalStore(subscribeLocalHost, () =>
    listedProjects
      .filter((project) => !isRemoteProjectPath(project))
      .map((project) => railProject(project)?.projectId ?? "")
      .join("\n"),
  );
  // Pollers and machine channels restart only when a machine they reach changes its identity
  // or route, not when the inventory is re-read, renamed or gains an unrelated machine.
  const railEnvironments = new Set(
    listedProjects.map((project) => railProject(project)?.environmentId),
  );
  const localMachine = localHostMachine();
  const machines = useRouteStableMachines(
    [
      ...inventory,
      ...(localMachine && !inventory.some((entry) => entry.id === localMachine.id)
        ? [localMachine]
        : []),
    ].filter((entry) => railEnvironments.has(entry.environmentId)),
  );
  // The rail starts from each project's last known list: a start, a slow machine or an offline
  // one shows its sessions at once instead of an empty list that fills in later.
  const [snapshot, setSnapshot] = useState<ReturnType<typeof useRemoteRailSessions>>(() =>
    cachedRailSnapshot(listedProjects),
  );
  // The snapshot is a string, so a capability change on another machine renders nothing.
  const capabilityKey = useSyncExternalStore(subscribeRemoteCapabilities, () =>
    sessionCapabilityKey(machines.map((machine) => machine.environmentId)),
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep rail subscriptions and pollers bound to the visible projects and machine routes.
  useEffect(() => {
    const targets = (key ? key.split("\n") : []).flatMap((project) => {
      const remote = railProject(project);
      const machine =
        remote && machines.find((entry) => entry.environmentId === remote.environmentId);
      return remote && machine ? [{ project, remote, machine }] : [];
    });
    const projectKeys = key ? key.split("\n") : [];
    if (targets.length === 0) {
      setSnapshot(cachedRailSnapshot(projectKeys));
      return;
    }
    // The cached list may be old: nothing in it counts as running until the host says so. A
    // project whose machine is not known yet keeps its cached list too.
    const lists = cachedRailLists(projectKeys);
    const projectRows = createRailSessionsProjector();
    let published = false;
    const publish = () => {
      // Only a project whose list or freshness moved is rebuilt; a failure count alone is not shown.
      // The first result of this run always replaces the previous projects' snapshot, even when
      // it is empty (every remaining project is a local folder with no list yet).
      const { sessions, changed } = projectRows(lists);
      if (!changed && published) return;
      published = true;
      setSnapshot({
        sessions,
        freshProjects: [...lists].filter(([, entry]) => entry.fresh).map(([name]) => name),
      });
    };
    publish();
    const save = (project: string, next: HostSessionSummary[]) => {
      lists.set(project, { list: next, fresh: true, failures: 0 });
      // The local Host answers at once, so its lists need no saved copy.
      if (!isRemoteProjectPath(project)) {
        publish();
        return;
      }
      const stored = JSON.stringify(next);
      try {
        if (localStorage.getItem(historyKey(project)) !== stored) {
          queueRemoteSummaryCache(historyKey(project), stored);
          window.dispatchEvent(new Event(REMOTE_HISTORY_UPDATED));
        }
      } catch {
        /* the list is refetched next time */
      }
      publish();
    };
    // A machine that stops answering must not keep its last running/needs-input state on the rail.
    const fail = (project: string, reason: unknown) => {
      const entry = lists.get(project);
      if (!entry) return;
      lists.set(project, railEntryAfterFailure(entry, reason));
      publish();
    };
    const capable = targets.filter(
      ({ machine, remote }) =>
        remote.projectId !== PROJECTLESS_PROJECT_ID &&
        cachedRemoteCapabilities(machine.environmentId)?.includes("machine.changes"),
    );
    const fallback = targets.filter((target) => !capable.includes(target));
    const cleanups: (() => void)[] = [];
    // Mark live rail rows untrusted as soon as their machine drops (e.g. tunnel exit),
    // even while background polls are paused waiting for manual reconnect.
    cleanups.push(
      subscribeChanges(() => {
        let changed = false;
        for (const { project, machine } of targets) {
          const entry = lists.get(project);
          if (!entry?.fresh || !blocksSending(readRemoteConnection(machine.environmentId).status))
            continue;
          lists.set(project, {
            list: untrustedRailList(entry.list),
            fresh: false,
            failures: entry.failures + 1,
          });
          changed = true;
        }
        if (changed) publish();
      }),
    );
    if (fallback.length)
      cleanups.push(
        startRailPoller({
          targets: fallback,
          refreshEvent: REMOTE_HISTORY_CHANGE,
          environmentId: ({ machine }) => machine.environmentId,
          load: ({ machine, remote }, force) =>
            sharedSessionLists.load(machine.id, remote.projectId, force),
          onResult: ({ project }, next) => save(project, next),
          onError: ({ project, machine, remote }, reason) => {
            // A read that never settled stays shared as pending; drop it so the retry asks again.
            if (reason instanceof TimeoutError)
              sharedSessionLists.invalidateProject(machine.id, remote.projectId);
            fail(project, reason);
          },
        }),
      );
    // One limiter per machine (the fallback poller shares one for all its targets): a rail with
    // many projects on one machine must not open that many parallel reads over its single link.
    let disposed = false;
    const limiters = new Map<string, SlotLimiter>();
    for (const target of capable) {
      const { project, remote, machine } = target;
      let limiter = limiters.get(machine.id);
      if (!limiter) {
        limiter = createSlotLimiter();
        limiters.set(machine.id, limiter);
      }
      const slots = limiter;
      // After a failure the next delivery re-reads the list, even if it reports no change.
      let recovering = false;
      // A read already waiting for a slot reads the latest state when it starts: more demand
      // while it waits does not queue a second one.
      let queued = false;
      const queueLoad = () => {
        if (isBackgroundPollingSuspended(machine.environmentId)) {
          recovering = true;
          return;
        }
        if (queued) return;
        queued = true;
        void slots
          .run(
            () => {
              queued = false;
              if (isBackgroundPollingSuspended(machine.environmentId)) {
                recovering = true;
                return Promise.resolve(undefined);
              }
              // A read that never settles must not hold its slot.
              return withTimeout(
                sharedSessionLists.load(machine.id, remote.projectId),
                RAIL_LOAD_TIMEOUT_MS,
                "Session list",
              );
            },
            () => disposed,
          )
          .then((next) => {
            if (next && !disposed) save(project, next);
          })
          .catch((error) => {
            if (disposed) return;
            console.warn("connections operation failed", error);
            // A read that never settled stays shared as pending; drop it so the retry asks again.
            if (error instanceof TimeoutError)
              sharedSessionLists.invalidateProject(machine.id, remote.projectId);
            recovering = true;
            fail(project, error);
          });
      };
      const reload = () => {
        recovering = false;
        sharedSessionLists.invalidateProject(machine.id, remote.projectId);
        queueLoad();
      };
      window.addEventListener(REMOTE_HISTORY_CHANGE, reload);
      cleanups.push(() => window.removeEventListener(REMOTE_HISTORY_CHANGE, reload));
      cleanups.push(
        subscribeRemoteMachineChannel(
          machine.id,
          () => ({
            projects: [
              {
                projectId: remote.projectId,
                known: sharedSessionLists.known(machine.id, remote.projectId),
              },
            ],
          }),
          (changes) => {
            const changed = changes.projects.find((entry) => entry.projectId === remote.projectId);
            const next =
              changed &&
              (isRemoteProjectPath(project)
                ? applyProjectChange(sharedSessionLists, machine, remote, changed, changes.reset)
                : // This computer's own changes are not another device's activity.
                  sharedSessionLists.applyChange(
                    machine.id,
                    remote.projectId,
                    changed,
                    changes.reset,
                  ));
            if (next) save(project, next);
            else if (changed || changes.reset || recovering) reload();
          },
          (reason) => {
            // Only this list's stream was refused; the machine still answers.
            if (reason instanceof MachineChannelStreamError) return;
            recovering = true;
            fail(project, reason);
          },
        ),
      );
      queueLoad();
    }
    return () => {
      disposed = true;
      limiters.forEach((slots) => slots.drain());
      cleanups.forEach((cleanup) => cleanup());
    };
  }, [key, localProjectIds, machines, capabilityKey]);
  return snapshot;
}
