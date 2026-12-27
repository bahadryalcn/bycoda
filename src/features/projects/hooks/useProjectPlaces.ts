import { useT } from "../../../shared/i18n";
import { machineLabel, useRemoteMachines } from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import {
  useMachineReasons,
  type MachineUnavailableReason,
} from "../../connections/public/machineAvailability";
import { parseRemotePath } from "../../connections/public/remoteProjects";

type Place = {
  /** Heading of the project's computer; names its state while it cannot be asked anything. */
  heading: string;
  /** The computer's name, for search. */
  computer: string;
  /** Why the project's computer cannot be asked anything right now. */
  unavailable?: string;
};

/**
 * The computers of a list of projects, for lists that show more than one: this computer first, then
 * the connected ones in their saved order. `grouped` says the list needs headings at all, and
 * `ordered` holds the paths with each computer's projects together, otherwise in the given order.
 */
export function useProjectPlaces(paths: readonly string[], enabled = true) {
  const t = useT();
  const environments: string[] = [];
  for (const path of enabled ? paths : []) {
    const environmentId = parseRemotePath(path)?.environmentId;
    if (environmentId && !environments.includes(environmentId)) environments.push(environmentId);
  }
  const { machines } = useRemoteMachines(environments.length > 0);
  const reasons = useMachineReasons(environments);

  const reasonText = (reason: MachineUnavailableReason, name: string) => {
    switch (reason) {
      case "not-added":
        return t("This computer is no longer available in Settings → Devices & sharing.");
      case "pairing-refused":
        return t(
          "The machine no longer accepts this computer. Pair them again in Settings → Devices & sharing.",
        );
      case "needs-sign-in":
        return t(
          "The machine needs you to sign in again. Open Settings → Devices & sharing to reconnect.",
        );
      case "turned-off":
        return t(
          "The machine is turned off on this computer. Turn it on in Settings → Devices & sharing.",
        );
      case "offline":
        return t("{p0} is offline.", { p0: name });
    }
  };
  const here = t("This computer");
  const local: Place = { heading: here, computer: here };
  const remote = new Map<string, Place>();
  const ranks = new Map<string, number>();
  environments.forEach((id, index) => {
    const position = machines.findIndex((machine) => machine.environmentId === id);
    const machine = machines[position];
    if (machine && isLocalSyncMachine(machine)) {
      remote.set(id, local);
      ranks.set(id, 0);
      return;
    }
    const computer = machine ? machineLabel(machines, machine) : t("Remote computer");
    const reason = reasons[index];
    ranks.set(id, machine ? position + 1 : machines.length + 1 + index);
    remote.set(
      id,
      reason
        ? {
            heading: `${computer}, ${reason === "offline" ? t("Offline") : t("Unavailable")}`,
            computer,
            unavailable: reasonText(reason, computer),
          }
        : { heading: computer, computer },
    );
  });
  const placeOf = (path: string): Place =>
    remote.get(parseRemotePath(path)?.environmentId ?? "") ?? local;
  const rankOf = (path: string) => ranks.get(parseRemotePath(path)?.environmentId ?? "") ?? 0;
  const ordered = [...paths].sort((a, b) => rankOf(a) - rankOf(b));
  return {
    ordered,
    placeOf,
    grouped:
      new Set(paths.map((path) => placeOf(path).heading)).size > 1 ||
      [...remote.values()].some((place) => place.unavailable),
  };
}
