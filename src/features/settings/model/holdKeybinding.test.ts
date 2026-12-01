import { afterEach, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ IS_MAC: false, IS_WIN: true, tauri: true }));
vi.mock("../../../platform/tauri/platform", () => ({
  get IS_MAC() {
    return platform.IS_MAC;
  },
  get IS_WIN() {
    return platform.IS_WIN;
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => platform.tauri }));

import {
  canonicalHoldKey,
  commandsSharingHoldKey,
  holdKeyFromModifiers,
  holdKeyLabel,
  holdKeyNeedsListener,
  holdKeyProblem,
} from "./holdKeybinding";

afterEach(() => Object.assign(platform, { IS_MAC: false, IS_WIN: true, tauri: true }));

it("accepts Caps Lock and two or more modifiers, in stored order", () => {
  expect(canonicalHoldKey("CapsLock")).toBe("CapsLock");
  expect(canonicalHoldKey("Control+Command")).toBe("Command+Control");
  for (const value of [
    "",
    "Control",
    "Control+Control",
    "Control+KeyM",
    "Control+Shift+KeyM",
    "CapsLock+Shift",
  ])
    expect(canonicalHoldKey(value), value).toBeNull();
});

it("reads modifiers from a key event", () => {
  const event = { metaKey: true, ctrlKey: true, altKey: false, shiftKey: false };
  expect(holdKeyFromModifiers(event)).toBe("Command+Control");
  expect(holdKeyFromModifiers({ ...event, metaKey: false })).toBeNull();
});

it("names keys the way each system does", () => {
  expect(holdKeyLabel("CapsLock")).toBe("Caps Lock");
  expect(holdKeyLabel("Command+Control")).toBe("Ctrl+Win");
  expect(holdKeyLabel("Control+KeyM")).toBeNull();
  platform.IS_MAC = true;
  expect(holdKeyLabel("Control+Option")).toBe("⌃⌥");
});

it("uses the listener only for keys Windows handles itself", () => {
  expect(holdKeyNeedsListener("CapsLock")).toBe(true);
  expect(holdKeyNeedsListener("Command+Control")).toBe(true);
  expect(holdKeyNeedsListener("Control+Option")).toBe(false);
  // An ordinary shortcut with Win is not a hold key, and the window gets its key events.
  expect(holdKeyNeedsListener("Command+Shift+KeyM")).toBe(false);
});

it("explains keys this computer cannot use", () => {
  expect(holdKeyProblem("CapsLock")).toBeNull();
  expect(holdKeyProblem("Command+Control")).toBeNull();
  platform.tauri = false;
  expect(holdKeyProblem("CapsLock")).toContain("Windows app");
  expect(holdKeyProblem("Command+Control")).toContain("Windows app");
  expect(holdKeyProblem("Control+Option")).toBeNull();
  Object.assign(platform, { IS_MAC: true, IS_WIN: false, tauri: true });
  expect(holdKeyProblem("CapsLock")).toContain("macOS");
  expect(holdKeyProblem("Command+Control")).toBeNull();
});

it("lists commands that use exactly the same modifiers with another key", () => {
  const owners = new Map([
    ["Control+Shift+KeyK", "Voice: Open Companion"],
    ["Control+KeyK", "App: Search"],
    ["Control+Option+Shift+KeyP", "App: Other"],
  ]);
  expect(commandsSharingHoldKey("Control+Shift", owners)).toEqual(["Voice: Open Companion"]);
  expect(commandsSharingHoldKey("CapsLock", owners)).toEqual([]);
});
