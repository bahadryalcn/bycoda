import { useSyncExternalStore } from "react";
import { buildIdentity } from "../../../shared/model/build-info";
import {
  loadRemoteAutoReconnect,
  subscribeRemoteAutoReconnect,
} from "../../settings/public/settings";
import type { ComputerHealth } from "../model/deviceStatus";
import { loadDisabledMachines, subscribeDisabledMachines } from "../model/machineEnabled";
import type { MachineProbeResult } from "../model/machineSummary";
import type { RemoteMachine } from "../model/protocol";
import type { RemoteConnectionState } from "../model/remoteConnection";
import { readRemoteConnection, subscribeChanges } from "../model/remoteHealth";

/** What is known about each computer's connection now, by saved machine id. */
export function useComputerHealth(
  machines: readonly RemoteMachine[],
  probed: Readonly<Record<string, MachineProbeResult>>,
  versions: Readonly<Record<string, string | undefined>>,
): Record<string, ComputerHealth> {
  // Strings, so a change of an unrelated machine keeps the snapshot.
  const disabled = useSyncExternalStore(subscribeDisabledMachines, () =>
    JSON.stringify(loadDisabledMachines()),
  );
  const connections = useSyncExternalStore(subscribeChanges, () =>
    JSON.stringify(machines.map((machine) => readRemoteConnection(machine.environmentId))),
  );
  const autoReconnect = useSyncExternalStore(subscribeRemoteAutoReconnect, loadRemoteAutoReconnect);
  const disabledIds = JSON.parse(disabled) as string[];
  const states = JSON.parse(connections) as RemoteConnectionState[];
  return Object.fromEntries(
    machines.map((machine, index) => {
      const version = versions[machine.id];
      return [
        machine.id,
        {
          enabled: !disabledIds.includes(machine.environmentId),
          connection: states[index]!,
          autoReconnect,
          probed: probed[machine.id],
          version: version === buildIdentity?.buildId ? undefined : version,
        },
      ];
    }),
  );
}
