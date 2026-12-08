// @vitest-environment happy-dom
import { act, createElement, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NoteEditablePreview } from "./NoteEditablePreview";

const language = vi.hoisted(() => ({ prefix: "" }));
vi.mock("../../../shared/i18n", () => ({
  t: (text: string) => text,
  useT: () => {
    const prefix = language.prefix;
    return (text: string, values?: Record<string, unknown>) =>
      prefix + text.replace(/\{(\w+)\}/g, (_, key: string) => String(values?.[key] ?? ""));
  },
  useLocale: () => "en",
}));

it("updates localized editor labels on a language change without changing note text", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const onChange = vi.fn();
  const props = {
    value: "Retained source 漢🦀",
    viewRef: { current: null },
    rangeRef: { current: null },
    onChange,
    onSave: vi.fn(),
    onEditingChange: vi.fn(),
    onFocus: vi.fn(),
  };
  try {
    await act(async () => root.render(createElement(NoteEditablePreview, props)));
    const editor = host.querySelector<HTMLElement>("[data-markdown-wysiwyg]");
    expect(editor?.getAttribute("aria-label")).toBe("Markdown document editor");
    expect(editor?.getAttribute("contenteditable")).toBe("true");
    language.prefix = "Türkçe: ";
    await act(async () => root.render(createElement(NoteEditablePreview, props)));
    expect(editor?.getAttribute("aria-label")).toBe("Türkçe: Markdown document editor");
    expect(host.textContent).toContain(props.value);
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    language.prefix = "";
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("edits continuously in-place without per-block buttons and syncs canonical Markdown", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const save = vi.fn();
  let latest = "Before.\n\nMiddle.\n\nAfter.";
  function Fixture() {
    const [value, setValue] = useState(latest),
      viewRef = useRef(null),
      rangeRef = useRef(null);
    return createElement(NoteEditablePreview, {
      value,
      viewRef,
      rangeRef,
      onChange: (next) => {
        latest = next;
        setValue(next);
      },
      onSave: save,
      onPasteImages: () => {},
      onEditingChange: () => {},
      onFocus: () => {},
    });
  }
  const host = document.createElement("div"),
    root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () => root.render(createElement(Fixture)));
    expect(host.querySelector("[data-note-block-edit]")).toBeNull();
    const editor = host.querySelector<HTMLElement>("[data-markdown-wysiwyg]")!;
    const paragraphs = editor.querySelectorAll("p");
    expect(paragraphs).toHaveLength(3);
    paragraphs[1].textContent = "Final middle.";
    await act(async () => {
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(latest).toBe("Before.\n\nFinal middle.\n\nAfter.");
    expect(save).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("reverts DOM and notifies onRejectedInput when canMutate refuses edits", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onChange = vi.fn();
  const onRejectedInput = vi.fn();
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () =>
      root.render(
        createElement(NoteEditablePreview, {
          value: "Locked draft",
          viewRef: { current: null },
          rangeRef: { current: null },
          canMutate: () => false,
          onChange,
          onRejectedInput,
          onSave: () => {},
          onEditingChange: () => {},
          onFocus: () => {},
        }),
      ),
    );
    const editor = host.querySelector<HTMLElement>("[data-markdown-wysiwyg]")!;
    editor.querySelector("p")!.textContent = "Attempted edit";
    await act(async () => {
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(onRejectedInput).toHaveBeenCalledWith("Attempted edit");
    expect(editor.textContent).toBe("Locked draft");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("marks readOnly notes non-editable and keeps writeOnBlank canvas attribute when empty", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () =>
      root.render(
        createElement(NoteEditablePreview, {
          value: "",
          writeOnBlank: true,
          readOnly: true,
          viewRef: { current: null },
          rangeRef: { current: null },
          onChange: () => {},
          onSave: () => {},
          onEditingChange: () => {},
          onFocus: () => {},
        }),
      ),
    );
    expect(host.querySelector("[data-note-writing-canvas]")).not.toBeNull();
    expect(host.querySelector("[data-markdown-wysiwyg]")?.getAttribute("contenteditable")).toBe(
      "false",
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
