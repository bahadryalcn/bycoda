import { randomUUID } from "node:crypto";
import type { HostSession } from "../../src/features/connections/model/protocol";
import type {
  Block,
  QueuedMessage,
  SessionMessageAuthor,
} from "../../src/features/sessions/model/session";
import { ProviderSessionChangedError } from "../../src/integrations/harness/core/providerSession";
import { HostDomainRefusalError } from "../domains/context";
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
 *
 * A run the owner stopped stays stopped, so its message never comes back. Never rejects. Returns
 * the conversation, with a notice when the message could not be queued: its text is only there.
 */
export async function requeueUnsentRelay(
  queues: Pick<SessionQueues, "park"> | undefined,
  value: HostSession,
  run: { runId: string; userBlockId?: string; failure: unknown; stopped?: boolean },
): Promise<HostSession> {
  const { session, authorityGeneration } = value;
  if (!queues || run.stopped || !(run.failure instanceof ProviderSessionChangedError)) return value;
  const block = session.blocks.find((entry) => entry.id === run.userBlockId);
  if (block?.author?.kind !== "subagent") return value;
  const row: QueuedMessage = {
    id: `subagent_message_${run.runId}`,
    text: block.text,
    attachments: [],
    author: block.author,
    ...(authorityGeneration === undefined ? {} : { authorityGeneration }),
  };
  try {
    await queues.park(session.id, undefined, row);
    return value;
  } catch (error) {
    console.warn("Could not queue an unsent subagent message again:", error);
    const full = error instanceof HostDomainRefusalError && error.code === "QUEUE_FULL";
    const notice: Block = {
      id: randomUUID(),
      role: "system",
      notice: "error",
      text: full
        ? "The message for the subagent was not sent. It was not queued again because the queue is full. Its text is still in this chat."
        : "The message for the subagent was not sent and could not be queued again. Its text is still in this chat.",
      streaming: false,
    };
    return { ...value, session: { ...session, blocks: [...session.blocks, notice] } };
  }
}
