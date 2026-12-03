import { isTauri } from "@tauri-apps/api/core";
import { subscribeWindowFocus } from "../../../platform/tauri/windowState";
import {
  systemPermissionsStatus,
  type SystemPermissionsReport,
} from "../../../platform/tauri/systemPermissions";

export type PermissionStatusSnapshot = {
  report: SystemPermissionsReport | undefined;
  loading: boolean;
  failed: boolean;
};

const INITIAL: PermissionStatusSnapshot = { report: undefined, loading: true, failed: false };
const SETUP_POLL_MS = 1000;

let snapshot = INITIAL;
let generation = 0;
let inFlight: { generation: number; done: Promise<void> } | undefined;
let subscribers = 0;
let setupWatchers = 0;
let watchingWindow = false;
let stale = true;
let timer: number | undefined;
const listeners = new Set<() => void>();

function publish(next: PermissionStatusSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

/**
 * Reads the whole OS permission report once. Focus and setup-poll reads join a
 * read that is still current; an explicit recheck (`force`) always starts a new
 * one so it cannot return a probe that began before the owner acted in the OS.
 * A failed read clears the report: a stale grant must never imply access.
 */
export function readPermissionStatus(force = false): Promise<void> {
  if (!force && !stale && inFlight && inFlight.generation === generation) return inFlight.done;
  stale = false;
  const request = ++generation;
  if (!snapshot.loading) publish({ ...snapshot, loading: true });
  const done = (async () => {
    try {
      const report = await systemPermissionsStatus();
      if (request === generation) publish({ report, loading: false, failed: false });
    } catch {
      if (request === generation) publish({ report: undefined, loading: false, failed: true });
    } finally {
      if (inFlight?.generation === request) inFlight = undefined;
    }
  })();
  inFlight = { generation: request, done };
  return done;
}

function readQuietly() {
  void readPermissionStatus();
}

function onFocus() {
  // Mark the cached report stale while no permission UI is open, without doing OS work.
  if (subscribers === 0) stale = true;
  else readQuietly();
}

/** A hidden window has nobody watching the grant poll (#603); the next show reads at once. */
function readWhileVisible() {
  if (!document.hidden) onFocus();
}

function sync() {
  const active = subscribers > 0;
  if (active && !watchingWindow) {
    watchingWindow = true;
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", readWhileVisible);
    // WKWebView can miss DOM focus; the native focus event keeps the cached grant from going stale.
    if (isTauri()) subscribeWindowFocus((focused) => focused && onFocus());
  }
  const polling = active && setupWatchers > 0;
  if (polling && timer === undefined) {
    timer = window.setInterval(readWhileVisible, SETUP_POLL_MS);
    readQuietly();
  } else if (!polling && timer !== undefined) {
    window.clearInterval(timer);
    timer = undefined;
  }
}

export function subscribePermissionStatus(listener: () => void) {
  listeners.add(listener);
  subscribers++;
  sync();
  if (subscribers === 1 && (stale || snapshot.failed)) readQuietly();
  return () => {
    listeners.delete(listener);
    subscribers--;
    sync();
  };
}

/** Polling runs only while at least one setup dialog watches for the grant. */
export function watchPermissionSetup() {
  setupWatchers++;
  sync();
  return () => {
    setupWatchers--;
    sync();
  };
}

export function getPermissionStatusSnapshot() {
  return snapshot;
}
