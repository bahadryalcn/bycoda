import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  BACKGROUND_OWNER_KEY,
  CREW_MEMBER_KEY,
  CREW_TOOLS_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  DELEGATION_PARENT_KEY,
  DELEGATION_PROVIDER_HISTORY_KEY,
  STARTED_BY_KEY,
} from "../../src/shared/model/host-contracts/delegation";
import { crewManagedSession } from "../crews/crew-managed-session";
import type { HostStore } from "../store";

/** Settings the Host gives a conversation that other work started. */
const OWNED_KEYS = [
  // Every session that a task, an epic, an automation, a steward or a crew started, also later.
  BACKGROUND_OWNER_KEY,
  DELEGATION_PARENT_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  CREW_MEMBER_KEY,
  CREW_TOOLS_KEY,
];

/**
 * A conversation's settings without the ones the Host gave it because other work started it, for
 * a new conversation that takes over its model choices and nothing of its owner.
 */
export function ownSettings(settings: Record<string, string> | undefined): Record<string, string> {
  const given = new Set<string>([...OWNED_KEYS, DELEGATION_PROVIDER_HISTORY_KEY, STARTED_BY_KEY]);
  return Object.fromEntries(Object.entries(settings ?? {}).filter(([key]) => !given.has(key)));
}

type Source = Pick<HostSession, "managedBy"> & {
  session: Pick<
    HostSession["session"],
    "id" | "modelSettings" | "managedBy" | "orchestrationLeadId" | "inboxAsk"
  >;
};

/**
 * Whether other work runs this conversation: the assistant, a crew, a task, its reviewer, an
 * epic's planner or final reviewer, a parent conversation or an Inbox item. Operator and
 * Orchestrator work only in the owner's own conversations.
 */
export async function ownedByOtherWork(
  store: Pick<HostStore, "db">,
  value: Source,
): Promise<boolean> {
  const { session } = value;
  if (
    value.managedBy ||
    session.managedBy ||
    session.orchestrationLeadId ||
    session.inboxAsk ||
    OWNED_KEYS.some((key) => session.modelSettings?.[key] !== undefined)
  )
    return true;
  return ownsSessionId(store, session.id);
}

/** Whether a crew, a task or an epic has this id, also before its conversation exists. */
export async function ownsSessionId(
  store: Pick<HostStore, "db">,
  sessionId: string,
): Promise<boolean> {
  return (
    !!(await crewManagedSession(store, sessionId)) ||
    (await holds(store, "tasks", "$.sessionId", "$.reviewer.sessionId", sessionId)) ||
    (await holds(store, "goals", "$.plannerSessionId", "$.finalAcceptance.sessionId", sessionId))
  );
}

async function holds(
  store: Pick<HostStore, "db">,
  table: "tasks" | "goals",
  worker: string,
  reviewer: string,
  sessionId: string,
): Promise<boolean> {
  try {
    return !!(await store.db
      .prepare(
        `SELECT 1 AS found FROM ${table} WHERE json_extract(value,'${worker}')=? OR json_extract(value,'${reviewer}')=? LIMIT 1`,
      )
      .get(sessionId, sessionId));
  } catch (error) {
    // A Host that never started this work has no table for it.
    if (error instanceof Error && /no such table/i.test(error.message)) return false;
    throw error;
  }
}
