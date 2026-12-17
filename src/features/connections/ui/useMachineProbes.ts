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
} from "../model/remoteHealth";
import { REMOTE_PROVIDERS, type HostDescriptor, type RemoteMachine } from "../model/protocol";

import type { MachineProbeResult } from "../model/machineSummary";

/** What this page's own check learned about a machine. */
export type MachineProbe = MachineProbeResult;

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
    const check = async () => {
      const disabled = new Set(loadDisabledMachines());
      await Promise.all(
        machinesRef.current.map(async (machine) => {
          // A machine the owner turned off, or whose background polling is suspended, is not contacted.
          if (
            disabled.has(machine.environmentId) ||
            isBackgroundPollingSuspended(machine.environmentId)
          ) {
            suspendedEnvironments.add(machine.environmentId);
            return;
          }
          suspendedEnvironments.delete(machine.environmentId);
          let label: MachineProbe = "connected";
          try {
            const host = await remoteRequest<HostDescriptor>(machine.id, "environment.describe", {
              supportedProviders: REMOTE_PROVIDERS,
            });
            if (host.environmentId !== machine.environmentId)
              throw new Error("Host identity changed. Add this machine again before continuing.");
            if (disposed) return;
            recordRemoteCapabilities(host.environmentId, host.capabilities);
            // The project rail shows the same machine; keep both in step.
            reportRemoteMachineStatus(machine.id, true);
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
            // A busy or slow Host (for example while this computer builds) is not
            // offline: keep the last status and check again on the next round.
            if (disposed || classifyRemoteError(reason).kind === "temporary") return;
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
    const polling = startForegroundPolling(check, 10_000, { urgent: true });
    const stopPollingState = subscribeBackgroundPollingState(() => {
      if (disposed) return;
      let resumed = false;
      for (const machine of machinesRef.current) {
        if (isBackgroundPollingSuspended(machine.environmentId)) {
          suspendedEnvironments.add(machine.environmentId);
        } else if (suspendedEnvironments.delete(machine.environmentId)) {
          resumed = true;
        }
      }
      if (resumed) polling.refresh();
    });
    return () => {
      disposed = true;
      stopPollingState();
      polling.stop();
    };
  }, [signature, busy]);
  return { status, setStatus, needsUpdate, versions };
}
