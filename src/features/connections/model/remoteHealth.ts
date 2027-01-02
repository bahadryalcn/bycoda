import { useSyncExternalStore } from "react";
import {
  loadRemoteAutoReconnect,
  subscribeRemoteAutoReconnect,
} from "../../settings/public/settings";
import { isMachineEnabled, subscribeMachineSwitch } from "./machineEnabled";
import { recordHostConnection } from "../../diagnostics/public/breadcrumbs";
import {
  classifyRemoteError,
  isConnectionFailure,
  isLocalRefusal,
  isHostRestartFailure,
  isNoActiveSshTunnelError,
  isTimeoutFailure,
  NO_ACTIVE_TUNNEL,
  unreachablePollDelay,
  type RemoteFailure,
} from "./remoteFailure";
import { localHostIdentity } from "./localHostState";
import { isRecoveryRunning } from "./reconnectAttempts";
import {
  blocksSending,
  connectionOutcome,
  INITIAL_CONNECTION,
  isPairingRefused,
  reduceConnection,
  RECONNECT_GRACE_MS,
  shouldAutoRetry,
  type RemoteConnectionEvent,
  type RemoteConnectionState,
} from "./remoteConnection";
import { parseRemotePath } from "./remoteProjects";
import {
  invalidateConnection,
  markRemoteFeaturesStale,
  readRemoteLifecycle,
  recordFeatureHealth,
  resetRemoteLifecyclesForTests,
  subscribeRemoteLifecycle,
  SUPERSEDED_CONNECTION,
} from "./remoteLifecycle";
import { remoteErrorText } from "./remoteFailure";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";

/** What the views of a remote project last learned about its machine. Each view
 * reports the outcome of its loads under its own `source` ("changes", "graph",
 * "files"…); this module keeps the latest failure per source for display, and
 * tells pollers to back off while the machine is unreachable. Local paths are
 * never recorded. */

const failures = new Map<string, RemoteFailure>();
/** Machines whose last requests failed to connect, and when (monotonic clock, for poll delays only). */
const unreachable = new Map<string, { count: number; at: number }>();
/** One connection state per machine, fed by the outcome of every load. */
const connections = new Map<string, RemoteConnectionState>();
export type DirectProbe = {
  ready: boolean;
  tailscaleHere?: boolean;
  attempts: {
    route: "lan" | "tailscale";
    outcome: "foreign" | "identity" | "timeout" | "unavailable" | "verified";
    elapsedMs: number;
  }[];
};
const probes = new Map<string, DirectProbe>();
export const readDirectProbe = (environmentId: string) => probes.get(environmentId);
export function recordDirectProbe(environmentId: string, probe: DirectProbe) {
  probes.set(environmentId, probe);
  emit();
}
// Only compare request starts from the same saved route. Views may repeat a rejected
// request with no timing information after the transport has already handled it.
type RequestStart = { startedAt: number; sequence?: number };
let requestSequence = 0;
/** The browser may round several starts to the same monotonic tick. */
export const startHealthRequest = () => ({
  startedAt: monotonicNow(),
  sequence: ++requestSequence,
});
const lastAnswer = new Map<string, RequestStart & { generation: number }>();
// Suppress only the immediate echo from a pane, not independent later outages.
const staleReports = new Map<string, Map<string, { at: number; generation: number }>>();

function earlier(a: RequestStart, b: RequestStart) {
  return a.sequence !== undefined && b.sequence !== undefined
    ? a.sequence < b.sequence
    : a.startedAt < b.startedAt;
}

export function obsoleteTransportFailure(
  environmentId: string,
  error: unknown,
  start: RequestStart,
): boolean {
  const answer = lastAnswer.get(environmentId);
  if (
    !answer ||
    answer.generation !== readRemoteLifecycle(environmentId).generation ||
    !earlier(start, answer) ||
    isNoActiveSshTunnelError(error)
  )
    return false;
  const status = connectionOutcome(error).status;
  return status === "unreachable" || status === "host-not-running" || isTimeoutFailure(error);
}
/** When each machine's status first left `connected`; cleared once it connects again. */
const downSince = new Map<string, number>();
// Native maps an authenticated WS 1001 "Host is stopping." close to
// RPC_WS_INTERRUPTED. An ordinary EOF carries no such evidence.
const restarting = new Map<string, ReturnType<typeof setTimeout>>();
export const expectedHostRestart = (environmentId: string) => restarting.has(environmentId);
function clearRestart(environmentId: string) {
  clearTimeout(restarting.get(environmentId));
  restarting.delete(environmentId);
}
/** Environments where native transport already confirmed there is no live SSH tunnel
 * (`tunnel-exit` or `AUTO_RECONNECT_OFF`), so `allowConnect: false` requests cannot succeed
 * until an explicit/fresh dial or recovery restores the link. */
const tunnelDown = new Set<string>();
/** Per machine, the run of timeouts with no answer of any kind between, and when (monotonic
 * clock) the latest counted one resolved. Only a request that started after that moment
 * extends the run, so requests stalled by the same hiccup count once. */
const timeouts = new Map<string, { count: number; resolvedAt: number }>();
/** This many timeouts in a row make a machine unreachable. */
export const TIMEOUTS_BEFORE_UNREACHABLE = 3;
const changeListeners = new Set<() => void>();
const recoveredListeners = new Set<(environmentId?: string) => void>();

const environmentOf = (cwd: string) => parseRemotePath(cwd)?.environmentId;
const keyFor = (environmentId: string, source: string) => `${environmentId}\n${source}`;
const emit = () => changeListeners.forEach((listener) => listener());

/** The state after `event`. A blocked admission outlives what polls and views report, but a
 * `fresh` attempt asked the machine anew: what it found replaces the block, so a machine that
 * went away afterwards is dialed again like any other. */
function nextConnection(
  previous: RemoteConnectionState,
  event: RemoteConnectionEvent,
  fresh: boolean,
): RemoteConnectionState {
  if (!fresh || previous.status !== "connection-blocked" || event.type !== "failure")
    return reduceConnection(previous, event);
  const open: RemoteConnectionState = { ...INITIAL_CONNECTION, lastSeen: previous.lastSeen };
  const next = reduceConnection(open, event);
  // It learned nothing, or only that the machine answers, which it did while blocked too.
  return next === open || next.status === "connected" ? previous : next;
}

/** Applies one event to a machine's connection state. Listeners hear about it
 * only when what the user sees changed, not for every successful poll. */
export function applyRemoteConnection(
  environmentId: string,
  event: RemoteConnectionEvent,
  fresh = false,
): void {
  // Any answer, or a failure that is not a busy/timeout one, ends a run of timeouts. A request
  // refused on this computer is no answer, so it leaves the run as it was.
  if (
    event.type !== "failure" ||
    !(
      ["temporary", "disabled", "unsupported"].includes(classifyRemoteError(event.error).kind) ||
      isLocalRefusal(event.error)
    )
  )
    timeouts.delete(environmentId);
  let tunnelChanged = false;
  if (
    event.type === "tunnel-exit" ||
    (event.type === "failure" && isNoActiveSshTunnelError(event.error))
  ) {
    if (!tunnelDown.has(environmentId)) {
      tunnelDown.add(environmentId);
      tunnelChanged = true;
    }
  } else if (event.type === "ok" || event.type === "recovered" || event.type === "reset") {
    tunnelChanged = tunnelDown.delete(environmentId);
  }
  const previous = connections.get(environmentId) ?? INITIAL_CONNECTION;
  if (
    event.type === "failure" &&
    isHostRestartFailure(event.error) &&
    !restarting.has(environmentId)
  ) {
    restarting.set(
      environmentId,
      setTimeout(() => {
        restarting.delete(environmentId);
        emit();
      }, RECONNECT_GRACE_MS),
    );
    emit();
  }
  if (event.type === "ok" || event.type === "reset" || event.type === "recovered")
    clearRestart(environmentId);
  const next = nextConnection(previous, event, fresh);
  if (next === previous) {
    if (tunnelChanged) emit();
    return;
  }
  connections.set(environmentId, next);
  if (next.status !== "unreachable" && next.status !== "host-not-running")
    probes.delete(environmentId);
  if (next.status === "connected") {
    if (tunnelDown.delete(environmentId)) tunnelChanged = true;
    downSince.delete(environmentId);
  } else if (next.status !== "connecting" && !downSince.has(environmentId))
    downSince.set(environmentId, "at" in event ? event.at : Date.now());
  if (next.status !== previous.status) recordHostConnection(next.status, previous.status);
  if (next.status !== previous.status && next.status !== "connected")
    markRemoteFeaturesStale(environmentId);
  if (tunnelChanged || next.status !== previous.status || next.error !== previous.error) emit();
}

/** Records one outcome of a request to a machine, from a view that has no cwd.
 * `startedAt` (`monotonicNow()` when the request began) lets a timeout count toward
 * the unreachable run; a timeout reported without it is never counted. `fresh` marks the
 * outcome of a reconnect attempt, which may replace a blocked admission. */
export function recordRemoteConnection(
  environmentId: string,
  error?: unknown,
  options?: Partial<RequestStart> & { fresh?: boolean },
): void {
  if (error !== undefined && remoteErrorText(error) === SUPERSEDED_CONNECTION) return;
  const startedAt = options?.startedAt;
  if (startedAt !== undefined && error === undefined) {
    const generation = readRemoteLifecycle(environmentId).generation;
    const last = lastAnswer.get(environmentId);
    const answer = { generation, startedAt, sequence: options?.sequence };
    if (!last || last.generation !== generation || earlier(last, answer))
      lastAnswer.set(environmentId, answer);
  } else if (startedAt !== undefined && error !== undefined) {
    const text = remoteErrorText(error);
    if (
      obsoleteTransportFailure(environmentId, error, { startedAt, sequence: options?.sequence })
    ) {
      const stale = staleReports.get(environmentId) ?? new Map();
      if (stale.size >= 16) stale.clear();
      stale.set(text, {
        at: monotonicNow(),
        generation: readRemoteLifecycle(environmentId).generation,
      });
      staleReports.set(environmentId, stale);
      return;
    }
    staleReports.get(environmentId)?.delete(text);
  }
  if (error !== undefined && isTimeoutFailure(error)) {
    // One timeout proves nothing, and neither do several that stalled together: one busy
    // moment fails every request in flight at once. A run of timeouts, each from a request
    // that began after the previous counted one resolved, with no answer between, means
    // the machine is half-open, so it is unreachable and the reconnect ladder starts.
    // A report that cannot say when its request began (a view repeating an error the
    // request path already recorded) cannot prove that, so it is not counted.
    const startedAt = options?.startedAt;
    if (startedAt === undefined) return;
    const run = timeouts.get(environmentId);
    if (run && startedAt < run.resolvedAt) return;
    const count = (run?.count ?? 0) + 1;
    timeouts.set(environmentId, { count, resolvedAt: monotonicNow() });
    if (count < TIMEOUTS_BEFORE_UNREACHABLE) return;
    return applyRemoteConnection(
      environmentId,
      {
        type: "failure",
        error: `Machine is unreachable: ${count} requests in a row timed out.`,
        at: Date.now(),
      },
      options?.fresh,
    );
  }
  applyRemoteConnection(
    environmentId,
    error === undefined
      ? { type: "ok", at: Date.now() }
      : { type: "failure", error, at: Date.now() },
    options?.fresh,
  );
}

export function listRemoteConnections(): [string, RemoteConnectionState][] {
  return [...connections];
}

/** Machines whose connection is down or refused right now, in first-seen order. An
 * outdated Host still answers (the row shows it connected), so it is no outage here;
 * a pane's own outdated failure still raises its notice. */
export function listRemoteOutages(): string[] {
  return [...connections]
    .filter(
      ([, state]) =>
        state.status !== "connected" &&
        state.status !== "connecting" &&
        state.status !== "outdated-host",
    )
    .map(([environmentId]) => environmentId);
}

/** Machines that answered 401 to this computer's credential, as one stable string for a store snapshot. */
export function pairingRefusalKey(): string {
  return [...connections]
    .filter(([, state]) => isPairingRefused(state))
    .map(([environmentId]) => environmentId)
    .sort()
    .join("\n");
}

export function readRemoteConnection(environmentId: string): RemoteConnectionState {
  return connections.get(environmentId) ?? INITIAL_CONNECTION;
}

/** When this machine's current outage began, if it is not connected. */
export function readRemoteDownSince(environmentId: string): number | undefined {
  return downSince.get(environmentId);
}

/** Records one load: `error` undefined means it succeeded. */
export function reportRemoteLoad(cwd: string, source: string, error?: unknown): void {
  if (error !== undefined && remoteErrorText(error) === SUPERSEDED_CONNECTION) return;
  const environmentId = environmentOf(cwd);
  if (!environmentId) return;
  if (error !== undefined) {
    const stale = staleReports.get(environmentId)?.get(remoteErrorText(error));
    if (
      stale &&
      stale.generation === readRemoteLifecycle(environmentId).generation &&
      elapsedSince(stale.at) < 5000
    )
      return;
  }
  const feature = /git|graph|changes|status/.test(source)
    ? "git"
    : /file|tree|search/.test(source)
      ? "files"
      : "sessions";
  recordFeatureHealth(environmentId, feature, error === undefined);
  recordRemoteConnection(environmentId, error);
  const key = keyFor(environmentId, source);
  if (error === undefined) {
    const wasUnreachable = unreachable.delete(environmentId);
    const changed = failures.delete(key);
    if (wasUnreachable) return recover(environmentId);
    if (changed) emit();
    return;
  }
  const failure = classifyRemoteError(error);
  const previous = failures.get(key);
  const changed = previous?.kind !== failure.kind || previous.message !== failure.message;
  // Keep the stored object when nothing changed, so readers see a stable value.
  if (changed) failures.set(key, failure);
  if (failure.kind === "unreachable") {
    unreachable.set(environmentId, {
      count: (unreachable.get(environmentId)?.count ?? 0) + 1,
      at: monotonicNow(),
    });
  } else if (answered(failure) && !isLocalRefusal(error) && unreachable.delete(environmentId)) {
    // A request this computer refused before sending it did not reach the machine: no answer.
    return recover(environmentId); // the machine answered, with an error of its own
  }
  if (changed) emit();
}

/** `reportRemoteLoad` for views that show their own errors: only a failure to
 * reach the machine (or an outdated host) is recorded; any other error means
 * the machine answered. */
export function reportRemoteConnection(cwd: string, source: string, error?: unknown): void {
  // A timed-out/overloaded request proves neither failure nor recovery. Keep
  // the previous outage and backoff until an actual answer arrives.
  // Timeouts are counted where the request runs (`recordRemoteConnection` with its start
  // time), not again here when the view reports the same error.
  if (error !== undefined && classifyRemoteError(error).kind === "temporary") return;
  // A request refused on this computer (the machine is turned off here, or the command is not
  // offered for other machines) is neither an outage nor an answer, so it is not passed on as the
  // success that `reportRemoteLoad` would read from `undefined`.
  if (error !== undefined && ["disabled", "unsupported"].includes(classifyRemoteError(error).kind))
    return;
  if (error !== undefined && isLocalRefusal(error)) return;
  reportRemoteLoad(
    cwd,
    source,
    error !== undefined && isConnectionFailure(classifyRemoteError(error)) ? error : undefined,
  );
}

/** The machine answered again: drop what we showed about it being down and let
 * every view reload now. Also called after a reconnect or a host update, with
 * the machine's environment when it is known. */
export function notifyRemoteRecovered(environmentId?: string): void {
  if (environmentId) applyRemoteConnection(environmentId, { type: "recovered", at: Date.now() });
  announceRemoteRecovery(environmentId);
}

/** Lets every view reload for a machine that answered again, and stops slowing
 * its polls, without changing its connection state. A status poll that succeeds
 * records only an `ok` event, so a blocked or outdated machine stays flagged. */
export function announceRemoteRecovery(environmentId?: string): void {
  if (environmentId) unreachable.delete(environmentId);
  else unreachable.clear();
  for (const [key, failure] of Array.from(failures))
    if (failure.kind === "unreachable" && (!environmentId || key.startsWith(`${environmentId}\n`)))
      failures.delete(key);
  emit();
  recoveredListeners.forEach((listener) => listener(environmentId));
}

/** A machine's address was edited: forget that it was unreachable and let the
 * next attempt, to the new address, speak for itself. */
export function resetRemoteConnection(environmentId: string): void {
  lastAnswer.delete(environmentId);
  staleReports.delete(environmentId);
  invalidateConnection(environmentId);
  unreachable.delete(environmentId);
  downSince.delete(environmentId);
  tunnelDown.delete(environmentId);
  for (const key of Array.from(failures.keys()))
    if (key.startsWith(`${environmentId}\n`)) failures.delete(key);
  applyRemoteConnection(environmentId, { type: "reset" });
  emit();
}

/** Errors the host itself returned: the machine answered, so it is reachable. A
 * `temporary` error (busy, timed out) proves nothing about the way in, and an `unsupported` one is
 * this app's own refusal. */
const answered = (failure: RemoteFailure) =>
  failure.kind === "other" || failure.kind === "outdated";

function recover(environmentId: string): void {
  for (const [key, failure] of Array.from(failures))
    if (key.startsWith(`${environmentId}\n`) && failure.kind === "unreachable")
      failures.delete(key);
  emit();
  recoveredListeners.forEach((listener) => listener(environmentId));
}

/** Whether this computer may dial a machine without the user asking: there is a network,
 * automatic reconnecting is on, and the owner neither turned the machine off nor stopped its
 * recovery. */
export function isAutomaticDialAllowed(environmentId: string): boolean {
  return (
    !(typeof navigator !== "undefined" && navigator.onLine === false) &&
    isMachineEnabled(environmentId) &&
    loadRemoteAutoReconnect() &&
    readRemoteLifecycle(environmentId).paused !== true
  );
}

/**
 * Whether automatic recovery (`remoteReconnect`) alone asks this machine for now: it is down, so
 * a read joins the running reconnect or fails on this computer instead of making a native call that
 * is refused. Only while recovery really dials it: a machine that waits for the owner (a sign-in, a
 * host key, pairing) or that recovery may not dial is asked natively without a dial, because an
 * answer, after the owner fixed it in another window, is then the only way to learn of it. This
 * computer's own Host is left out: asking it is cheap, and its restart takes less time than the
 * retry waits.
 */
export function isLeftToRecovery(environmentId: string): boolean {
  if (!isRecoveryRunning() || localHostIdentity()?.environmentId === environmentId) return false;
  const { status } = readRemoteConnection(environmentId);
  return blocksSending(status) && shouldAutoRetry(status) && isAutomaticDialAllowed(environmentId);
}

/**
 * Whether background pollers should pause for this environment until an explicit
 * reconnect, user-initiated request, setting change or recovery restores it.
 *
 * True when the machine is turned off here, or when it is in a sending-blocked outage
 * that background `allowConnect: false` polling cannot or must not recover: automatic
 * recovery owns it, automatic reconnecting is disabled, recovery is paused, native transport
 * already confirmed the SSH tunnel is down (`tunnel-exit` or `AUTO_RECONNECT_OFF`), or
 * pairing/identity failed.
 */
export function isBackgroundPollingSuspended(environmentId: string | undefined): boolean {
  if (!environmentId) return false;
  if (!isMachineEnabled(environmentId)) return true;
  const status = readRemoteConnection(environmentId).status;
  if (!blocksSending(status)) return false;
  return (
    isLeftToRecovery(environmentId) ||
    !loadRemoteAutoReconnect() ||
    readRemoteLifecycle(environmentId).paused === true ||
    tunnelDown.has(environmentId) ||
    status === "identity-mismatch"
  );
}

/**
 * Reason text for a background read skipped while `isBackgroundPollingSuspended` is true, or
 * undefined when background polling is active. Preserves disabled vs offline classification
 * without crossing native IPC.
 */
export function backgroundPollingSuspendedReason(
  environmentId: string | undefined,
): string | undefined {
  if (!isBackgroundPollingSuspended(environmentId)) return undefined;
  if (environmentId && !isMachineEnabled(environmentId)) return "Machine connection is disabled.";
  return (
    (environmentId ? readRemoteConnection(environmentId).error : undefined) ?? NO_ACTIVE_TUNNEL
  );
}

/** Subscribes to every state change that can pause or resume background polling. */
export function subscribeBackgroundPollingState(listener: () => void): () => void {
  const stopChanges = subscribeChanges(listener);
  const stopSwitch = subscribeMachineSwitch(listener);
  const stopAutoReconnect = subscribeRemoteAutoReconnect(listener);
  const stopLifecycle = subscribeRemoteLifecycle(listener);
  const stopRecovered = subscribeRemoteRecovered(() => listener());
  return () => {
    stopChanges();
    stopSwitch();
    stopAutoReconnect();
    stopLifecycle();
    stopRecovered();
  };
}

/** Whether a background poll of this project should run now. Always true
 * unless its machine is unreachable, when polls are slowed to every 15-30
 * seconds, or when background polling is suspended. Loads the user triggers
 * themselves skip this check. */
export function remotePollDue(cwd: string): boolean {
  const environmentId = environmentOf(cwd);
  if (environmentId && isBackgroundPollingSuspended(environmentId)) return false;
  const state = environmentId ? unreachable.get(environmentId) : undefined;
  return !state || elapsedSince(state.at) >= unreachablePollDelay(state.count);
}

export function subscribeRemoteRecovered(listener: (environmentId?: string) => void): () => void {
  recoveredListeners.add(listener);
  return () => recoveredListeners.delete(listener);
}

export function subscribeChanges(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

const subscribeNothing = () => () => undefined;

/** True while a resolved machine is enabled and not in a known sending-blocked outage. */
export function isEnvironmentReadable(environmentId: string | undefined): boolean {
  if (!environmentId) return true;
  if (!isMachineEnabled(environmentId)) return false;
  return !blocksSending(readRemoteConnection(environmentId).status);
}

/** Reactive form of `isEnvironmentReadable`; avoids depending on the saved machine inventory. */
export function useEnvironmentReadable(environmentId: string | undefined): boolean {
  const subscribe = (listener: () => void) => {
    const stopChanges = subscribeChanges(listener);
    const stopSwitch = subscribeMachineSwitch(listener);
    return () => {
      stopChanges();
      stopSwitch();
    };
  };
  const read = () => isEnvironmentReadable(environmentId);
  return useSyncExternalStore(environmentId ? subscribe : subscribeNothing, read, read);
}

/** One stable failure per machine for `offlineFailure`, so snapshots compare equal. */
const offlineFailures = new Map<string, RemoteFailure>();

/** What a view with retained data shows while its machine is offline and its reads are paused
 * (`machineAvailability`): no read runs, so none reports the failure itself. */
function offlineFailure(environmentId: string): RemoteFailure | undefined {
  const state = connections.get(environmentId);
  if (state?.status !== "unreachable" && state?.status !== "host-not-running") return undefined;
  const message = state.error ?? "Machine is unreachable.";
  const known = offlineFailures.get(environmentId);
  if (known?.message === message) return known;
  const next: RemoteFailure = { kind: "unreachable", message };
  offlineFailures.set(environmentId, next);
  return next;
}

/** The latest failure of one view's loads for a remote project, if any. While the machine is
 * offline that is an unreachable failure even if this view's own loads stopped. */
export function useRemoteLoadFailure(cwd: string, source: string): RemoteFailure | undefined {
  const environmentId = environmentOf(cwd);
  const read = () =>
    environmentId
      ? (failures.get(keyFor(environmentId, source)) ?? offlineFailure(environmentId))
      : undefined;
  return useSyncExternalStore(subscribeChanges, read, read);
}

/** A machine was disconnected or removed: cancel its attempts and forget what was
 * learned about it, so no retry keeps asking for it and no view keeps its failure. */
export function forgetRemoteConnection(environmentId: string): void {
  clearRestart(environmentId);
  probes.delete(environmentId);
  lastAnswer.delete(environmentId);
  staleReports.delete(environmentId);
  invalidateConnection(environmentId);
  connections.delete(environmentId);
  downSince.delete(environmentId);
  tunnelDown.delete(environmentId);
  offlineFailures.delete(environmentId);
  timeouts.delete(environmentId);
  unreachable.delete(environmentId);
  for (const key of Array.from(failures.keys()))
    if (key.startsWith(`${environmentId}\n`)) failures.delete(key);
  emit();
}

/** For tests: forget everything. */
export function resetRemoteHealth(): void {
  resetRemoteLifecyclesForTests();
  failures.clear();
  unreachable.clear();
  connections.clear();
  probes.clear();
  restarting.forEach((timer) => clearTimeout(timer));
  restarting.clear();
  lastAnswer.clear();
  staleReports.clear();
  downSince.clear();
  tunnelDown.clear();
  offlineFailures.clear();
  timeouts.clear();
}
