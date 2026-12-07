import { disconnectMachine } from "./connections";
import { ensureLocalHost } from "./localHost";
import { clearLocalHostMachine, localHostIdentity } from "./localHostState";
import { forgetDisabledMachine } from "./machineEnabled";
import { clearUnsentEnvironment } from "./unsentMessageStore";

/**
 * Removes a computer the owner confirmed to remove, then the unsent messages of its chats, which
 * nothing here can open any more. This computer's own link is created again at once, because
 * every local chat, draft and note goes through it; its messages stay.
 */
export async function removeMachine(machine: { id: string; environmentId?: string }) {
  const local = localHostIdentity()?.machineId === machine.id;
  await disconnectMachine(machine.id);
  // The same Host installation keeps its environment id, so a stale off switch would refuse it.
  if (machine.environmentId) forgetDisabledMachine(machine.environmentId);
  if (local) {
    clearLocalHostMachine();
    await ensureLocalHost().catch((error: unknown) =>
      console.warn("This computer's link could not be created again", error),
    );
    return;
  }
  if (!machine.environmentId) return;
  await clearUnsentEnvironment(machine.environmentId).catch((error: unknown) =>
    console.warn("The unsent messages of a removed computer could not be deleted", error),
  );
}
