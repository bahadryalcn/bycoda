// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  signal: undefined as ((signal: string) => void) | undefined,
  stop: vi.fn(),
  watch: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
  isTauri: () => true,
}));
vi.mock("../../../platform/tauri/platform", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/platform")>()),
  IS_MAC: false,
  IS_WIN: true,
}));
vi.mock("../../../platform/tauri/dictationKey", () => ({
  watchDictationKey: (trigger: string, holdMs: number, signal: (signal: string) => void) => {
    native.watch(trigger, holdMs);
    native.signal = signal;
    return native.stop;
  },
}));

import { ShortcutEditor } from "./ShortcutSettings";
import {
  keybindingShortcutLabel,
  loadKeybindingOverrides,
  saveKeybindingOverride,
  storedKeybinding,
} from "../model/settings";

let container: HTMLDivElement;
let root: Root;
const onApply = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  localStorage.clear();
});

async function record(holdKey = true, display = "Ctrl+Shift+M") {
  await act(async () =>
    root.render(
      createElement(ShortcutEditor, {
        name: "Test",
        display,
        resetVisible: false,
        holdKey,
        onApply,
        onDisable: vi.fn(),
        onReset: vi.fn(),
      }),
    ),
  );
  const recorder = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Test shortcut"]',
  )!;
  await act(async () => recorder.click());
  return recorder;
}
const send = (type: "keydown" | "keyup", init: KeyboardEventInit) =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
  });
const control = { key: "Control", code: "ControlLeft" };
const win = { key: "Meta", code: "MetaLeft" };

it("saves modifiers alone after the last release, also when they are released in any order", async () => {
  await record();
  expect(native.watch).toHaveBeenCalledExactlyOnceWith("Record", 0);
  await send("keydown", { ...control, ctrlKey: true });
  await send("keydown", { ...win, ctrlKey: true, metaKey: true });
  await send("keyup", { ...control, metaKey: true });
  expect(onApply).not.toHaveBeenCalled();
  // The Windows listener is still on when Win is released, so it can keep Start closed.
  expect(native.stop).not.toHaveBeenCalled();
  await send("keydown", { key: "Unidentified", code: "", metaKey: true });
  await send("keyup", win);
  expect(onApply).toHaveBeenCalledExactlyOnceWith("Command+Control");
  expect(native.stop).toHaveBeenCalledOnce();
});

it("saves Caps Lock from the Windows listener or from the window", async () => {
  await record();
  await act(async () => native.signal!("press"));
  expect(onApply).toHaveBeenCalledExactlyOnceWith("CapsLock");
  onApply.mockClear();
  await record();
  await send("keydown", { key: "CapsLock", code: "CapsLock" });
  expect(onApply).toHaveBeenCalledExactlyOnceWith("CapsLock");
});

it("keeps an ordinary shortcut and refuses one modifier", async () => {
  await record();
  await send("keydown", { ...control, ctrlKey: true });
  await send("keyup", control);
  expect(onApply).not.toHaveBeenCalled();
  await send("keydown", { ...control, ctrlKey: true });
  await send("keydown", { key: "k", code: "KeyK", ctrlKey: true });
  expect(onApply).toHaveBeenCalledOnce();
  expect(onApply.mock.calls[0][0]).toMatch(/KeyK$/);
});

it("cancels with Escape or a lost window focus and stops the listener", async () => {
  const recorder = await record();
  await send("keydown", { key: "Escape", code: "Escape" });
  expect(recorder.getAttribute("aria-pressed")).toBe("false");
  expect(native.stop).toHaveBeenCalledOnce();
  await act(async () => recorder.click());
  await act(async () => {
    window.dispatchEvent(new Event("blur"));
  });
  expect(native.stop).toHaveBeenCalledTimes(2);
  expect(onApply).not.toHaveBeenCalled();
});

it("saves, loads, shows, clears and resets the dictation key, and only dictation accepts it", () => {
  const command = "Voice: Dictate";
  const initial = storedKeybinding(command);
  saveKeybindingOverride(command, { shortcut: "CapsLock" });
  expect(loadKeybindingOverrides()[command]).toEqual({ shortcut: "CapsLock" });
  expect(storedKeybinding(command)).toBe("CapsLock");
  expect(keybindingShortcutLabel(command, "")).toBe("Caps Lock");
  saveKeybindingOverride(command, { shortcut: "Control+Command" });
  expect(storedKeybinding(command)).toBe("Command+Control");
  expect(keybindingShortcutLabel(command, "")).toBe("Ctrl+Win");
  expect(() => saveKeybindingOverride(command, { shortcut: "Control" })).toThrow();
  expect(() => saveKeybindingOverride("App: Search", { shortcut: "CapsLock" })).toThrow();
  expect(storedKeybinding(command)).toBe("Command+Control");
  saveKeybindingOverride(command, { disabled: true });
  expect(storedKeybinding(command)).toBeNull();
  saveKeybindingOverride(command, {});
  expect(storedKeybinding(command)).toBe(initial);
});

it("records modifiers alone only for a command that is started by a hold", async () => {
  await record(false);
  expect(native.watch).not.toHaveBeenCalled();
  await send("keydown", { ...control, ctrlKey: true });
  await send("keydown", { ...win, ctrlKey: true, metaKey: true });
  await send("keyup", { ...win, ctrlKey: true });
  await send("keyup", control);
  expect(onApply).not.toHaveBeenCalled();
});
