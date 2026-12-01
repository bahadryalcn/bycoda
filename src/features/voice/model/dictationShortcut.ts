import { watchDictationKey, watchSleep } from "../../../platform/tauri/dictationKey";
import { IS_MAC } from "../../../platform/tauri/platform";
import { errorText } from "../../../shared/lib/errors";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import {
  canonicalHoldKey,
  holdKeyFromModifiers,
  holdKeyNeedsListener,
  keybindingPressed,
  storedKeybinding,
  subscribeKeybindings,
} from "../../settings/public/settings";
import { activeDictations, subscribeDictations } from "./dictationActivity";
import { readComputerLocked } from "./voicePresence";
import { loadVoiceSettings, subscribeVoiceSettings } from "./voiceSettings";

export const DICTATION_COMMAND = "Voice: Dictate";

/** A hold that is reported this late (the window was blocked or asleep) starts nothing. */
const LATE_HOLD_MS = 2_000;
/** Hidden windows may run timers only once a minute; a longer gap means the computer slept. */
const SLEEP_GAP_MS = 90_000;

/** One message box that can receive dictated text. */
export type DictationKeyTarget = {
  /** Dictation is on, the box can be used and it has the keyboard focus. */
  ready: () => boolean;
  start: () => void;
  error: (message: string) => void;
};

/** Whether the box has the focus, also while its rich editor stands in for the textarea. */
export function dictationFieldFocused(field: HTMLTextAreaElement | null | undefined): boolean {
  const focused = field?.ownerDocument.activeElement;
  if (!field || !focused) return false;
  return (
    focused === field ||
    (focused.hasAttribute("data-composer-inline-input") && !!field.parentElement?.contains(focused))
  );
}

const targets = new Set<DictationKeyTarget>();
let detach: (() => void) | undefined;

/**
 * Connects a message box to the dictation key. Holding the key turns dictation on in the
 * focused box, and it stays on after release. Pressing the key again stops it, whichever
 * box has the focus. All boxes of a window share one set of listeners.
 */
export function registerDictationKey(target: DictationKeyTarget): () => void {
  targets.add(target);
  detach ??= attach();
  return () => {
    if (!targets.delete(target) || targets.size) return;
    detach?.();
    detach = undefined;
  };
}

/** Stops every dictation in this window. What was already said is still transcribed. */
function stopDictation(): boolean {
  const runs = activeDictations();
  for (const run of runs)
    void Promise.resolve(run.stop()).catch((error: unknown) =>
      console.warn("Could not finish dictation", error),
    );
  return runs.length > 0;
}

function attach(): () => void {
  /** The key that started this press; undefined once it is released. */
  let held: string | undefined;
  /** Modifiers are down for another shortcut; wait until all of them are released. */
  let blocked = false;
  /** This press may still turn dictation on. */
  let armed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watched = "";
  let unwatch: (() => void) | undefined;
  let stopPresence: (() => void) | undefined;

  const focusedTarget = () => [...targets].find((target) => target.ready());

  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    armed = false;
  };
  const press = () => {
    cancel();
    // A press that stops dictation never starts it again, however long it is held.
    armed = !stopDictation() && !!focusedTarget();
  };
  const hold = () => {
    // The box stays the active element after its window loses the focus.
    const allowed = armed && document.hasFocus() && !activeDictations().length;
    const target = allowed ? focusedTarget() : undefined;
    cancel();
    target?.start();
  };
  const begin = (key: string) => {
    held = key;
    press();
    if (!armed) return;
    const holdMs = loadVoiceSettings().dictationHoldMs;
    const started = monotonicNow();
    timer = setTimeout(() => {
      if (elapsedSince(started) < holdMs + LATE_HOLD_MS) hold();
      else cancel();
    }, holdMs);
  };
  const reset = () => {
    cancel();
    held = undefined;
    blocked = false;
  };

  const keydown = (event: KeyboardEvent) => {
    const key = event.code || event.key;
    if (event.repeat) {
      // Keep repeats of the held shortcut away from other commands.
      if (held === key && !canonicalHoldKey(storedKeybinding(DICTATION_COMMAND) ?? ""))
        event.preventDefault();
      return;
    }
    if (event.isComposing) return cancel();
    const shortcut = storedKeybinding(DICTATION_COMMAND);
    const holdKey = shortcut && canonicalHoldKey(shortcut);
    if (held || !holdKey) cancel();
    if (!shortcut || held) {
      blocked ||= !!holdKey;
      return;
    }
    if (holdKey) {
      // The Windows listener reports these keys.
      if (holdKeyNeedsListener(holdKey) && !IS_MAC) return;
      const modifier = /^(?:Control|Meta|Alt|Shift)$/.test(event.key);
      // AltGr types characters; on Windows it also looks like Ctrl+Alt.
      if (!modifier || event.getModifierState?.("AltGraph")) blocked = true;
      else if (!blocked && holdKeyFromModifiers(event) === holdKey) begin(key);
      return;
    }
    if (event.defaultPrevented || (!focusedTarget() && !activeDictations().length)) return;
    const standard =
      (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
      event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === "m";
    if (!keybindingPressed(DICTATION_COMMAND, event, standard)) return;
    event.preventDefault();
    begin(key);
  };
  const keyup = (event: KeyboardEvent) => {
    const modifier = /^(?:Control|Meta|Alt|Shift)$/.test(event.key);
    // macOS sends no release for a letter while Command is down, so releasing any
    // modifier of the shortcut ends the press too.
    if (held && (held === (event.code || event.key) || modifier)) {
      cancel();
      held = undefined;
      blocked = true;
    }
    if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) blocked = false;
  };

  const sync = () => {
    const runs = activeDictations().length > 0;
    if (runs) stopPresence ??= stopWhenAway();
    else {
      stopPresence?.();
      stopPresence = undefined;
    }
    const shortcut = storedKeybinding(DICTATION_COMMAND);
    const needed =
      !!shortcut &&
      !IS_MAC &&
      holdKeyNeedsListener(shortcut) &&
      document.hasFocus() &&
      (runs || !!focusedTarget());
    const holdMs = loadVoiceSettings().dictationHoldMs;
    const wanted = needed ? `${shortcut}:${holdMs}` : "";
    if (wanted === watched) return;
    unwatch?.();
    unwatch = undefined;
    watched = wanted;
    reset();
    if (!needed) return;
    unwatch = watchDictationKey(
      shortcut,
      holdMs,
      (signal) => {
        if (signal === "press") press();
        else hold();
      },
      (error) => {
        // Try again at the next focus change instead of leaving the key dead.
        watched = "";
        focusedTarget()?.error(errorText(error));
      },
    );
  };
  // The new focus is known only after the event.
  let syncing: ReturnType<typeof setTimeout> | undefined;
  const syncSoon = () => {
    clearTimeout(syncing);
    syncing = setTimeout(sync, 0);
  };
  const blur = () => {
    reset();
    syncSoon();
  };

  const listeners = new AbortController();
  const { signal } = listeners;
  window.addEventListener("keydown", keydown, { signal });
  window.addEventListener("keyup", keyup, { signal });
  window.addEventListener("pointerdown", cancel, { signal, capture: true });
  window.addEventListener("wheel", cancel, { signal, capture: true, passive: true });
  window.addEventListener("blur", blur, { signal });
  window.addEventListener("focus", syncSoon, { signal });
  document.addEventListener("focusin", syncSoon, { signal });
  document.addEventListener("focusout", syncSoon, { signal });
  document.addEventListener("visibilitychange", blur, { signal });
  const stops = [
    subscribeKeybindings(syncSoon),
    subscribeVoiceSettings(syncSoon),
    subscribeDictations(syncSoon),
  ];
  syncSoon();

  return () => {
    listeners.abort();
    clearTimeout(syncing);
    cancel();
    for (const stop of stops) stop();
    stopPresence?.();
    unwatch?.();
  };
}

/**
 * While dictation is on: closes the microphone when the computer is locked or sleeps. The
 * sleep notice needs no key listener, so it works with every dictation key. Where there is
 * no notice, the time gap and the gap in the audio (see `Dictation`) find the sleep later.
 */
function stopWhenAway(): () => void {
  let stopped = false;
  let reading = false;
  const readLock = async () => {
    if (reading) return;
    reading = true;
    const locked = await readComputerLocked();
    reading = false;
    if (locked && !stopped) stopDictation();
  };
  const unwatchSleep = watchSleep(() => stopDictation());
  let last = Date.now();
  void readLock();
  const check = setInterval(() => {
    const now = Date.now();
    if (now - last > SLEEP_GAP_MS) stopDictation();
    last = now;
    void readLock();
  }, 5_000);
  return () => {
    stopped = true;
    clearInterval(check);
    unwatchSleep();
  };
}
