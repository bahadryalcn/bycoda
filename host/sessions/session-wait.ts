import { setTimeout as delay } from "node:timers/promises";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { sessionConversationTurn } from "../../src/features/agent-app/model/sessionConversation";
import { sessionNeedsInput } from "../../src/features/sessions/model/session";
import { sessionTurnStatus } from "../../src/features/sessions/model/sessionIssue";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { logWaitMaxTimeoutSeconds } from "../execution/runtime-log-wait";

/** Every write on the Host wakes a wait, so a busy Host rereads the sessions at most this often. */
const RECHECK_MS = 1000;

type WaitPorts = {
  provider: string;
  projectId: string;
  session(id: string): Promise<HostSession>;
  subscribe(wake: () => void): () => void;
  authorized(): Promise<boolean>;
  visible(): Promise<unknown>;
  signal?: AbortSignal;
};

export function conversationProgress({ session, status }: HostSession) {
  const needsInput = sessionNeedsInput(session);
  const turn = sessionTurnStatus({ ...session, busy: status === "running" });
  const lastReply = sessionConversationTurn(session, undefined, 3000)?.assistant?.text;
  const state = needsInput
    ? "needs-input"
    : status === "running"
      ? "running"
      : status === "interrupted" || turn === "stopped"
        ? "stopped"
        : turn === "failed" || turn === "usage-limited"
          ? "failed"
          : "finished";
  return {
    sessionId: session.id,
    title: session.title,
    status: state,
    needsInput,
    ...(lastReply ? { lastReply } : {}),
    ...(state === "failed"
      ? { error: turn === "usage-limited" ? "Usage limit reached." : "The turn failed." }
      : {}),
  };
}

export async function waitForSessions(args: Record<string, unknown>, ports: WaitPorts) {
  const ids = args.sessionIds;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 16 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== "string" || !id || id.length > 200)
  )
    throw new Error("Expected 1 to 16 unique session IDs.");
  const maximum = logWaitMaxTimeoutSeconds(ports.provider);
  const seconds = args.timeoutSeconds ?? maximum;
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1)
    throw new Error("timeoutSeconds must be a positive integer.");
  const check = async () => {
    if (!(await ports.authorized())) throw new Error("Session authority revoked.");
    ports.signal?.throwIfAborted();
  };
  await check();
  await ports.visible();
  let expired = false;
  // Subscribe before reading so a commit during a read cannot be missed.
  let resolve!: () => void;
  const nextChange = () =>
    new Promise<void>((done) => {
      resolve = done;
    });
  let change = nextChange();
  const wake = () => resolve();
  const startedAt = monotonicNow();
  const waitMs = Math.min(seconds, maximum) * 1000;
  const unsubscribe = ports.subscribe(wake);
  ports.signal?.addEventListener("abort", wake);
  const timer = setTimeout(() => {
    expired = true;
    wake();
  }, waitMs);
  try {
    for (;;) {
      await check();
      const readAt = monotonicNow();
      const sessions = await Promise.all(
        ids.map(async (sessionId: string) => {
          const target = await ports.session(sessionId);
          if (target.projectId !== ports.projectId)
            throw new Error("Conversation belongs to another project");
          return conversationProgress(target);
        }),
      );
      const done = (s: (typeof sessions)[number]) => s.needsInput || s.status !== "running";
      const settled = args.until === "any" ? sessions.some(done) : sessions.every(done);
      if (settled || expired) {
        await ports.visible();
        await check();
        return { settled, sessions };
      }
      await change;
      change = nextChange();
      const restMs = Math.min(RECHECK_MS - elapsedSince(readAt), waitMs - elapsedSince(startedAt));
      if (restMs > 0) await delay(restMs, undefined, { signal: ports.signal });
    }
  } finally {
    clearTimeout(timer);
    unsubscribe();
    ports.signal?.removeEventListener("abort", wake);
  }
}
