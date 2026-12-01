import { disconnectMachine } from "./connections";
import { clearUnsentEnvironment } from "./unsentMessageStore";

/**
 * Removes a computer the owner confirmed to remove, then the unsent messages of its chats, which
 * nothing here can open any more.
 */
export async function removeMachine(machine: { id: string; environmentId?: string }) {
  await disconnectMachine(machine.id);
  if (!machine.environmentId) return;
  await clearUnsentEnvironment(machine.environmentId).catch((error: unknown) =>
    console.warn("The unsent messages of a removed computer could not be deleted", error),
  );
}
