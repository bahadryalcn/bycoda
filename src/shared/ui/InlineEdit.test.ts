// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { InlineEdit } from "./InlineEdit";
import { Modal } from "./Modal";
import type { NativeInputObserver, NativeInputRead } from "../lib/native-input-observer";
let root: Root;
let container: HTMLDivElement;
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
});
async function render(value: string, onSave = vi.fn()) {
  await act(async () =>
    root.render(createElement(InlineEdit, { value, label: "Note title", onSave })),
  );
  return onSave;
}
async function edit(text = "Local draft") {
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Note title:"]')!.click(),
  );
  const input = container.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}
async function escape(input: HTMLInputElement, isComposing = false) {
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", isComposing, bubbles: true }),
    ),
  );
}
it("updates an idle title when the saved value changes externally", async () => {
  await render("Original");
  await render("External update");
  expect(
    container.querySelector('button[aria-label="Note title: External update"]'),
  ).not.toBeNull();
});
it("does not retain the old idle value as private input after an external rename", async () => {
  let read!: () => NativeInputRead;
  const observer: NativeInputObserver = {
    attach: (reader) => {
      read = reader;
      return {
        changed() {},
        refresh() {},
        unregister() {},
        closed: () => false,
        allowed: () => true,
        external: (apply) => apply(),
        operation: () => null,
      };
    },
  };
  const renderObserved = async (value: string) => {
    await act(async () =>
      root.render(
        createElement(InlineEdit, {
          value,
          label: "Note title",
          onSave: vi.fn(),
          inputObserver: observer,
        }),
      ),
    );
  };
  await renderObserved("Untitled");
  await renderObserved("First line of note");
  expect(read().snapshot).toMatchObject({
    draft: "First line of note",
    committed: "First line of note",
    editing: false,
  });
  await edit("Unsubmitted title");
  await renderObserved("Changed elsewhere");
  expect(read().snapshot.draft).toBe("Unsubmitted title");
});
it("shows the latest external title after cancelling a local edit", async () => {
  const save = await render("Original");
  const input = await edit();
  await render("External update", save);
  await escape(input);
  expect(save).not.toHaveBeenCalled();
  expect(
    container.querySelector('button[aria-label="Note title: External update"]'),
  ).not.toBeNull();
});
it("keeps the editor open when Escape belongs to active IME composition", async () => {
  const save = await render("Original");
  const input = await edit("入力中");
  await escape(input, true);
  expect(save).not.toHaveBeenCalled();
  expect(container.querySelector("input")?.value).toBe("入力中");
});
it("cancels a normal non-composing Escape without saving", async () => {
  const save = await render("Original");
  const input = await edit();
  await escape(input);
  expect(container.querySelector("input")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("cancels the edit instead of closing a surrounding dialog on Escape", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const onClose = vi.fn();
  const onSave = vi.fn();
  await act(async () =>
    root.render(
      createElement(Modal, {
        title: "Settings",
        onClose,
        children: createElement(InlineEdit, { value: "Original", label: "Note title", onSave }),
      }),
    ),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label^="Note title:"]')!.click(),
  );
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Note title"]')!;
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(onSave).not.toHaveBeenCalled();
  expect(document.querySelector('input[aria-label="Note title"]')).toBeNull();
});

it.each([false, true])(
  "retains an external update while a save settles (rejected=%s)",
  async (rejected) => {
    let resolve!: () => void;
    let reject!: () => void;
    const save = vi.fn(
      () =>
        new Promise<void>((yes, no) => {
          resolve = yes;
          reject = () => no(new Error("Failed"));
        }),
    );
    await render("Original", save);
    const input = await edit();
    await act(async () =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await render("External update", save);
    await act(async () => {
      if (rejected) reject();
      else resolve();
    });
    expect(
      container.querySelector('button[aria-label="Note title: External update"]'),
    ).not.toBeNull();
  },
);

it("keeps composing Escape with key code 229 available to the IME", async () => {
  await render("Original");
  const input = await edit("Composition draft");
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true }),
    ),
  );
  expect(container.querySelector("input")?.value).toBe("Composition draft");
});

it("reconciles a submitted draft already equal to the latest saved value", async () => {
  const save = await render("Original");
  const input = await edit("External update");
  await render("External update", save);
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(save).not.toHaveBeenCalled();
  expect(
    container.querySelector('button[aria-label="Note title: External update"]'),
  ).not.toBeNull();
});

it.each(["", "New title"])("offers retry with the exact rejected draft %j", async (draft) => {
  const save = vi.fn(async () => {
    throw new Error("Disk unavailable");
  });
  await render("Original", save);
  const input = await edit(draft);
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(save).toHaveBeenCalledWith(draft);
  const retry = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "Try again",
  );
  expect(retry).toBeDefined();
  await act(async () => retry!.click());
  expect(container.querySelector("input")?.value).toBe(draft);
});

it("offers Save and Cancel as shared icon Buttons that keep the field's focus on pointer press", async () => {
  const save = await render("Original");
  const input = await edit("Renamed");
  const saveButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Save Note title"]',
  )!;
  const cancelButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Cancel editing"]',
  )!;
  expect(saveButton.getAttribute("data-button-hierarchy")).toBe("primary");
  expect(cancelButton.getAttribute("data-button-hierarchy")).toBe("ghost");
  expect(saveButton.tabIndex).not.toBe(-1);
  expect(cancelButton.tabIndex).not.toBe(-1);
  // A pointer press is prevented, so the field never blurs and a press on Save or Cancel is not a "leave".
  const press = new Event("pointerdown", { bubbles: true, cancelable: true });
  saveButton.dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
  expect(save).not.toHaveBeenCalled();
  await act(async () => cancelButton.click());
  expect(save).not.toHaveBeenCalled();
  expect(input.isConnected).toBe(false);
  expect(container.querySelector('button[aria-label="Note title: Original"]')).not.toBeNull();
});

it("saves the draft once from the Save Button", async () => {
  const save = await render("Original");
  await edit("Renamed");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Save Note title"]')!.click(),
  );
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith("Renamed");
});

it("reserves Save/Cancel action space only while actively editing so idle display keeps its natural width", async () => {
  await render("Mock User");
  const rootEl = container.querySelector<HTMLElement>(".bycoda-arc-inline-edit")!;
  expect(rootEl.hasAttribute("data-editing")).toBe(false);
  expect(container.querySelector('button[aria-label="Save Note title"]')).toBeNull();
  expect(container.querySelector('button[aria-label="Cancel editing"]')).toBeNull();

  const css = readFileSync(
    resolve(import.meta.dirname, "arc/inline-edit/inline-edit.module.css"),
    "utf8",
  );
  const idleLineBlock = css.match(/^\.line\s*\{[^}]*\}/m)?.[0] ?? "";
  expect(idleLineBlock).not.toContain("2 * var(--ui-control-height-sm)");
  expect(css).toMatch(
    /\.root\[data-editing\]\s+\.line\s*\{[^}]*2 \* var\(--ui-control-height-sm\)/,
  );
});
