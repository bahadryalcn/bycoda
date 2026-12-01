import type { QueuedMessage } from "../../sessions";
import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import { messageCards } from "./messageCards";
import { classifyCommandFailure } from "./remoteCommandRetry";
import {
  describeRemoteError,
  isHostAuthorizationRefusal,
  isHostRestartFailure,
  remoteErrorText,
} from "./remoteFailure";
import type { RemoteQueue } from "./remoteQueue";
import { sameQueueValue } from "./sharedQueue";
import {
  refreshUnsentMessages,
  removeUnsentMessage,
  saveRefusedMessage,
} from "./unsentMessageStore";

/**
 * Whether the Host looked at a queue change and will never take it. Anything that a later attempt
 * could change (a lost answer, a busy or restarting Host, a revoked sign-in) is not a refusal.
 */
export function refusesQueueChange(error: unknown): boolean {
  return (
    classifyCommandFailure(error) === "definitive" &&
    !isHostAuthorizationRefusal(error) &&
    !isHostRestartFailure(error) &&
    !remoteErrorText(error).includes("[RPC_WS_RETRYABLE]") &&
    !(typeof error === "object" && !!error && "retryable" in error && error.retryable === true)
  );
}

/** One single change of a queue. */
export type QueueStep = {
  /** The queue with only this change. */
  after: RemoteQueue;
  /**
   * Takes the change out of a queue that has it. A pause has none: without it, undoing another
   * change could send what the owner replaced or removed.
   */
  undo?(queue: RemoteQueue): RemoteQueue;
  /** Undoing it pauses the queue, so nothing is sent that the owner changed or removed. */
  holds?: true;
  /** The added or edited row when its text is the owner's. */
  ownerRow?: QueuedMessage;
};

/** An empty queue has no state, as on the Host. */
const settled = (queue: RemoteQueue): RemoteQueue =>
  queue.messages.length ? queue : { messages: [] };

/** What the owner wrote in a row, without its settings, account or delivery mark. */
const content = ({ text, attachments, ...row }: QueuedMessage) => ({
  text,
  attachments,
  ...messageCards(row),
});

function withoutRow(queue: RemoteQueue, id: string): RemoteQueue {
  return settled({
    ...queue,
    messages: queue.messages.filter((row) => row.id !== id),
    editingId: queue.editingId === id ? undefined : queue.editingId,
  });
}

function inOrder(rows: readonly QueuedMessage[], ids: readonly string[]): QueuedMessage[] {
  const position = new Map(ids.map((id, index) => [id, index]));
  const place = (row: QueuedMessage) => position.get(row.id) ?? ids.length;
  return [...rows].sort((a, b) => place(a) - place(b));
}

/**
 * The first single change that leads from `before` to `target`. A pause comes first and a resume
 * last, so nothing in between can run that the owner holds. A queue that runs is also paused
 * before its rows, their order or the edited row change: one step alone could release a row
 * whose own change is not there yet. The resume only comes if none of these changes is undone.
 */
export function nextQueueStep(before: RemoteQueue, target: RemoteQueue): QueueStep | undefined {
  const after = settled(target);
  const paused = (queue: RemoteQueue): RemoteQueue => settled({ ...queue, status: "paused" });
  const changesRows =
    before.editingId !== after.editingId ||
    !sameQueueValue(before.messages, after.messages.slice(0, before.messages.length));
  if (
    before.messages.length &&
    before.status !== "paused" &&
    (after.status === "paused" || changesRows)
  )
    return { after: { ...before, status: "paused" } };

  for (const [index, old] of before.messages.entries()) {
    const row = after.messages.find((entry) => entry.id === old.id);
    if (!row)
      return {
        after: withoutRow(before, old.id),
        holds: true,
        undo: (queue) =>
          paused({
            ...queue,
            messages: queue.messages.some((entry) => entry.id === old.id)
              ? queue.messages
              : [...queue.messages.slice(0, index), old, ...queue.messages.slice(index)],
          }),
      };
    if (!sameQueueValue(old, row)) {
      const replace = (queue: RemoteQueue, next: QueuedMessage): RemoteQueue => ({
        ...queue,
        messages: queue.messages.map((entry) => (entry.id === old.id ? next : entry)),
      });
      return {
        after: replace(before, row),
        holds: true,
        undo: (queue) => paused(replace(queue, old)),
        ...(old.author || row.author || sameQueueValue(content(old), content(row))
          ? {}
          : { ownerRow: row }),
      };
    }
  }
  for (const row of after.messages)
    if (!before.messages.some((entry) => entry.id === row.id))
      return {
        after: {
          ...before,
          messages: [...before.messages, row],
          status: before.messages.length ? before.status : after.status,
        },
        undo: (queue) => withoutRow(queue, row.id),
        ...(row.author ? {} : { ownerRow: row }),
      };

  const ids = before.messages.map((row) => row.id);
  const wanted = after.messages.map((row) => row.id);
  if (!sameQueueValue(ids, wanted))
    return {
      after: { ...before, messages: inOrder(before.messages, wanted) },
      holds: true,
      undo: (queue) => paused({ ...queue, messages: inOrder(queue.messages, ids) }),
    };
  if (before.editingId !== after.editingId)
    return {
      after: { ...before, editingId: after.editingId },
      holds: true,
      undo: (queue) => paused({ ...queue, editingId: before.editingId }),
    };
  if (before.status !== after.status)
    return {
      after: { ...before, status: after.status },
      holds: true,
      undo: (queue) => settled({ ...queue, status: before.status }),
    };
  return undefined;
}

/** A copy of a refused change's text in the chat's unsent messages. */
export type RefusedCopy = {
  /** The same for each attempt. An edit has its own, because the row it changes stays queued. */
  commandId: string;
  reason: string;
  /** The row may hold an agent's text, so the copy must not count as the owner's. */
  agentText?: true;
};

/**
 * Keeps the owner's text of a refused change in the chat's unsent messages, with its files.
 * Rejects when it isn't saved.
 */
export async function keepRefusedRow(
  environmentId: string,
  sessionId: string,
  row: QueuedMessage,
  { commandId, reason, agentText }: RefusedCopy,
): Promise<void> {
  await saveRefusedMessage(
    environmentId,
    sessionId,
    {
      commandId,
      text: row.text,
      attachments: row.attachments,
      intent: row.intent === "plan" || row.intent === "build" ? row.intent : "default",
      authorityGeneration: row.authorityGeneration,
      ...messageCards(row),
      ...(agentText ? { agentText } : {}),
      startedAt: Date.now(),
      turnModel: {
        harness: row.modelTarget?.harness ?? "claude",
        id: row.modelTarget?.model ?? "",
        name: row.modelTarget?.model ?? "",
      },
    },
    reason,
  );
}

/** The Host took the change after all, so its copy must not be sent as well. */
export async function forgetRefusedRow(environmentId: string, commandId: string): Promise<void> {
  // After a restart, the copy may not be loaded yet.
  await refreshUnsentMessages();
  await removeUnsentMessage(environmentId, commandId);
}

export const queueRefusalReason = (error: unknown): string => describeRemoteError(error).message;

/** The queue banner's reason after an undo that paused the queue. */
export const undoneNotice = (reason: string): string =>
  `${t("A queue change was undone")}: ${reason}`;

/** Says why a change is gone. It stays until closed, because nothing else shows the reason. */
export function showQueueRefusal(sessionId: string, reason: string, kept: boolean): void {
  toast.show({
    id: `queue-refused-${sessionId}`,
    tone: "warning",
    title: t("A queue change was undone"),
    message: kept
      ? t("The Host did not accept it. Your text is in this chat's unsent messages.")
      : t("The Host did not accept it."),
    detail: reason,
    durationMs: null,
  });
}
