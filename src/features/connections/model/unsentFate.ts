import type { CommandReceipt } from "./protocol";
import { readDurableRemoteCommand, readDurableRemoteEntry } from "./remoteOutbox";
import type { OptimisticTurn } from "./remoteSessionTypes";
import { commandMessageId } from "./unsentMessages";
import type { UnsentFate } from "./unsentMessageStore";

/**
 * Finds out whether an unsent message's id was used, in the outbox first and then on its Host. A
 * check that fails rejects: it proves nothing, so nothing may be sent. A refused message needs no
 * Host check, because its refusal is the Host's answer.
 */
export async function unsentFate(input: {
  project: string;
  environmentId: string;
  /** Null while the chat does not exist. */
  sessionId: string | null;
  shellId: string;
  turn: OptimisticTurn;
  status: (commandId: string) => Promise<CommandReceipt | null>;
}): Promise<UnsentFate> {
  const { project, environmentId, sessionId, shellId, turn } = input;
  const own = await readDurableRemoteEntry(project, environmentId, turn.commandId);
  if (own.entry) return "pending";
  // A new chat's first message waits under the id of the request that creates the chat.
  const { command } = await readDurableRemoteCommand(project, environmentId, sessionId, shellId);
  if (command) {
    const { entry } = await readDurableRemoteEntry(project, environmentId, command.commandId);
    if (commandMessageId(command, entry?.followup) === turn.commandId) return "pending";
  }
  if (turn.refused) return "unused";
  if (await input.status(turn.commandId)) return "sent";
  // The outbox finished this id, but the Host does not know it: nothing proves either outcome.
  return own.record.resolved ? "unclear" : "unused";
}
