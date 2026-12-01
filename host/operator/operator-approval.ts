import type { HostSession } from "../../src/features/connections/model/protocol";
import { startsWithCommand } from "../../src/features/sessions/model/hostWorkModes";
import { ownedByOtherWork } from "../sessions/session-owner";
import type { HostStore } from "../store";
import { hasOperator } from "./operator-grant";
import { saveOperatorLimit } from "./operator-limit";

type Store = Pick<HostStore, "db">;
type ReadSession = (id: string) => Promise<HostSession>;

const FOLDER_CHANGES = new Set([
  "folderCreate",
  "folderName",
  "folderMove",
  "folderOrder",
  "sessionMove",
  "folderSessions",
  "sessionOrder",
]);

/** How to check again that Operator still covers an operation, by the exact input it approved. */
const approvals = new WeakMap<object, () => Promise<boolean>>();

/**
 * Whether Operator answers the approval for this exact operation. `principal` must be the object
 * the Host created for this request. The list is closed, so a new action keeps its approval.
 * Every check of the operation itself still runs. Anything uncertain is not covered, and the
 * owner is asked.
 */
export async function operatorCovers(
  store: Store,
  operation: { action: string; input: Record<string, unknown> },
  principal: object,
  source: HostSession,
  session: ReadSession,
): Promise<boolean> {
  if (!hasOperator(store, source, principal) || (await ownedByOtherWork(store, source)))
    return false;
  const { action, input } = operation;
  if (action === "projects.organization.patch") {
    const change = input.change as { kind?: unknown } | null | undefined;
    if (typeof change?.kind !== "string" || !FOLDER_CHANGES.has(change.kind)) return false;
  } else if (action !== "sessions.message" || !(await limitMessage(store, input, source, session)))
    return false;
  // The run may have stopped, or an agent's message may have joined it, while this waited.
  const still = async () => hasOperator(store, await session(source.session.id), principal);
  if (!(await still())) return false;
  approvals.set(input, still);
  return true;
}

/**
 * The check for carrying out an operation. If Operator approved it, Operator must still be on at
 * every step: when the message is queued, and when the desktop takes a folder change.
 */
export function withOperatorApproval(
  input: object,
  authorized: () => Promise<boolean>,
): () => Promise<boolean> {
  const still = approvals.get(input);
  return still ? async () => (await authorized()) && (await still()) : authorized;
}

async function limitMessage(
  store: Store,
  input: Record<string, unknown>,
  source: HostSession,
  session: ReadSession,
): Promise<boolean> {
  const { sessionId, requestId, text } = input;
  if (typeof sessionId !== "string" || typeof requestId !== "string" || typeof text !== "string")
    return false;
  // It is only ever sent as text, but the owner decides on anything that looks like a command.
  if (startsWithCommand(text)) return false;
  const target = await session(sessionId).catch(() => undefined);
  if (
    !target ||
    target.projectId !== source.projectId ||
    target.revision !== input.expectedRevision ||
    (await ownedByOtherWork(store, target))
  )
    return false;
  return saveOperatorLimit(store, source.session, target.session, requestId);
}
