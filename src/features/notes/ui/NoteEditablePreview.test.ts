// @vitest-environment happy-dom
import { Activity, act, createElement, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { invalidateNoteImagePaths } from "../notes";
import { NoteEditablePreview, type NoteDocumentRef } from "./NoteEditablePreview";

const hostRequest = vi.hoisted(() => vi.fn());
vi.mock("../../connections/public/localHost", () => ({
  localHostRequest: (...args: unknown[]) => hostRequest(...args),
}));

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

afterEach(() => {
  hostRequest.mockReset();
  invalidateNoteImagePaths();
});

it("updates localized editor labels on a language change without changing note text", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const onChange = vi.fn();
  const props = {
    value: "Retained source 漢🦀",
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
    const [value, setValue] = useState(latest);
    return createElement(NoteEditablePreview, {
      value,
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

it("gives image insertion the offset after the caret's block, only when the source matches exactly", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  const documentRef: NoteDocumentRef = { current: null };
  const render = (value: string) =>
    act(async () =>
      root.render(
        createElement(NoteEditablePreview, {
          value,
          documentRef,
          onChange: () => {},
          onSave: () => {},
          onEditingChange: () => {},
          onFocus: () => {},
        }),
      ),
    );
  const caretIn = (index: number) => {
    const range = document.createRange();
    range.selectNodeContents(host.querySelectorAll("[data-markdown-wysiwyg] p")[index]!);
    range.collapse(false);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  };
  try {
    await render("First.\n\nSecond.\n\nThird.");
    window.getSelection()!.removeAllRanges();
    expect(documentRef.current!.insertionOffset()).toBeNull();
    caretIn(1);
    expect(documentRef.current!.insertionOffset()).toBe("First.\n\nSecond.".length);
    // Three blank lines are not how the editor writes a gap, so no offset may be guessed.
    await render("First.\n\n\n\nSecond.\n\nThird.");
    caretIn(1);
    expect(documentRef.current!.insertionOffset()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("resolves cached and deferred note asset images while preserving canonical Markdown and ignoring stale results", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resolveDeferred!: (value: { mimeType: string; dataBase64: string }) => void;
  let resolveStale!: (value: { mimeType: string; dataBase64: string }) => void;
  hostRequest.mockImplementation((method: string, params: { asset: string }) => {
    if (method !== "notes.images.read") throw new Error(method);
    if (params.asset === "/note-assets/n1/deferred.png") {
      return new Promise((resolve) => {
        resolveDeferred = resolve;
      });
    }
    if (params.asset === "/note-assets/n1/stale.png") {
      return new Promise((resolve) => {
        resolveStale = resolve;
      });
    }
    if (params.asset === "/note-assets/n1/broken.png") {
      return Promise.reject(new Error("missing"));
    }
    return Promise.resolve({ mimeType: "image/png", dataBase64: "AAAA" });
  });

  const onChange = vi.fn();
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  const render = (value: string, extra: Partial<Parameters<typeof NoteEditablePreview>[0]> = {}) =>
    act(async () =>
      root.render(
        createElement(NoteEditablePreview, {
          value,
          onChange,
          onSave: () => {},
          onEditingChange: () => {},
          onFocus: () => {},
          ...extra,
        }),
      ),
    );

  try {
    // 1. Deferred note asset + ordinary external image + failed asset.
    const md =
      "Before\n\n![Shot](/note-assets/n1/deferred.png)\n\n![Ext](https://example.com/pic.png)\n\n![Broken](/note-assets/n1/broken.png)";
    await render(md);
    const editor = host.querySelector<HTMLElement>("[data-markdown-wysiwyg]")!;
    const [noteImg, extImg, brokenImg] = [...editor.querySelectorAll("img")];
    expect(noteImg.getAttribute("data-md-src")).toBe("/note-assets/n1/deferred.png");
    expect(noteImg.getAttribute("src")).toBeNull();
    expect(extImg.getAttribute("src")).toBe("https://example.com/pic.png");
    expect(brokenImg.getAttribute("data-md-src")).toBe("/note-assets/n1/broken.png");

    await act(async () => {
      resolveDeferred({ mimeType: "image/png", dataBase64: "AQID" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(noteImg.getAttribute("src")).toBe("data:image/png;base64,AQID");
    expect(noteImg.getAttribute("data-md-src")).toBe("/note-assets/n1/deferred.png");
    expect(onChange).not.toHaveBeenCalled();

    // 2. Editing text keeps canonical /note-assets/ path in serialized Markdown.
    editor.querySelector("p")!.textContent = "After";
    await act(async () => {
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith(
      "After\n\n![Shot](/note-assets/n1/deferred.png)\n\n![Ext](https://example.com/pic.png)\n\n![Broken](/note-assets/n1/broken.png)",
    );

    // 3. Cached image resolves synchronously on blocked-edit revert.
    await render("Keep\n\n![Shot](/note-assets/n1/deferred.png)", { canMutate: () => false });
    const revertedImg = () => editor.querySelector("img")!;
    expect(revertedImg().getAttribute("src")).toBe("data:image/png;base64,AQID");
    editor.querySelector("p")!.textContent = "Rejected";
    await act(async () => {
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(editor.querySelector("p")!.textContent).toBe("Keep");
    expect(revertedImg().getAttribute("src")).toBe("data:image/png;base64,AQID");

    // 4. Switching notes or invalidating profile ignores stale deferred results.
    await render("![Stale](/note-assets/n1/stale.png)");
    const staleImg = editor.querySelector("img")!;
    await render("Switched note");
    await act(async () => {
      resolveStale({ mimeType: "image/png", dataBase64: "ZZZZ" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(staleImg.getAttribute("src")).toBeNull();
    expect(editor.textContent).toBe("Switched note");

    // 4b. Stale profile cache invalidation discards an older pending image read.
    hostRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    await render("![Profile](/note-assets/n1/profile.png)");
    const profileImg = editor.querySelector("img")!;
    invalidateNoteImagePaths();
    await act(async () => {
      resolveStale({ mimeType: "image/png", dataBase64: "PPPP" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(profileImg.getAttribute("src")).toBeNull();

    // 5. Unmount ignores pending image reads without mutating the detached node.
    hostRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    await render("![Unmount](/note-assets/n1/unmount.png)");
    const unmountedImg = editor.querySelector("img")!;
    await act(async () => root.unmount());
    await act(async () => {
      resolveStale({ mimeType: "image/png", dataBase64: "YYYY" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(unmountedImg.getAttribute("src")).toBeNull();
  } finally {
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("displays deferred note images in StrictMode without overwriting unsaved DOM edits on effect replay", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resolveImage!: (value: { mimeType: string; dataBase64: string }) => void;
  hostRequest.mockImplementation((method: string) => {
    if (method !== "notes.images.read") throw new Error(method);
    return new Promise((resolve) => {
      resolveImage = resolve;
    });
  });

  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () =>
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(NoteEditablePreview, {
            value: "Draft\n\n![Shot](/note-assets/n1/strict.png)",
            onChange: () => {},
            onSave: () => {},
            onEditingChange: () => {},
            onFocus: () => {},
          }),
        ),
      ),
    );
    const editor = host.querySelector<HTMLElement>("[data-markdown-wysiwyg]")!;
    const img = editor.querySelector("img")!;
    expect(img.getAttribute("src")).toBeNull();

    await act(async () => {
      resolveImage({ mimeType: "image/png", dataBase64: "AQID" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(img.getAttribute("src")).toBe("data:image/png;base64,AQID");
    expect(img.getAttribute("data-md-src")).toBe("/note-assets/n1/strict.png");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("preserves unsaved DOM edits when effects clean up and replay across Activity visibility toggles", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resolveImage!: (value: { mimeType: string; dataBase64: string }) => void;
  hostRequest.mockImplementation((method: string) => {
    if (method !== "notes.images.read") throw new Error(method);
    return new Promise((resolve) => {
      resolveImage = resolve;
    });
  });

  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  const renderMode = (mode: "visible" | "hidden") =>
    act(async () =>
      root.render(
        createElement(
          Activity,
          { mode },
          createElement(NoteEditablePreview, {
            value: "Original\n\n![Shot](/note-assets/n1/activity.png)",
            onChange: () => {},
            onSave: () => {},
            onEditingChange: () => {},
            onFocus: () => {},
          }),
        ),
      ),
    );
  try {
    await renderMode("visible");
    const editor = host.querySelector<HTMLElement>("[data-markdown-wysiwyg]")!;
    // Simulate an unsaved local DOM edit that has not updated the `value` prop.
    editor.querySelector("p")!.textContent = "Unsaved local edit";
    await act(async () => {
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await renderMode("hidden");
    await renderMode("visible");
    expect(editor.querySelector("p")!.textContent).toBe("Unsaved local edit");

    await act(async () => {
      resolveImage({ mimeType: "image/png", dataBase64: "BAUG" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(editor.querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,BAUG");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
