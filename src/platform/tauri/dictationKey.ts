import { invoke } from "@tauri-apps/api/core";
import { listenWindow } from "./listenWindow";

/** `src-tauri/src/voice/dictation_key.rs` sends this to the window that asked for the key. */
const EVENT = "bycoda-dictation-key";
/** The listener drops a key that is not renewed for 15 s (`LEASE_MS` in `lease.rs`). */
const RENEW_MS = 5_000;
/** A hold that arrives this late (the page was blocked) is no longer the owner's gesture. */
const LATE_HOLD_MS = 2_000;

/**
 * `press`: the key went down; it can turn dictation off. `hold`: it was held long enough to
 * turn dictation on.
 */
export type DictationKeySignal = "press" | "hold";
/** `at`: when it happened, as `Date.now()` of this computer. */
type KeyEvent = { id: number; signal: DictationKeySignal | "suspended"; at: number };

type Watch = {
  id: number;
  trigger: string;
  holdMs: number;
  onError: (error: unknown) => void;
};

// A reloaded page must not reuse the ids of the page before it.
let sequence = Date.now();
/** Requests run in order, so a late stop cannot end a newer request. */
let queue: Promise<void> = Promise.resolve();
/** Keys that are wanted now, oldest first. */
let watches: Watch[] = [];
/** The key the listener has now. */
let applied: Watch | undefined;
let renewal: ReturnType<typeof setInterval> | undefined;

/** The settings recorder comes first, so nothing replaces its key while it records. */
const wantedWatch = () =>
  watches.filter((watch) => watch.trigger === "Record").pop() ?? watches[watches.length - 1];

function enqueue(step: () => Promise<void>) {
  queue = queue
    .then(step)
    .catch((error: unknown) => console.warn("Could not update the dictation key", error));
}

const request = ({ id, trigger, holdMs }: Watch, renew: boolean) =>
  invoke<boolean>("dictation_key_watch", { trigger, holdMs, id, renew });

/** Gives the listener the key that is wanted now, also the one from before a recording. */
async function reconcile() {
  const wanted = wantedWatch();
  if (wanted === applied) return;
  const previous = applied;
  applied = undefined;
  if (!wanted) {
    if (previous) await invoke<void>("dictation_key_unwatch", { id: previous.id });
    return;
  }
  try {
    await request(wanted, false);
    applied = wanted;
  } catch (error) {
    const current = watches.includes(wanted);
    watches = watches.filter((watch) => watch !== wanted);
    if (current) wanted.onError(error);
    // The refused key may have replaced nothing. An older one that is still wanted is
    // requested again below.
    if (previous) await invoke<void>("dictation_key_unwatch", { id: previous.id });
  }
  enqueue(reconcile);
}

async function renew() {
  const current = applied;
  if (!current || current !== wantedWatch()) return reconcile();
  if (await request(current, true)) return;
  // The page was blocked for too long, or another window has the key now.
  applied = undefined;
  if (document.hasFocus()) await reconcile();
}

function changed() {
  if (watches.length)
    renewal ??= setInterval(() => {
      if (applied || document.hasFocus()) enqueue(renew);
    }, RENEW_MS);
  else {
    clearInterval(renewal);
    renewal = undefined;
  }
  enqueue(reconcile);
}

/**
 * Asks the Windows listener for one key (`CapsLock`, `Record` or modifiers with Command)
 * until the returned function runs. Other keys need no listener. The newest request gets
 * the key. When it stops, the one before it gets the key back.
 */
export function watchDictationKey(
  trigger: string,
  holdMs: number,
  onSignal: (signal: DictationKeySignal) => void,
  onError: (error: unknown) => void,
): () => void {
  const watch: Watch = { id: ++sequence, trigger, holdMs, onError };
  const unlisten = listenWindow<KeyEvent>(EVENT, ({ payload: { id, signal, at } }) => {
    if (id !== watch.id || signal === "suspended") return;
    // Also refuses times from the future: the clock was changed, so the age is unknown.
    const now = Date.now();
    if (signal === "hold" && Math.abs(now - at) > LATE_HOLD_MS) return;
    onSignal(signal);
  });
  watches = [...watches, watch];
  changed();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    unlisten();
    watches = watches.filter((other) => other !== watch);
    changed();
  };
}

/**
 * Runs `onSleep` when Windows is going to sleep, without a key listener, until the returned
 * function runs. Other systems send no notice.
 */
export function watchSleep(onSleep: () => void): () => void {
  const id = ++sequence;
  let stopped = false;
  const unlisten = listenWindow<KeyEvent>(EVENT, ({ payload }) => {
    if (payload.id === id && payload.signal === "suspended") onSleep();
  });
  let watching = false;
  let renewal: ReturnType<typeof setInterval> | undefined;
  const ask = () =>
    invoke("dictation_key_watch", { trigger: "Sleep", holdMs: 0, id, renew: false });
  queue = queue.then(async () => {
    if (stopped) return;
    try {
      await ask();
      watching = true;
      if (stopped) return;
      // The listener forgets it when any WebView process fails; asking twice changes nothing.
      renewal = setInterval(() => {
        enqueue(async () => {
          if (!stopped) await ask();
        });
      }, RENEW_MS);
    } catch {
      // Callers have a slower check for systems without this notice.
    }
  });
  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(renewal);
    unlisten();
    enqueue(async () => {
      if (watching) await invoke<void>("dictation_key_unwatch", { id });
    });
  };
}
