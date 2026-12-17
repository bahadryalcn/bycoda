import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { classifyQueueReadFailure } from "./remoteQueueReadFailure";
import { subscribeRemoteRecovered, useEnvironmentReadable } from "./remoteHealth";
import { remoteBackoffDelay } from "./remotePollingPolicy";
import type { Attachment } from "../../sessions";
import { createQueuedUndoOrder } from "../../sessions/public/messageQueue";
import { SharedQueueClient } from "./sharedQueueClient";
import type { SharedQueue } from "./sharedQueue";
import {
  editRemoteMessage,
  enqueueRemoteMessage,
  pauseRemoteQueue,
  releaseRemoteQueue,
  removeRemoteMessage,
  restoreRemoteMessage,
  reorderRemoteMessages,
  resolveUnknownRow,
  setRemoteEditing,
  type RemoteQueueDraft,
} from "./remoteQueue";
import { useRemoteQueue } from "./useRemoteQueue";
import {
  setQueueHoldReason,
  type DeliveryReviewOutcome,
} from "../../sessions/public/deliveryReview";

/**
 * The queue is read when something says it may have changed (the session's
 * snapshot moved, the window was shown or focused, the host came back) and, as a
 * safety net, on this slow cadence while the window is visible. A hidden window
 * reads nothing until it is shown again.
 */
export const REMOTE_QUEUE_SAFETY_MS = 15_000;
/**
 * A moved session wakes the queue read at most this often. A running turn moves the
 * snapshot every flush; the queue is not read at that rate (the safety pass, focus
 * and a turn starting or ending still read it).
 */
export const REMOTE_QUEUE_WAKE_MIN_MS = 4_000;
/**
 * A failing queue read stays quiet this long while it is read again. A new conversation
 * is often asked about before its Host record exists, and a busy or reconnecting Host
 * answers late; only a failure that outlasts this is shown.
 */
export const REMOTE_QUEUE_READ_GRACE_MS = 20_000;
/** A follow-up that could not be stored is tried again this many times, a little later each time. */
const KEEP_ATTEMPTS = 4;
const KEEP_RETRY_MS = 1_000;

/** Old hosts retain their existing local queue; upgraded hosts own shared state. */
export function useSharedRemoteQueue(
  key: string | undefined,
  machineId: string,
  environmentId: string,
  enabled: boolean,
  /** Changes when the host reported the session moved (its snapshot revision or status):
   * the queue is read at once instead of waiting for the safety pass. */
  wakeToken?: unknown,
) {
  const fallback = useRemoteQueue(enabled ? undefined : key);
  const readable = useEnvironmentReadable(enabled ? environmentId : undefined);
  const client = useMemo(
    () => (enabled && key ? new SharedQueueClient(machineId, environmentId, key) : undefined),
    [key, machineId, environmentId, enabled],
  );
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- Undo ordering belongs to this shared queue client and resets with it.
  const undoOrder = useMemo(() => createQueuedUndoOrder(), [client]);
  const empty = useMemo(() => ({ queue: { messages: [], revision: 0 }, loaded: false }), []);
  const state = useSyncExternalStore(
    client?.subscribe ?? (() => () => {}),
    client?.snapshot ?? (() => empty),
  );
  // When the current read error was first seen. Reason: the client holds only the error text, and a
  // retry that fails the same way must keep the first time instead of looking newly failed.
  const [errorSeen, setErrorSeen] = useState<{ error: string; at: number; revision: number }>();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- records the first-seen time of the client's error text
  useEffect(() => {
    setErrorSeen((seen) => {
      // A retry clears the text while it runs, however long that takes; only a read that
      // delivered a queue ends the failure. The same text until then is the same failure.
      if (!state.error) return seen && state.queue.revision !== seen.revision ? undefined : seen;
      if (seen?.error === state.error) return seen;
      return { error: state.error, at: Date.now(), revision: state.queue.revision };
    });
  }, [state.error, state.queue.revision]);
  const failure =
    state.error && key && errorSeen?.error === state.error
      ? classifyQueueReadFailure(state.error, {
          machineId,
          environmentId,
          sessionId: key,
          at: errorSeen.at,
        })
      : undefined;
  const initializeRef = useRef<(() => Promise<void>) | undefined>(undefined);
  const wakeRef = useRef<(() => void) | undefined>(undefined);
  const lastWake = useRef(0);
  const mounted = useRef(false);
  const hasWaiting = useEffectEvent(() => !!client?.snapshot().queue.messages.length);
  useEffect(() => {
    // The first token is the initial read, which the client effect makes itself.
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      lastWake.current = Date.now();
      wakeRef.current?.();
    };
    const run = () => {
      read();
      // The Host takes a started message off the queue just after its turn shows, so this read can
      // still list it. While messages wait, one more read follows instead of the safety pass.
      timer = setTimeout(() => {
        if (!document.hidden && hasWaiting()) read();
      }, REMOTE_QUEUE_WAKE_MIN_MS);
    };
    const wait = lastWake.current + REMOTE_QUEUE_WAKE_MIN_MS - Date.now();
    // Too soon after the last wake: one read at the end of the window.
    if (wait > 0) timer = setTimeout(run, wait);
    else run();
    return () => clearTimeout(timer);
  }, [wakeToken]);
  useEffect(() => {
    if (!client || !key || !readable) return;
    let stopped = false;
    let initializing: Promise<void> | undefined;
    let polling: Promise<void> | undefined;
    let wakePending = false;
    let failures = 0;
    let absentMisses = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const initialize = (): Promise<void> => {
      if (stopped) return Promise.resolve();
      if (initializing) return initializing;
      // The Host holds the queue; there is no desktop copy to seed from.
      const request = client.initialize().finally(() => {
        if (initializing === request) initializing = undefined;
      });
      initializing = request;
      return request;
    };
    initializeRef.current = initialize;
    const poll = () => {
      if (stopped) return;
      if (polling) {
        wakePending = true;
        return;
      }
      const request = client.snapshot().loaded ? client.sync() : initialize();
      polling = request
        .catch((error) => {
          if (!stopped) client.hold(error);
        })
        .finally(() => {
          polling = undefined;
          if (stopped) return;
          const absent = client.absent();
          if (absent) {
            absentMisses = Math.min(5, absentMisses + 1);
            failures = 0;
          } else {
            absentMisses = 0;
            failures = client.snapshot().error ? Math.min(4, failures + 1) : 0;
          }
          // A hidden window waits for being shown (`visible`); a visible one only
          // keeps the slow safety pass, plus the backoff of a failing read.
          // An absent session (not yet stored on Host) backs off gently instead of
          // hammering the fast failure ladder.
          const delay = wakePending
            ? 0
            : document.hidden
              ? undefined
              : absent
                ? Math.min(300_000, REMOTE_QUEUE_SAFETY_MS * 2 ** (absentMisses - 1))
                : failures
                  ? remoteBackoffDelay(failures)
                  : REMOTE_QUEUE_SAFETY_MS;
          if (delay !== undefined)
            timer = setTimeout(() => {
              if (!document.hidden) poll();
            }, delay);
          wakePending = false;
        });
    };
    const wake = () => {
      if (stopped) return;
      clearTimeout(timer);
      poll();
    };
    wakeRef.current = wake;
    const visible = () => {
      if (!document.hidden) wake();
    };
    const stopRecovered = subscribeRemoteRecovered((recovered) => {
      if (!recovered || recovered === environmentId) wake();
    });
    const stopAppForeground = subscribeAppForeground(wake);
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", visible);
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (wakeRef.current === wake) wakeRef.current = undefined;
      stopRecovered();
      stopAppForeground();
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", visible);
      if (initializeRef.current === initialize) initializeRef.current = undefined;
    };
  }, [client, key, environmentId, readable]);
  // Why the host or this window holds the queue, for the banner of this pane.
  useEffect(() => {
    if (!client || !key) return;
    setQueueHoldReason(
      key,
      state.queue.status === "paused"
        ? ((state.queue as SharedQueue).holdReason ?? state.notice)
        : undefined,
    );
    return () => setQueueHoldReason(key, undefined);
  }, [client, key, state.queue, state.notice]);
  const retryRead = async () => {
    if (!client) return;
    const read = state.loaded ? client.retry() : (initializeRef.current?.() ?? Promise.resolve());
    await read.catch((error) => client.hold(error));
  };
  if (!enabled || !client)
    return {
      ...fallback,
      failure: undefined as ReturnType<typeof classifyQueueReadFailure> | undefined,
      // The saved-queue fallback has no Host read that can fail.
      currentError: (): string | undefined => undefined,
      // shortcut: the saved-queue fallback reports no read state, so its retry counts as settled at once.
      retryRead: async () => fallback.retry(),
      release: async (isCurrent: () => boolean = () => true) => {
        if (!isCurrent())
          throw new Error("Queue resume was cancelled. The messages remain queued.");
        fallback.release();
        return true;
      },
      canDrain: true,
      keep: async (message: RemoteQueueDraft, pause: boolean) => {
        try {
          fallback.enqueue(message);
        } catch {
          return false; // the saved queue is full
        }
        if (pause) fallback.pause();
        return true;
      },
      dispatch: (_id: string, _selected = false) => undefined,
      resolveDelivery: async (_id: string, _outcome: DeliveryReviewOutcome) => {},
      prepareSend: async (pause = true) => {
        if (pause) fallback.pause();
        return true;
      },
    };
  return {
    queue: state.queue,
    current: () => client.snapshot().queue,
    /** The read or write error as it is now, for code that runs after an await. */
    currentError: (): string | undefined => client.snapshot().error,
    loaded: state.loaded,
    error: state.error,
    /** The held read's machine, environment, session, operation, time and class. */
    failure,
    retry: () => void retryRead(),
    /** The same read, as a promise that settles when it ends, so a quiet retry waits for it. */
    retryRead,
    enqueue: (message: RemoteQueueDraft) =>
      client.update((queue) => enqueueRemoteMessage(queue, message)),
    remove: (id: string) => client.update((queue) => removeRemoteMessage(queue, id)),
    removeUndoable: (id: string) => {
      const before = client.snapshot().queue;
      const message = before.messages.find((row) => row.id === id);
      if (!message || !client.update((queue) => removeRemoteMessage(queue, id))) return false;
      const restored = { ...message, id: crypto.randomUUID() };
      const order = undoOrder.capture(
        before.messages.map((row) => row.id),
        id,
        restored.id,
      );
      let undone = false;
      return {
        dispose: order.dispose,
        undo: async () => {
          if (undone) return true;
          if (client.snapshot().error) await client.retry();
          if (client.snapshot().error) throw new Error(client.snapshot().error);
          const current = client.snapshot().queue;
          if (
            !current.messages.some((row) => row.id === restored.id || row.id === id) &&
            !client.update((queue) =>
              restoreRemoteMessage(queue, restored, order.ids(), id, before.status),
            )
          ) {
            throw new Error(
              client.snapshot().error ?? "The queue is being sent elsewhere. Wait and try again.",
            );
          }
          await client.sync(true);
          if (client.snapshot().error) throw new Error(client.snapshot().error);
          undone = true;
          return true;
        },
      };
    },
    edit: (id: string, text: string, attachments: Attachment[]) =>
      client.update((queue) => editRemoteMessage(queue, id, text, attachments)),
    setEditing: (id?: string) => client.update((queue) => setRemoteEditing(queue, id)),
    reorder: (ids: string[]) => client.update((queue) => reorderRemoteMessages(queue, ids)),
    release: async (isCurrent: () => boolean = () => true) => {
      await client.retry();
      if (!isCurrent()) throw new Error("Queue resume was cancelled. The messages remain queued.");
      if (!client.update((queue) => ({ ...releaseRemoteQueue(queue), editingId: undefined }), true))
        throw new Error(
          client.snapshot().error ?? "The queue is being sent elsewhere. Wait and try again.",
        );
      await client.sync();
      if (!isCurrent()) {
        client.update(pauseRemoteQueue);
        await client.sync();
        throw new Error("Queue resume was cancelled. The messages remain queued.");
      }
      if (!client.canDrain() && !client.hostDrains())
        throw new Error(client.snapshot().error ?? "The queue could not be resumed. Try again.");
      // An emptied queue means the released rows were already sent, not that Resume was undone.
      const settled = client.snapshot().queue;
      if (settled.messages.length && settled.status !== "active")
        throw new Error("Queue resume was cancelled. The messages remain queued.");
      return true;
    },
    pause: () => client.update(pauseRemoteQueue),
    /**
     * Settles a row whose delivery nobody confirmed, from this computer: the host
     * never sends such a row by itself. Delivered and discard take it out, send
     * again queues it and lets the queue drain, keep pauses the queue.
     */
    resolveDelivery: async (id: string, outcome: DeliveryReviewOutcome): Promise<void> => {
      if (client.snapshot().error || !client.snapshot().loaded) await client.retry();
      const row = client.snapshot().queue.messages.find((entry) => entry.id === id);
      if (!row?.deliveryUnknown) return; // another computer already decided
      if (!client.update((queue) => resolveUnknownRow(queue, id, outcome)))
        throw new Error(
          client.snapshot().error ?? "The queue is being sent elsewhere. Wait and try again.",
        );
      await client.sync(true);
      const left = client.snapshot().queue.messages.find((entry) => entry.id === id);
      if (client.snapshot().error || left?.deliveryUnknown)
        throw new Error(client.snapshot().error ?? "The choice could not be saved. Try again.");
    },
    /**
     * Puts a follow-up the host did not take back into the shared queue, paused
     * or not. The queue may be busy for a moment (the desktop is claiming a row,
     * a read is in flight), so this waits and tries again before it reports that
     * the message was not kept. It never drops the message on its own.
     */
    keep: async (message: RemoteQueueDraft, pause: boolean): Promise<boolean> => {
      for (let attempt = 0; attempt < KEEP_ATTEMPTS; attempt++) {
        if (attempt) {
          await new Promise((resolve) => setTimeout(resolve, KEEP_RETRY_MS * attempt));
          await client.retry().catch(() => {});
        }
        try {
          if (
            client.update((queue) => {
              const kept = queue.messages.some((row) => row.id === message.id)
                ? queue
                : enqueueRemoteMessage(queue, message);
              return pause ? pauseRemoteQueue(kept) : kept;
            })
          )
            return true;
        } catch {
          return false; // the queue is full: waiting does not make room
        }
      }
      return false;
    },
    // The host consumes a queued row with its command receipt, never with an optimistic UI return.
    sent: (_id: string) => {
      void client.sync().catch(() => {});
    },
    canDrain: client.canDrain(),
    dispatch: (id: string, selected = false) => client.dispatch(id, selected),
    /**
     * Before the owner sends one chosen row. `pause` holds the other rows while it goes out as its
     * own turn. A row that steers the running turn leaves the queue as it is: the Host takes the
     * row itself, and runs it next if the turn ends first.
     */
    prepareSend: async (pause = true) => {
      if (client.snapshot().error) {
        // A read that still fails holds the send: the message stays a draft and nothing is written.
        const read = await client.retry().then(
          () => true,
          () => false,
        );
        if (!read || client.snapshot().error) return false;
      }
      if (
        !client.update(
          (queue) => ({
            ...(pause ? pauseRemoteQueue(queue) : queue),
            editingId: undefined,
          }),
          true,
        )
      )
        return false;
      await client.sync();
      return client.canSendSelected();
    },
  };
}
