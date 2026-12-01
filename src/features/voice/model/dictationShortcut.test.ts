// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Signal = "press" | "hold";
const native = vi.hoisted(() => ({
  watches: [] as {
    trigger: string;
    holdMs: number;
    signal: (signal: Signal) => void;
    fail: (error: unknown) => void;
    stop: () => void;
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
  ) => {
    const stop = vi.fn();
    native.watches.push({ trigger, holdMs, signal, fail, stop });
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
  expect(native.watches).toMatchObject([{ trigger, holdMs: loadVoiceSettings().dictationHoldMs }]);
  const [watch] = native.watches;
  watch.signal("press");
  expect(start).not.toHaveBeenCalled();
  watch.signal("hold");
  expect(start).toHaveBeenCalledOnce();
  // Still needed for the second press, wherever the focus is in this window.
  state.ready = false;
  focusChanged();
  expect(watch.stop).not.toHaveBeenCalled();
  watch.signal("press");
  expect(stop).toHaveBeenCalledOnce();
  reportDictation(owner, undefined);
  focusChanged();
  expect(watch.stop).toHaveBeenCalledOnce();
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
