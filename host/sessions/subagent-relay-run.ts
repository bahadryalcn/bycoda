import type { HostSession } from "../../src/features/connections/model/protocol";
import type {
  QueuedMessage,
  SessionMessageAuthor,
} from "../../src/features/sessions/model/session";
import { ProviderSessionChangedError } from "../../src/integrations/harness/core/providerSession";
import type { SessionQueues } from "./session-queue";
import { assertSubagentTarget } from "./subagent-message";

/**
 * The only provider session that may get this message, or undefined for a message without a
 * subagent target. `resets`: the turn starts a new provider conversation, which cannot reach it.
 */
export function relayProviderSession(
  author: SessionMessageAuthor | undefined,
  session: HostSession["session"],
  resets = false,
): string | undefined {
  if (author?.kind !== "subagent") return undefined;
  if (resets) throw new ProviderSessionChangedError();
  try {
    assertSubagentTarget(author, session);
  } catch (error) {
    throw new ProviderSessionChangedError(error instanceof Error ? error.message : String(error));
  }
  return author.address.providerSessionId;
}

/**
 * Queues a subagent message again whose run ended with `ProviderSessionChangedError`: nothing was
 * written. Call it before the run settles as failed, because that failure holds the queue with the
 * error as its reason. The row needs a new id: the first one's send has a receipt and would be
 * replayed without a turn. The id comes from the run, so a second call adds nothing.
 */
export async function requeueUnsentRelay(
  queues: Pick<SessionQueues, "park"> | undefined,
  { session, authorityGeneration }: HostSession,
  run: { runId: string; userBlockId?: string; failure: unknown },
): Promise<void> {
  if (!queues || !(run.failure instanceof ProviderSessionChangedError)) return;
  const block = session.blocks.find((entry) => entry.id === run.userBlockId);
  if (block?.author?.kind !== "subagent") return;
  const row: QueuedMessage = {
    id: `subagent_message_${run.runId}`,
    text: block.text,
    attachments: [],
    author: block.author,
    ...(authorityGeneration === undefined ? {} : { authorityGeneration }),
  };
  await queues.park(session.id, undefined, row);
}
