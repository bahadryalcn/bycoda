import {
  foregroundPollsVisible,
  subscribeAppForeground,
} from "../../../shared/lib/foregroundPolling";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { durableClientStore } from "./durableClientStore";
import { classifyQueueReadFailure } from "./remoteQueueReadFailure";
import { subscribeRemoteRecovered, useEnvironmentReadable } from "./remoteHealth";
import { remoteBackoffDelay } from "./remotePollingPolicy";
import type { Attachment } from "../../sessions";
import { createQueuedUndoOrder } from "../../sessions/public/messageQueue";
import { SharedQueueClient } from "./sharedQueueClient";
import { sameQueueValue, type SharedQueue } from "./sharedQueue";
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
  type RemoteQueue,
  type RemoteQueueDraft,
} from "./remoteQueue";
import { useRemoteQueue } from "./useRemoteQueue";
import {
  setQueueHoldReason,
  type DeliveryReviewOutcome,
} from "../../sessions/public/deliveryReview";

/**
 * The queue is read when something says it may have changed (the session's
 * snapshot moved, the window or tab was shown or focused, the host came back)
 * and, as a safety net, on this slow cadence while the tab and window are
 * visible (or while active work, leases, delivery or recovery need background
 * sync). Hidden idle queues read nothing until shown again.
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
/** Visibility, tab activation and focus events arriving together coalesce into one catch-up read. */
const FOREGROUND_WAKE_COALESCE_MS = 250;
/** A follow-up that could not be stored is tried again this many times, a little later each time. */
const KEEP_ATTEMPTS = 4;
const KEEP_RETRY_MS = 1_000;
const NOOP_SUBSCRIBE = () => () => {};
const EMPTY_SHARED_QUEUE_STATE: ReturnType<SharedQueueClient["snapshot"]> = {
  queue: { messages: [], revision: 0 },
  loaded: false,
};
const getEmptySharedQueueState = () => EMPTY_SHARED_QUEUE_STATE;

export type SharedRemoteQueueOptions = {
  /** Whether this session's tab is currently visible in the workspace (default: true). */
  visible?: boolean;
  /** Whether the session is actively running, sending, or awaiting turn recovery (default: false). */
  live?: boolean;
};

type DurableQueueRecord = {
  base?: SharedQueue;
  desired?: RemoteQueue;
  takeOwnership?: boolean;
};

function hasActiveQueueWork(
  queue: SharedQueue,
  options?: {
    live?: boolean;
    recovery?: string;
    hasPendingMutation?: boolean;
    heldLease?: boolean;
    foreignLease?: boolean;
  },
): boolean {
  if (
    options?.live ||
    options?.recovery ||
    options?.hasPendingMutation ||
    options?.heldLease ||
    options?.foreignLease
  )
    return true;
  if (queue.claim || queue.editingId) return true;
  if (queue.steerWhenReady && Object.keys(queue.steerWhenReady).length > 0) return true;
  if (queue.messages.length === 0) return false;
  if (queue.messages.some((row) => row.deliveryUnknown)) return true;
  return queue.status !== "paused" && queue.status !== "restored";
}

async function hasDurablePendingWork(environmentId: string, sessionId: string): Promise<boolean> {
  try {
    const store = durableClientStore("shared-queue.v3");
    const tuple = JSON.stringify([environmentId, sessionId, "remote"]);
    const [stored, journal] = await Promise.all([
      store.read<DurableQueueRecord>(tuple),
      store.read<unknown>(`${tuple}:send`),
    ]);
    if (journal?.value) return true;
    const record = stored?.value;
    if (!record) return false;
    if (record.takeOwnership) return true;
    const { base, desired } = record;
    if (base && desired) {
      if (
        base.status !== desired.status ||
        base.editingId !== desired.editingId ||
        !sameQueueValue(base.messages, desired.messages)
      )
        return true;
      return hasActiveQueueWork({ ...base, ...desired });
    }
    return false;
  } catch {
    return false;
  }
}

/** Old hosts retain their existing local queue; upgraded hosts own shared state. */
export function useSharedRemoteQueue(
  key: string | undefined,
  machineId: string,
  environmentId: string,
  enabled: boolean,
  /** Changes when the host reported the session moved (its snapshot revision or status):
   * the queue is read at once instead of waiting for the safety pass. */
  wakeToken?: unknown,
  options?: SharedRemoteQueueOptions,
) {
  const tabVisible = options?.visible ?? true;
  const live = options?.live ?? false;
  const fallback = useRemoteQueue(enabled ? undefined : key);
  const readable = useEnvironmentReadable(enabled ? environmentId : undefined);
  const client = useMemo(
    () => (enabled && key ? new SharedQueueClient(machineId, environmentId, key) : undefined),
    [key, machineId, environmentId, enabled],
  );
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- Undo ordering belongs to this shared queue client and resets with it.
  const undoOrder = useMemo(() => createQueuedUndoOrder(), [client]);
  const state = useSyncExternalStore(
    client?.subscribe ?? NOOP_SUBSCRIBE,
    client?.snapshot ?? getEmptySharedQueueState,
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
  const tabVisibleRef = useRef(tabVisible);
  tabVisibleRef.current = tabVisible;
  const liveRef = useRef(live);
  liveRef.current = live;
  const prevVisibleRef = useRef(tabVisible);
  const prevLiveRef = useRef(live);
  const mutationTokenRef = useRef(0);
  const pendingMutationClientRef = useRef<SharedQueueClient | undefined>(undefined);
  const initializeRef = useRef<(() => Promise<void>) | undefined>(undefined);
  const wakeRef = useRef<(() => void) | undefined>(undefined);
  const shouldSyncRef = useRef<() => boolean>(() => false);
  const syncActivityRef = useRef<((prevVisible: boolean, prevLive: boolean) => void) | undefined>(
    undefined,
  );
  const lastWake = useRef<number | undefined>(undefined);
  const mounted = useRef(false);
  const activityMounted = useRef(false);
  const hasWaiting = useEffectEvent(() => !!client?.snapshot().queue.messages.length);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Owns Host queue polling timers, visibility/focus/online listeners and recovery subscriptions while mounted.
  useEffect(() => {
    if (!client || !key || !readable) return;
    let stopped = false;
    let initializing: Promise<void> | undefined;
    let polling: Promise<void> | undefined;
    let wakePending = false;
    let failures = 0;
    let absentMisses = 0;
    let lastForegroundWakeAt: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isVisible = () => tabVisibleRef.current && foregroundPollsVisible();
    const needsBackgroundSync = () => {
      const current = client.snapshot();
      return hasActiveQueueWork(current.queue, {
        live: liveRef.current,
        recovery: current.recovery,
        hasPendingMutation: pendingMutationClientRef.current === client,
        heldLease: !!client.heldLease(),
        foreignLease: client.foreignLeaseEnds() !== undefined,
      });
    };
    const shouldSync = () => isVisible() || needsBackgroundSync();
    shouldSyncRef.current = shouldSync;
    const clearScheduled = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const scheduleNext = () => {
      if (stopped || polling) return;
      clearScheduled();
      if (!shouldSync()) {
        wakePending = false;
        return;
      }
      const absent = client.absent();
      const foreignLeaseEnds = client.foreignLeaseEnds();
      const leaseDelay =
        foreignLeaseEnds !== undefined
          ? Math.max(250, foreignLeaseEnds - Date.now() + 250)
          : undefined;
      // A hidden idle queue waits for visibility/focus or active work; visible or active queues
      // keep the slow safety pass, lease-expiry check, or failure/absent backoff.
      const baseDelay = absent
        ? Math.min(300_000, REMOTE_QUEUE_SAFETY_MS * 2 ** Math.max(0, absentMisses - 1))
        : failures
          ? remoteBackoffDelay(failures)
          : leaseDelay !== undefined
            ? Math.min(REMOTE_QUEUE_SAFETY_MS, leaseDelay)
            : REMOTE_QUEUE_SAFETY_MS;
      const delay = wakePending ? 0 : baseDelay;
      wakePending = false;
      timer = setTimeout(() => {
        timer = undefined;
        if (shouldSync()) poll();
      }, delay);
    };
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
      clearScheduled();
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
          if (!client.snapshot().error && pendingMutationClientRef.current === client) {
            pendingMutationClientRef.current = undefined;
          }
          scheduleNext();
        });
    };
    const wake = () => {
      if (stopped) return;
      clearScheduled();
      poll();
    };
    const wakeForeground = () => {
      if (stopped || !isVisible()) return;
      if (
        lastForegroundWakeAt !== undefined &&
        elapsedSince(lastForegroundWakeAt) < FOREGROUND_WAKE_COALESCE_MS
      )
        return;
      lastForegroundWakeAt = monotonicNow();
      wake();
    };
    const wakeIfActive = () => {
      if (stopped || !shouldSync()) return;
      wake();
    };
    wakeRef.current = wake;
    syncActivityRef.current = (prevVisible: boolean, prevLive: boolean) => {
      if (stopped) return;
      const nextVisible = tabVisibleRef.current;
      const nextLive = liveRef.current;
      if (!nextVisible && prevVisible) {
        lastForegroundWakeAt = undefined;
        if (!needsBackgroundSync()) clearScheduled();
      }
      if (nextVisible && !prevVisible) {
        wakeForeground();
        return;
      }
      if (nextLive && !prevLive) {
        if (!polling) wake();
        return;
      }
      if (!nextLive && prevLive && !shouldSync()) clearScheduled();
    };
    const onVisibility = () => {
      if (!isVisible()) {
        lastForegroundWakeAt = undefined;
        if (!needsBackgroundSync()) clearScheduled();
        return;
      }
      wakeForeground();
    };
    const stopClient = client.subscribe(() => {
      if (stopped || polling) return;
      if (!shouldSync()) {
        clearScheduled();
        return;
      }
      if (client.snapshot().error && failures === 0) failures = 1;
      if (timer === undefined) scheduleNext();
    });
    const stopRecovered = subscribeRemoteRecovered((recovered) => {
      if (!recovered || recovered === environmentId) wakeIfActive();
    });
    const stopAppForeground = subscribeAppForeground(wakeForeground);
    window.addEventListener("online", wakeIfActive);
    document.addEventListener("visibilitychange", onVisibility);
    if (shouldSync()) {
      poll();
    } else {
      void hasDurablePendingWork(environmentId, key).then((pending) => {
        if (!stopped && pending) poll();
      });
    }
    return () => {
      stopped = true;
      clearScheduled();
      if (wakeRef.current === wake) wakeRef.current = undefined;
      if (shouldSyncRef.current === shouldSync) shouldSyncRef.current = () => false;
      syncActivityRef.current = undefined;
      stopClient();
      stopRecovered();
      stopAppForeground();
      window.removeEventListener("online", wakeIfActive);
      document.removeEventListener("visibilitychange", onVisibility);
      if (initializeRef.current === initialize) initializeRef.current = undefined;
    };
  }, [client, key, environmentId, readable]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Schedules throttled queue reads when the session's turn wake token moves.
  useEffect(() => {
    // The first token is the initial read, which the client effect makes itself.
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const turnEnded = prevLiveRef.current && !liveRef.current;
    if (!shouldSyncRef.current() && !turnEnded) return;
    const allowHiddenOnce = turnEnded;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      lastWake.current = monotonicNow();
      wakeRef.current?.();
    };
    const run = () => {
      if (!shouldSyncRef.current() && !allowHiddenOnce) return;
      read();
      // The Host takes a started message off the queue just after its turn shows, so this read can
      // still list it. While messages wait, one more read follows instead of the safety pass.
      timer = setTimeout(() => {
        if (shouldSyncRef.current() && hasWaiting()) read();
      }, REMOTE_QUEUE_WAKE_MIN_MS);
    };
    const wait =
      lastWake.current === undefined
        ? 0
        : REMOTE_QUEUE_WAKE_MIN_MS - elapsedSince(lastWake.current);
    // Too soon after the last wake: one read at the end of the window.
    if (wait > 0) timer = setTimeout(run, wait);
    else run();
    return () => clearTimeout(timer);
  }, [wakeToken]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs queue polling timers and coalesced wakeups when tab visibility or live session activity changes.
  useEffect(() => {
    const prevVisible = prevVisibleRef.current;
    const prevLive = prevLiveRef.current;
    prevVisibleRef.current = tabVisible;
    prevLiveRef.current = live;
    if (!activityMounted.current) {
      activityMounted.current = true;
      return;
    }
    syncActivityRef.current?.(prevVisible, prevLive);
  }, [tabVisible, live]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Publishes this pane's queue hold reason to the shared delivery-review store while mounted.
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
    const read = client.snapshot().loaded
      ? client.retry()
      : (initializeRef.current?.() ?? Promise.resolve());
    await read.catch((error) => client.hold(error));
  };
  const mutate = (change: (queue: RemoteQueue) => RemoteQueue, takeOwnership = false): boolean => {
    if (!client) return false;
    const previous = pendingMutationClientRef.current;
    const token = ++mutationTokenRef.current;
    pendingMutationClientRef.current = client;
    const ok = client.update(change, takeOwnership);
    if (!ok) {
      if (mutationTokenRef.current === token) pendingMutationClientRef.current = previous;
      return false;
    }
    void client.sync().then(
      () => {
        if (
          mutationTokenRef.current === token &&
          pendingMutationClientRef.current === client &&
          !client.snapshot().error
        )
          pendingMutationClientRef.current = undefined;
      },
      () => {
        // Failed mutation stays pending so recovery, online or backoff retries it even while hidden.
      },
    );
    return true;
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
    enqueue: (message: RemoteQueueDraft) => mutate((queue) => enqueueRemoteMessage(queue, message)),
    remove: (id: string) => mutate((queue) => removeRemoteMessage(queue, id)),
    removeUndoable: (id: string) => {
      const before = client.snapshot().queue;
      const message = before.messages.find((row) => row.id === id);
      if (!message || !mutate((queue) => removeRemoteMessage(queue, id))) return false;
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
            !mutate((queue) =>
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
    edit: (id: string, text: string, attachments: Attachment[]) => {
      client.endLocalEdit(id);
      return mutate((queue) => editRemoteMessage(queue, id, text, attachments));
    },
    setEditing: (id?: string) => {
      if (id) client.beginLocalEdit(id);
      else client.endLocalEdit();
      return mutate((queue) => setRemoteEditing(queue, id));
    },
    reorder: (ids: string[]) => mutate((queue) => reorderRemoteMessages(queue, ids)),
    release: async (isCurrent: () => boolean = () => true) => {
      await client.retry();
      if (!isCurrent()) throw new Error("Queue resume was cancelled. The messages remain queued.");
      if (!mutate((queue) => ({ ...releaseRemoteQueue(queue), editingId: undefined }), true))
        throw new Error(
          client.snapshot().error ?? "The queue is being sent elsewhere. Wait and try again.",
        );
      await client.sync();
      if (!isCurrent()) {
        mutate(pauseRemoteQueue);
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
    pause: () => mutate(pauseRemoteQueue),
    /**
     * Settles a row whose delivery nobody confirmed, from this computer: the host
     * never sends such a row by itself. Delivered and discard take it out, send
     * again queues it and lets the queue drain, keep pauses the queue.
     */
    resolveDelivery: async (id: string, outcome: DeliveryReviewOutcome): Promise<void> => {
      if (client.snapshot().error || !client.snapshot().loaded) await client.retry();
      const row = client.snapshot().queue.messages.find((entry) => entry.id === id);
      if (!row?.deliveryUnknown) return; // another computer already decided
      if (!mutate((queue) => resolveUnknownRow(queue, id, outcome)))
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
            mutate((queue) => {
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
        !mutate(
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
