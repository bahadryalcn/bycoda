import { useEffect, useRef, useState } from "react";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import { classifyRemoteError } from "../model/remoteFailure";
import {
  recordRemoteCapabilities,
  remoteRequest,
  reportRemoteMachineStatus,
} from "../model/connections";
import { loadDisabledMachines } from "../model/machineEnabled";
import {
  isBackgroundPollingSuspended,
  subscribeBackgroundPollingState,
  subscribeRemoteRecovered,
} from "../model/remoteHealth";
import { REMOTE_PROVIDERS, type HostDescriptor, type RemoteMachine } from "../model/protocol";

import type { MachineProbeResult } from "../model/machineSummary";

/** What this page's own check learned about a machine. */
export type MachineProbe = MachineProbeResult;

const PROBE_INTERVAL_MS = 10_000;
const PROBE_BACKOFF_MAX_MS = 60_000;

/** Checks enabled machines while Settings is visible and no setup job runs. */
export function useMachineProbes(machines: RemoteMachine[], busy: boolean) {
  const [status, setStatus] = useState<Record<string, MachineProbe>>({});
  const [needsUpdate, setNeedsUpdate] = useState<Record<string, boolean>>({});
  /** The build each machine reported (`environment.describe`), polled with the status. */
  const [versions, setVersions] = useState<Record<string, string | undefined>>({});
  const machinesRef = useRef(machines);
  machinesRef.current = machines;
  const signature = machines.map((machine) => `${machine.id}:${machine.environmentId}`).join("|");
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync the machine status timer with Settings visibility and setup activity.
  useEffect(() => {
    if (!signature || busy) return;
    let disposed = false;
    const suspendedEnvironments = new Set<string>();
    const resumedEnvironments = new Set<string>();
    const backoff = new Map<string, { failures: number; skipTicks: number }>();
    const check = async (wake: boolean) => {
      const disabled = new Set(loadDisabledMachines());
      await Promise.all(
        machinesRef.current.map(async (machine) => {
          // A machine the owner turned off, or whose background polling is suspended, is not contacted.
          if (
            disabled.has(machine.environmentId) ||
            isBackgroundPollingSuspended(machine.environmentId)
          ) {
            suspendedEnvironments.add(machine.environmentId);
            backoff.delete(machine.id);
            return;
          }
          suspendedEnvironments.delete(machine.environmentId);
          const resumed = resumedEnvironments.delete(machine.environmentId);
          const state = backoff.get(machine.id);
          if (!resumed && state && state.skipTicks > 0) {
            // Focus/visibility wakes do not bypass failure backoff; periodic ticks count it down.
            if (!wake) state.skipTicks--;
            return;
          }
          let label: MachineProbe = "connected";
          try {
            const host = await remoteRequest<HostDescriptor>(machine.id, "environment.describe", {
              supportedProviders: REMOTE_PROVIDERS,
            });
            if (host.environmentId !== machine.environmentId)
              throw new Error("Host identity changed. Add this machine again before continuing.");
            if (disposed) return;
            backoff.delete(machine.id);
            recordRemoteCapabilities(host.environmentId, host.capabilities);
            // The project rail shows the same machine; keep both in step.
            reportRemoteMachineStatus(machine.id, true, undefined, host);
            if (!host.providers.length) label = "provider";
            const update =
              !host.capabilities?.includes("workspace.run") ||
              !host.capabilities?.includes("git.worktreeCreate");
            if (update) label = "update";
            if (!disposed)
              setVersions((current) =>
                current[machine.id] === host.buildIdentity?.buildId
                  ? current
                  : { ...current, [machine.id]: host.buildIdentity?.buildId },
              );
            if (!disposed)
              setNeedsUpdate((current) =>
                current[machine.id] === update ? current : { ...current, [machine.id]: update },
              );
          } catch (reason) {
            if (disposed) return;
            const failures = Math.min(4, (backoff.get(machine.id)?.failures ?? 0) + 1);
            const delayMs = Math.min(PROBE_BACKOFF_MAX_MS, PROBE_INTERVAL_MS * 2 ** failures);
            backoff.set(machine.id, {
              failures,
              skipTicks: Math.max(1, Math.ceil(delayMs / PROBE_INTERVAL_MS) - 1),
            });
            // A busy or slow Host (for example while this computer builds) is not
            // offline: keep the last status and back off before probing again.
            if (classifyRemoteError(reason).kind === "temporary") return;
            label = "offline";
            reportRemoteMachineStatus(machine.id, false, reason);
          }
          if (!disposed)
            setStatus((current) =>
              current[machine.id] === label ? current : { ...current, [machine.id]: label },
            );
        }),
      );
    };
    const polling = startForegroundPolling(check, PROBE_INTERVAL_MS);
    const resumeEnvironment = (environmentId?: string) => {
      let resumed = false;
      for (const machine of machinesRef.current) {
        if (environmentId && machine.environmentId !== environmentId) continue;
        if (isBackgroundPollingSuspended(machine.environmentId)) continue;
        if (backoff.delete(machine.id) || suspendedEnvironments.delete(machine.environmentId)) {
          resumedEnvironments.add(machine.environmentId);
          resumed = true;
        }
      }
      if (resumed) polling.refresh();
    };
    const stopRecovered = subscribeRemoteRecovered((environmentId) => {
      if (!disposed) resumeEnvironment(environmentId);
    });
    const stopPollingState = subscribeBackgroundPollingState(() => {
      if (disposed) return;
      let resumed = false;
      for (const machine of machinesRef.current) {
        if (isBackgroundPollingSuspended(machine.environmentId)) {
          suspendedEnvironments.add(machine.environmentId);
          backoff.delete(machine.id);
        } else if (suspendedEnvironments.delete(machine.environmentId)) {
          backoff.delete(machine.id);
          resumedEnvironments.add(machine.environmentId);
          resumed = true;
        }
      }
      if (resumed) polling.refresh();
    });
    return () => {
      disposed = true;
      stopRecovered();
      stopPollingState();
      polling.stop();
    };
  }, [signature, busy]);
  return { status, setStatus, needsUpdate, versions };
}
