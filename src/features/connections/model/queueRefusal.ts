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
import { keepUnsentMessage } from "./unsentMessageStore";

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
  /** Takes the change out of a queue that has it. */
  undo(queue: RemoteQueue): RemoteQueue;
  /** The added or edited row when its text is the owner's. */
  ownerRow?: QueuedMessage;
};

/** An empty queue has no state, as on the Host. */
const settled = (queue: RemoteQueue): RemoteQueue =>
  queue.messages.length ? queue : { messages: [] };

const sameText = (
  { deliveryUnknown: _before, ...before }: QueuedMessage,
  { deliveryUnknown: _after, ...after }: QueuedMessage,
) => sameQueueValue(before, after);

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
 * last, so nothing in between can run that the owner holds.
 */
export function nextQueueStep(before: RemoteQueue, target: RemoteQueue): QueueStep | undefined {
  const after = settled(target);
  const restoreState = (queue: RemoteQueue): RemoteQueue =>
    settled({ ...queue, status: before.status });
  if (before.messages.length && after.status === "paused" && before.status !== "paused")
    return { after: { ...before, status: "paused" }, undo: restoreState };

  for (const [index, old] of before.messages.entries()) {
    const row = after.messages.find((entry) => entry.id === old.id);
    if (!row)
      return {
        after: withoutRow(before, old.id),
        undo: (queue) =>
          queue.messages.some((entry) => entry.id === old.id)
            ? queue
            : {
                ...queue,
                messages: [...queue.messages.slice(0, index), old, ...queue.messages.slice(index)],
                status: queue.messages.length ? queue.status : before.status,
              },
      };
    if (!sameQueueValue(old, row)) {
      const replace = (queue: RemoteQueue, next: QueuedMessage): RemoteQueue => ({
        ...queue,
        messages: queue.messages.map((entry) => (entry.id === old.id ? next : entry)),
      });
      return {
        after: replace(before, row),
        undo: (queue) => replace(queue, old),
        ...(old.author || row.author || sameText(old, row) ? {} : { ownerRow: row }),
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
      undo: (queue) => ({ ...queue, messages: inOrder(queue.messages, ids) }),
    };
  if (before.editingId !== after.editingId)
    return {
      after: { ...before, editingId: after.editingId },
      undo: (queue) => ({ ...queue, editingId: before.editingId }),
    };
  if (before.status !== after.status)
    return { after: { ...before, status: after.status }, undo: restoreState };
  return undefined;
}

/** The unsent id of each edited row, so a repeated attempt to keep it adds no second copy. */
const editIds = new WeakMap<QueuedMessage, string>();

/**
 * Keeps the owner's text of a refused change in the chat's unsent messages, with its files. An
 * edit needs its own id, because the row it changes is still queued. Rejects when it isn't saved.
 */
export async function keepRefusedRow(
  environmentId: string,
  sessionId: string,
  row: QueuedMessage,
  edited: boolean,
  reason: string,
): Promise<void> {
  let commandId = row.id;
  if (edited) {
    commandId = editIds.get(row) ?? crypto.randomUUID();
    editIds.set(row, commandId);
  }
  await keepUnsentMessage(
    environmentId,
    sessionId,
    {
      commandId,
      text: row.text,
      attachments: row.attachments,
      intent: row.intent === "plan" || row.intent === "build" ? row.intent : "default",
      authorityGeneration: row.authorityGeneration,
      ...messageCards(row),
      startedAt: Date.now(),
      turnModel: {
        harness: row.modelTarget?.harness ?? "claude",
        id: row.modelTarget?.model ?? "",
        name: row.modelTarget?.model ?? "",
      },
      refused: true,
    },
    reason,
  );
}

export const queueRefusalReason = (error: unknown): string => describeRemoteError(error).message;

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
