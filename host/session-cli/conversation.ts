import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { sessionNeedsInput, type Session } from "../../src/features/sessions/model/session";
import { sessionTurnStatus } from "../../src/features/sessions/model/sessionIssue";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { HOST_RESULT_TOO_LARGE_CODE } from "../../src/shared/model/host-contracts/response-limit";
import { lastTurnReply } from "../sessions/turn-reply";
import { SessionRpcError, type SessionClient } from "./client";

const POLL_INTERVAL_MS = 500;

export type ConversationView = {
  projectId: string;
  status: "idle" | "running" | "interrupted";
  session: Session;
};

type Queue = { messages: { id: string }[]; status?: string; [field: string]: unknown };

export type ConversationState = {
  sessionId: string;
  title: string;
  status: "finished" | "failed" | "stopped" | "needs-input" | "running";
  needsInput: boolean;
  lastReply?: string;
  error?: string;
};

/** The whole conversation, or its latest page when the whole no longer fits one response. */
export async function readConversation(
  client: SessionClient,
  sessionId: string,
): Promise<ConversationView> {
  try {
    return await client.call<ConversationView>("sessions.get", { sessionId });
  } catch (error) {
    if (!(error instanceof SessionRpcError) || error.code !== HOST_RESULT_TOO_LARGE_CODE)
      throw error;
    return client.call<ConversationView>("sessions.get", { sessionId, preview: true });
  }
}

const peek = (client: SessionClient, sessionId: string) =>
  client.call<ConversationView>("sessions.get", { sessionId, preview: true, summary: true });

const queueClient = `cli:${randomUUID()}`;

const readQueue = (client: SessionClient, sessionId: string) =>
  client.call<Queue>("sessions.queue.get", {
    sessionId,
    clientId: queueClient,
    leaseAware: true,
  });

/** Starts a turn, or waits in line behind the running one. A turn is never interrupted. */
export async function sendMessage(
  client: SessionClient,
  sessionId: string,
  text: string,
): Promise<{ delivery: "started" | "queued"; messageId: string }> {
  const view = await peek(client, sessionId);
  const queue = await readQueue(client, sessionId);
  const messageId = randomUUID();
  // Rows of a stopped queue do not go first: the owner's next message starts a turn.
  const behindRows = queue.messages.length > 0 && queue.status === "active";
  if (view.status !== "running" && !behindRows) {
    try {
      await client.call("commands.dispatch", {
        type: "send",
        commandId: messageId,
        sessionId,
        text,
      });
      return { delivery: "started", messageId };
    } catch (error) {
      // A turn began between the read and the send.
      if (!(error instanceof SessionRpcError) || error.code !== "COMMAND_BUSY") throw error;
    }
  }
  const before = await readQueue(client, sessionId);
  await client.call("sessions.queue.change", {
    sessionId,
    clientId: queueClient,
    leaseAware: true,
    before,
    after: {
      ...before,
      status: before.messages.length ? before.status : "active",
      messages: [
        ...before.messages,
        { id: messageId, clientMessageId: messageId, text, attachments: [] },
      ],
    },
  });
  return { delivery: "queued", messageId };
}

/** One look at a conversation; `running` covers both a turn and a queued message still due. */
async function inspect(
  client: SessionClient,
  sessionId: string,
  messageId: string | undefined,
): Promise<ConversationState> {
  // Queue first: a row that left it before this read already shows as a running turn below.
  const queue = await readQueue(client, sessionId);
  const view = await peek(client, sessionId);
  const base = { sessionId, title: view.session.title, needsInput: false };
  const needsInput = sessionNeedsInput(view.session);
  const sends = queue.status === "active";
  if (!needsInput && (view.status === "running" || (sends && queue.messages.length)))
    return { ...base, status: "running" };
  const full = await readConversation(client, sessionId);
  const blocks = full.session.blocks;
  const lastReply = lastTurnReply(blocks, { includePlan: true });
  const reply = lastReply ? { lastReply } : {};
  if (needsInput) return { ...base, ...reply, needsInput: true, status: "needs-input" };
  if (queue.messages.some((row) => row.id === messageId))
    return {
      ...base,
      status: "stopped",
      error: "The message is held in the queue. Resume it in bycoda.",
    };
  const turn = sessionTurnStatus({ ...full.session, busy: false });
  if (full.status === "interrupted" || turn === "stopped")
    return { ...base, ...reply, status: "stopped" };
  if (turn === "failed" || turn === "usage-limited") {
    const notice = blocks.findLast((block) => block.notice === "error")?.text;
    return {
      ...base,
      ...reply,
      status: "failed",
      error: notice || (turn === "failed" ? "The turn failed." : "Usage limit reached."),
    };
  }
  return { ...base, ...reply, status: "finished" };
}

/** Polls until the conversations settle: a reply, a failure, a question for the owner. */
export async function waitForConversations(
  client: SessionClient,
  sessionIds: readonly string[],
  options: { any?: boolean; timeoutMs?: number; messageId?: string; signal: AbortSignal },
): Promise<{ settled: boolean; sessions: ConversationState[] }> {
  const started = monotonicNow();
  const states = new Map<string, ConversationState>();
  for (;;) {
    for (const id of sessionIds) {
      const known = states.get(id);
      if (known && known.status !== "running") continue;
      states.set(id, await inspect(client, id, options.messageId));
    }
    const sessions = sessionIds.map((id) => states.get(id)!);
    const done = sessions.filter((state) => state.status !== "running").length;
    const settled = options.any ? done > 0 : done === sessions.length;
    if (settled || (options.timeoutMs !== undefined && elapsedSince(started) >= options.timeoutMs))
      return { settled, sessions };
    const left =
      options.timeoutMs === undefined
        ? POLL_INTERVAL_MS
        : Math.max(0, options.timeoutMs - elapsedSince(started));
    await sleep(Math.min(POLL_INTERVAL_MS, left), undefined, { signal: options.signal }).catch(
      () => {
        throw new Error("Interrupted.");
      },
    );
  }
}

export function exitCode(result: { settled: boolean; sessions: ConversationState[] }): number {
  if (!result.settled) return 3;
  if (result.sessions.some((state) => state.status === "failed" || state.status === "stopped"))
    return 1;
  return result.sessions.some((state) => state.needsInput) ? 2 : 0;
}
