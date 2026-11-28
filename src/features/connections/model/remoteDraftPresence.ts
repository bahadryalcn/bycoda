import { remoteMachinesAdvertising, remoteRequest, remoteSessionFor } from "./connections";
import { isMachineEnabled } from "./machineEnabled";
import { environmentForMachine } from "./remoteLifecycle";
import { readRemoteConnection } from "./remoteHealth";
import { hostSessionBinding } from "./sessionExecutionBinding";

/** Hosts that mark list rows whose draft any paired device reported. */
export const DRAFT_PRESENCE_LIST_CAPABILITY = "drafts.presence.list.v1";
/** A confirmed snapshot is sent again this often, matching the local report's heartbeat. */
const RESEND_MS = 30_000;

/**
 * The Host session ids behind local tabs holding unsent composer text. A tab of another
 * machine's conversation keeps its draft here, keyed by the tab; its Host only knows the
 * session id it is bound to.
 */
export function boundDraftSessionIds(
  shellIds: readonly string[],
  bound: (shellId: string) => readonly string[] = (shellId) => {
    const ids: string[] = [];
    const remote = remoteSessionFor(shellId);
    if (remote) ids.push(remote);
    try {
      const binding = hostSessionBinding({ id: shellId });
      if (binding) ids.push(binding.sessionId);
    } catch {
      // An owner record still loading: the next report includes it.
    }
    return ids;
  },
): string[] {
  return [...new Set(shellIds.flatMap(bound))].sort();
}

type RemoteDraftReportDeps = {
  machines: () => { id: string }[];
  /** Connected and turned on here: a down or off machine is never dialed. */
  reachable: (machine: { id: string }) => boolean;
  send: (machineId: string, report: { clientId: string; sessionIds: string[] }) => Promise<unknown>;
  now: () => number;
};

const defaults: RemoteDraftReportDeps = {
  machines: () => remoteMachinesAdvertising(DRAFT_PRESENCE_LIST_CAPABILITY),
  reachable: ({ id }) => {
    const environmentId = environmentForMachine(id);
    return (
      environmentId !== undefined &&
      isMachineEnabled(environmentId) &&
      readRemoteConnection(environmentId).status === "connected"
    );
  },
  send: (machineId, report) =>
    remoteRequest(machineId, "drafts.presence.report", { ...report, complete: true }),
  now: Date.now,
};

/**
 * Tells every connected Host which of its conversations hold text typed here and not sent,
 * so its lists (and every other device reading them) show Draft. Each Host gets the whole
 * set; ids of another Host's sessions match nothing there. A machine that is unreachable
 * or refuses is asked again with the next change or heartbeat.
 */
export function createRemoteDraftReporter(deps: RemoteDraftReportDeps = defaults) {
  const sent = new Map<string, { ids: string; at: number }>();
  return async (clientId: string, sessionIds: readonly string[]): Promise<void> => {
    const ids = [...new Set(sessionIds)].sort();
    const key = JSON.stringify(ids);
    const now = deps.now();
    await Promise.all(
      deps.machines().map(async (machine) => {
        if (!deps.reachable(machine)) {
          sent.delete(machine.id);
          return;
        }
        const previous = sent.get(machine.id);
        if (previous?.ids === key && now - previous.at < RESEND_MS) return;
        try {
          await deps.send(machine.id, { clientId, sessionIds: ids });
          sent.set(machine.id, { ids: key, at: now });
        } catch {
          sent.delete(machine.id);
        }
      }),
    );
  };
}
