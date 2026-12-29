// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownEditablePreview } from "./MarkdownEditablePreview";
import {
  applyBlockKind,
  cycleHeading,
  handleTableTab,
  placeCaretIn,
  toggleBlockquote,
  toggleInlineCode,
  tryLiveMarkdownShortcut,
} from "../../../shared/lib/markdownWysiwygDom";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("MarkdownEditablePreview", () => {
  it("renders a single continuous editable surface without per-block edit buttons and never mutates untouched source", () => {
    const onReplaceRange = vi.fn();
    const doc = [
      "---",
      "name: bykit",
      "---",
      "",
      "# bykit",
      "",
      "Compact CLI bundled on `PATH`.",
      "",
      "- Item one",
      "- Item two",
      "",
    ].join("\n");

    act(() => {
      root.render(
        createElement(MarkdownEditablePreview, {
          text: doc,
          metadataLabel: "Properties",
          onReplaceRange,
        }),
      );
    });

    const editor = container.querySelector<HTMLElement>("[data-markdown-wysiwyg]");
    expect(editor).not.toBeNull();
    expect(editor?.getAttribute("contenteditable")).toBe("true");
    expect(editor?.querySelector("h1")?.textContent).toBe("bykit");
    expect(editor?.querySelector("code")?.textContent).toBe("PATH");
    expect(editor?.querySelectorAll("li")).toHaveLength(2);
    // No per-block Edit buttons or raw Markdown textareas.
    expect(container.querySelector('button[aria-label="Edit block"]')).toBeNull();
    expect(container.querySelector("textarea")).toBeNull();
    // Frontmatter stays in the Properties disclosure and untouched source emits no changes.
    expect(container.textContent).toContain("Properties");
    expect(onReplaceRange).not.toHaveBeenCalled();
  });

  it("dispatches surgical range edits when the user edits inline while preserving frontmatter", () => {
    let source = "---\ntitle: Spec\n---\n\n# Hello\n\nBody text\n";
    const onReplaceRange = vi.fn((from: number, to: number, insert: string) => {
      source = source.slice(0, from) + insert + source.slice(to);
    });

    act(() => {
      root.render(
        createElement(MarkdownEditablePreview, {
          text: source,
          metadataLabel: "Properties",
          onReplaceRange,
        }),
      );
    });

    const editor = container.querySelector<HTMLElement>("[data-markdown-wysiwyg]")!;
    const p = editor.querySelector("p")!;
    p.textContent = "Updated body text";

    act(() => {
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(onReplaceRange).toHaveBeenCalledTimes(1);
    expect(source).toBe("---\ntitle: Spec\n---\n\n# Hello\n\nUpdated body text\n");
  });

  it("keeps angle-bracket link labels intact when editing another paragraph", () => {
    let source =
      "Use [List<String>](https://example.com/list) and [Result<T, E>](https://example.com/result) and [`Vec<u8>`](https://example.com/vec).\n\nSecond paragraph.\n";
    const onReplaceRange = vi.fn((from: number, to: number, insert: string) => {
      source = source.slice(0, from) + insert + source.slice(to);
    });

    act(() => {
      root.render(
        createElement(MarkdownEditablePreview, {
          text: source,
          metadataLabel: "Properties",
          onReplaceRange,
        }),
      );
    });

    const editor = container.querySelector<HTMLElement>("[data-markdown-wysiwyg]")!;
    const paragraphs = editor.querySelectorAll("p");
    paragraphs[1]!.textContent = "Second paragraph!";

    act(() => {
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(onReplaceRange).toHaveBeenCalledTimes(1);
    expect(source).toBe(
      "Use [List<String>](https://example.com/list) and [Result<T, E>](https://example.com/result) and [`Vec<u8>`](https://example.com/vec).\n\nSecond paragraph!\n",
    );
  });

  it("toggles task list checkboxes directly into canonical Markdown", () => {
    let source = "- [ ] First task\n- [x] Done task\n";
    const onReplaceRange = vi.fn((from: number, to: number, insert: string) => {
      source = source.slice(0, from) + insert + source.slice(to);
    });

    act(() => {
      root.render(
        createElement(MarkdownEditablePreview, {
          text: source,
          metadataLabel: "Properties",
          onReplaceRange,
        }),
      );
    });

    const box = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => {
      box.click();
    });

    expect(source).toBe("- [x] First task\n- [x] Done task\n");
  });

  it("syncs external edits from Source mode into the rendered document", () => {
    const onReplaceRange = vi.fn();
    act(() => {
      root.render(
        createElement(MarkdownEditablePreview, {
          text: "# Initial\n",
          metadataLabel: "Properties",
          onReplaceRange,
        }),
      );
    });
    expect(container.querySelector("h1")?.textContent).toBe("Initial");

    act(() => {
      root.render(
        createElement(MarkdownEditablePreview, {
          text: "# Updated from Source\n\nSecond paragraph\n",
          metadataLabel: "Properties",
          onReplaceRange,
        }),
      );
    });
    expect(container.querySelector("h1")?.textContent).toBe("Updated from Source");
    expect(container.querySelector("p")?.textContent).toBe("Second paragraph");
  });
});

describe("markdownWysiwygDom helpers", () => {
  it("transforms live Markdown prefixes (#, -, >, ```) into rich blocks", () => {
    const rootEl = document.createElement("div");
    document.body.appendChild(rootEl);

    const p = document.createElement("p");
    p.textContent = "##";
    rootEl.appendChild(p);
    placeCaretIn(p, "end");
    expect(tryLiveMarkdownShortcut(rootEl)).toBe(true);
    expect(rootEl.querySelector("h2")).not.toBeNull();

    const listP = document.createElement("p");
    listP.textContent = "-";
    rootEl.appendChild(listP);
    placeCaretIn(listP, "end");
    expect(tryLiveMarkdownShortcut(rootEl)).toBe(true);
    expect(rootEl.querySelector("ul > li")).not.toBeNull();

    const fenceP = document.createElement("p");
    fenceP.textContent = "```ts";
    rootEl.appendChild(fenceP);
    placeCaretIn(fenceP, "end");
    expect(tryLiveMarkdownShortcut(rootEl)).toBe(true);
    expect(rootEl.querySelector('pre[data-lang="ts"] > code')).not.toBeNull();

    rootEl.remove();
  });

  it("toggles inline code, cycles headings, toggles blockquotes, and appends table rows on Tab", () => {
    const rootEl = document.createElement("div");
    document.body.appendChild(rootEl);

    const p = document.createElement("p");
    p.textContent = "hello world";
    rootEl.appendChild(p);

    const range = document.createRange();
    range.setStart(p.firstChild!, 0);
    range.setEnd(p.firstChild!, 5);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    expect(toggleInlineCode(rootEl)).toBe(true);
    expect(p.querySelector("code")?.textContent).toBe("hello");
    expect(toggleInlineCode(rootEl)).toBe(true);
    expect(p.querySelector("code")).toBeNull();

    placeCaretIn(p, "end");
    expect(cycleHeading(rootEl)).toBe(true);
    expect(rootEl.querySelector("h2")).not.toBeNull();

    expect(toggleBlockquote(rootEl)).toBe(true);
    expect(rootEl.querySelector("blockquote")).not.toBeNull();

    expect(applyBlockKind(rootEl, "table")).toBe(true);
    const cells = rootEl.querySelectorAll<HTMLElement>("th, td");
    placeCaretIn(cells[cells.length - 1], "end");
    expect(handleTableTab(rootEl, false)).toBe(true);
    expect(rootEl.querySelectorAll("tbody tr")).toHaveLength(2);

    rootEl.remove();
  });
});
