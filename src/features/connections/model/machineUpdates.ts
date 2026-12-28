import { invoke } from "@tauri-apps/api/core";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { withTimeout } from "../../../shared/lib/withTimeout";
import { createStore } from "../../../shared/lib/store";
import { toast } from "../../../shared/ui/ToastRegion";
import { describeRemoteHost, refreshRemoteMachines } from "./connections";
import { isMachineEnabled } from "./machineEnabled";
import type { RemoteMachine, SshSetup } from "./protocol";
import { sanitizeConnectionError } from "./remoteConnection";
import { notifyRemoteRecovered, subscribeRemoteRecovered } from "./remoteHealth";
import { isNewerVersion } from "./versionOrder";

/**
 * The app, its Host and the Hosts of the connected computers carry one version. Confirming an app
 * update therefore also approves the others: this computer's Host (recorded natively) and every
 * computer reached over SSH, which the new app updates once it runs.
 */
const KEY = "bycoda.machineUpdates.v1";
const CALL_DEADLINE_MS = 8_000;
const POLL_MS = 1_000;
/** Another connection setup holds the one SSH job; look again after it had time to finish. */
const RETRY_MS = 30_000;
const SSH_JOB_BUSY = "Another SSH connection is being set up";
/** That computer is already being updated, by its own app or from a third computer. */
const OTHER_INSTALL_BUSY = "Another host installation is running";

type PendingUpdates = { version: string; environmentIds: string[] };

export type MachineUpdateState = "waiting" | "updating" | "updated" | "offline" | "failed";
export type MachineUpdate = {
  environmentId: string;
  name: string;
  state: MachineUpdateState;
} & MachineUpdateFailure;
type MachineUpdateFailure = {
  /** Why it failed, in the words of the setup. */
  error?: string;
  /** It asked for a password or a host key, which only the owner answers in Settings. */
  needsSignIn?: boolean;
};

class SignInNeededError extends Error {}

const store = createStore();
const NONE: readonly MachineUpdate[] = [];
/** The computers of the update that runs now, or that ended since the app opened. */
let updates = NONE;
let active: { version: string; wake: () => void } | undefined;

export const subscribeMachineUpdates = store.subscribe;
export const readMachineUpdates = () => updates;

export function setMachineUpdates(next: readonly MachineUpdate[]): void {
  updates = next;
  store.notify();
}

function setState(
  environmentId: string,
  state: MachineUpdateState,
  failure?: MachineUpdateFailure,
): void {
  setMachineUpdates(
    updates.map((entry) =>
      entry.environmentId === environmentId
        ? { environmentId, name: entry.name, state, ...failure }
        : entry,
    ),
  );
}

function readPending(): PendingUpdates | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "null") as PendingUpdates | null;
    if (typeof value?.version !== "string" || !Array.isArray(value.environmentIds)) return;
    return {
      version: value.version,
      environmentIds: value.environmentIds.filter((id) => typeof id === "string"),
    };
  } catch {
    return undefined;
  }
}

function writePending(value: PendingUpdates | undefined): void {
  try {
    if (value?.environmentIds.length) localStorage.setItem(KEY, JSON.stringify(value));
    else localStorage.removeItem(KEY);
  } catch {
    /* Without storage the computers keep their own Update Host button. */
  }
}

function settle(environmentId: string): void {
  const pending = readPending();
  if (!pending) return;
  writePending({
    ...pending,
    environmentIds: pending.environmentIds.filter((id) => id !== environmentId),
  });
}

/** Computers an app update also updates: only SSH can install a Host there. */
export function updatesWithApp(machine: RemoteMachine): boolean {
  return !machine.localHost && !!machine.ssh && isMachineEnabled(machine.environmentId);
}

/** Call once the owner confirmed the app update, before the app restarts into `version`. */
export async function approveHostUpdates(version: string): Promise<void> {
  const [approved, machines] = await Promise.allSettled([
    withTimeout(
      invoke("local_host_approve_release", { version }),
      CALL_DEADLINE_MS,
      "Host update approval",
    ),
    withTimeout(invoke<RemoteMachine[]>("remote_machines"), CALL_DEADLINE_MS, "Update machines"),
  ]);
  // Neither failure stops the app update: the Host then asks, as it does for other updates.
  if (approved.status === "rejected")
    console.warn("Could not record the Host update approval", approved.reason);
  if (machines.status === "rejected") {
    console.warn("Could not list the computers to update", machines.reason);
    return;
  }
  writePending({
    version,
    environmentIds: [
      ...new Set(machines.value.filter(updatesWithApp).map((machine) => machine.environmentId)),
    ],
  });
}

/** Runs one update without a person: a job that asks for a password or host key is given up. */
async function updateHost(machine: RemoteMachine): Promise<SshSetup> {
  const jobId = await invoke<string>("remote_ssh_reconnect", {
    machineId: machine.id,
    upgrade: true,
  });
  let failures = 0;
  for (;;) {
    try {
      const job = await withTimeout(
        invoke<SshSetup>("remote_ssh_poll", { jobId }),
        CALL_DEADLINE_MS,
        "Host update status",
      );
      failures = 0;
      if (job.done) return job;
      if (job.prompt) {
        await invoke("remote_ssh_cancel", { jobId });
        throw new SignInNeededError(job.prompt.message);
      }
    } catch (reason) {
      // One missed status says nothing about the job; it keeps running natively.
      if (reason instanceof SignInNeededError || ++failures > 3) throw reason;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/** Updates one computer and returns how that ended; `waiting` and `offline` are tried again. */
async function updateMachine(
  machine: RemoteMachine,
  version: string,
): Promise<{ state: MachineUpdateState } & MachineUpdateFailure> {
  try {
    const host = await describeRemoteHost(machine, { maxAgeMs: 0 });
    // Never replace the same or a newer Host: its own app may have updated it first.
    const installed = host.buildIdentity?.version;
    if (installed && !isNewerVersion(version, installed)) return { state: "updated" };
  } catch {
    return { state: "offline" }; // Its return starts another try.
  }
  setState(machine.environmentId, "updating");
  try {
    const job = await updateHost(machine);
    if (job.error) throw new Error(job.error);
    refreshRemoteMachines();
    notifyRemoteRecovered(machine.environmentId);
    return { state: "updated" };
  } catch (reason) {
    const detail = errorText(reason);
    if (detail.includes(SSH_JOB_BUSY) || detail.includes(OTHER_INSTALL_BUSY))
      return { state: "waiting" };
    return {
      state: "failed",
      error: sanitizeConnectionError(detail),
      ...(reason instanceof SignInNeededError ? { needsSignIn: true } : {}),
    };
  }
}

/** Tries a computer again that could not be updated. */
export function retryMachineUpdate(environmentId: string): void {
  if (!active) return;
  const { version, wake } = active;
  const pending = readPending();
  const environmentIds = pending?.version === version ? pending.environmentIds : [];
  writePending({ version, environmentIds: [...new Set([...environmentIds, environmentId])] });
  setState(environmentId, "waiting");
  wake();
}

/** Forgets the finished updates once the owner has seen them. */
export function dismissMachineUpdates(): void {
  setMachineUpdates(
    updates.filter((entry) => entry.state === "waiting" || entry.state === "updating"),
  );
}

/**
 * Updates the computers approved with the update to `version`, one after another. A computer that
 * is off or unreachable is updated when it comes back. Returns the stop function.
 */
export function startMachineUpdates(version: string): () => void {
  let stopped = false;
  let running = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    const pending = readPending();
    if (!pending || stopped) return;
    if (pending.version !== version) {
      // Approved for another release: one still to come waits for it, an older one is void.
      if (!isNewerVersion(pending.version, version)) writePending(undefined);
      return;
    }
    const machines = await withTimeout(
      invoke<RemoteMachine[]>("remote_machines"),
      CALL_DEADLINE_MS,
      "Update machines",
    );
    const known = new Map(updates.map((entry) => [entry.environmentId, entry]));
    for (const environmentId of pending.environmentIds) {
      const machine = machines.find((entry) => entry.environmentId === environmentId);
      if (machine)
        known.set(environmentId, {
          environmentId,
          name: machine.name,
          state: known.get(environmentId)?.state ?? "waiting",
        });
      else known.delete(environmentId);
    }
    setMachineUpdates([...known.values()]);
    let replaced = false;
    for (const environmentId of pending.environmentIds) {
      if (stopped) return;
      const routes = machines.filter((entry) => entry.environmentId === environmentId);
      const machine = routes.find(updatesWithApp);
      if (!machine) {
        // Removed computers are done; a turned-off one waits until it is on again.
        if (!routes.length) settle(environmentId);
        else setState(environmentId, "offline");
        continue;
      }
      const { state, ...failure } = await updateMachine(machine, version);
      setState(environmentId, state, failure);
      if (state === "updated" || state === "failed") settle(environmentId);
      replaced ||= state === "updated";
    }
    // One message for the whole update; a failure stays visible beside Settings instead.
    if (replaced && updates.every((entry) => entry.state === "updated"))
      toast.show({
        id: "machine-updates",
        tone: "success",
        message: t("All computers are on version {p0}.", { p0: version }),
      });
  };
  const wake = () => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    clearTimeout(timer);
    void run()
      .catch((reason: unknown) => console.warn("Could not update the connected computers", reason))
      .finally(() => {
        running = false;
        if (stopped || readPending()?.version !== version) return;
        timer = setTimeout(wake, again ? 0 : RETRY_MS);
        again = false;
      });
  };
  const unsubscribe = subscribeRemoteRecovered(wake);
  const own = { version, wake };
  active = own;
  wake();
  return () => {
    stopped = true;
    if (active === own) active = undefined;
    clearTimeout(timer);
    unsubscribe();
  };
}
