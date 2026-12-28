import { remoteMachineFor, remoteRequest } from "./connections";
import { parseRemotePath } from "./remoteProjects";

const offsets = new Map<string, Promise<number>>();

async function measure(environmentId: string, sessionId: string): Promise<number> {
  const machine = await remoteMachineFor(environmentId);
  if (!machine) throw new Error("This computer is not connected.");
  const sentAt = Date.now();
  // Of a Host's replies this passive read is the one that says what time it is there.
  const { hostTime } = await remoteRequest<{ hostTime?: number }>(
    machine.id,
    "sessions.queue.get",
    { sessionId, clientId: "desktop:clock", leaseAware: true },
  );
  return hostTime === undefined ? 0 : hostTime - (sentAt + Date.now()) / 2;
}

/**
 * How far the clock of the project's Host is ahead of this computer's, measured once per app
 * start. `sessionId` is any conversation of that Host. This computer's own Host has its clock.
 */
export function hostClockOffset(project: string, sessionId: string): Promise<number> {
  const environmentId = parseRemotePath(project)?.environmentId;
  if (!environmentId) return Promise.resolve(0);
  const known = offsets.get(environmentId);
  if (known) return known;
  const offset = measure(environmentId, sessionId);
  offsets.set(environmentId, offset);
  // The next caller asks again.
  offset.catch(() => offsets.delete(environmentId));
  return offset;
}

export function resetHostClocksForTests(): void {
  offsets.clear();
}
