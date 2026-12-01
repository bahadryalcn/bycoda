import type { HostSession } from "../../src/features/connections/model/protocol";
import { consumeOperatorCommand } from "../../src/features/sessions/model/operatorCommand";
import { RUNTIME_MODES, type Block } from "../../src/features/sessions/model/session";

/** What the owner's Operator message asks for, and what the provider reads after it. */
export type OperatorMessage = { text: string; context: string };

const OPERATOR_CONTEXT = [
  "<bycoda_app>",
  "The owner turned on Operator for this conversation. It stays on for later turns.",
  "Use the Conversation Tools of this conversation: sessions.list and sessions.read to find and read other conversations in this project, sessions.configuration and then sessions.message to continue one, sessions.draft to save an unsent message, agents.delegate to start a child conversation, workspaces.prepare for a worktree, projects.organization.patch for session folders, and the notes tools for notes.",
  "Operator skips the owner's approval only for those session, worktree and folder changes. A message to a conversation with more access than this one still needs approval, and so does everything else, including computer use, publishing, merging and account changes.",
  "Keep the requestId of each change, and never repeat an uncertain one under a new id. To get a reply, read the other conversation again.",
  "</bycoda_app>",
].join("\n");

/**
 * Reads a leading Operator command. Call it only with text the owner wrote: a message from an
 * agent, an automation or a notice never turns Operator on.
 */
export function readOperatorMessage(text: string): OperatorMessage | undefined {
  const command = consumeOperatorCommand(text);
  if (!command.matched) return undefined;
  return {
    text: command.text.trim() || "Explain what you can do in bycoda with Operator.",
    context: OPERATOR_CONTEXT,
  };
}

/** Why this conversation cannot use Operator, checked before the message is accepted. */
export function operatorRefusal(
  value: Pick<HostSession, "managedBy"> & {
    session: Pick<HostSession["session"], "orchestrationLeadId" | "inboxAsk">;
  },
  intent: string | undefined,
): string | undefined {
  if (value.managedBy || value.session.orchestrationLeadId || value.session.inboxAsk)
    return "Operator works only in your own conversations. Your message was not sent.";
  if (intent !== undefined && intent !== "default")
    return "Use Operator in a regular message, without Plan or Orchestrator. Your message was not sent.";
  return undefined;
}

/**
 * The Host writes `bycoda` only on a message the owner sent with the command. The text is not
 * read here: another agent could write the same words.
 */
const turnsOperatorOn = (block: Block) =>
  block.role === "user" &&
  block.bycoda === true &&
  !block.draft &&
  !block.internal &&
  !block.author;

/** On from the owner's command until a rewind or a clear removes that message. */
export function operatorEnabled(blocks: readonly Block[]): boolean {
  return blocks.some(turnsOperatorOn);
}

const FOLDER_CHANGES = new Set([
  "folderCreate",
  "folderName",
  "folderMove",
  "folderOrder",
  "sessionMove",
  "folderSessions",
  "sessionOrder",
]);

const rank = (mode: string) => RUNTIME_MODES.indexOf(mode as (typeof RUNTIME_MODES)[number]);

type Source = Pick<HostSession, "projectId" | "managedBy"> & {
  session: Pick<
    HostSession["session"],
    "blocks" | "runtimeMode" | "orchestrationLeadId" | "inboxAsk"
  >;
};

/**
 * Whether Operator answers the approval for this exact operation. The list is closed, so a new
 * management action keeps its approval. Every check of the operation itself still runs.
 */
export async function operatorCovers(
  operation: { action: string; input: Record<string, unknown> },
  source: Source,
  target: (sessionId: string) => Promise<HostSession>,
): Promise<boolean> {
  if (!operatorEnabled(source.session.blocks) || operatorRefusal(source, undefined)) return false;
  // A plan turn investigates. It changes nothing without the owner. A steer joins the turn and
  // carries no intent of its own, so the message that started the turn decides.
  const turn = source.session.blocks.findLast(
    (block) => block.role === "user" && !block.draft && !block.continuationOf,
  );
  if (turn?.intent === "plan") return false;
  const { action, input } = operation;
  if (action === "projects.organization.patch") {
    const change = input.change as { kind?: unknown } | null | undefined;
    return typeof change?.kind === "string" && FOLDER_CHANGES.has(change.kind);
  }
  if (action === "workspaces.prepare" || action === "sessions.draft") return true;
  if (action !== "sessions.message" || typeof input.sessionId !== "string") return false;
  const other = await target(input.sessionId).catch(() => undefined);
  if (!other || other.projectId !== source.projectId) return false;
  // The send requires this same revision, so the access checked here is the access it runs with.
  if (other.revision !== input.expectedRevision) return false;
  const own = rank(source.session.runtimeMode);
  const theirs = rank(other.session.runtimeMode);
  return own >= 0 && theirs >= 0 && theirs <= own;
}
