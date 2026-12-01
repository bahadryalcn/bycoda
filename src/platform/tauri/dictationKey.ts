import { invoke } from "@tauri-apps/api/core";
import { listenWindow } from "./listenWindow";

/** `src-tauri/src/voice/dictation_key.rs` sends this to the window that asked for the key. */
const EVENT = "bycoda-dictation-key";

/**
 * `press`: the key went down; it can turn dictation off. `hold`: it was held long enough to
 * turn dictation on. `suspended`: the computer is going to sleep.
 */
export type DictationKeySignal = "press" | "hold" | "suspended";

let sequence = 0;
/** Requests run in order, so a late stop cannot end a newer request. */
let queue: Promise<void> = Promise.resolve();

/**
 * Asks the Windows listener for one key (`CapsLock`, `Record` or modifiers with Command)
 * until the returned function runs. Other keys need no listener.
 */
export function watchDictationKey(
  trigger: string,
  holdMs: number,
  onSignal: (signal: DictationKeySignal) => void,
  onError: (error: unknown) => void,
): () => void {
  const id = ++sequence;
  let stopped = false;
  const unlisten = listenWindow<{ id: number; signal: DictationKeySignal }>(EVENT, (event) => {
    if (!stopped && event.payload.id === id) onSignal(event.payload.signal);
  });
  queue = queue
    .then(async () => {
      if (!stopped) await invoke("dictation_key_watch", { trigger, holdMs, id });
    })
    .catch((error: unknown) => {
      if (!stopped) onError(error);
    });
  return () => {
    if (stopped) return;
    stopped = true;
    unlisten();
    queue = queue
      .then(() => invoke<void>("dictation_key_unwatch", { id }))
      .catch((error: unknown) => console.warn("Could not stop the dictation key", error));
  };
}
