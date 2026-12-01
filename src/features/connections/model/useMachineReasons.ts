import { useSyncExternalStore } from "react";
import {
  readMachineAvailability,
  subscribeAvailability,
  type MachineUnavailableReason,
} from "./machineAvailability";
import { remotePath } from "./remoteProjects";

const subscribeNothing = () => () => undefined;

/** `useMachineAvailability` for several machines: each one's reason, or "" while it can be asked. */
export function useMachineReasons(
  environments: readonly string[],
): readonly (MachineUnavailableReason | "")[] {
  // A primitive snapshot stays identical while no outcome changed.
  const read = () =>
    environments
      .map((id) => {
        const state = readMachineAvailability(remotePath(id, "/"));
        return state.available ? "" : state.reason;
      })
      .join(",");
  return useSyncExternalStore(
    environments.length ? subscribeAvailability : subscribeNothing,
    read,
    read,
  ).split(",") as (MachineUnavailableReason | "")[];
}
