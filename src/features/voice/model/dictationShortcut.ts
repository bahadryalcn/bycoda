import {
  watchDictationKey,
  watchSleep,
  type DictationKeySignal,
} from "../../../platform/tauri/dictationKey";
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
import { activeDictations, cancelDictations, subscribeDictations } from "./dictationActivity";
import { readComputerLocked } from "./voicePresence";
import { loadVoiceSettings, subscribeVoiceSettings, type VoiceSettings } from "./voiceSettings";

export const DICTATION_COMMAND = "Voice: Dictate";

/** A hold that is reported this late (the window was blocked or asleep) starts nothing. */
const LATE_HOLD_MS = 2_000;
/** Hidden windows may run timers only once a minute; a longer gap means the computer slept. */
const SLEEP_GAP_MS = 90_000;
/** A press whose release never arrived stops holding back listener changes after this. */
const LOST_RELEASE_MS = 10_000;

/** One place that can receive dictated text: a message box, or the app-wide target. */
export type DictationKeyTarget = {
  /**
   * Message box: dictation is on, the box can be used and it has the keyboard focus.
   * App-wide target: dictation outside a message box can start now.
   */
  ready: () => boolean;
  /**
   * The box belongs to the session selected in this window and can take dictation while
   * another app has the focus. Absent for the app-wide target.
   */
  selected?: () => boolean;
  /** `background`: the box did not have the focus when the key started it. */
  start: (gesture?: { background: boolean }) => void;
  /**
   * Push-to-talk release: stops this box's run. `send` asks it to send the message through
   * its normal Send once the run finished cleanly. Without it, the release only stops.
   */
  release?: (send: boolean) => void;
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
let external: DictationKeyTarget | undefined;
/** The selected message box that had the focus last. */
let recent: DictationKeyTarget | undefined;
let detach: (() => void) | undefined;

function connect() {
  detach ??= attach();
}
function disconnect() {
  if (targets.size || external) return;
  detach?.();
  detach = undefined;
}

/**
 * Connects a message box to the dictation key. In hold mode, holding the key turns dictation
 * on in the focused box, and it stays on after release; pressing again stops it. Tap mode
 * toggles on a clean release; push-to-talk records while the key is held. All boxes of a
 * window share one set of listeners.
 */
export function registerDictationKey(target: DictationKeyTarget): () => void {
  targets.add(target);
  connect();
  return () => {
    if (!targets.delete(target)) return;
    if (recent === target) recent = undefined;
    disconnect();
  };
}

/**
 * Connects the app-wide target that dictates outside a message box (copy or insert). With
 * the app-wide key on, it receives the key when Bycoda has no focused message box and the
 * destination is not a session, or when no selected session can take the text. A focused
 * message box always wins. One per window; the newest replaces an earlier one.
 */
export function registerExternalDictationTarget(target: DictationKeyTarget): () => void {
  external = target;
  connect();
  return () => {
    if (external !== target) return;
    external = undefined;
    disconnect();
  };
}

/** Stops every dictation in this window. What was already said is still transcribed. */
function stopDictation(fromKey = false): boolean {
  const runs = activeDictations();
  for (const run of runs)
    void Promise.resolve(
      fromKey && runs.length === 1 && run.stopFromShortcut
        ? run.stopFromShortcut()
        : fromKey && run.finishFromKey
          ? run.finishFromKey()
          : run.stop(),
    ).catch((error: unknown) => console.warn("Could not finish dictation", error));
  return runs.length > 0;
}

const focusedTarget = () => [...targets].find((target) => target.ready());

/**
 * The message box of the selected session. When a window shows more than one, only the one
 * that had the focus last qualifies; otherwise none does, so text never goes to a guess.
 */
function selectedTarget(): DictationKeyTarget | undefined {
  const selected = [...targets].filter((target) => target.selected?.());
  if (selected.length === 1) return selected[0];
  return selected.find((target) => target === recent);
}

const globalKey = (settings: VoiceSettings) =>
  settings.dictationEnabled && settings.dictationGlobal;

/** Where the key starts dictation now; undefined when nothing can take it. */
function routeDictation(): DictationKeyTarget | undefined {
  if (document.hasFocus()) {
    const focused = focusedTarget();
    if (focused) return focused;
  }
  const settings = loadVoiceSettings();
  if (!globalKey(settings)) return undefined;
  const session = settings.dictationDestination === "session" ? selectedTarget() : undefined;
  if (session) return session;
  return external?.ready() ? external : undefined;
}

/** The Windows listener (or, app-wide, the system listener) reports this key. */
function nativeKey(shortcut: string | null | undefined, settings: VoiceSettings): boolean {
  if (!shortcut) return false;
  if (globalKey(settings)) return true;
  return !IS_MAC && (holdKeyNeedsListener(shortcut) || settings.dictationMode !== "hold");
}

/** One key gesture, from press to release. */
type Gesture = {
  mode: VoiceSettings["dictationMode"];
  /** Push-to-talk: send when the key is released. Read once, at the press. */
  send: boolean;
  /** This press stopped dictation, so it never starts it again. */
  stopping: boolean;
  /** Where this gesture started dictation. */
  target?: DictationKeyTarget;
  at: number;
};

function attach(): () => void {
  /** The key that started this press in this window; undefined once it is released. */
  let held: string | undefined;
  /** Modifiers are down for another shortcut; wait until all of them are released. */
  let blocked = false;
  /** This press may still turn dictation on. */
  let armed = false;
  let gesture: Gesture | undefined;
  /** Tap mode without the native listener: when the key went down, while the tap is clean. */
  let tapAt: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watched = "";
  let usesNative = false;
  /** The running state the native listener was last given. */
  let pinned = false;
  let unwatch: (() => void) | undefined;
  let stopPresence: (() => void) | undefined;

  const disarm = () => {
    clearTimeout(timer);
    timer = undefined;
    armed = false;
  };
  const startAt = (target: DictationKeyTarget) => {
    const background = !(document.hasFocus() && target.ready());
    if (gesture) gesture.target = target;
    target.start({ background });
  };

  /**
   * Hold and push-to-talk: the key went down. Tap: a clean short tap was released, followed
   * at once by `hold`. Either way a press stops a running dictation.
   */
  const press = () => {
    disarm();
    const settings = loadVoiceSettings();
    const mode = settings.dictationMode;
    const stopping = stopDictation(true);
    gesture = {
      mode,
      send: mode === "pushToTalk" && settings.dictationSendOnRelease,
      stopping,
      at: monotonicNow(),
    };
    // A press that stops dictation never starts it again, however long it is held.
    armed = !stopping && !!routeDictation();
  };
  const hold = () => {
    const allowed =
      armed &&
      (document.hasFocus() || globalKey(loadVoiceSettings())) &&
      !activeDictations().length;
    const target = allowed ? routeDictation() : undefined;
    disarm();
    if (target) startAt(target);
    // Only push-to-talk waits for the release; the other modes keep running after it.
    if (gesture?.mode !== "pushToTalk") gesture = undefined;
  };
  const release = (send = true) => {
    disarm();
    const current = gesture;
    gesture = undefined;
    if (current?.mode === "pushToTalk" && current.target) {
      const settings = loadVoiceSettings();
      const stillAllowed =
        settings.dictationEnabled &&
        settings.dictationMode === "pushToTalk" &&
        settings.dictationSendOnRelease &&
        (document.hasFocus() || globalKey(settings));
      if (current.target.release) current.target.release(send && current.send && stillAllowed);
      else stopDictation(send);
    }
    syncSoon();
  };
  /** Another key joined the gesture: nothing starts, and what this gesture started is discarded. */
  const cancelGesture = () => {
    disarm();
    tapAt = undefined;
    const current = gesture;
    gesture = undefined;
    if (current?.target) cancelDictations();
    syncSoon();
  };
  const signal = (value: DictationKeySignal) => {
    if (value === "press") press();
    else if (value === "hold") hold();
    else if (value === "release") release();
    else if (value === "cancel") cancelGesture();
  };

  const begin = (key: string) => {
    held = key;
    if (loadVoiceSettings().dictationMode === "tap") {
      // Like the native listener: only a clean release before the hold time counts.
      disarm();
      tapAt = monotonicNow();
      return;
    }
    press();
    if (!armed) return;
    const holdMs = loadVoiceSettings().dictationHoldMs;
    const started = monotonicNow();
    timer = setTimeout(() => {
      if (elapsedSince(started) < holdMs + LATE_HOLD_MS) hold();
      else disarm();
    }, holdMs);
  };
  const reset = () => {
    disarm();
    tapAt = undefined;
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
    if (event.isComposing) return disarm();
    const shortcut = storedKeybinding(DICTATION_COMMAND);
    const holdKey = shortcut && canonicalHoldKey(shortcut);
    // Another key during the press ends the gesture.
    if (held) cancelGesture();
    else if (!holdKey) disarm();
    if (!shortcut || held) {
      blocked ||= !!holdKey;
      return;
    }
    const native = nativeKey(shortcut, loadVoiceSettings());
    if (holdKey) {
      // The native listener reports these keys.
      if (native) return;
      const modifier = /^(?:Control|Meta|Alt|Shift)$/.test(event.key);
      // AltGr types characters; on Windows it also looks like Ctrl+Alt.
      if (!modifier || event.getModifierState?.("AltGraph")) blocked = true;
      else if (!blocked && holdKeyFromModifiers(event) === holdKey) begin(key);
      return;
    }
    if (event.defaultPrevented) return;
    const standard =
      (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
      event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === "m";
    if (native) {
      // The native listener reports it; only keep the keys away from the page.
      if (keybindingPressed(DICTATION_COMMAND, event, standard)) event.preventDefault();
      return;
    }
    if (!focusedTarget() && !activeDictations().length) return;
    if (!keybindingPressed(DICTATION_COMMAND, event, standard)) return;
    event.preventDefault();
    begin(key);
  };
  const keyup = (event: KeyboardEvent) => {
    const modifier = /^(?:Control|Meta|Alt|Shift)$/.test(event.key);
    // macOS sends no release for a letter while Command is down, so releasing any
    // modifier of the shortcut ends the press too.
    if (held && (held === (event.code || event.key) || modifier)) {
      held = undefined;
      blocked = true;
      const tapped =
        tapAt !== undefined && elapsedSince(tapAt) < loadVoiceSettings().dictationHoldMs;
      tapAt = undefined;
      if (tapped) {
        press();
        hold();
      } else release();
    }
    if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) blocked = false;
  };

  /** A push-to-talk gesture waits for its release, so the native listener must stay. */
  const gestureBusy = () =>
    gesture?.mode === "pushToTalk" &&
    (!!gesture.target || elapsedSince(gesture.at) < LOST_RELEASE_MS);

  const sync = () => {
    const runs = activeDictations().length > 0;
    if (runs) stopPresence ??= stopWhenAway();
    else {
      stopPresence?.();
      stopPresence = undefined;
    }
    const focused = document.hasFocus() ? focusedTarget() : undefined;
    if (focused?.selected?.()) recent = focused;
    const settings = loadVoiceSettings();
    const shortcut = storedKeybinding(DICTATION_COMMAND);
    const appWide = globalKey(settings);
    const needed =
      !!shortcut &&
      nativeKey(shortcut, settings) &&
      (appWide
        ? targets.size > 0 || !!external
        : document.hasFocus() && (runs || !!focusedTarget()));
    const { dictationHoldMs: holdMs, dictationMode: mode } = settings;
    const wanted = needed ? `${shortcut}:${holdMs}:${mode}:${appWide}` : "";
    if (wanted === watched && (!needed || runs === pinned)) return;
    // Only the running state changed: the listener keeps its gesture when the watch is
    // replaced at once with the same key (see `watchDictationKey`).
    const pinOnly = wanted === watched;
    // Release and cancel sync again.
    if (!pinOnly && usesNative && gestureBusy()) return;
    unwatch?.();
    unwatch = undefined;
    watched = wanted;
    usesNative = needed;
    pinned = runs;
    if (!pinOnly) {
      reset();
      gesture = undefined;
    }
    if (!needed) return;
    unwatch = watchDictationKey(
      shortcut,
      holdMs,
      signal,
      (error) => {
        // Try again at the next focus change instead of leaving the key dead.
        watched = "";
        usesNative = false;
        (focusedTarget() ?? selectedTarget() ?? external)?.error(errorText(error));
      },
      {
        global: appWide,
        pushToTalk: mode === "pushToTalk",
        tap: mode === "tap",
        active: runs,
      },
    );
  };
  // The new focus is known only after the event.
  let syncing: ReturnType<typeof setTimeout> | undefined;
  function syncSoon() {
    clearTimeout(syncing);
    syncing = setTimeout(sync, 0);
  }
  const blur = () => {
    // The app-wide listener keeps reporting the key while another app has the focus.
    if (usesNative && globalKey(loadVoiceSettings())) return syncSoon();
    // A push-to-talk release would never arrive here; stop without sending.
    if (gesture?.target) release(false);
    gesture = undefined;
    reset();
    syncSoon();
  };

  const listeners = new AbortController();
  const { signal: aborted } = listeners;
  // Rich editors may consume a recorded chord before it bubbles to the window.
  window.addEventListener("keydown", keydown, { signal: aborted, capture: true });
  window.addEventListener("keyup", keyup, { signal: aborted, capture: true });
  window.addEventListener("pointerdown", disarm, { signal: aborted, capture: true });
  window.addEventListener("wheel", disarm, { signal: aborted, capture: true, passive: true });
  window.addEventListener("blur", blur, { signal: aborted });
  window.addEventListener("focus", syncSoon, { signal: aborted });
  document.addEventListener("focusin", syncSoon, { signal: aborted });
  document.addEventListener("focusout", syncSoon, { signal: aborted });
  document.addEventListener("visibilitychange", blur, { signal: aborted });
  const stops = [
    subscribeKeybindings(syncSoon),
    subscribeVoiceSettings(syncSoon),
    subscribeDictations(syncSoon),
  ];
  syncSoon();

  return () => {
    listeners.abort();
    clearTimeout(syncing);
    disarm();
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
