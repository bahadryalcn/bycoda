import { useSyncExternalStore } from "react";
import { t } from "../../../shared/i18n";
import {
  readEnvironmentAvailability,
  subscribeAvailability,
  type MachineUnavailableReason,
} from "./machineAvailability";
import { readMachineUpdates, subscribeMachineUpdates } from "./machineUpdates";
import { connectionOutcome, localizeConnectionReason } from "./remoteConnection";
import { classifyRemoteError, isHostRestartFailure } from "./remoteFailure";
import {
  expectedHostRestart,
  isAutomaticDialAllowed,
  readDirectProbe,
  readRemoteConnection,
  subscribeBackgroundPollingState,
  subscribeChanges,
} from "./remoteHealth";

export function directDetails(environmentId: string) {
  const probe = readDirectProbe(environmentId);
  if (!probe) return undefined;
  const lines = new Set<string>();
  for (const { route, outcome } of probe.attempts) {
    if (outcome === "foreign") lines.add(t("The home address is on another network."));
    else if (outcome === "identity")
      lines.add(t("The direct connection could not verify the Host’s identity."));
    else if (outcome === "verified")
      lines.add(t("The direct address answered, but the Host is not ready."));
    else if (route === "tailscale")
      lines.add(
        probe.tailscaleHere === false
          ? t("No Tailscale adapter detected on this computer. Check Tailscale here.")
          : t("Couldn’t reach the Host over Tailscale. Check Tailscale on both computers."),
      );
    else lines.add(t("The Host did not answer on the home network."));
  }
  return Array.from(lines).join(" ") || undefined;
}

export function useDirectDetails(environmentId: string) {
  const snapshot = () => readDirectProbe(environmentId);
  useSyncExternalStore(subscribeChanges, snapshot, snapshot);
  return directDetails(environmentId);
}

function updating(environmentId: string) {
  return (
    expectedHostRestart(environmentId) ||
    readMachineUpdates().some(
      (update) => update.environmentId === environmentId && update.state === "updating",
    )
  );
}
export function useExpectedRestart(environmentId: string) {
  const snapshot = () => expectedHostRestart(environmentId);
  useSyncExternalStore(subscribeChanges, snapshot, snapshot);
  useSyncExternalStore(subscribeMachineUpdates, readMachineUpdates, readMachineUpdates);
  return updating(environmentId);
}

/** Presentation only. Never use a saved query error to grant a read or retry a command. */
export type MachineIssue = {
  reason:
    | MachineUnavailableReason
    | "connection-blocked"
    | "host-key"
    | "updating"
    | "host-not-running";
  details?: string;
  retrying: boolean;
};

export function readMachineIssue(
  environmentId: string,
  failure?: unknown,
): MachineIssue | undefined {
  const gate = readEnvironmentAvailability(environmentId);
  if (!gate.available && (gate.reason === "turned-off" || gate.reason === "not-added"))
    return { reason: gate.reason, retrying: false };
  const live = readRemoteConnection(environmentId);
  const outcome = failure === undefined ? undefined : connectionOutcome(failure);
  const state = gate.available ? outcome : live;
  const details = state?.error ? localizeConnectionReason(state.error) : undefined;
  switch (state?.status) {
    case "identity-mismatch":
      return { reason: "pairing-refused", retrying: false, details };
    case "needs-auth":
      return { reason: "needs-sign-in", retrying: false, details };
    case "host-key":
    case "connection-blocked":
      return { reason: state.status, retrying: false, details };
  }
  if (failure !== undefined && classifyRemoteError(failure).kind === "disabled")
    return { reason: "turned-off", retrying: false };
  const retrying = isAutomaticDialAllowed(environmentId);
  if (updating(environmentId) || (gate.available && isHostRestartFailure(failure)))
    return { reason: "updating", retrying };
  if (state?.status === "host-not-running" || state?.status === "unreachable")
    return {
      reason: state.status === "unreachable" ? "offline" : state.status,
      retrying,
      details: [directDetails(environmentId), details].filter(Boolean).join(" ") || undefined,
    };
}

export function useMachineIssue(
  environmentId: string,
  failure?: unknown,
): MachineIssue | undefined {
  const availability = () => readEnvironmentAvailability(environmentId);
  const health = () => readRemoteConnection(environmentId);
  const retry = () => isAutomaticDialAllowed(environmentId);
  useSyncExternalStore(subscribeAvailability, availability, availability);
  useSyncExternalStore(subscribeAvailability, health, health);
  useSyncExternalStore(subscribeBackgroundPollingState, retry, retry);
  useDirectDetails(environmentId);
  useExpectedRestart(environmentId);
  return readMachineIssue(environmentId, failure);
}
