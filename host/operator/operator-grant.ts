import type { HostSession } from "../../src/features/connections/model/protocol";
import { writtenByAgent } from "../../src/features/sessions/model/agentText";
import { executionUserIndex } from "../../src/features/sessions/model/executionTurn";
import { sessionCaller } from "../sessions/session-caller";

/**
 * Which run has Operator in each conversation of one Host. It exists only in this Host's memory,
 * so no transcript, branch, import, handoff, copy or restart can carry it.
 */
const grants = new WeakMap<object, Map<string, string>>();

/** Call for every new run. A run without the owner's Operator message ends the earlier grant. */
export function beginOperatorRun(
  store: object,
  sessionId: string,
  runId: string | undefined,
  granted: boolean,
): void {
  if (!granted || !runId) {
    endOperatorRun(store, sessionId);
    return;
  }
  let sessions = grants.get(store);
  if (!sessions) grants.set(store, (sessions = new Map()));
  sessions.set(sessionId, runId);
}

/**
 * Ends the grant at once, without storage or a provider, so it stays ended if the rest of a Stop
 * fails. With `runId`, only that run's grant ends. Call it first when a run is stopped or starts
 * to end, when the owner turns Operator off, and before text the owner did not write joins.
 */
export function endOperatorRun(store: object, sessionId: string, runId?: string): boolean {
  const sessions = grants.get(store);
  if (!sessions?.has(sessionId)) return false;
  if (runId !== undefined && sessions.get(sessionId) !== runId) return false;
  return sessions.delete(sessionId);
}

/**
 * Whether this run has Operator. The engine asks before it starts the provider: a process from an
 * earlier run counts as that run, so an Operator run needs a new one.
 */
export const isOperatorRun = (store: object, sessionId: string, runId: string): boolean =>
  grants.get(store)?.get(sessionId) === runId;

/** The running run that has Operator, for clients to show. */
export function operatorRunId(store: object, value: HostSession): string | undefined {
  return value.status === "running" &&
    value.runId !== undefined &&
    isOperatorRun(store, value.session.id, value.runId) &&
    !agentTextInRun(value.session.blocks)
    ? value.runId
    : undefined;
}

/**
 * Whether the run that has Operator made this request. The Host recorded the caller's run when
 * the request arrived. Voice, native, unknown and older callers never match, so the owner is asked.
 */
export function hasOperator(store: object, value: HostSession, principal: object): boolean {
  const caller = sessionCaller(principal);
  return (
    caller !== undefined &&
    caller.sessionId === value.session.id &&
    caller.runId === operatorRunId(store, value)
  );
}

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
