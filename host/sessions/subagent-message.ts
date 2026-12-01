import type { HostSession } from "../../src/features/connections/model/protocol";
import type {
  QueuedMessage,
  SessionMessageAuthor,
} from "../../src/features/sessions/model/session";
import {
  subagentMessageAuthor,
  subagentRelayBlock,
  subagentRelayBlockText,
  subagentRelayPrompt,
  type SubagentMessageAuthor,
} from "../../src/features/sessions/model/subagentRelay";
import type {
  SubagentMessageParams,
  SubagentMessageResult,
} from "../../src/shared/model/host-contracts/subagent-message";
import { t } from "../../src/shared/i18n/core";
import { CREW_MANAGED_SESSION_MESSAGE, crewManagedSession } from "../crews/crew-managed-session";
import { HostDomainRefusalError } from "../domains/context";
import type { HostEngine } from "../engine";
import type { SessionQueues } from "./session-queue";

/** Nothing was added or sent. */
const refuse = (message: string) =>
  new HostDomainRefusalError("CONTEXT_CHANGED", "conflict", false, message);

/** The author stamp for this block's subagent, refused unless the conversation can reach it. */
function requireTarget(
  session: HostSession["session"],
  blockId: string,
  agentId: string,
): SubagentMessageAuthor {
  const block = session.blocks.find((entry) => entry.id === blockId);
  if (!block) throw refuse("This subagent is no longer in the conversation.");
  const reason = subagentRelayBlock(session, block);
  if (reason) throw refuse(subagentRelayBlockText(reason, t));
  const author = subagentMessageAuthor(block);
  if (!author || author.address.id !== agentId)
    throw refuse("This subagent changed. Open it again before sending.");
  return author;
}

/**
 * Checks a queued request again right before it is sent. The owner may have rewound the
 * conversation or changed its provider while it waited, and another main agent must not get it.
 */
export function assertSubagentTarget(
  author: SessionMessageAuthor | undefined,
  session: HostSession["session"],
): void {
  if (author?.kind === "subagent") requireTarget(session, author.blockId, author.address.id);
}

/**
 * Adds the owner's message for a provider subagent to the parent's queue, as a request the Host
 * wrote. The row and its receipt are saved together, so a repeated request adds nothing. In a
 * running turn the row also steers that turn; otherwise it runs in its place in the queue.
 */
export async function sendSubagentMessage(
  params: SubagentMessageParams,
  ports: {
    engine: Pick<HostEngine, "store" | "supportsSteer" | "command">;
    queues: Pick<SessionQueues, "get" | "park">;
    authorize: () => Promise<void>;
  },
): Promise<SubagentMessageResult> {
  const { engine, queues, authorize } = ports;
  const { store } = engine;
  const { sessionId, messageId, text } = params;
  if (!text.trim()) throw refuse("Write a message first.");
  const scope = `subagent-message:${sessionId}`;
  const rowId = `subagent_message_${messageId}`;
  await authorize();
  const { result, added } = await store.transaction(async () => {
    await authorize();
    const previous = await store.workspaceReceipt<SubagentMessageResult>(scope, messageId, params, {
      admit: true,
    });
    if (previous) return { result: previous, added: undefined };
    const target = await store.session(sessionId);
    if (target.archived) throw refuse("Session is archived");
    const crew = await crewManagedSession(store, sessionId);
    // The owner may write to a crew's coordinator, but not to its members.
    if (crew && crew.role !== "coordinator") throw refuse(CREW_MANAGED_SESSION_MESSAGE);
    if (
      target.managedBy ||
      target.session.managedBy ||
      target.session.orchestrationLeadId ||
      target.session.inboxAsk
    )
      throw refuse("This conversation requires its existing work owner.");
    const author = requireTarget(target.session, params.blockId, params.agentId);
    await store.assertAuthority(sessionId, target.authorityGeneration);
    const row: QueuedMessage = {
      id: rowId,
      text: subagentRelayPrompt(author, text),
      attachments: [],
      author,
      ...(target.authorityGeneration === undefined
        ? {}
        : { authorityGeneration: target.authorityGeneration }),
    };
    await queues.park(sessionId, undefined, row);
    const queue = await queues.get(sessionId);
    const saved: SubagentMessageResult = {
      messageId,
      state: queue.status === "paused" ? "held" : "queued",
    };
    await store.saveWorkspaceReceipt(scope, messageId, params, saved);
    await authorize();
    return { result: saved, added: { target, row, revision: queue.revision } };
  }, "critical");
  if (added) await steerRow(added, engine);
  return result;
}

/** Lets the saved row join the turn that runs now. If it cannot, it stays queued in its place. */
async function steerRow(
  { target, row, revision }: { target: HostSession; row: QueuedMessage; revision: number },
  engine: Pick<HostEngine, "supportsSteer" | "command">,
): Promise<void> {
  const { session, status, runId } = target;
  if (status !== "running" || !runId || !engine.supportsSteer(session.harness as never)) return;
  try {
    await engine.command(
      {
        type: "steer",
        commandId: `${row.id}:steer`,
        sessionId: session.id,
        runId,
        text: row.text,
        ...(row.authorityGeneration === undefined
          ? {}
          : { authorityGeneration: row.authorityGeneration }),
        // Marks the row above instead of adding one; the engine keeps the row's author.
        queued: { id: row.id, clientId: "host:subagent-message", revision },
      },
      undefined,
      { ownerClient: true },
    );
  } catch (error) {
    console.info(`A subagent message stays queued: ${String(error)}`);
  }
}
