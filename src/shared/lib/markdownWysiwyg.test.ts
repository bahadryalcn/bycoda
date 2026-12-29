// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  computeMinimalTextChange,
  editableDomToMarkdown,
  markdownToEditableHtml,
  splitMarkdownDocument,
} from "./markdownWysiwyg";

function roundTrip(markdown: string, trailingNewline = true): string {
  const host = document.createElement("div");
  host.innerHTML = markdownToEditableHtml(markdown);
  return editableDomToMarkdown(host, { trailingNewline });
}

describe("markdownWysiwyg", () => {
  it("keeps YAML frontmatter separate and detects line endings", () => {
    const doc = "---\r\nname: bykit\r\ndescription: CLI\r\n---\r\n\r\n# bykit\r\n\r\nBody\r\n";
    const split = splitMarkdownDocument(doc);
    expect(split.frontmatter).toBe("name: bykit\r\ndescription: CLI");
    expect(split.body).toBe("# bykit\r\n\r\nBody\r\n");
    expect(split.lineEnding).toBe("\r\n");
    expect(split.trailingNewline).toBe(true);
    expect(doc.slice(split.bodyOffset)).toBe(split.body);
  });

  it("round-trips headings, inline formatting, inline code, links and lists", () => {
    const md = [
      "# bykit",
      "",
      "Compact, paged CLI bundled on `PATH` with **bold**, *italic*, ~~old~~ and [docs](docs/guide.md).",
      "",
      "## When to use `bykit` vs. native tools",
      "",
      "- **1-2 small files**: keep native `Read` / `Edit` tools.",
      "- **3+ related files**: use `bykit edit`.",
      "  - Nested bullet item",
      "",
      "1. First step",
      "2. Second step",
    ].join("\n");

    expect(roundTrip(md, false)).toBe(md);
  });

  it("preserves task lists and checkbox toggles", () => {
    const md = "- [ ] Pending item\n- [x] Finished item";
    const host = document.createElement("div");
    host.innerHTML = markdownToEditableHtml(md);
    const boxes = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes).toHaveLength(2);
    expect(boxes[0].checked).toBe(false);
    expect(boxes[1].checked).toBe(true);

    boxes[0].checked = true;
    expect(editableDomToMarkdown(host, { trailingNewline: false })).toBe(
      "- [x] Pending item\n- [x] Finished item",
    );
  });

  it("round-trips fenced code blocks, blockquotes, horizontal rules and GFM tables", () => {
    const md = [
      "> Important callout",
      "",
      "```ts",
      "const count = 1;",
      "console.log(count);",
      "```",
      "",
      "---",
      "",
      "| Format | Mode |",
      "| :--- | ---: |",
      "| `.md` | WYSIWYG |",
      "| `.docx` | Rich text |",
    ].join("\n");

    expect(roundTrip(md, false)).toBe(md);
  });

  it("does not italicize snake_case identifiers", () => {
    const md = "Use `my_func` and plain_snake_case_name in prose.";
    const host = document.createElement("div");
    host.innerHTML = markdownToEditableHtml(md);
    expect(host.querySelector("em")).toBeNull();
    expect(editableDomToMarkdown(host, { trailingNewline: false })).toBe(md);
  });

  it("sanitizes dangerous HTML and javascript URLs", () => {
    const html = markdownToEditableHtml(
      "[click](javascript:alert(1)) <script>window.__xss=1</script>",
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("javascript:");
  });

  it("preserves generic types, literal tag text, comparisons and inline code inside link labels", () => {
    const md = [
      "See [List<String>](https://example.com/list), [Result<T, E>](https://example.com/result), [<script>alert(1)</script>](https://example.com/tag), [a < b && c > d](https://example.com/cmp), and [**`Map<K, V>`**](https://example.com/map).",
      "",
      "Second paragraph.",
    ].join("\n");

    const html = markdownToEditableHtml(md);
    expect(html).not.toContain("<script>");
    expect(roundTrip(md, false)).toBe(md);
  });

  it("computes minimal surgical range changes", () => {
    const change = computeMinimalTextChange("Hello world!\n", "Hello Bycoda!\n");
    expect(change).toEqual({ from: 6, to: 11, insert: "Bycoda" });
    expect(computeMinimalTextChange("same", "same")).toBeNull();
  });
});
