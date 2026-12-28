import { invoke } from "@tauri-apps/api/core";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import {
  cachedRemoteCapabilities,
  loadRemoteCapabilities,
  remoteRequest,
} from "../../connections/model/connections";
import type { RemoteMachine } from "../../connections/model/protocol";
import {
  subscribeHiddenGroupsChanges,
  subscribeLockRecordChanges,
} from "../../group-lock/model/groupLock";
import { subscribeProjectPathsChanged } from "../../projects/model/recents";
import { subscribeSessionAppearance } from "../../sessions/model/sessionAppearance";
import { isLocalSyncMachine } from "../../connections/model/localSync";
import {
  boundedDrain,
  CYCLE_INTERVAL_MS,
  isApplyingRemote,
  recordSyncStatus,
  startSyncLoop,
  SYNC_UNSUPPORTED_MESSAGE,
} from "./syncClient";
import { setLocalHostEnvironmentId } from "./syncProjects";
import { createSyncWindowOwner } from "./syncWindowOwner";
import { forgetRemovedPeerCheckpoints, forgetRemovedSyncMachines } from "./syncPeerState";
import { setRemoteOpenTargets } from "./syncRemoteProjects";
import {
  isBackgroundPollingSuspended,
  readRemoteConnection,
  subscribeRemoteRecovered,
} from "../../connections/public/remoteHealth";

export function collectSyncMachineIds(machines: readonly RemoteMachine[]): string[] {
  return machines.map((machine) => machine.id);
}

/** Older hosts don't know the sync methods and would answer "Unsupported host method". */
export function machineSupportsSync(capabilities: string[] | undefined): boolean {
  return !!capabilities?.includes("sync");
}

export { SYNC_UNSUPPORTED_MESSAGE };

/** Records why a machine is skipped, so the UI can say so instead of showing nothing. */
export function recordCapabilityStatus(
  machineId: string,
  capabilities: string[] | undefined,
): void {
  if (capabilities === undefined) {
    recordSyncStatus(machineId, {
      state: "unlinked",
      lastError: "Could not read the host's capabilities",
    });
  } else if (!machineSupportsSync(capabilities)) {
    recordSyncStatus(machineId, { state: "unsupported", lastError: SYNC_UNSUPPORTED_MESSAGE });
  }
}

export const UNSUPPORTED_RECHECK_MS = 5 * 60_000;
export const NUDGE_DEBOUNCE_MS = 500;

/** Whether a machine's capabilities must be (re)loaded: never seen, or
 * advertised without "sync" and not checked in the last few minutes. */
export function shouldLoadCapabilities(
  capabilities: string[] | undefined,
  lastCheckedAt: number | undefined,
  now: number,
): boolean {
  if (capabilities === undefined) return true;
  if (machineSupportsSync(capabilities)) return false;
  return lastCheckedAt === undefined || now - lastCheckedAt >= UNSUPPORTED_RECHECK_MS;
}

/** Trailing-edge debounce; `cancel` drops a pending call. */
export function createDebouncer(run: () => void, delayMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    trigger() {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, delayMs);
    },
    cancel() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** Forwards a library change event unless sync itself caused it: applying
 * host records (or capturing) rewrites local storage, and nudging on that
 * echo would start a new cycle after every cycle. */
export function createLocalChangeHandler(nudge: () => void): () => void {
  return () => {
    if (!isApplyingRemote()) nudge();
  };
}

/** Splits the saved machines into this desktop's own host (the one serving
 * its filesystem) and the machines another desktop's projects can be opened on. */
export function syncMachineRoles(machines: readonly RemoteMachine[]): {
  hostEnvironmentId?: string;
  openable: RemoteMachine[];
} {
  const hostEnvironmentId = machines.find(isLocalSyncMachine)?.environmentId;
  const seen = new Set<string>();
  const openable = machines.filter((machine) => {
    if (isLocalSyncMachine(machine) || machine.environmentId === hostEnvironmentId) return false;
    if (seen.has(machine.environmentId)) return false;
    seen.add(machine.environmentId);
    return true;
  });
  return { ...(hostEnvironmentId ? { hostEnvironmentId } : {}), openable };
}

function applyMachineRoles(machines: readonly RemoteMachine[]): void {
  const { hostEnvironmentId, openable } = syncMachineRoles(machines);
  if (hostEnvironmentId) setLocalHostEnvironmentId(hostEnvironmentId);
  setRemoteOpenTargets(
    openable.map((machine) => ({
      environmentId: machine.environmentId,
      name: machine.name,
      statFolders: (paths) =>
        remoteRequest(
          machine.id,
          "workspace.run",
          { command: "stat_files", args: { paths } },
          false,
          false,
          machine.environmentId,
        ),
      request: (method, params, userInitiated) =>
        remoteRequest(machine.id, method, params, false, userInitiated, machine.environmentId),
    })),
  );
}

const lastCapabilityCheck = new Map<string, number>();

async function syncCapableMachines(
  machines: readonly RemoteMachine[],
  explicit: boolean,
): Promise<RemoteMachine[]> {
  const checked = await Promise.all(
    machines.map(async (machine) => {
      let capabilities = cachedRemoteCapabilities(machine.environmentId);
      if (!explicit && isBackgroundPollingSuspended(machine.environmentId))
        return machineSupportsSync(capabilities) ? machine : undefined;
      const now = Date.now();
      if (shouldLoadCapabilities(capabilities, lastCapabilityCheck.get(machine.id), now)) {
        lastCapabilityCheck.set(machine.id, now);
        capabilities =
          (await loadRemoteCapabilities(machine.environmentId).catch(() => undefined)) ??
          capabilities;
      }
      recordCapabilityStatus(machine.id, capabilities);
      return machineSupportsSync(capabilities) ? machine : undefined;
    }),
  );
  return checked.filter((machine): machine is RemoteMachine => !!machine);
}

let started = false;

/**
 * Starts this desktop's side of project/group sync: links to a Bycoda
 * Host running on this same machine when there is one (a no-op most of the
 * time), then runs the sync loop against every saved machine whose host
 * advertises the "sync" capability. Safe to call more than once; only the
 * first call does anything.
 */
export function startAppSync(): () => void {
  if (started) return () => {};
  started = true;
  let machines: readonly RemoteMachine[] = [];
  let stopped = false;
  let refreshing: Promise<void> | undefined;
  let connecting: Promise<void> | undefined;
  // A machine refresh or local-host link only reads/links; a failure leaves the last known
  // machines untouched and is not a transport outcome. It blocks releasing the sync lock only
  // while its latest attempt failed during a native cycle start, and any later success of the
  // same operation clears it.
  const cycleStarts = 0;
  const uncertainAuxiliary = new Set<"machines" | "local-host">();
  // `attempt` resolves true when it completed, false when it was skipped after shutdown;
  // only a completed attempt clears the flag, a skipped one proves nothing.
  const trackAuxiliary = (
    name: "machines" | "local-host",
    startedCycles: number,
    attempt: Promise<boolean>,
  ): Promise<void> =>
    attempt.then(
      (completed) => {
        if (completed) uncertainAuxiliary.delete(name);
      },
      () => {
        if (cycleStarts !== startedCycles) uncertainAuxiliary.add(name);
      },
    );
  const refreshMachines = (explicit = false): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (refreshing) return refreshing;
    refreshing = trackAuxiliary(
      "machines",
      cycleStarts,
      invoke<RemoteMachine[]>("remote_machines")
        .then(async (value) => {
          if (stopped) return undefined;
          const all = Array.isArray(value) ? value : [];
          applyMachineRoles(all);
          try {
            const savedIds = all.map((machine) => machine.id);
            forgetRemovedSyncMachines(savedIds);
            await forgetRemovedPeerCheckpoints(savedIds);
          } catch (error) {
            // Cleanup only frees storage; sync goes on with the leftovers.
            console.warn("Could not forget removed machines' sync state", error);
          }
          if (stopped) return undefined;
          return syncCapableMachines(all, explicit);
        })
        .then((value) => {
          if (stopped || !value) return false;
          machines = value;
          return true;
        }),
    ).finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  };
  const ownership = createSyncWindowOwner(() => onOnline());
  const loop = startSyncLoop(
    () => collectSyncMachineIds(machines),
    (machineId, cycleId) => (method, params) =>
      remoteRequest(machineId, method, params, false, false, undefined, cycleId),
    (machineId) => machines.find((machine) => machine.id === machineId)?.environmentId,
    ownership.isOwner,
    async () => {
      if (refreshing) await refreshing;
      await refreshMachines(true);
    },
    undefined,
    undefined,
  );
  // A host that was not up yet at launch is linked on a later refresh.
  let localLinked = false;
  const connectLocalHost = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (connecting) return connecting;
    connecting = trackAuxiliary(
      "local-host",
      cycleStarts,
      invoke<unknown>("local_host_connect").then((machine) => {
        if (machine) localLinked = true;
        return true;
      }),
    ).finally(() => {
      connecting = undefined;
    });
    return connecting;
  };
  const nudger = createDebouncer(() => loop.nudge(), NUDGE_DEBOUNCE_MS);
  const channel = (() => {
    try {
      return typeof BroadcastChannel === "undefined"
        ? undefined
        : new BroadcastChannel("bycoda-library-sync");
    } catch {
      return undefined;
    }
  })();
  const onLocalChange = createLocalChangeHandler(() => {
    nudger.trigger();
    channel?.postMessage("changed");
  });
  if (channel)
    channel.onmessage = (event) => {
      if (event.data === "changed" && ownership.isOwner()) nudger.trigger();
    };
  const unsubscribePaths = subscribeProjectPathsChanged(onLocalChange);
  const unsubscribeLock = subscribeLockRecordChanges(onLocalChange);
  const unsubscribeHiddenGroups = subscribeHiddenGroupsChanges(onLocalChange);
  const unsubscribeSessionAppearance = subscribeSessionAppearance(onLocalChange);
  const wake = (catchUp: boolean) => {
    if (stopped || !ownership.isOwner()) return;
    const before = machines;
    return (
      localLinked ? refreshMachines() : connectLocalHost().then(() => refreshMachines())
    ).then(() => {
      // The loop already catches up on show. A new peer needs a follow-up round.
      if (
        catchUp &&
        !stopped &&
        machines.some(
          (machine) =>
            !before.some(
              (prior) => prior.id === machine.id && prior.environmentId === machine.environmentId,
            ),
        )
      )
        loop.nudge();
    });
  };
  const onOnline = () => {
    void wake(false)
      ?.then(() => {
        if (!stopped) loop.nudge();
      })
      .catch((error: unknown) => console.warn("Sync inventory refresh failed", error));
  };
  const unsubscribeRecovered = subscribeRemoteRecovered(() => {
    if (!ownership.isOwner()) return;
    void refreshMachines().then(() => {
      if (stopped) return;
      for (const machine of machines) {
        if (readRemoteConnection(machine.environmentId).status === "connected")
          loop.recover(machine.id);
      }
    });
  });
  window.addEventListener("online", onOnline);
  const inventoryPolling = startForegroundPolling(wake, CYCLE_INTERVAL_MS, { immediate: false });
  return () => {
    started = false;
    stopped = true;
    // Bounded: a machine refresh or local-host link that never answers must not hold teardown;
    // ownership then stays held, as for any other outcome that is not proven.
    const drain = boundedDrain(
      Promise.all([
        loop.stop(),
        refreshing ?? Promise.resolve(),
        connecting ?? Promise.resolve(),
      ]).then(
        ([settled]) => settled && uncertainAuxiliary.size === 0,
        () => false,
      ),
    );
    ownership.stop(drain);
    channel?.close();
    nudger.cancel();
    unsubscribePaths();
    unsubscribeLock();
    unsubscribeHiddenGroups();
    unsubscribeSessionAppearance();
    unsubscribeRecovered();
    window.removeEventListener("online", onOnline);
    inventoryPolling.stop();
  };
}
