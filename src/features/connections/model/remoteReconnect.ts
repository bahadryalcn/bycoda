import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { invoke } from "@tauri-apps/api/core";
import {
  startNativeDisabledMachinesSync,
  subscribeMachineSwitch,
  subscribeMachineTurnedOff,
} from "./machineEnabled";
import { closeTurnedOffMachine } from "./machineTurnOff";
import { isMachineFocused, subscribeMachineFocused } from "./machineFocus";
import { listenWindow } from "../../../platform/tauri/listenWindow";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { withTimeout } from "../../../shared/lib/withTimeout";
import {
  knownRemoteMachine,
  recordRemoteCapabilities,
  remoteMachineFor,
  remoteRequest,
  requestMachineReconnect,
} from "./connections";
import {
  loadRemoteAutoReconnect,
  subscribeRemoteAutoReconnect,
} from "../../settings/public/settings";
import { reconnectAttempts as attempts, setRecoveryRunning } from "./reconnectAttempts";
import {
  AUTO_RETRY_MAX_MS,
  AUTO_RETRY_STABLE_MS,
  autoRetryDelay,
  BLOCKED_RETRY_LIMIT,
  blocksSending,
  connectionOutcome,
  localizeConnectionReason,
  needsSignIn,
  shouldAutoRetry,
  type ReconnectOutcome,
  type RemoteConnectionStatus,
} from "./remoteConnection";
import { t } from "../../../shared/i18n";
import { presentRemoteError } from "./remoteFailure";
import { watchNetworkChanges, watchTunnelExits } from "./remoteTunnelEvents";
import {
  beginConnectionAttempt,
  captureConnectionGeneration,
  invalidateConnection,
  isCurrentConnectionAttempt,
  pauseConnectionRecovery,
  recordFeatureHealth,
  resumeConnectionRecovery,
  setConnectionPhase,
  setConnectionRetry,
  subscribeConnectionInvalidated,
  SUPERSEDED_CONNECTION,
} from "./remoteLifecycle";
import {
  isAutomaticDialAllowed,
  listRemoteConnections,
  forgetRemoteConnection,
  notifyRemoteRecovered,
  readRemoteConnection,
  recordRemoteConnection,
  recordDirectProbe,
  obsoleteTransportFailure,
  startHealthRequest,
  type DirectProbe,
  resetRemoteConnection,
  subscribeChanges,
} from "./remoteHealth";

/** Reconnecting a machine, by the user or in the background. Both ask the
 * machine to describe itself: the desktop restarts a dropped SSH tunnel for
 * that request, with the saved key and without any prompt. */

const reconnecting = new Set<string>();
/** When each machine's latest attempt began, for any reason. Focus re-checks wait on it. */
const lastAttemptAt = new Map<string, number>();
const dialStarted = new Map<string, number>();
const pendingWake = new Set<string>();
/** Machines whose reconnect the user asked for; background retries are not in it. */
const requested = new Set<string>();
const reconnectListeners = new Set<() => void>();

/** Any attempt is under way, including a quiet background retry. */
export const isReconnecting = (environmentId: string) => reconnecting.has(environmentId);
/** A reconnect the user asked for is under way. Only this shows progress in
 * project rows and recovery cards; background retries stay quiet there. */
export const isReconnectRequested = (environmentId: string) => requested.has(environmentId);

export function subscribeReconnecting(listener: () => void): () => void {
  reconnectListeners.add(listener);
  return () => reconnectListeners.delete(listener);
}

function setReconnecting(environmentId: string, value: boolean) {
  if (value === reconnecting.has(environmentId)) return;
  if (value) reconnecting.add(environmentId);
  else {
    reconnecting.delete(environmentId);
    requested.delete(environmentId);
  }
  reconnectListeners.forEach((listener) => listener());
}

function setRequested(environmentId: string, value: boolean) {
  if (value === requested.has(environmentId)) return;
  if (value) requested.add(environmentId);
  else requested.delete(environmentId);
  reconnectListeners.forEach((listener) => listener());
}

/** Why this attempt failed, in the user's language: its own reason, never an older one. */
function reconnectFailureReason(reason: unknown): string {
  const outcome = connectionOutcome(reason);
  if (outcome.status && outcome.status !== "connected" && outcome.error)
    return localizeConnectionReason(outcome.error);
  return presentRemoteError(reason, { explicit: true });
}

/** Longest wait for one reconnect's describe. Past it the attempt fails and the
 * backoff schedules the next one; a late answer to the old request is ignored. */
export const RECONNECT_DESCRIBE_TIMEOUT_MS = 30_000;

/** One quiet attempt: never prompts. `fresh` skips the desktop's short memory
 * of a just-failed attempt. Attempts for one machine share a single request. */
function attempt(environmentId: string, fresh: boolean): Promise<ReconnectOutcome> {
  const running = attempts.get(environmentId);
  if (running && isCurrentConnectionAttempt(environmentId, running.token)) return running.promise;
  const token = beginConnectionAttempt(environmentId);
  const start = startHealthRequest();
  const { startedAt } = start;
  dialStarted.set(environmentId, startedAt);
  lastAttemptAt.set(environmentId, startedAt);
  setReconnecting(environmentId, true);
  let unregistered = false;
  const run = (async (): Promise<ReconnectOutcome> => {
    let lookupFailed = false;
    const machine = await remoteMachineFor(environmentId).catch(() => {
      // A failed lookup is not proof the machine is gone; keep its health for the next attempt.
      lookupFailed = true;
      return undefined;
    });
    if (!isCurrentConnectionAttempt(environmentId, token))
      return { ok: false, error: SUPERSEDED_CONNECTION };
    if (!machine && lookupFailed) {
      setConnectionPhase(environmentId, "failed");
      return { ok: false, error: t("Couldn’t read this machine’s connection settings.") };
    }
    if (!machine) {
      // An unregistered machine can never answer: no outage to retry or Reconnect from.
      unregistered = true;
      setConnectionPhase(environmentId, "failed");
      return { ok: false, error: t("This machine is not connected on this computer.") };
    }
    try {
      const host = await withTimeout(
        remoteRequest<{ capabilities?: unknown }>(machine.id, "environment.describe", {}, fresh),
        RECONNECT_DESCRIBE_TIMEOUT_MS,
        "Machine reconnect",
      );
      if (!isCurrentConnectionAttempt(environmentId, token))
        return { ok: false, error: SUPERSEDED_CONNECTION };
      lastAttemptAt.set(environmentId, monotonicNow());
      recordRemoteCapabilities(environmentId, host?.capabilities);
      recordFeatureHealth(environmentId, "host", true);
      setConnectionPhase(environmentId, "restoring");
      // Views that gave up on the machine reload now.
      notifyRemoteRecovered(environmentId);
      setConnectionPhase(environmentId, "ready");
      return { ok: true };
    } catch (reason) {
      if (!isCurrentConnectionAttempt(environmentId, token))
        return { ok: false, error: SUPERSEDED_CONNECTION };
      // Measure focus/visibility cooldown from when the dial settled, not when it began:
      // an SSH timeout runs 11–21 s and would otherwise expire the 15 s cooldown before returning.
      lastAttemptAt.set(environmentId, monotonicNow());
      // `startedAt` lets a deadline expiry count toward "unreachable" like any other timeout.
      recordRemoteConnection(environmentId, reason, { ...start, fresh: true });
      if (
        obsoleteTransportFailure(environmentId, reason, start) &&
        readRemoteConnection(environmentId).status === "connected"
      )
        return { ok: true };
      recordFeatureHealth(environmentId, "host", false);
      const status = readRemoteConnection(environmentId).status;
      setConnectionPhase(environmentId, needsSignIn(status) ? "waiting" : "failed", status);
      return { ok: false, error: reconnectFailureReason(reason) };
    }
  })().finally(() => {
    if (attempts.get(environmentId)?.promise !== run) return;
    attempts.delete(environmentId);
    setReconnecting(environmentId, false);
    if (unregistered) forgetRemoteConnection(environmentId);
    if (pendingWake.delete(environmentId) && stopRecovery) {
      const { status } = readRemoteConnection(environmentId);
      if (shouldAutoRetry(status) && mayDial(environmentId, status, false))
        planDial(environmentId, 0, false);
    }
    if (stopRecovery) schedule();
  });
  attempts.set(environmentId, { promise: run, token });
  return run;
}

/** Reconnects a machine for the user. When SSH needs a password, passphrase or
 * host-key decision, `signIn` hands over to Connections settings, which is
 * where those are answered. */
export async function reconnectRemoteMachine(
  environmentId: string,
  options: { signIn?: boolean } = {},
): Promise<ReconnectOutcome> {
  clearPause(environmentId);
  setRequested(environmentId, true);
  const pending = attempt(environmentId, true);
  // An attempt that replaced this one keeps the mark until it ends too.
  const result = await pending.finally(() => {
    if (!attempts.has(environmentId)) setRequested(environmentId, false);
  });
  if (
    !result.ok &&
    result.error !== SUPERSEDED_CONNECTION &&
    options.signIn &&
    needsSignIn(readRemoteConnection(environmentId).status)
  ) {
    const machine = knownRemoteMachine(environmentId);
    if (machine?.ssh) requestMachineReconnect(machine.id);
  }
  return result;
}

/** Cancels ownership of a quiet recovery, never an existing remote workload. */
export function cancelRemoteReconnect(environmentId: string) {
  invalidateConnection(environmentId);
  pauseConnectionRecovery(environmentId);
  paused.add(environmentId);
  // A pause outlives a bad moment, not the machine's absence: automatic recovery resumes by itself.
  clearTimeout(pauseTimers.get(environmentId));
  pauseTimers.set(
    environmentId,
    setTimeout(() => {
      pauseTimers.delete(environmentId);
      if (!paused.delete(environmentId)) return;
      resumeConnectionRecovery(environmentId);
      if (stopRecovery) schedule();
    }, PAUSE_RESUME_MS),
  );
  attempts.delete(environmentId);
  setReconnecting(environmentId, false);
  cancelDial(environmentId);
  setConnectionPhase(environmentId, "waiting");
}

// Automatic recovery ------------------------------------------------------

/** The next automatic dial of each down machine: its timer, and when it runs (monotonic clock). */
const planned = new Map<
  string,
  { timer: ReturnType<typeof setTimeout>; at: number; force: boolean }
>();
/** The latest automatic dial, so the next machine's starts apart from it. */
let lastDial: { environmentId: string; at: number } | undefined;
/** Automatic dials of different machines start at least this far apart: each starts ssh. */
const DIAL_SPACING_MS = 1_000;

function cancelDial(environmentId: string) {
  clearTimeout(planned.get(environmentId)?.timer);
  planned.delete(environmentId);
  setConnectionRetry(environmentId);
}

/** Plans the machine's next dial after `delay`, or as soon after it as no other machine's starts.
 * One time drives both the countdown label and the timer, so the label always names the moment
 * the attempt actually runs. */
function planDial(environmentId: string, delay: number, force: boolean) {
  cancelDial(environmentId);
  const now = monotonicNow();
  const others = [...planned.values()].map((dial) => dial.at);
  if (lastDial && lastDial.environmentId !== environmentId) others.push(lastDial.at);
  let at = now + delay;
  for (const other of others.sort((a, b) => a - b))
    if (Math.abs(other - at) < DIAL_SPACING_MS) at = other + DIAL_SPACING_MS;
  const wait = Math.round(at - now);
  setConnectionRetry(environmentId, Date.now() + wait);
  planned.set(environmentId, {
    timer: setTimeout(() => void retry(environmentId, force), wait),
    at,
    force,
  });
}

const retryCounts = new Map<string, number>();
/** When each machine was last seen connecting; its ladder restarts only once that lasted. */
const connectedAt = new Map<string, number>();
/** Quiet attempts at a `connection-blocked` machine since it last answered. */
const blockedRetryCounts = new Map<string, number>();
/** Machines whose automatic recovery the user stopped, until they reconnect or this wait ends. */
const paused = new Set<string>();
const pauseTimers = new Map<string, ReturnType<typeof setTimeout>>();
function clearPause(environmentId: string) {
  paused.delete(environmentId);
  clearTimeout(pauseTimers.get(environmentId));
  pauseTimers.delete(environmentId);
}
/** How long "Stop reconnecting" holds automatic recovery off. */
export const PAUSE_RESUME_MS = 10 * 60_000;
let stopRecovery: (() => void) | undefined;

/** Whether a machine may be dialed without the user asking, in view or not and whether or not the
 * window is visible. Never one that is off, paused, or whose identity or pairing was refused, and
 * nothing at all with automatic reconnecting off or while offline: timers then wait for the network
 * instead of spending attempts on an unchanged condition. A blocked machine gets a few
 * quiet attempts (fresh describes) before the user must press Reconnect. `force` (focus or a
 * network change) also re-checks the machine in use when it waits for a sign-in, because the key
 * may have been fixed outside the app; no attempt opens a prompt. */
function mayDial(environmentId: string, status: RemoteConnectionStatus, force: boolean): boolean {
  if (paused.has(environmentId) || !isAutomaticDialAllowed(environmentId)) return false;
  if (status === "connection-blocked")
    return (blockedRetryCounts.get(environmentId) ?? 0) < BLOCKED_RETRY_LIMIT;
  return (
    shouldAutoRetry(status) || (force && needsSignIn(status) && isMachineFocused(environmentId))
  );
}

/** A connection that stayed up long enough starts the next drop at the bottom
 * of the ladder; one that dropped again quickly keeps backing off. */
function trackStability(environmentId: string, status: string) {
  const since = connectedAt.get(environmentId);
  if (status === "connected") {
    if (since === undefined) connectedAt.set(environmentId, monotonicNow());
    return;
  }
  if (since === undefined) return;
  connectedAt.delete(environmentId);
  if (elapsedSince(since) >= AUTO_RETRY_STABLE_MS) retryCounts.delete(environmentId);
}

// A peer coming online generates no local network event. A bounded pinned
// describe can succeed while the previous SSH attempt is still timing out.
const directChecks = new Map<string, ReturnType<typeof setTimeout>>();
function watchDirect(environmentId: string) {
  const allowed = () => {
    const current = readRemoteConnection(environmentId).status;
    return (
      (current === "unreachable" || current === "host-not-running") &&
      isAutomaticDialAllowed(environmentId)
    );
  };
  if (!allowed()) {
    clearTimeout(directChecks.get(environmentId));
    directChecks.delete(environmentId);
    return;
  }
  if (directChecks.has(environmentId)) return;
  const machine = knownRemoteMachine(environmentId);
  if (!machine?.ssh || machine.localHost) return;
  const generation = captureConnectionGeneration(environmentId);
  const current = () =>
    directChecks.get(environmentId) === timer &&
    allowed() &&
    captureConnectionGeneration(environmentId) === generation;
  const timer = setTimeout(() => {
    if (!current()) return;
    const start = startHealthRequest();
    void invoke<DirectProbe | null>("remote_probe_direct", { machineId: machine.id, environmentId })
      .then((probe) => {
        if (!current() || !probe) return;
        if (probe.ready) {
          recordRemoteConnection(environmentId, undefined, start);
          recordFeatureHealth(environmentId, "host", true, generation);
          setConnectionPhase(environmentId, "ready");
          notifyRemoteRecovered(environmentId);
        } else {
          recordDirectProbe(environmentId, probe);
          directChecks.delete(environmentId);
          watchDirect(environmentId);
        }
      })
      .catch((reason: unknown) => {
        if (!current()) return;
        const failure = connectionOutcome(reason);
        if (failure.status === "identity-mismatch" || failure.status === "connection-blocked")
          recordRemoteConnection(environmentId, reason, start);
        else {
          directChecks.delete(environmentId);
          watchDirect(environmentId);
        }
      });
  }, 5000);
  directChecks.set(environmentId, timer);
}

function schedule() {
  for (const [environmentId, { status }] of listRemoteConnections()) {
    watchDirect(environmentId);
    trackStability(environmentId, status);
    const blocked = status === "connection-blocked";
    if (!blocked) blockedRetryCounts.delete(environmentId);
    const pending = planned.get(environmentId);
    if (!mayDial(environmentId, status, pending?.force === true)) {
      cancelDial(environmentId);
      continue;
    }
    if (pending || attempts.has(environmentId)) continue;
    const count = (blocked ? blockedRetryCounts : retryCounts).get(environmentId) ?? 0;
    const started = dialStarted.get(environmentId);
    const remaining =
      started === undefined ? AUTO_RETRY_MAX_MS : AUTO_RETRY_MAX_MS - elapsedSince(started);
    planDial(
      environmentId,
      Math.min(autoRetryDelay(count), Math.max(DIAL_SPACING_MS, remaining)),
      false,
    );
  }
}

async function retry(environmentId: string, force: boolean) {
  cancelDial(environmentId);
  const { status } = readRemoteConnection(environmentId);
  if (!mayDial(environmentId, status, force) || attempts.has(environmentId)) return;
  if (status === "connection-blocked")
    blockedRetryCounts.set(environmentId, (blockedRetryCounts.get(environmentId) ?? 0) + 1);
  retryCounts.set(environmentId, (retryCounts.get(environmentId) ?? 0) + 1);
  lastDial = { environmentId, at: monotonicNow() };
  // Only this coalesced coordinator bypasses the native failure cache. Ordinary
  // pollers retain that cache, so early scheduled retries actually dial once.
  await attempt(environmentId, true);
  schedule();
}

/** A focus, network or visibility re-check skips a machine attempted this recently,
 * so switching windows cannot repeat SSH logins. Cooldown doubles with consecutive failures
 * up to `AUTO_RETRY_MAX_MS`, so an offline machine is not re-dialed every 15 s while working
 * in other apps. A machine waiting for sign-in is re-checked at most every five minutes. */
const FORCED_RECHECK_MS = 15_000;
const SIGN_IN_RECHECK_MS = 5 * 60_000;

function forcedRecheckWait(environmentId: string, status: RemoteConnectionStatus): number {
  if (needsSignIn(status)) return SIGN_IN_RECHECK_MS;
  const failures = retryCounts.get(environmentId) ?? 0;
  if (failures <= 1) return FORCED_RECHECK_MS;
  return Math.min(AUTO_RETRY_MAX_MS, FORCED_RECHECK_MS * 2 ** Math.min(8, failures - 1));
}

/** `recent` false: the network came back or the setting was turned on, so a
 * recent failed attempt says nothing; only the sign-in wait still applies. */
function retryNow(recent = true) {
  const due = listRemoteConnections()
    .filter(([environmentId, { status }]) => {
      if (attempts.has(environmentId) || !mayDial(environmentId, status, true)) return false;
      const last = lastAttemptAt.get(environmentId);
      const wait = needsSignIn(status)
        ? SIGN_IN_RECHECK_MS
        : recent
          ? forcedRecheckWait(environmentId, status)
          : 0;
      // One attempted just now keeps its planned dial.
      return last === undefined || elapsedSince(last) >= wait;
    })
    .map(([environmentId]) => environmentId)
    .sort((a, b) => Number(isMachineFocused(b)) - Number(isMachineFocused(a)));
  // Their old times must not hold a place while the new ones are given out.
  due.forEach(cancelDial);
  for (const environmentId of due) planDial(environmentId, 0, true);
}
const retryOnFocus = () => retryNow();
/** The network returning or changing, or this computer waking, is new evidence, so the
 * ladder starts again from its shortest wait and a blocked machine gets its quiet attempts
 * again. A focus change or a window shown again is not: it re-checks within its cooldown and
 * keeps backoff. */
function wake() {
  retryCounts.clear();
  blockedRetryCounts.clear();
  for (const id of attempts.keys()) {
    if (isAutomaticDialAllowed(id)) pendingWake.add(id);
  }
  retryNow(false);
  schedule();
}
const retryOnline = () => wake();
const pauseOffline = () => schedule();

/** Sent by the desktop to every window when a machine's credential was saved again, by pairing it
 * or by completing its SSH setup in any of them. */
const MACHINE_PAIRED_EVENT = "remote-machine-paired";

/** What a window knew about a refused identity or sign-in was about the old credential. The
 * machine starts over, so recovery dials it here too. */
function startOverOncePaired(environmentId: string | undefined) {
  if (environmentId && blocksSending(readRemoteConnection(environmentId).status))
    resetRemoteConnection(environmentId);
}

/** Starts redialing every down machine in the background, once per app run: in view or not and
 * with the window hidden or not, with a jittered wait that doubles from about two seconds to at
 * most one minute, and at once when the window regains focus or this computer's network changes
 * or returns. Dials of different machines start apart. Nothing is dialed while the computer is
 * offline. Machines that need a password are left for the user to reconnect. Also starts
 * listening for tunnels that drop. None of the retrying happens while "Automatically reconnect"
 * is off. */
export function startRemoteAutoRecovery(): () => void {
  if (stopRecovery) return stopRecovery;
  startNativeDisabledMachinesSync();
  setRecoveryRunning(true);
  const onVisibility = () => {
    if (document.visibilityState !== "hidden") retryNow();
  };
  const unsubscribe = subscribeChanges(schedule);
  const stopInvalidation = subscribeConnectionInvalidated((environmentId) => {
    clearTimeout(directChecks.get(environmentId));
    directChecks.delete(environmentId);
    cancelDial(environmentId);
    retryCounts.delete(environmentId);
    connectedAt.delete(environmentId);
    blockedRetryCounts.delete(environmentId);
    lastAttemptAt.delete(environmentId);
    dialStarted.delete(environmentId);
    pendingWake.delete(environmentId);
    clearPause(environmentId);
    attempts.delete(environmentId);
    setReconnecting(environmentId, false);
  });
  // Turning the setting on tries machines that are down at once; turning it off
  // cancels the timers that are waiting.
  const unsubscribeSetting = subscribeRemoteAutoReconnect(() => {
    if (loadRemoteAutoReconnect()) retryNow(false);
    schedule();
  });
  const stopTunnelWatch = watchTunnelExits();
  const stopNetworkWatch = watchNetworkChanges(wake);
  const stopPairedWatch = listenWindow<{ environmentId?: string }>(
    MACHINE_PAIRED_EVENT,
    ({ payload }) => startOverOncePaired(payload?.environmentId),
  );
  const stopTurnOff = subscribeMachineTurnedOff((environmentId) => {
    closeTurnedOffMachine(environmentId);
    // Its last answer says nothing about it once it is turned on again.
    resetRemoteConnection(environmentId);
  });
  const stopSwitch = subscribeMachineSwitch(schedule);
  // Opening a down machine's project is new demand: dial it now unless an attempt just settled.
  // One nobody has asked anything yet is connected by its first read.
  const stopFocus = subscribeMachineFocused((environmentId) => {
    if (!listRemoteConnections().some(([known]) => known === environmentId)) return;
    const state = readRemoteConnection(environmentId);
    const last = lastAttemptAt.get(environmentId);
    const wait = forcedRecheckWait(environmentId, state.status);
    if (last === undefined || elapsedSince(last) >= wait) void retry(environmentId, true);
    schedule();
  });
  const stopAppForeground = subscribeAppForeground(retryOnFocus);
  window.addEventListener("online", retryOnline);
  window.addEventListener("offline", pauseOffline);
  document.addEventListener("visibilitychange", onVisibility);
  schedule();
  stopRecovery = () => {
    setRecoveryRunning(false);
    unsubscribe();
    stopInvalidation();
    unsubscribeSetting();
    stopTunnelWatch();
    stopNetworkWatch();
    stopPairedWatch();
    stopTurnOff();
    stopSwitch();
    stopFocus();
    stopAppForeground();
    window.removeEventListener("online", retryOnline);
    window.removeEventListener("offline", pauseOffline);
    document.removeEventListener("visibilitychange", onVisibility);
    planned.forEach((dial) => clearTimeout(dial.timer));
    planned.clear();
    directChecks.forEach((timer) => clearTimeout(timer));
    directChecks.clear();
    lastDial = undefined;
    retryCounts.clear();
    connectedAt.clear();
    blockedRetryCounts.clear();
    paused.clear();
    pauseTimers.forEach((timer) => clearTimeout(timer));
    pauseTimers.clear();
    for (const environmentId of attempts.keys()) invalidateConnection(environmentId);
    attempts.clear();
    reconnecting.clear();
    requested.clear();
    lastAttemptAt.clear();
    dialStarted.clear();
    pendingWake.clear();
    reconnectListeners.forEach((listener) => listener());
    stopRecovery = undefined;
  };
  return stopRecovery;
}
