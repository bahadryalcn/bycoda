// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { QuickComposerShortcutEditor, KeybindingsPage, ShortcutEditor } from "./ShortcutSettings";
import { saveKeybindingOverride, loadKeybindingOverrides } from "../model/settings";
import * as bindingLabel from "../model/keybindingLabel";

// Raw error text sits behind the Details popover; open it and read the dialog it shows.
async function detailsText() {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label^="Details"]');
  if (!trigger) return "";
  await act(async () => trigger.click());
  // The Details popover opens last, above any enclosing dialog.
  return [...document.querySelectorAll('[role="dialog"]')].at(-1)?.textContent ?? "";
}

vi.mock("../../../platform/tauri/platform", () => ({
  IS_MAC: true,
  IS_WIN: false,
  IS_LINUX: false,
  HAS_NATIVE_GLASS: true,
  MOD: "⌘",
  ALT: "⌥",
  SHIFT: "⇧",
  FULLSCREEN_SHORTCUT: "⌃⌘F",
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
    onFocusChanged: async () => () => {},
    isFullscreen: async () => false,
  }),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(async () => true) }));

let container: HTMLDivElement;
let root: Root;
const data = new Map<string, string>();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  data.clear();
  data.set("bycoda.quickComposerEnabled", "1");
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  vi.mocked(invoke).mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function render() {
  await act(async () => root.render(createElement(QuickComposerShortcutEditor)));
}

it("reuses the shortcut rows that still match when the filter changes", async () => {
  const label = vi.spyOn(bindingLabel, "keybindingActionLabel");
  try {
    await act(async () => root.render(createElement(KeybindingsPage)));
    const input = container.querySelector<HTMLInputElement>('[aria-label="Filter keybindings"]')!;
    const recorder = '[aria-label="Change Settings: General shortcut"]';
    const original = container.querySelector(recorder);
    expect(original).not.toBeNull();
    expect(label).toHaveBeenCalledWith("Settings: General");
    label.mockClear();
    const filter = async (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await filter("settings");
    expect(container.querySelector(recorder)).toBe(original);
    expect(label).not.toHaveBeenCalledWith("Settings: General");
    await filter("");
  } finally {
    label.mockRestore();
  }
});

it.each([
  { key: "Delete", code: "Delete", keyCode: 229 },
  { key: "Backspace", code: "Backspace", keyCode: 229 },
  { key: "Escape", code: "Escape", keyCode: 229 },
  { key: "k", code: "KeyK", metaKey: true, keyCode: 229 },
  { key: "Delete", code: "Delete", isComposing: true },
])("keeps capture unchanged for IME events: %j", async (init) => {
  const onApply = vi.fn();
  const onDisable = vi.fn();
  await act(async () =>
    root.render(
      createElement(ShortcutEditor, {
        name: "Test",
        display: "Ctrl+K",
        resetVisible: false,
        onApply,
        onDisable,
        onReset: vi.fn(),
      }),
    ),
  );
  const recorder = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Test shortcut"]',
  )!;
  await act(async () => recorder.click());
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => recorder.dispatchEvent(event));
  expect(onApply).not.toHaveBeenCalled();
  expect(onDisable).not.toHaveBeenCalled();
  expect(recorder.getAttribute("aria-pressed")).toBe("true");
  expect(event.defaultPrevented).toBe(false);
});

it.each([
  { key: "Delete", code: "Delete", repeat: true },
  { key: "k", code: "KeyK", metaKey: true, repeat: true },
])("swallows the repeats of a held key without recording them: %j", async (init) => {
  const onApply = vi.fn();
  const onDisable = vi.fn();
  await act(async () =>
    root.render(
      createElement(ShortcutEditor, {
        name: "Test",
        display: "Ctrl+K",
        resetVisible: false,
        onApply,
        onDisable,
        onReset: vi.fn(),
      }),
    ),
  );
  const recorder = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Test shortcut"]',
  )!;
  await act(async () => recorder.click());
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => recorder.dispatchEvent(event));
  expect(onApply).not.toHaveBeenCalled();
  expect(onDisable).not.toHaveBeenCalled();
  expect(recorder.getAttribute("aria-pressed")).toBe("true");
  expect(event.defaultPrevented).toBe(true);
});

it.each([false, true])(
  "leaves capture with Tab (shift=%s) without saving or swallowing navigation",
  async (shiftKey) => {
    const onApply = vi.fn();
    await act(async () =>
      root.render(
        createElement(ShortcutEditor, {
          name: "Test",
          display: "Ctrl+K",
          resetVisible: false,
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
    const tab = new KeyboardEvent("keydown", {
      key: "Tab",
      code: "Tab",
      shiftKey,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => recorder.dispatchEvent(tab));
    expect(tab.defaultPrevented).toBe(false);
    expect(recorder.getAttribute("aria-pressed")).toBe("false");
    expect(onApply).not.toHaveBeenCalled();
  },
);

it("cancels capture when the window loses focus and leaves later keys untouched", async () => {
  const onApply = vi.fn();
  await act(async () =>
    root.render(
      createElement(ShortcutEditor, {
        name: "Test",
        display: "Ctrl+K",
        resetVisible: false,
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
  await act(async () => window.dispatchEvent(new Event("blur")));
  expect(recorder.getAttribute("aria-pressed")).toBe("false");
  const key = new KeyboardEvent("keydown", {
    key: "q",
    code: "KeyQ",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => document.body.dispatchEvent(key));
  expect(key.defaultPrevented).toBe(false);
  expect(onApply).not.toHaveBeenCalled();
});

it("retires an active capture when another save disables the editor", async () => {
  const onApply = vi.fn();
  const props = {
    name: "Test",
    display: "Ctrl+K",
    resetVisible: false,
    onApply,
    onDisable: vi.fn(),
    onReset: vi.fn(),
  };
  await act(async () => root.render(createElement(ShortcutEditor, props)));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Change Test shortcut"]')!.click(),
  );
  await act(async () => root.render(createElement(ShortcutEditor, { ...props, disabled: true })));
  const key = new KeyboardEvent("keydown", {
    key: "q",
    code: "KeyQ",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => document.body.dispatchEvent(key));
  expect(key.defaultPrevented).toBe(false);
  expect(onApply).not.toHaveBeenCalled();
  expect(container.querySelector("[data-capturing]")).toBeNull();
});

it("keeps the previous emergency global shortcut when the OS rejects its replacement", async () => {
  await act(async () => root.render(createElement(KeybindingsPage)));
  // Saving re-syncs every global shortcut; only the stop chord's registration is rejected.
  const passthrough = vi.mocked(invoke).getMockImplementation();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (
      command === "desktop_shortcut_configure" &&
      (args as { shortcut?: unknown } | undefined)?.shortcut === "Control+Option+KeyX"
    )
      throw new Error("OS shortcut conflict");
    return passthrough?.(command, args);
  });
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change App: Stop computer use shortcut"]',
  )!;
  expect(input).not.toBeNull();
  await act(async () => input.click());
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "x",
        code: "KeyX",
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(invoke).toHaveBeenCalledWith("desktop_shortcut_configure", {
    shortcut: "Control+Option+KeyX",
  });
  expect(invoke).toHaveBeenCalledWith("desktop_shortcut_configure", {
    shortcut: "Control+Option+Escape",
  });
  expect(loadKeybindingOverrides()["App: Stop computer use"]).toBeUndefined();
  expect(await detailsText()).toContain("OS shortcut conflict");
});

it("keeps a sibling-disabled global shortcut disabled while recording a new chord", async () => {
  await render();
  act(() => {
    data.set("bycoda.quickComposerEnabled", "0");
    window.dispatchEvent(
      new StorageEvent("storage", { key: "bycoda.quickComposerEnabled", newValue: "0" }),
    );
  });
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;
  expect(input.textContent).toContain("Disabled");
  await act(async () => input.click());
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "y",
        code: "KeyY",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(data.get("bycoda.quickComposerEnabled")).toBe("0");
  expect(data.get("bycoda.quickComposerShortcut")).toBe("Control+KeyY");
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some(
        ([command, args]) =>
          command === "quick_composer_set_enabled" && (args as { enabled: boolean })?.enabled,
      ),
  ).toBe(false);
});

it("preserves an app binding when the native menu rejects a recorded shortcut", async () => {
  await act(async () => root.render(createElement(KeybindingsPage)));
  vi.mocked(invoke).mockRejectedValueOnce(new Error("Native shortcut rejected"));
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Settings: General shortcut"]',
  )!;
  await act(async () => input.click());
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyQ",
        key: "q",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(invoke).toHaveBeenCalledWith("keybindings_set_overrides", {
    overrides: { "Settings: General": { shortcut: "Option+KeyQ" } },
  });
  expect(loadKeybindingOverrides()["Settings: General"]).toBeUndefined();
  expect(input.textContent).toContain("Unassigned");
  expect(await detailsText()).toContain("Native shortcut rejected");
  expect(container.querySelector('.settings-row-control [role="alert"]')).toBeNull();
  expect(container.querySelector('.settings-row-feedback [role="alert"]')?.textContent).toContain(
    "Could not save shortcut.",
  );
});

it("records a global shortcut, persists it, and restores the default", async () => {
  await render();
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("⌘⇧Space");
  await act(async () => input.click());
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("Record shortcut");
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "MetaLeft",
        key: "Meta",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("⌘");
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyQ",
        key: "q",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(invoke).toHaveBeenCalledWith("quick_composer_set_enabled", {
    enabled: true,
    shortcut: "Command+KeyQ",
  });
  expect(data.get("bycoda.quickComposerShortcut")).toBe("Command+KeyQ");
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("⌘Q");

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Reset Quick composer shortcut"]')!
      .click(),
  );
  expect(data.get("bycoda.quickComposerShortcut")).toBe("Command+Shift+Space");
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("Disabled");
});

it("keeps the previous shortcut when native registration fails", async () => {
  await render();
  vi.mocked(invoke).mockRejectedValueOnce("Shortcut is in use");
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;
  await act(async () => input.click());
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyQ",
        key: "q",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("⌘⇧Space");
  expect(data.has("bycoda.quickComposerShortcut")).toBe(false);
  expect(container.textContent).toContain("Could not save shortcut.");
  expect(await detailsText()).toContain("Shortcut is in use");
});

it("accepts Control plus one key", async () => {
  await render();
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;
  await act(async () => input.click());
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "ControlLeft",
        key: "Control",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("⌃");
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyY",
        key: "y",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(invoke).toHaveBeenCalledWith("quick_composer_set_enabled", {
    enabled: true,
    shortcut: "Control+KeyY",
  });
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("⌃Y");
});

it("refuses a chord another command already owns", async () => {
  await render();
  vi.mocked(invoke).mockClear();
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;
  await act(async () => input.click());
  // Command+K is App: Search's default.
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyK",
        key: "k",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(container.textContent).toContain("Could not save shortcut.");
  expect(await detailsText()).toContain("Already used by Search");
  expect(data.has("bycoda.quickComposerShortcut")).toBe(false);
  // A rejected chord must never reach native registration, or the OS would
  // hold a live global hotkey that is not in settings.
  expect(invoke).not.toHaveBeenCalled();
});

it("reserves its live custom chord so no other command can claim it", async () => {
  await render();
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;
  await act(async () => input.click());
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyQ",
        key: "q",
        metaKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(data.get("bycoda.quickComposerShortcut")).toBe("Command+Shift+KeyQ");

  // The chord is stored outside the override table, so this is the path the
  // reviewer flagged: it must still be treated as taken.
  expect(() =>
    saveKeybindingOverride("App: Search", {
      shortcut: "Command+Shift+KeyQ",
    }),
  ).toThrow("Already used by Quick Composer");
});

it("starts disabled without a saved preference", async () => {
  data.clear();
  await render();
  expect(container.querySelector("[data-shortcut-display]")!.textContent).toBe("Disabled");
});

it("unregisters the shortcut when reset to its disabled default", async () => {
  await render();
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;

  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Reset Quick composer shortcut"]')!
      .click(),
  );
  expect(invoke).toHaveBeenCalledWith("quick_composer_set_enabled", {
    enabled: false,
    shortcut: "Command+Shift+Space",
  });
  expect(data.get("bycoda.quickComposerEnabled")).toBe("0");
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("Disabled");
});

it("refuses an Alt-only global shortcut without registering it", async () => {
  await render();
  vi.mocked(invoke).mockClear();
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;
  await act(async () => input.click());
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyK",
        key: "k",
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(container.textContent).toContain("Could not save shortcut.");
  expect(await detailsText()).toContain("Quick Composer needs");
  expect(invoke).not.toHaveBeenCalled();
  expect(data.has("bycoda.quickComposerShortcut")).toBe(false);
});

it("shows pressed keys without an error and Escape cancels recording", async () => {
  await render();
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;
  await act(async () => input.click());
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("Record shortcut");
  // The Cancel button is the one owner of the "Del disables. Esc cancels." hint while recording.
  const hint = container.querySelector('[aria-label="Cancel"]')!.closest("[data-tooltip-owner]")!;
  await act(async () => {
    hint.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
    "Del disables. Esc cancels.",
  );
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyK",
        key: "k",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("K");
  expect(container.textContent).not.toContain("Press Command");
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "Escape",
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(input.querySelector("[data-shortcut-display]")!.textContent).toBe("⌘⇧Space");
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("quick_composer_set_enabled", expect.anything());
});

it("updates an externally changed chord without remounting the editor", async () => {
  await render();
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;
  await act(async () => {
    data.set("bycoda.quickComposerShortcut", "Control+KeyY");
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "bycoda.quickComposerShortcut",
        newValue: "Control+KeyY",
      }),
    );
  });
  expect(container.querySelector('[aria-label="Change Quick composer shortcut"]')).toBe(input);
  expect(input.querySelector("[data-shortcut-display]")?.textContent).toContain("Y");
});

it("does not report a global chord saved when persistence rejects it and restores the previous native chord", async () => {
  await render();
  const write = localStorage.setItem;
  localStorage.setItem = (key: string, value: string) => {
    if (key === "bycoda.quickComposerShortcut") throw new Error("Quota exceeded");
    write(key, value);
  };
  const input = container.querySelector<HTMLButtonElement>(
    '[aria-label="Change Quick composer shortcut"]',
  )!;
  await act(async () => input.click());
  await act(async () =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyY",
        key: "y",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not save shortcut.",
  );
  expect(container.textContent).not.toContain("Saved");
  expect(input.querySelector("[data-shortcut-display]")?.textContent).toBe("⌘⇧Space");
  expect(invoke).toHaveBeenLastCalledWith("quick_composer_set_enabled", {
    enabled: true,
    shortcut: "Command+Shift+Space",
  });
});

it("does not count an untouched Quick composer as modified", async () => {
  data.clear();
  await act(async () => root.render(createElement(KeybindingsPage)));
  const modified = [
    ...container.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]'),
  ].find((option) => option.textContent === "Modified")!;
  await act(async () => modified.click());
  expect(container.textContent).toContain("No matching bindings");
  // The empty state is then the only owner of the reset.
  expect(
    [...container.querySelectorAll("button")].some((b) => b.textContent === "Reset filters"),
  ).toBe(false);
  // The page retains its filter across mounts.
  const all = [...container.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]')].find(
    (option) => option.textContent === "All",
  )!;
  await act(async () => all.click());
});

it("names another command's recorder in the display language", async () => {
  const labels = await import("../model/keybindingLabels");
  const spy = vi
    .spyOn(labels, "keybindingCommandLabel")
    .mockImplementation((command) => `translated ${command}`);
  try {
    await act(async () => root.render(createElement(KeybindingsPage)));
    expect(
      container.querySelector('[aria-label="Change translated App: Search shortcut"]'),
    ).not.toBeNull();
  } finally {
    spy.mockRestore();
  }
});

it("shows clean group headings without stray commas and mapped Settings page names", async () => {
  await act(async () => root.render(createElement(KeybindingsPage)));
  const headings = [...container.querySelectorAll(".settings-section-title")].map((node) =>
    node.textContent?.replace(/\s+/g, " ").trim(),
  );
  expect(headings[0]).toBe("Voice 1");
  expect(headings.every((heading) => !heading?.includes(","))).toBe(true);
  const settingsRows = [
    ...container.querySelectorAll<HTMLElement>(
      '[data-setting-id^="keybinding-Settings%3A"] .settings-row-title',
    ),
  ].map((node) => node.textContent?.trim());
  expect(settingsRows).toContain("Accounts and defaults");
  expect(settingsRows).toContain("Files and navigation");
  expect(settingsRows).not.toContain("Providers");
  expect(settingsRows).not.toContain("Workspace");
});
