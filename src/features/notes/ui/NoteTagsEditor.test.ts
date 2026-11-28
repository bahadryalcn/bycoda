// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoteTagsEditor } from "./NoteTagsEditor";

let root: Root;
let container: HTMLDivElement;
const addTagButton = () =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Add tag",
  )!;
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

it("assigns library and ready tags without losing custom draft input", async () => {
  const changed = vi.fn();
  function Consumer() {
    const [tags, setTags] = useState(["existing"]);
    return createElement(NoteTagsEditor, {
      tags,
      availableTags: ["shared"],
      onChange(next) {
        changed(next);
        setTags(next);
      },
    });
  }
  await act(async () => root.render(createElement(Consumer)));
  expect(container.querySelector("input")).toBeNull();
  await act(async () => addTagButton().click());
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Add note tag"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "custom draft",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const suggestionButtons = () => [
    ...document.querySelectorAll<HTMLButtonElement>('[aria-label="Suggested tags"] button'),
  ];
  const button = suggestionButtons().find((node) => node.textContent === "#shared")!;
  expect(button).toBeDefined();
  // A pointer press moves focus to the button first, which commits the typed draft.
  await act(async () => button.focus());
  await act(async () => button.click());
  // Leaving the focused input commits its draft as a tag, so it is not lost.
  expect(changed).toHaveBeenLastCalledWith(["existing", "custom-draft", "shared"]);
  expect(container.querySelector('input[aria-label="Add note tag"]')).toBe(input);
  expect(input.value).toBe("");
  const ready = suggestionButtons().find((node) => node.textContent === "To do")!;
  await act(async () => ready.click());
  expect(changed).toHaveBeenLastCalledWith(["existing", "custom-draft", "shared", "todo"]);
});

it("hides ready-tag assignment at the note tag limit", async () => {
  await act(async () =>
    root.render(
      createElement(NoteTagsEditor, {
        tags: Array.from({ length: 20 }, (_, index) => `tag-${index}`),
        onChange: vi.fn(),
      }),
    ),
  );
  // At the limit the add button is hidden rather than disabled without a reason.
  expect(container.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
  expect(
    [...container.querySelectorAll("button")].some((node) => node.textContent === "Add tag"),
  ).toBe(false);
});

it("keeps the empty editor compact and folds the input back on Escape", async () => {
  const changed = vi.fn();
  await act(async () =>
    root.render(createElement(NoteTagsEditor, { tags: ["a"], onChange: changed })),
  );
  expect(container.querySelector("input")).toBeNull();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Remove #a"]')!.click(),
  );
  expect(changed).toHaveBeenLastCalledWith([]);
  await act(async () => addTagButton().click());
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Add note tag"]')!;
  expect(input).not.toBeNull();
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(container.querySelector("input")).toBeNull();
});
