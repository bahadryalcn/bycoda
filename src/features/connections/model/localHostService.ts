import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import type { RemoteMachine } from "./protocol";
import { localHostIdentity } from "./localHostState";
import { announceRemoteRecovery, notifyRemoteRecovered } from "./remoteHealth";

/** `stopped` requires evidence the host is down; failed health checks are `unknown`. */
export type LocalHostState = "absent" | "running" | "starting" | "stopped" | "updating" | "unknown";

const POLL_MS = 15_000;

/** Starts this computer's stopped host and lets every view reload from it.
 * Rejects with the host's reason when it could not be started. */
export async function startLocalHost(): Promise<void> {
  const machine = await invoke<RemoteMachine | null>("local_host_start");
  publishLocalHostStarted();
  notifyRemoteRecovered(machine?.environmentId);
}

/** The owner's "Reconnect" after this computer's Host revoked its link: pairs again through the
 * local launcher, then lets every view reload. Never called on its own; rejects with the reason
 * when this is not the local link or the Host did not issue a pairing. */
export async function reconnectLocalHost(machine: RemoteMachine): Promise<RemoteMachine> {
  const repaired = await invoke<RemoteMachine>("local_host_reconnect", { machineId: machine.id });
  // The environment can change when the new pairing reaches another Host.
  for (const environmentId of new Set([machine.environmentId, repaired.environmentId]))
    notifyRemoteRecovered(environmentId);
  return repaired;
}

type LocalHostListener = (state: LocalHostState | undefined) => void;

// One poller serves every consumer. It runs only while the document is visible and
// refreshes at once when it becomes visible again.
const localHostListeners = new Set<LocalHostListener>();
let localHostCurrent: LocalHostState | undefined;
let localHostPrevious: LocalHostState | undefined;
let stopLocalHostPolling: (() => void) | undefined;
let localHostSession = 0;

function publishLocalHost(next: LocalHostState | undefined) {
  if (localHostCurrent === next) return;
  localHostCurrent = next;
  for (const listener of localHostListeners) listener(next);
}

function loadLocalHost(): Promise<void> {
  const session = localHostSession;
  return invoke<{ state: LocalHostState } | null>("local_host_status").then(
    (status) => {
      if (session !== localHostSession) return;
      const next = status?.state;
      if (!next) {
        localHostPrevious = undefined;
        publishLocalHost(undefined);
        return;
      }
      if (next !== "stopped" || localHostPrevious === "stopped") publishLocalHost(next);
      // Wake this Host's views once its lifecycle endpoint answers again. Their next
      // authenticated read still has to verify the connection and data.
      const recovered =
        next === "running" &&
        (localHostPrevious === "updating" ||
          localHostPrevious === "stopped" ||
          localHostPrevious === "starting");
      localHostPrevious = next;
      const environmentId = localHostIdentity()?.environmentId;
      if (recovered && environmentId) announceRemoteRecovery(environmentId);
    },
    () => {
      if (session !== localHostSession) return;
      localHostPrevious = undefined;
      publishLocalHost(undefined);
    },
  );
}

/** A successful start is the freshest evidence: every consumer leaves `stopped` at once instead of
 * at the next tick, then the real status is read. A host that dies again afterwards is reported
 * like any outage (`previous` is `running`, so two agreeing polls show it again). */
function publishLocalHostStarted() {
  if (!localHostListeners.size) return;
  // A poll already in flight predates the start and must not republish `stopped`.
  localHostSession++;
  localHostPrevious = "running";
  publishLocalHost("running");
  void loadLocalHost().catch((error: unknown) => console.warn("Local host refresh failed", error));
}

function subscribeLocalHost(listener: LocalHostListener): () => void {
  localHostListeners.add(listener);
  if (localHostCurrent !== undefined) listener(localHostCurrent);
  stopLocalHostPolling ??= startForegroundPolling(loadLocalHost, POLL_MS, { urgent: true }).stop;
  return () => {
    if (!localHostListeners.delete(listener) || localHostListeners.size) return;
    stopLocalHostPolling?.();
    stopLocalHostPolling = undefined;
    // Results still in flight belong to the ended session and are ignored.
    localHostSession++;
    localHostCurrent = undefined;
    localHostPrevious = undefined;
  };
}

/** This computer's host state. A host restarting itself is briefly silent, so
 * `stopped` is reported only after two polls in a row agree. */
export function useLocalHostState(): LocalHostState | undefined {
  const [state, setState] = useState<LocalHostState>();
  useEffect(() => subscribeLocalHost(setState), []);
  return state;
}
