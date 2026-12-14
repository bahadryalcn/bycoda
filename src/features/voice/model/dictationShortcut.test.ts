// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Signal = "press" | "hold" | "release" | "cancel";
type Options = { global?: boolean; pushToTalk?: boolean; tap?: boolean; active?: boolean };
const native = vi.hoisted(() => ({
  watches: [] as {
    trigger: string;
    holdMs: number;
    signal: (signal: Signal) => void;
    fail: (error: unknown) => void;
    stop: () => void;
    options?: Options;
  }[],
  sleep: undefined as (() => void) | undefined,
  locked: vi.fn(async () => false),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
}));
vi.mock("../../../platform/tauri/platform", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/platform")>()),
  IS_MAC: false,
  IS_WIN: true,
}));
vi.mock("../../../platform/tauri/dictationKey", () => ({
  watchDictationKey: (
    trigger: string,
    holdMs: number,
    signal: (signal: Signal) => void,
    fail: (error: unknown) => void,
    options?: Options,
  ) => {
    const stop = vi.fn();
    native.watches.push({ trigger, holdMs, signal, fail, stop, options });
    return stop;
  },
  watchSleep: (onSleep: () => void) => {
    native.sleep = onSleep;
    return () => {
      native.sleep = undefined;
    };
  },
}));
vi.mock("./voicePresence", () => ({ readComputerLocked: native.locked }));

import { saveKeybindingOverride } from "../../settings/model/settings";
import { reportDictation } from "./dictationActivity";
import {
  DICTATION_COMMAND,
  dictationFieldFocused,
  registerDictationKey,
  registerExternalDictationTarget,
  type DictationKeyTarget,
} from "./dictationShortcut";
import { loadVoiceSettings, saveVoiceSettings } from "./voiceSettings";

const disposers: (() => void)[] = [];
const owner = Symbol("run");
const stop = vi.fn();

/** A message box whose start reports a running dictation, as its button does. */
function box(ready = true) {
  const state = { ready };
  const start = vi.fn(() => reportDictation(owner, { state: "listening", visible: true, stop }));
  const error = vi.fn();
  const target: DictationKeyTarget = { ready: () => state.ready, start, error };
  disposers.push(registerDictationKey(target));
  return { state, start, error };
}

const event = (type: "keydown" | "keyup", init: KeyboardEventInit) => {
  const sent = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  // Happy DOM reports AltGr for every Alt.
  sent.getModifierState = () => false;
  window.dispatchEvent(sent);
  return sent;
};
const down = (init: KeyboardEventInit = {}) =>
  event("keydown", { key: "M", code: "KeyM", ctrlKey: true, shiftKey: true, ...init });
const up = () => event("keyup", { key: "M", code: "KeyM", ctrlKey: true, shiftKey: true });
const focusChanged = () => {
  document.dispatchEvent(new Event("focusin"));
  vi.advanceTimersByTime(1);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  native.watches.length = 0;
  stop.mockReset();
});
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  reportDictation(owner, undefined);
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("handles the recorded Turkish Ctrl+Alt+period before an editor consumes the key", () => {
  saveKeybindingOverride(DICTATION_COMMAND, { shortcut: "Control+Option+Slash" });
  saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true, dictationHoldMs: 1000 });
  const { start } = box();
  const field = document.createElement("textarea");
  document.body.append(field);
  try {
    field.addEventListener("keydown", (e) => e.stopPropagation());
    const key = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: ".",
      code: "Slash",
      ctrlKey: true,
      altKey: true,
    });
    field.dispatchEvent(key);
    vi.advanceTimersByTime(1000);
    expect(start).toHaveBeenCalledOnce();
    expect(key.defaultPrevented).toBe(true);
  } finally {
    field.remove();
  }
});

it("starts after the hold, stays on after release and stops on the next press", () => {
  const { start } = box();
  down();
  vi.advanceTimersByTime(loadVoiceSettings().dictationHoldMs - 1);
  expect(start).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(start).toHaveBeenCalledOnce();
  up();
  vi.advanceTimersByTime(5_000);
  expect(stop).not.toHaveBeenCalled();
  event("keyup", { key: "Shift", code: "ShiftLeft" });
  down();
  expect(stop).toHaveBeenCalledOnce();
  // Holding the key that stopped dictation must not start it again.
  reportDictation(owner, undefined);
  vi.advanceTimersByTime(5_000);
  expect(start).toHaveBeenCalledOnce();
});

it("does nothing on a short press and uses the saved hold time", () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationHoldMs: 800 });
  const { start } = box();
  down();
  vi.advanceTimersByTime(700);
  up();
  vi.advanceTimersByTime(5_000);
  expect(start).not.toHaveBeenCalled();
});

it.each([
  ["another key", () => event("keydown", { key: "k", code: "KeyK", ctrlKey: true })],
  ["a click", () => window.dispatchEvent(new Event("pointerdown"))],
  ["the wheel", () => window.dispatchEvent(new Event("wheel"))],
  ["a lost window focus", () => window.dispatchEvent(new Event("blur"))],
])("is cancelled by %s", (_name, interrupt) => {
  const { start } = box();
  down();
  vi.advanceTimersByTime(100);
  interrupt();
  vi.advanceTimersByTime(5_000);
  expect(start).not.toHaveBeenCalled();
});

it("ignores repeats, IME input, handled events and windows without a ready box", () => {
  const { start, state } = box();
  down({ repeat: true });
  down({ isComposing: true });
  const handled = new KeyboardEvent("keydown", {
    key: "M",
    code: "KeyM",
    ctrlKey: true,
    shiftKey: true,
    cancelable: true,
  });
  handled.preventDefault();
  window.dispatchEvent(handled);
  state.ready = false;
  expect(down().defaultPrevented).toBe(false);
  vi.advanceTimersByTime(5_000);
  expect(start).not.toHaveBeenCalled();
});

it("starts nothing when the box loses focus during the hold or the hold arrives late", () => {
  const { start, state } = box();
  down();
  state.ready = false;
  vi.advanceTimersByTime(1_000);
  expect(start).not.toHaveBeenCalled();
  up();
  event("keyup", { key: "Shift", code: "ShiftLeft" });
  state.ready = true;
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  down();
  clock.mockReturnValue(60_000);
  vi.advanceTimersByTime(1_000);
  expect(start).not.toHaveBeenCalled();
});

it("starts only the focused box and stops from any box", () => {
  const first = box(false);
  const second = box();
  down();
  vi.advanceTimersByTime(loadVoiceSettings().dictationHoldMs);
  expect(first.start).not.toHaveBeenCalled();
  expect(second.start).toHaveBeenCalledOnce();
  up();
  event("keyup", { key: "Shift", code: "ShiftLeft" });
  second.state.ready = false;
  down();
  expect(stop).toHaveBeenCalledOnce();
});

it("holds modifiers without another key, and lets other shortcuts and AltGr through", () => {
  saveKeybindingOverride(DICTATION_COMMAND, { shortcut: "Control+Option" });
  const { start } = box();
  const control = { key: "Control", code: "ControlLeft", ctrlKey: true };
  const alt = { key: "Alt", code: "AltLeft", ctrlKey: true, altKey: true };
  const release = () => event("keyup", { key: "Control", code: "ControlLeft" });

  event("keydown", control);
  event("keydown", alt);
  expect(event("keydown", { ...alt, key: "k", code: "KeyK" }).defaultPrevented).toBe(false);
  vi.advanceTimersByTime(5_000);
  release();
  // Adding a third modifier is a different combination.
  event("keydown", control);
  event("keydown", alt);
  event("keydown", { ...alt, key: "Shift", code: "ShiftLeft", shiftKey: true });
  vi.advanceTimersByTime(5_000);
  release();
  const altGr = new KeyboardEvent("keydown", alt);
  altGr.getModifierState = (key) => key === "AltGraph";
  window.dispatchEvent(altGr);
  vi.advanceTimersByTime(5_000);
  release();
  expect(start).not.toHaveBeenCalled();

  event("keydown", control);
  event("keydown", alt);
  vi.advanceTimersByTime(loadVoiceSettings().dictationHoldMs);
  expect(start).toHaveBeenCalledOnce();
});

it.each(["CapsLock", "Command+Control"])("uses the Windows dictation hold for %s", (trigger) => {
  saveKeybindingOverride(DICTATION_COMMAND, { shortcut: trigger });
  const { start, state } = box(false);
  focusChanged();
  expect(native.watches).toHaveLength(0);
  state.ready = true;
  focusChanged();
  expect(native.watches).toMatchObject([
    { trigger, holdMs: loadVoiceSettings().dictationHoldMs, options: { active: false } },
  ]);
  native.watches[0].signal("press");
  expect(start).not.toHaveBeenCalled();
  native.watches[0].signal("hold");
  expect(start).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  // The running dictation is pinned by replacing the watch with the same key.
  expect(native.watches).toHaveLength(2);
  expect(native.watches[1]).toMatchObject({ trigger, options: { active: true } });
  const watch = native.watches[1];
  // Still needed for the second press, wherever the focus is in this window.
  state.ready = false;
  focusChanged();
  expect(watch.stop).not.toHaveBeenCalled();
  watch.signal("press");
  expect(stop).toHaveBeenCalledOnce();
  reportDictation(owner, undefined);
  focusChanged();
  expect(watch.stop).toHaveBeenCalledOnce();
  expect(native.watches).toHaveLength(2);
});

it("releases the listener when the window loses focus or the key is turned off", () => {
  saveKeybindingOverride(DICTATION_COMMAND, { shortcut: "Command+Control" });
  box();
  focusChanged();
  expect(native.watches).toHaveLength(1);
  vi.mocked(document.hasFocus).mockReturnValue(false);
  window.dispatchEvent(new Event("blur"));
  vi.advanceTimersByTime(1);
  expect(native.watches[0].stop).toHaveBeenCalledOnce();
  vi.mocked(document.hasFocus).mockReturnValue(true);
  focusChanged();
  expect(native.watches).toHaveLength(2);
  saveKeybindingOverride(DICTATION_COMMAND, { disabled: true });
  focusChanged();
  expect(native.watches[1].stop).toHaveBeenCalledOnce();
});

it("shows why the listener failed and tries again at the next focus change", () => {
  saveKeybindingOverride(DICTATION_COMMAND, { shortcut: "CapsLock" });
  const { error } = box();
  focusChanged();
  native.watches[0].fail("Windows did not allow the dictation key");
  expect(error).toHaveBeenCalledExactlyOnceWith("Windows did not allow the dictation key");
  focusChanged();
  expect(native.watches).toHaveLength(2);
});

it("refuses a late listener hold after its window lost the focus", () => {
  saveKeybindingOverride(DICTATION_COMMAND, { shortcut: "CapsLock" });
  const { start } = box();
  focusChanged();
  native.watches[0].signal("press");
  // The box is still the active element, so `ready` alone would allow it.
  vi.mocked(document.hasFocus).mockReturnValue(false);
  native.watches[0].signal("hold");
  expect(start).not.toHaveBeenCalled();
});

it("closes the microphone on sleep, on a locked computer and after a long gap", async () => {
  box();
  focusChanged();
  const run = () => {
    reportDictation(owner, { state: "listening", visible: true, stop });
    vi.advanceTimersByTime(1);
  };
  run();
  // The default key has no listener, and the sleep notice works without one.
  expect(native.watches).toHaveLength(0);
  native.sleep?.();
  expect(stop).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(stop).toHaveBeenCalledTimes(1);
  native.locked.mockResolvedValueOnce(true);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(stop).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() + 10 * 60_000);
  vi.advanceTimersByTime(5_000);
  expect(stop).toHaveBeenCalledTimes(3);
  reportDictation(owner, undefined);
  vi.advanceTimersByTime(1);
  expect(native.sleep).toBeUndefined();
});

/** A session message box; it starts unfocused but selected unless told otherwise. */
function sessionBox({ ready = false, selected = true } = {}) {
  const state = { ready, selected };
  const cancel = vi.fn();
  const start = vi.fn(() =>
    reportDictation(owner, { state: "listening", visible: true, stop, cancel }),
  );
  const release = vi.fn();
  const target: DictationKeyTarget = {
    ready: () => state.ready,
    selected: () => state.selected,
    start,
    release,
    error: vi.fn(),
  };
  disposers.push(registerDictationKey(target));
  return { state, start, release, cancel };
}
function externalBox(ready = true) {
  const start = vi.fn(() => reportDictation(owner, { state: "listening", visible: true, stop }));
  disposers.push(registerExternalDictationTarget({ ready: () => ready, start, error: vi.fn() }));
  return { start };
}
const appWide = (settings: Partial<ReturnType<typeof loadVoiceSettings>> = {}) =>
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationEnabled: true,
    dictationGlobal: true,
    dictationDestination: "session",
    ...settings,
  });
const latestWatch = () => native.watches[native.watches.length - 1];
const unfocused = () => {
  vi.mocked(document.hasFocus).mockReturnValue(false);
  window.dispatchEvent(new Event("blur"));
  vi.advanceTimersByTime(1);
};
const gesture = (...signals: Signal[]) => {
  for (const signal of signals) {
    latestWatch().signal(signal);
    vi.advanceTimersByTime(1);
  }
};

it("app-wide: keeps the key while minimized and starts the selected session in the background", () => {
  appWide();
  const session = sessionBox();
  focusChanged();
  expect(latestWatch()).toMatchObject({ options: { global: true, active: false } });
  unfocused();
  expect(latestWatch().stop).not.toHaveBeenCalled();
  gesture("press", "hold");
  expect(session.start).toHaveBeenCalledExactlyOnceWith({ background: true });
});

it("app-wide: the focused box wins over the selected session and the external target", () => {
  appWide({ dictationDestination: "copy" });
  const external = externalBox();
  const selected = sessionBox();
  const focused = sessionBox({ ready: true, selected: false });
  focusChanged();
  gesture("press", "hold");
  expect(focused.start).toHaveBeenCalledExactlyOnceWith({ background: false });
  expect(selected.start).not.toHaveBeenCalled();
  expect(external.start).not.toHaveBeenCalled();
});

it("app-wide: copy and insert go to the external target while another app has the focus", () => {
  appWide({ dictationDestination: "insert" });
  const external = externalBox();
  const session = sessionBox();
  focusChanged();
  unfocused();
  gesture("press", "hold");
  expect(external.start).toHaveBeenCalledOnce();
  expect(session.start).not.toHaveBeenCalled();
});

it("app-wide: falls back to the external target instead of guessing a session", () => {
  appWide();
  const external = externalBox();
  const first = sessionBox();
  const second = sessionBox();
  focusChanged();
  unfocused();
  // Two selected boxes and neither had the focus: nothing is guessed.
  gesture("press", "hold");
  expect(external.start).toHaveBeenCalledOnce();
  expect(first.start).not.toHaveBeenCalled();
  expect(second.start).not.toHaveBeenCalled();
  reportDictation(owner, undefined);
  vi.advanceTimersByTime(1);
  // The one that had the focus last is the session the owner works in.
  vi.mocked(document.hasFocus).mockReturnValue(true);
  second.state.ready = true;
  focusChanged();
  second.state.ready = false;
  unfocused();
  gesture("press", "hold");
  expect(second.start).toHaveBeenCalledExactlyOnceWith({ background: true });
  expect(first.start).not.toHaveBeenCalled();
});

it("app-wide: no selected session and no ready external target starts nothing", () => {
  appWide();
  externalBox(false);
  const session = sessionBox({ selected: false });
  focusChanged();
  unfocused();
  gesture("press", "hold");
  expect(session.start).not.toHaveBeenCalled();
});

it("push-to-talk: records while held and asks the box to send on release only when enabled", () => {
  appWide({ dictationMode: "pushToTalk", dictationSendOnRelease: true });
  const session = sessionBox({ ready: true });
  focusChanged();
  expect(latestWatch()).toMatchObject({ options: { pushToTalk: true, tap: false } });
  gesture("press", "hold");
  expect(session.start).toHaveBeenCalledOnce();
  // The running pin replaced the watch; the gesture continues on the new one.
  expect(latestWatch()).toMatchObject({ options: { active: true } });
  gesture("release");
  expect(session.release).toHaveBeenCalledExactlyOnceWith(true);
  expect(stop).not.toHaveBeenCalled();

  reportDictation(owner, undefined);
  appWide({ dictationMode: "pushToTalk", dictationSendOnRelease: false });
  vi.advanceTimersByTime(1);
  gesture("press", "hold", "release");
  expect(session.release).toHaveBeenLastCalledWith(false);
});

it("push-to-talk: a release before the hold or a cancelled gesture starts and sends nothing", () => {
  appWide({ dictationMode: "pushToTalk", dictationSendOnRelease: true });
  const session = sessionBox({ ready: true });
  focusChanged();
  gesture("press", "cancel");
  expect(session.start).not.toHaveBeenCalled();
  gesture("press", "hold", "cancel");
  expect(session.cancel).toHaveBeenCalledOnce();
  gesture("release");
  expect(session.release).not.toHaveBeenCalled();
});

it("push-to-talk: the external target is stopped on release, never sent", () => {
  appWide({
    dictationMode: "pushToTalk",
    dictationSendOnRelease: true,
    dictationDestination: "copy",
  });
  const external = externalBox();
  focusChanged();
  unfocused();
  gesture("press", "hold");
  expect(external.start).toHaveBeenCalledOnce();
  gesture("release");
  expect(stop).toHaveBeenCalledOnce();
});

it("uses a deliberate key finish for external insertion, never a sleep notice", () => {
  appWide({ dictationMode: "pushToTalk", dictationDestination: "insert" });
  const finishFromKey = vi.fn();
  disposers.push(
    registerExternalDictationTarget({
      ready: () => true,
      start: () =>
        reportDictation(owner, { state: "listening", visible: false, stop, finishFromKey }),
      error: vi.fn(),
    }),
  );
  unfocused();
  gesture("press", "hold", "release");
  expect(finishFromKey).toHaveBeenCalledOnce();
  native.sleep!();
  expect(stop).toHaveBeenCalledOnce();
  expect(finishFromKey).toHaveBeenCalledOnce();
});

it("does not send after the owner turns off release sending during recording", () => {
  appWide({ dictationMode: "pushToTalk", dictationSendOnRelease: true });
  const session = sessionBox();
  unfocused();
  gesture("press", "hold");
  appWide({ dictationMode: "pushToTalk", dictationSendOnRelease: false });
  gesture("release");
  expect(session.release).toHaveBeenCalledExactlyOnceWith(false);
});

it("push-to-talk without the app-wide key: losing the window stops without sending", () => {
  saveVoiceSettings({
    ...loadVoiceSettings(),
    dictationMode: "pushToTalk",
    dictationSendOnRelease: true,
  });
  const session = sessionBox({ ready: true });
  focusChanged();
  expect(latestWatch()).toMatchObject({ options: { global: false, pushToTalk: true } });
  gesture("press", "hold");
  expect(session.start).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("blur"));
  expect(session.release).toHaveBeenCalledExactlyOnceWith(false);
});

it("tap: the Windows listener reports ordinary keys and a tap toggles dictation", () => {
  saveVoiceSettings({ ...loadVoiceSettings(), dictationMode: "tap" });
  const { start } = box();
  focusChanged();
  expect(latestWatch()).toMatchObject({ options: { tap: true, global: false } });
  // The page never handles the key itself.
  expect(down().defaultPrevented).toBe(true);
  vi.advanceTimersByTime(5_000);
  expect(start).not.toHaveBeenCalled();
  // A clean tap is reported as press and hold.
  gesture("press", "hold");
  expect(start).toHaveBeenCalledOnce();
  gesture("press", "hold");
  expect(stop).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
});

it("counts the rich editor beside the textarea as the focused message box", () => {
  const parent = document.createElement("div");
  parent.innerHTML = '<div data-composer-inline-input tabindex="0"></div><textarea></textarea>';
  const other = document.createElement("div");
  other.innerHTML = '<div data-composer-inline-input tabindex="0"></div>';
  document.body.append(parent, other);
  const field = parent.querySelector("textarea")!;
  expect(dictationFieldFocused(field)).toBe(false);
  parent.querySelector<HTMLElement>("div")!.focus();
  expect(dictationFieldFocused(field)).toBe(true);
  other.querySelector<HTMLElement>("div")!.focus();
  expect(dictationFieldFocused(field)).toBe(false);
  field.focus();
  expect(dictationFieldFocused(field)).toBe(true);
  expect(dictationFieldFocused(null)).toBe(false);
  parent.remove();
  other.remove();
});
