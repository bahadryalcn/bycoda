// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference, t } from "../i18n";
import { ShortcutKbd } from "./ShortcutKbd";
import { ShortcutRecorder } from "./ShortcutRecorder";

const conflictTemplate = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("../i18n", async (original) => {
  const actual = await original<typeof import("../i18n")>();
  return {
    ...actual,
    useT: () => {
      const bound = actual.useT();
      return (key: string, params?: Record<string, string | number>) => {
        if (key === "Shortcut conflict: {p0}" && conflictTemplate.value !== null) {
          return conflictTemplate.value.replace("{p0}", String(params?.p0 ?? ""));
        }
        return bound(key, params);
      };
    },
  };
});

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  conflictTemplate.value = null;
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  await setLanguagePreference("en");
});

const press = (target: Element, init: KeyboardEventInit) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
  });
const recorder = () => container.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
const status = () => container.querySelector('[role="status"]')!.textContent;

it.each([
  { key: "Delete", code: "Delete", isComposing: true },
  { key: "Backspace", code: "Backspace", keyCode: 229 },
  { key: "Escape", code: "Escape", keyCode: 229 },
  { key: "k", code: "KeyK", ctrlKey: true, keyCode: 229 },
  { key: "Delete", code: "Delete", repeat: true },
  { key: "k", code: "KeyK", ctrlKey: true, repeat: true },
])("ignores composition and repeats during capture: %j", async (init) => {
  const change = vi.fn();
  await act(async () =>
    root.render(
      createElement(ShortcutRecorder, {
        label: "Open palette",
        platform: "other",
        defaultValue: "mod+p",
        onValueChange: change,
      }),
    ),
  );
  await act(async () => recorder().click());
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => recorder().dispatchEvent(event));
  expect(change).not.toHaveBeenCalled();
  expect(recorder().getAttribute("aria-pressed")).toBe("true");
  expect(event.defaultPrevented).toBe(false);
});

it.each([false, true])("keeps Tab navigation during capture (shift=%s)", async (shiftKey) => {
  const change = vi.fn();
  await act(async () =>
    root.render(
      createElement(ShortcutRecorder, {
        label: "Open palette",
        platform: "other",
        defaultValue: "mod+p",
        onValueChange: change,
      }),
    ),
  );
  await act(async () => recorder().click());
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    code: "Tab",
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => recorder().dispatchEvent(event));
  expect(event.defaultPrevented).toBe(false);
  expect(recorder().getAttribute("aria-pressed")).toBe("false");
  expect(change).not.toHaveBeenCalled();
});

it("shows a distinct recording state, announces it, and Escape cancels without changing the value", async () => {
  const change = vi.fn();
  await act(async () =>
    root.render(
      createElement(ShortcutRecorder, {
        label: "Open palette",
        platform: "other",
        defaultValue: "mod+k",
        onValueChange: change,
      }),
    ),
  );
  const control = container.querySelector("[data-state]")!;
  expect(control.getAttribute("data-state")).toBe("idle");
  await act(async () => recorder().click());
  expect(control.getAttribute("data-state")).toBe("recording");
  expect(recorder().getAttribute("aria-pressed")).toBe("true");
  expect(status()).toContain("Esc cancels");
  await press(recorder(), { key: "Escape", code: "Escape" });
  expect(control.getAttribute("data-state")).toBe("idle");
  expect(recorder().getAttribute("aria-pressed")).toBe("false");
  expect(status()).toBe("Recording canceled");
  expect(change).not.toHaveBeenCalled();
});

it("records Ctrl+K as the platform key caps and reports the committed shortcut", async () => {
  const change = vi.fn();
  await act(async () =>
    root.render(
      createElement(ShortcutRecorder, {
        label: "Open palette",
        platform: "other",
        onValueChange: change,
      }),
    ),
  );
  await act(async () => recorder().click());
  await press(recorder(), { key: "k", code: "KeyK", ctrlKey: true });
  expect(change).toHaveBeenCalledWith("mod+k", { replaced: undefined });
  const caps = [...container.querySelectorAll("kbd")].map((cap) => cap.textContent);
  expect(caps).toEqual(["Ctrl", "K"]);
});

it("asks before taking a bound shortcut and keeps the old value when canceled", async () => {
  const change = vi.fn();
  await act(async () =>
    root.render(
      createElement(ShortcutRecorder, {
        label: "Open palette",
        platform: "other",
        defaultValue: "mod+p",
        bindings: [{ shortcut: "mod+k", label: "Search files" }],
        onValueChange: change,
      }),
    ),
  );
  await act(async () => recorder().click());
  await press(recorder(), { key: "k", code: "KeyK", ctrlKey: true });
  expect(container.querySelector("[data-state]")!.getAttribute("data-state")).toBe("conflict");
  expect(change).not.toHaveBeenCalled();
  const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
  const use = buttons.find((button) => button.textContent === "Use anyway")!;
  // The recording-state Cancel can still be animating out; the conflict prompt's own Cancel sits beside "Use anyway".
  const cancel = [...use.parentElement!.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Cancel",
  )!;
  // Both are shared Buttons, so they carry the Button hierarchy/tone attributes and a real focus state.
  expect(use.getAttribute("data-button-tone")).toBe("warning");
  expect(cancel.getAttribute("data-button-hierarchy")).toBe("ghost");
  await act(async () => cancel.click());
  expect(change).not.toHaveBeenCalled();
  expect(container.querySelector("[data-state]")!.getAttribute("data-state")).toBe("idle");
});

it("localizes reserved conflicts, reset button names, and modifier hints in a non-English locale", async () => {
  await setLanguagePreference("tr");
  const change = vi.fn();
  await act(async () =>
    root.render(
      createElement(ShortcutRecorder, {
        label: "Kısayol",
        platform: "other",
        defaultValue: "mod+p",
        onValueChange: change,
      }),
    ),
  );

  // Press bare letter 'a' during capture: explains modifiers and function keys, then accepts a valid chord.
  await act(async () => recorder().click());
  await press(recorder(), { key: "a", code: "KeyA" });
  expect(change).not.toHaveBeenCalled();
  expect(recorder().getAttribute("aria-pressed")).toBe("true");
  const hintMessage =
    [...container.querySelectorAll('[data-tone="hint"]')].at(-1)?.textContent ?? "";
  expect(hintMessage).not.toBe(t("Record shortcut"));
  expect(hintMessage).toContain("Ctrl");
  expect(status()).toBe(hintMessage);

  // Press reserved Ctrl+W: shows and announces translated reserved label.
  await press(recorder(), { key: "w", code: "KeyW", ctrlKey: true });
  expect(container.querySelector("[data-state]")!.getAttribute("data-state")).toBe("conflict");
  const closeTabLabel = t("Close tab");
  expect(closeTabLabel).not.toBe("Close tab");
  const warning =
    [...container.querySelectorAll('[data-tone="warning"]')].at(-1)?.textContent ?? "";
  expect(warning).toContain(closeTabLabel);
  expect(warning).not.toContain("Close tab");
  expect(status()).toBe(t("Shortcut conflict: {p0}", { p0: closeTabLabel }));

  // Reset button with defaultValue has localized accessible name (never "Reset to ...").
  const resetWithDefault = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.getAttribute("aria-label")?.includes("P"),
  );
  expect(resetWithDefault?.getAttribute("aria-label")).not.toContain("Reset to");
  expect(resetWithDefault?.getAttribute("aria-label")).toBe(
    t("Reset to {p0}", { p0: `${t("Control")} P` }),
  );

  // Now commit a valid chord and test reset button without a default value.
  await act(async () => recorder().click());
  await press(recorder(), { key: "y", code: "KeyY", ctrlKey: true, altKey: true });
  expect(change).toHaveBeenCalledWith("mod+alt+y", { replaced: undefined });

  await act(async () =>
    root.render(
      createElement(ShortcutRecorder, {
        label: "Kısayol",
        platform: "other",
        defaultValue: null,
        value: "mod+alt+y",
        onValueChange: change,
      }),
    ),
  );
  const resetWithoutDefault = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (btn) => btn.getAttribute("aria-label") === t("Reset to no shortcut"),
  );
  expect(resetWithoutDefault).toBeDefined();
  expect(
    [...container.querySelectorAll<HTMLButtonElement>("button")].some((btn) =>
      btn.getAttribute("aria-label")?.includes("Reset to none"),
    ),
  ).toBe(false);
});

it("places the conflict label inside translations that have text after {p0}", async () => {
  conflictTemplate.value = "Already taken by {p0} in this app";
  await act(async () =>
    root.render(
      createElement(ShortcutRecorder, {
        label: "Open palette",
        platform: "other",
        bindings: [{ shortcut: "mod+k", label: "Search files" }],
      }),
    ),
  );
  await act(async () => recorder().click());
  await press(recorder(), { key: "k", code: "KeyK", ctrlKey: true });
  const messageText = container.querySelector('[data-tone="warning"] span')?.textContent;
  expect(messageText).toBe("Already taken by Search files in this app");
  expect(status()).toBe("Already taken by Search files in this app");
});

it("matches modifier hint and acceptance for bare function keys when allowBareFunctionKeys is false", async () => {
  const change = vi.fn();
  await act(async () =>
    root.render(
      createElement(ShortcutRecorder, {
        label: "Action shortcut",
        platform: "other",
        allowBareFunctionKeys: false,
        onValueChange: change,
      }),
    ),
  );
  await act(async () => recorder().click());
  await press(recorder(), { key: "a", code: "KeyA" });
  expect(recorder().getAttribute("aria-pressed")).toBe("true");
  expect([...container.querySelectorAll('[data-tone="hint"]')].at(-1)?.textContent).toBe(
    "Include Ctrl, Alt or Command with another key.",
  );

  await press(recorder(), { key: "F5", code: "F5" });
  expect(recorder().getAttribute("aria-pressed")).toBe("true");
  expect(change).not.toHaveBeenCalled();

  await press(recorder(), { key: "F5", code: "F5", ctrlKey: true });
  expect(recorder().getAttribute("aria-pressed")).toBe("false");
  expect(change).toHaveBeenCalledWith("mod+f5", { replaced: undefined });
});

it("renders a key cap as a tabular kbd element that forwards its ref and props", async () => {
  await act(async () =>
    root.render(
      createElement(ShortcutKbd, { size: "sm", pressed: true, "aria-label": "Enter" }, "↩"),
    ),
  );
  const cap = container.querySelector("kbd")!;
  expect(cap.textContent).toBe("↩");
  expect(cap.getAttribute("data-size")).toBe("sm");
  expect(cap.hasAttribute("data-pressed")).toBe(true);
  expect(cap.getAttribute("aria-label")).toBe("Enter");
});
