import { createHash } from "node:crypto";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { writtenByAgent } from "../../src/features/sessions/model/agentText";
import { executionUserIndex } from "../../src/features/sessions/model/executionTurn";
import { startsWithCommand } from "../../src/features/sessions/model/hostWorkModes";
import { consumeOperatorCommand } from "../../src/features/sessions/model/operatorCommand";
import {
  RUNTIME_MODES,
  type RuntimeMode,
  type SessionMessageAuthor,
} from "../../src/features/sessions/model/session";
import { t } from "../../src/shared/i18n/core";
import { trimMessage } from "../../src/shared/lib/text/trimMessage";
import { HostDomainRefusalError } from "../domains/context";
import { ownedByOtherWork } from "../sessions/session-owner";
import type { HostStore } from "../store";

/**
 * Operator is the owner's approval for one run, for a closed list of actions. It exists only in
 * this Host's memory, so no transcript, branch, import, handoff, copy or restart can carry it.
 */

type Store = Pick<HostStore, "db">;

const refusal = (message: string) =>
  new HostDomainRefusalError("COMMAND_INVALID", "validation", false, message);

const OPERATOR_CONTEXT = [
  "<bycoda_app>",
  "The owner turned on Operator for this turn only. It ends with the turn, or earlier if a message from an agent joins it.",
  "Find and read other conversations in this project with sessions.list and sessions.read. Read sessions.configuration, then use sessions.message to continue one. Use projects.organization.patch for session folders.",
  "Operator skips the owner's approval only for a message to a conversation whose access is not higher than this one's, and for session folder changes. Everything else asks as usual. If an approval is requested or refused, do not look for a way around it.",
  "Keep the requestId of each change, and never repeat an uncertain one under a new id. To get a reply, read the other conversation again.",
  "</bycoda_app>",
].join("\n");

/** Whether the text starts with an Operator command. A steer with one waits for its own turn. */
export const isOperatorMessage = (text: string): boolean => consumeOperatorCommand(text).matched;

/**
 * Reads the owner's Operator command. Call it only with text the owner wrote. Throws before
 * anything is written when Operator cannot run here, so its text is never sent as a prompt.
 */
export async function readOperatorMessage(
  store: Store,
  value: HostSession,
  text: string,
  intent: string | undefined,
): Promise<{ text: string; context: string } | undefined> {
  const command = consumeOperatorCommand(text);
  if (!command.matched) return undefined;
  if (intent !== undefined && intent !== "default")
    throw refusal(t("Use Operator in a regular message, without Plan or Orchestrator."));
  // The added context would become part of a command like `/review` or `/goal`.
  if (startsWithCommand(command.text))
    throw refusal(t("Operator does not take another command. Remove it and send again."));
  if (await ownedByOtherWork(store, value))
    throw refusal(t("Operator works only in your own chats."));
  return {
    // Crews are read from this text. Indented code must stay code.
    text: trimMessage(command.text) || "Explain what you can do in bycoda with Operator.",
    context: OPERATOR_CONTEXT,
  };
}

/** The run that has Operator in each conversation of one Host. */
const runs = new WeakMap<object, Map<string, string>>();

/** Call for every new run. A run without the owner's Operator message ends the earlier grant. */
export function beginOperatorRun(
  store: object,
  sessionId: string,
  runId: string | undefined,
  granted: boolean,
): void {
  if (!granted || !runId) return endOperatorRun(store, sessionId);
  let granting = runs.get(store);
  if (!granting) runs.set(store, (granting = new Map()));
  granting.set(sessionId, runId);
}

/** Call before anything the owner did not write joins a run, and when a run ends. */
export function endOperatorRun(store: object, sessionId: string): void {
  runs.get(store)?.delete(sessionId);
}

const hasOperator = (store: object, value: HostSession): boolean =>
  value.status === "running" &&
  value.runId !== undefined &&
  runs.get(store)?.get(value.session.id) === value.runId &&
  !agentTextInRun(value.session.blocks);

/**
 * Whether a saved message of the current run holds an agent's text. This backs up
 * `endOperatorRun`. It can only end the approval, never give it.
 */
function agentTextInRun(blocks: HostSession["session"]["blocks"]): boolean {
  // A saved draft is not part of the run. A steer that is still being delivered counts.
  const sent = blocks.filter((block) => !block.draft || block.followUpDelivery);
  return sent
    .slice(Math.max(0, executionUserIndex(sent)))
    .some((block) => block.role === "user" && writtenByAgent(block));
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

const rank = (mode: unknown) => RUNTIME_MODES.indexOf(mode as RuntimeMode);

const limitKey = (sessionId: string, senderId: string, operationId: string) =>
  `operator-message:${createHash("sha256")
    .update(JSON.stringify([sessionId, senderId, operationId]))
    .digest("hex")}`;

/**
 * Whether Operator answers the approval for this exact operation. The list is closed, so a new
 * action keeps its approval. Every check of the operation itself still runs. Anything uncertain
 * is not covered, and the owner is asked.
 */
export async function operatorCovers(
  store: Store,
  operation: { action: string; input: Record<string, unknown> },
  source: HostSession,
  session: (id: string) => Promise<HostSession>,
): Promise<boolean> {
  if (!hasOperator(store, source) || (await ownedByOtherWork(store, source))) return false;
  const { action, input } = operation;
  if (action === "projects.organization.patch") {
    const change = input.change as { kind?: unknown } | null | undefined;
    if (typeof change?.kind !== "string" || !FOLDER_CHANGES.has(change.kind)) return false;
  } else if (action !== "sessions.message" || !(await limitMessage(store, input, source, session)))
    return false;
  // A message from an agent may have joined the run while this waited.
  return hasOperator(store, await session(source.session.id));
}

/**
 * Saves the target's access before its message is queued. The message can wait for a long time,
 * and `assertOperatorLimit` holds it if the access is higher when it is sent.
 */
async function limitMessage(
  store: Store,
  input: Record<string, unknown>,
  source: HostSession,
  session: (id: string) => Promise<HostSession>,
): Promise<boolean> {
  const { sessionId, requestId } = input;
  if (typeof sessionId !== "string" || typeof requestId !== "string") return false;
  const target = await session(sessionId).catch(() => undefined);
  if (
    !target ||
    target.projectId !== source.projectId ||
    target.revision !== input.expectedRevision ||
    (await ownedByOtherWork(store, target))
  )
    return false;
  const access = target.session.runtimeMode;
  if (rank(access) < 0 || rank(access) > rank(source.session.runtimeMode)) return false;
  // shortcut: limits are never pruned (one short row per message), prune them with old receipts if they add up
  const saved = await store.db
    .prepare("INSERT OR IGNORE INTO metadata(key,value) VALUES(?,?)")
    .run(limitKey(sessionId, source.session.id, requestId), access);
  // An earlier limit for the same request may be higher, so the owner decides.
  return Number(saved.changes) === 1;
}

/**
 * Refuses a message that Operator approved if the conversation now has more access than it had
 * then. Every path that gives an agent's message to a provider must call it: in the transaction
 * that starts a run, and before a steer is written. Access cannot change while a run is active.
 */
export async function assertOperatorLimit(
  store: Store,
  sessionId: string,
  access: RuntimeMode,
  author: SessionMessageAuthor | undefined,
): Promise<void> {
  if (author?.kind !== "conversation" || !author.operationId) return;
  const limit = await store.db
    .prepare("SELECT value FROM metadata WHERE key=?")
    .get(limitKey(sessionId, author.id, author.operationId));
  if (!limit) return;
  const allowed = rank(limit.value);
  if (allowed < 0 || rank(access) < 0 || rank(access) > allowed)
    throw refusal(
      t(
        "This chat's access is now higher than when Operator approved this message. Lower the access, or remove the message.",
      ),
    );
}
