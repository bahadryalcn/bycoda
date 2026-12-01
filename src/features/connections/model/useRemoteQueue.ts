import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createQueuedUndoOrder } from "../../sessions/public/messageQueue";
import { clearUnsentRows } from "../../sessions/public/draftCache";
import type { Attachment } from "../../sessions";
import {
  EMPTY_REMOTE_QUEUE,
  editRemoteMessage,
  enqueueRemoteMessage,
  pauseRemoteQueue,
  releaseRemoteQueue,
  removeRemoteMessage,
  restoreRemoteMessage,
  reorderRemoteMessages,
  sentRemoteMessage,
  setRemoteEditing,
  type RemoteQueue,
  type RemoteQueueDraft,
} from "./remoteQueue";

/**
 * Queue state for one host conversation, keyed by the host's session id, for a Host that does
 * not keep the queue itself. It lives in memory only: a remounted pane picks the live queue up
 * again from the module cache. The Host's own queue (`useSharedRemoteQueue`) is the durable one.
 */
const live = new Map<string, RemoteQueue>();
const persistedListeners = new Set<(key: string, queue: RemoteQueue) => void>();
export function subscribePersistedRemoteQueues(
  listener: (key: string, queue: RemoteQueue) => void,
): () => void {
  persistedListeners.add(listener);
  return () => {
    persistedListeners.delete(listener);
  };
}

/** Test harness isolation for suites that reuse host session identifiers. */
export function resetRemoteQueuesForTests(): void {
  live.clear();
}

/** A draft chat was discarded: only its queue goes. Its tab keeps what was not sent. */
export function discardRemoteQueue(key: string): void {
  live.delete(key);
  for (const listener of persistedListeners) listener(key, EMPTY_REMOTE_QUEUE);
}

/** The conversation is gone: its queue goes from memory, and its unsent messages with it. */
export function forgetRemoteQueue(key: string): void {
  clearUnsentRows(key);
  discardRemoteQueue(key);
}

/** Attachment ids of the queues held in memory (one conversation, or all): not saved anywhere else yet. */
export function liveRemoteQueueAttachmentIds(key?: string): string[] {
  const queues = key === undefined ? [...live.values()] : [live.get(key) ?? EMPTY_REMOTE_QUEUE];
  return queues.flatMap((queue) =>
    queue.messages.flatMap((row) => row.attachments.map((file) => file.id)),
  );
}

type Entry = { key?: string; queue: RemoteQueue };

const initial = (key?: string): Entry => ({
  key,
  queue: (key ? live.get(key) : undefined) ?? EMPTY_REMOTE_QUEUE,
});

export function useRemoteQueue(key: string | undefined) {
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- Undo ordering belongs to this session and resets when its key changes.
  const undoOrder = useMemo(() => createQueuedUndoOrder(), [key]);
  const [entry, setEntry] = useState<Entry>(() => initial(key));
  const entryRef = useRef(entry);
  entryRef.current = entry;
  // Follow the session this pane shows; its own queue is kept, never shared.
  useEffect(() => {
    const next = initial(key);
    setEntry((current) => (current.key === key ? current : next));
  }, [key]);

  // Keep the live copy for a remounted pane and tell the attachment owner what is queued.
  useEffect(() => {
    const { key: owner, queue } = entry;
    if (!owner || owner !== key) return;
    if (queue.messages.length > 0) live.set(owner, queue);
    else live.delete(owner);
    for (const listener of persistedListeners) listener(owner, queue);
  }, [entry, key]);

  const update = useCallback(
    (change: (queue: RemoteQueue) => RemoteQueue) => {
      const current = entryRef.current;
      if (current.key !== key) return false;
      const next = { ...current, queue: change(current.queue) };
      entryRef.current = next;
      setEntry(next);
      return true;
    },
    [key],
  );

  return {
    queue: entry.queue,
    current: () => entryRef.current.queue,
    /** Always true: the queue is in memory, nothing is read. */
    loaded: entry.key === key,
    error: undefined as string | undefined,
    retry: useCallback(() => undefined, []),
    enqueue: useCallback(
      (message: RemoteQueueDraft) => update((queue) => enqueueRemoteMessage(queue, message)),
      [update],
    ),
    remove: useCallback(
      (id: string) => update((queue) => removeRemoteMessage(queue, id)),
      [update],
    ),
    removeUndoable: useCallback(
      (id: string) => {
        const current = entryRef.current;
        if (current.key !== key) return false;
        const before = current.queue;
        const message = before.messages.find((row) => row.id === id);
        if (!message || !update((queue) => removeRemoteMessage(queue, id))) return false;
        const restored = { ...message, id: crypto.randomUUID() };
        const order = undoOrder.capture(
          before.messages.map((row) => row.id),
          id,
          restored.id,
        );
        let undone = false;
        return {
          dispose: order.dispose,
          undo: () => {
            if (undone) return true;
            undone = update((queue) =>
              restoreRemoteMessage(queue, restored, order.ids(), id, before.status),
            );
            return undone;
          },
        };
      },
      [key, update, undoOrder],
    ),
    edit: useCallback(
      (id: string, text: string, attachments: Attachment[]) =>
        update((queue) => editRemoteMessage(queue, id, text, attachments)),
      [update],
    ),
    setEditing: useCallback(
      (id?: string) => update((queue) => setRemoteEditing(queue, id)),
      [update],
    ),
    reorder: useCallback(
      (ids: string[]) => update((queue) => reorderRemoteMessages(queue, ids)),
      [update],
    ),
    release: useCallback(() => update(releaseRemoteQueue), [update]),
    pause: useCallback(() => update(pauseRemoteQueue), [update]),
    sent: useCallback((id: string) => update((queue) => sentRemoteMessage(queue, id)), [update]),
  };
}
