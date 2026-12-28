import type { HostSession } from "../../src/features/connections/model/protocol";
import type { QueuedCompletionPart, SessionQueues } from "../sessions/session-queue";
import {
  sessionNeedsInput,
  type QueuedMessage,
  type SessionMessageAuthor,
} from "../../src/features/sessions/model/session";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { steerRunningTurn } from "../sessions/agent-steer";
import { isSessionNotFound } from "../sessions/session-authority";
import {
  delegationNoticeSections,
  isSessionNotice,
  NOTICE_SEPARATOR,
  SESSION_NOTICE_ID,
} from "../../src/features/sessions/model/delegationNotice";
import type { AgentDelivery, AgentDeliveryOutcome } from "./communication";
import type { DelegationDependencies } from "./service";

/** Reuses existing Work admission for children and shared queues for Native parents. */
export function agentMessageDelivery(
  deps: DelegationDependencies,
  continueChild: (
    message: AgentDelivery,
  ) => Promise<"started" | "waiting" | { delivery: "started"; blockId: string }>,
) {
  return async (message: AgentDelivery): Promise<AgentDeliveryOutcome> => {
    // Only a missing session means "no host session" (a Native parent); a transient read
    // error must surface instead of silently routing the message elsewhere.
    const target = await deps.engine.store.session(message.targetSessionId).catch((error) => {
      if (isSessionNotFound(error)) return undefined;
      throw error;
    });
    // Work owns task/epic/automation continuation. A generic owner queue cannot
    // manufacture an unbudgeted turn from a child result.
    const workParent = !message.target && !!message.source?.rootWorkId;
    if (workParent && target?.status !== "running")
      throw new Error(
        "Unattended parent continuation requires its Work owner; wait for child results in the parent turn.",
      );
    if (workParent && message.mode === "queue") return "waiting";
    const queueParent = async () => {
      if (!deps.enqueueParent) throw new Error("Parent message delivery is unavailable.");
      await deps.enqueueParent(
        message.targetSessionId,
        message.commandId,
        message.text,
        message.notice,
      );
      return "queued" as const;
    };
    if (
      !message.target &&
      message.mode !== "steer" &&
      (message.mode === "queue" ||
        !target ||
        target.status !== "running" ||
        sessionNeedsInput(target.session))
    )
      return queueParent();
    if (target && sessionNeedsInput(target.session)) return "waiting";
    if (target?.status === "running") {
      if (message.mode === "queue") return "waiting";
      // This sender admitted no new turn, so the steer never runs from a queue.
      const steer = () =>
        steerRunningTurn(
          deps.engine,
          {
            sessionId: message.targetSessionId,
            runId: target.runId!,
            commandId: message.commandId,
            text: message.text,
          },
          message.mode === "auto",
        );
      const outcome = await (message.notice && deps.engine.withMessageAuthor
        ? deps.engine.withMessageAuthor(message.notice, steer)
        : steer());
      if (outcome === "steered") return "steered";
      if (message.mode === "steer")
        throw Object.assign(
          new Error(
            "The running turn ended before it could take the message. It was not delivered.",
          ),
          { notOffered: true },
        );
      return message.target || workParent ? "waiting" : queueParent();
    }
    if (message.mode === "steer") throw new Error("Recipient has no active Host turn to steer.");
    if (message.target) {
      return continueChild(message);
    }
    return queueParent();
  };
}

/** Longest one child's notice section may be, and the longest a batched notice row may grow. */
export const NOTICE_SECTION_GRAPHEMES = 8_000;
export const NOTICE_ROW_CHARS = 60_000;

/**
 * Append without replacing drafts, queue rows, owner pauses or a live drain lease.
 * A system notice joins an unclaimed notice row of the same reason at the queue's tail,
 * so one parent turn handles every notice that arrived while it was busy.
 */
export async function enqueueAgentParentMessage(
  queues: SessionQueues,
  sessionId: string,
  id: string,
  text: string,
  author?: SessionMessageAuthor,
) {
  await queues.update(sessionId, (before) => {
    if (
      before.messages.some((message) => message.id === id) ||
      Object.values(before.completionParts ?? {}).some((parts) =>
        parts.some((part) => part.id === id),
      )
    )
      return undefined;
    const section = author ? truncateGraphemes(text, NOTICE_SECTION_GRAPHEMES) : text;
    const tail = before.messages.at(-1);
    const tailAuthor = tail?.author;
    const tailParts = tail && before.completionParts?.[tail.id];
    const mergeable =
      author?.kind === "delegation" &&
      tail &&
      tailAuthor?.kind === "delegation" &&
      tailAuthor.reason === author.reason &&
      !id.startsWith(SESSION_NOTICE_ID) &&
      // A Stop discards subagent results but keeps the report of a session the agent started.
      !isSessionNotice(tail) &&
      (author.reason !== "completion" || tailParts || !tail.text.includes(NOTICE_SEPARATOR)) &&
      !tail.deliveryUnknown &&
      before.claim?.id !== tail.id &&
      before.editingId !== tail.id &&
      tail.text.length + NOTICE_SEPARATOR.length + section.length <= NOTICE_ROW_CHARS;
    const rows: QueuedMessage[] = mergeable
      ? [
          ...before.messages.slice(0, -1),
          { ...tail, text: `${tail.text}${NOTICE_SEPARATOR}${section}` },
        ]
      : [...before.messages, { id, text: section, attachments: [], ...(author ? { author } : {}) }];
    const completionParts =
      author?.kind === "delegation" &&
      author.reason === "completion" &&
      !id.startsWith(SESSION_NOTICE_ID)
        ? {
            ...before.completionParts,
            [mergeable ? tail.id : id]: [
              ...(mergeable
                ? (tailParts ?? [{ id: tail.id, length: tail.text.length, author: tailAuthor }])
                : []),
              { id, length: section.length, author },
            ],
          }
        : before.completionParts;
    return { ...before, completionParts, status: before.status ?? "active", messages: rows };
  });
}

export type WaitedCompletionNotice = { id: string; text?: string; keep?: boolean };

/** Old batches carried no section IDs. Rebuild only from intact, unambiguous outbox receipts. */
function legacyCompletionParts(
  row: QueuedMessage & { author: QueuedCompletionPart["author"] },
  receipts: readonly { id: string; text: string }[],
): QueuedCompletionPart[] | undefined {
  const first = receipts.find((receipt) => receipt.id === row.id);
  if (!first) return;
  const parts = [{ id: row.id, length: first.text.length, author: row.author }];
  let remaining = row.text;
  if (!remaining.startsWith(first.text + NOTICE_SEPARATOR)) return;
  remaining = remaining.slice(first.text.length + NOTICE_SEPARATOR.length);
  while (remaining) {
    const matches = receipts.filter(
      (receipt) =>
        !parts.some((part) => part.id === receipt.id) &&
        (remaining === receipt.text || remaining.startsWith(receipt.text + NOTICE_SEPARATOR)),
    );
    if (matches.length !== 1) return;
    const receipt = matches[0]!;
    const section = delegationNoticeSections(receipt.text, row.author)[0];
    if (!section?.runId || section.session) return;
    parts.push({
      id: receipt.id,
      length: receipt.text.length,
      author: {
        ...row.author,
        runId: section.runId,
        title: section.title,
      },
    });
    remaining = remaining.slice(receipt.text.length + NOTICE_SEPARATOR.length);
  }
  return parts;
}

/** Withdraw only the unclaimed sections whose completion command the parent already received. */
export async function removeAgentParentCompletions(
  queues: SessionQueues,
  sessionId: string,
  notices: readonly WaitedCompletionNotice[],
) {
  const ids = new Set(notices.filter((notice) => !notice.keep).map((notice) => notice.id));
  let receipts: { id: string; text: string }[] | undefined;
  await queues.update(sessionId, (before) => {
    let changed = false;
    const completionParts = { ...before.completionParts };
    const messages = before.messages.flatMap((row) => {
      if (
        row.author?.kind !== "delegation" ||
        row.author.reason !== "completion" ||
        isSessionNotice(row) ||
        row.deliveryUnknown ||
        row.id === before.claim?.id ||
        row.id === before.editingId
      )
        return [row];
      const batchedText = row.text.includes(NOTICE_SEPARATOR);
      let parts: QueuedCompletionPart[] | undefined = completionParts[row.id];
      if (!parts && batchedText) {
        receipts ??= notices.flatMap(({ id, text }) =>
          text === undefined
            ? []
            : [{ id, text: truncateGraphemes(text, NOTICE_SECTION_GRAPHEMES) }],
        );
        parts = legacyCompletionParts({ ...row, author: row.author }, receipts);
      }
      if (!parts) {
        const single = receipts?.some(
          (receipt) => receipt.id === row.id && receipt.text === row.text,
        );
        // New standalone rows have an exact ID. Old rows with separators need a receipt.
        if (!ids.has(row.id) || (!single && batchedText)) return [row];
        changed = true;
        return [];
      }
      let offset = 0;
      const texts: string[] = [];
      const kept = parts.filter((part) => {
        const text = row.text.slice(offset, offset + part.length);
        offset += part.length + NOTICE_SEPARATOR.length;
        if (ids.has(part.id)) return false;
        texts.push(text);
        return true;
      });
      if (kept.length === parts.length) return [row];
      changed = true;
      completionParts[row.id] = kept;
      return kept.length
        ? [{ ...row, text: texts.join(NOTICE_SEPARATOR), author: kept[0]!.author }]
        : [];
    });
    return changed ? { ...before, messages, completionParts } : undefined;
  });
}

/** How long a queued notice may wait before the Host log names it. */
export const NOTICE_WATCH_MS = 3 * 60_000;

/** A notice at the head of an active queue that no consumer has claimed. */
export async function noticeUndelivered(queues: SessionQueues, sessionId: string) {
  const queue = await queues.get(sessionId);
  return (
    queue.messages[0]?.author?.kind === "delegation" && !queue.claim && queue.status !== "paused"
  );
}

/**
 * Watches a parent's queued notice, one watch per parent. A notice that waits behind the
 * parent's own turn is held on purpose and is looked at again; the warning names only a
 * notice nothing holds and no consumer took.
 */
export function noticeWatch(deps: {
  undelivered: (sessionId: string) => Promise<boolean>;
  held: (sessionId: string) => Promise<boolean>;
  warn: (text: string) => void;
}): (sessionId: string) => void {
  const watched = new Set<string>();
  const look = async (sessionId: string) => {
    if (!(await deps.undelivered(sessionId))) return false;
    if (await deps.held(sessionId)) return true;
    deps.warn(
      `Subagent notice for ${sessionId} is still undelivered after ${NOTICE_WATCH_MS / 60_000} min with nothing left to wait for`,
    );
    return false;
  };
  const arm = (sessionId: string) => {
    setTimeout(() => {
      look(sessionId).then(
        (again) => {
          if (again) arm(sessionId);
          else watched.delete(sessionId);
        },
        () => watched.delete(sessionId), // -- a diagnostic read; the Host may be closing.
      );
    }, NOTICE_WATCH_MS).unref();
  };
  return (sessionId) => {
    if (watched.has(sessionId)) return;
    watched.add(sessionId);
    arm(sessionId);
  };
}

export async function inspectAgentSession(deps: DelegationDependencies, id: string) {
  const snapshot: Pick<HostSession, "projectId" | "session"> & { status?: string } =
    await deps.engine.store.session(id).catch((error) => {
      // Only a missing host session falls back to the desktop copy; other errors propagate.
      if (!isSessionNotFound(error)) throw error;
      return deps.featureSession(id);
    });
  return {
    projectId: snapshot.projectId,
    runtimeMode: snapshot.session.runtimeMode,
    status: snapshot.status ?? (snapshot.session.busy ? "running" : "idle"),
  };
}
