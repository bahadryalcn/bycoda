import { createHash } from "node:crypto";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { pendingHandoff } from "../../src/features/sessions/model/handoff";
import { t } from "../../src/shared/i18n/core";
import {
  SessionOperatorEndParamsSchema,
  SessionOperatorGetParamsSchema,
  SessionOperatorPrepareParamsSchema,
} from "../../src/shared/model/host-contracts/session-operator";
import {
  assertDomainAuthority,
  HostDomainRefusalError,
  type HostDomainContext,
} from "../domains/context";
import type { HostStore } from "../store";
import { endOperatorRun, operatorRunId } from "./operator-grant";

const refusal = (message: string) =>
  new HostDomainRefusalError("COMMAND_INVALID", "validation", false, message);

/** The text is part of the key, so an edit by a client that cannot turn Operator off counts. */
const preparedKey = (sessionId: string, messageId: string, text: string) =>
  `operator-client:${createHash("sha256")
    .update(JSON.stringify([sessionId, messageId, text]))
    .digest("hex")}`;

/** Only the owner's devices reach these methods. None of them can turn Operator on. */
export const sessionOperatorRpc = {
  get: async (store: HostStore, params: unknown, context: HostDomainContext) => {
    const { sessionId } = SessionOperatorGetParamsSchema.parse(params);
    await assertDomainAuthority(context);
    const value = await store.session(sessionId);
    await assertDomainAuthority(context);
    return { runId: operatorRunId(store, value) ?? null };
  },
  /** Reads no storage, so it also works while storage is blocked. */
  end: async (store: object, params: unknown, context: HostDomainContext) => {
    const { sessionId, runId } = SessionOperatorEndParamsSchema.parse(params);
    await assertDomainAuthority(context);
    return { ended: endOperatorRun(store, sessionId, runId) };
  },
  prepare: async (store: Pick<HostStore, "db">, params: unknown, context: HostDomainContext) => {
    const { sessionId, messageId, text } = SessionOperatorPrepareParamsSchema.parse(params);
    await assertDomainAuthority(context);
    // shortcut: never pruned (one short row per Operator message), prune with the Operator limits
    await store.db
      .prepare("INSERT OR IGNORE INTO metadata(key,value) VALUES(?,'1')")
      .run(preparedKey(sessionId, messageId, text));
    return { prepared: true as const };
  },
};

/**
 * Ends Operator before a Stop from a client waits for anything else. The engine does the same,
 * but the command service can wait for storage before it calls the engine.
 */
export async function endOperatorOnStop(
  store: object,
  command: unknown,
  context: HostDomainContext,
): Promise<void> {
  if (!isStop(command)) return;
  await assertDomainAuthority(context);
  endOperatorForStop(store, command);
}

type Stop = { type: "cancel"; sessionId: string; runId: string };

function isStop(command: unknown): command is Stop {
  if (!command || typeof command !== "object") return false;
  const { type, sessionId, runId } = command as Record<string, unknown>;
  return type === "cancel" && typeof sessionId === "string" && typeof runId === "string";
}

/** Does not wait. A Stop of another run changes nothing. */
export function endOperatorForStop(store: object, command: unknown): void {
  if (isStop(command)) endOperatorRun(store, command.sessionId, command.runId);
}

/**
 * Refuses an Operator message that holds text the owner did not write, that runs beside earlier
 * background work, or whose client cannot turn Operator off. Call it after
 * `readOperatorMessage`, before anything is written. Files and references the owner added may
 * stay: they are context and start nothing.
 */
export async function assertOperatorMessage(
  store: Pick<HostStore, "db">,
  { session }: HostSession,
  message: {
    /** The queue row's id, or else the command's. */
    id: string;
    /** As sent, with the command. */
    text: string;
    /** Whether the command carries a card or replayed context. */
    context: boolean;
  },
): Promise<void> {
  if (message.context || session.pendingContextReplay || pendingHandoff(session))
    throw refusal(
      t(
        "Operator does not take cards or context from another chat or agent. Remove them, or send a regular message first.",
      ),
    );
  // An Operator run starts a new provider process, which would end this work.
  if (session.backgroundTasks?.length || (session.backgroundAgents ?? 0) > 0)
    throw refusal(t("Wait for this chat's background work to finish before you use Operator."));
  const prepared = await store.db
    .prepare("SELECT 1 AS found FROM metadata WHERE key=?")
    .get(preparedKey(session.id, message.id, message.text));
  if (!prepared)
    throw refusal(t("Update this app to use Operator. The app must be able to turn Operator off."));
}
