import { invoke } from "@tauri-apps/api/core";
import { listenWindow } from "./listenWindow";

/** `src-tauri/src/voice/dictation_key.rs` sends this to the window that asked for the key. */
const EVENT = "bycoda-dictation-key";
/** The native lease allows extra time for timer throttling on hidden global watches. */
const RENEW_MS = 5_000;
/** A hold that arrives this late (the page was blocked) is no longer the owner's gesture. */
const LATE_HOLD_MS = 2_000;

/**
 * A trigger reports `press` then `hold` after the threshold, or both when a clean tap ends.
 * Push-to-talk ends with `release` after a hold, or `cancel` if interrupted.
 */
export type DictationKeySignal = "press" | "hold" | "release" | "cancel";
export type DictationKeyOptions = {
  global?: boolean;
  pushToTalk?: boolean;
  tap?: boolean;
  active?: boolean;
};
/** `at`: when it happened, as `Date.now()` of this computer. */
type KeyEvent = {
  id: number;
  signal: DictationKeySignal | "suspended" | "unavailable";
  at: number;
};

type Watch = {
  id: number;
  trigger: string;
  holdMs: number;
  options?: DictationKeyOptions;
  held: boolean;
  onSignal: (signal: DictationKeySignal) => void;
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
let unlistenKey: (() => void) | undefined;

/** The settings recorder comes first, so nothing replaces its key while it records. */
const wantedWatch = () =>
  watches.filter((watch) => watch.trigger === "Record").pop() ?? watches[watches.length - 1];

function enqueue(step: () => Promise<void>) {
  queue = queue
    .then(step)
    .catch((error: unknown) => console.warn("Could not update the dictation key", error));
}

const request = ({ id, trigger, holdMs, options }: Watch, renew: boolean) =>
  invoke<boolean>("dictation_key_watch", {
    trigger,
    holdMs,
    id,
    renew,
    ...(options && { options }),
  });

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
  if (current.options?.global || document.hasFocus()) await reconcile();
}

function changed() {
  if (watches.length)
    renewal ??= setInterval(() => {
      if (applied || wantedWatch()?.options?.global || document.hasFocus()) enqueue(renew);
    }, RENEW_MS);
  else {
    clearInterval(renewal);
    renewal = undefined;
    // A synchronous pin update keeps the native subscription. Re-registering here
    // would leave a gap just when the owner can release push-to-talk.
    queueMicrotask(() => {
      if (watches.length) return;
      unlistenKey?.();
      unlistenKey = undefined;
    });
  }
  enqueue(reconcile);
}

/**
 * Watches a native Windows shortcut until the returned function runs.
 * Global watches remain eligible in the background. The active owner can update its pin
 * by replacing its watch synchronously with the same binding and a new `active` value.
 */
export function watchDictationKey(
  trigger: string,
  holdMs: number,
  onSignal: (signal: DictationKeySignal) => void,
  onError: (error: unknown) => void,
  options?: DictationKeyOptions,
): () => void {
  const previous = applied;
  const updatingPin =
    previous &&
    !watches.includes(previous) &&
    previous.trigger === trigger &&
    previous.holdMs === holdMs &&
    previous.options?.global === options?.global &&
    previous.options?.tap === options?.tap &&
    previous.options?.pushToTalk === options?.pushToTalk &&
    Boolean(previous.options?.active) !== Boolean(options?.active);
  const watch: Watch = {
    id: updatingPin ? previous.id : ++sequence,
    held: updatingPin ? previous.held : false,
    trigger,
    holdMs,
    options,
    onSignal,
    onError,
  };
  unlistenKey ??= listenWindow<KeyEvent>(EVENT, ({ payload: { id, signal, at } }) => {
    const watch = watches.find((candidate) => candidate.id === id);
    if (!watch || signal === "suspended") return;
    const { options, onSignal, onError } = watch;
    if (signal === "unavailable") {
      watches = watches.filter((entry) => entry !== watch);
      changed();
      onError(new Error("The Windows shortcut is no longer available"));
      return;
    }
    // Also refuses times from the future: the clock was changed, so the age is unknown.
    const late = Math.abs(Date.now() - at) > LATE_HOLD_MS;
    if (signal === "press" && late && (options?.global || options?.pushToTalk || options?.tap)) {
      return;
    }
    if (signal === "hold") {
      if (late) return;
      watch.held = true;
    } else if (signal === "release") {
      if (!options?.pushToTalk || !watch.held) return;
      watch.held = false;
      if (late) {
        onSignal("cancel");
        return;
      }
    } else {
      watch.held = false;
    }
    onSignal(signal);
  });
  watches = [...watches, watch];
  changed();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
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
