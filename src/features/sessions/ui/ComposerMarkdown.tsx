import { markdownLanguage } from "@codemirror/lang-markdown";
import type { Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { Fragment, useEffect, useState, type ReactNode, type RefObject } from "react";
import { cachedUserLinkRanges } from "../model/linkPreview";
import styles from "./ComposerHighlight.module.css";

export function mayHaveComposerMarkdown(text: string): boolean {
  return /[*_`~<>[]|^ {0,3}(?:#{1,6}\s|[-+=](?:\s|[-+=])|\d+[.)]\s)/m.test(text);
}

const formats: Readonly<Record<string, string>> = {
  StrongEmphasis: "strong",
  Emphasis: "emphasis",
  Strikethrough: "strike",
  InlineCode: "code",
  FencedCode: "fence",
  CodeBlock: "fence",
  Blockquote: "quote",
  Link: "link",
};
const marks = new Set([
  "HeaderMark",
  "EmphasisMark",
  "StrikethroughMark",
  "CodeMark",
  "QuoteMark",
  "ListMark",
  "LinkMark",
  "TaskMarker",
]);

function markdownFormat(node: SyntaxNode) {
  if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) return "heading";
  // Lezer also treats unresolved app references such as [file1] as shortcut links.
  if (
    node.name === "Link" &&
    node.getChildren("LinkMark").length === 2 &&
    !node.getChild("LinkLabel")
  )
    return undefined;
  return formats[node.name];
}

function markdownMarker(node: SyntaxNode, raw: string) {
  if (node.name === "TaskMarker") return raw === "[ ]" ? "task-open" : "task-done";
  if (node.name === "QuoteMark") return "quote-mark";
  if (node.name !== "ListMark") return "mark";
  if (!/^[*+-]$/.test(raw)) return undefined;
  return node.nextSibling?.name === "Task" ? "mark" : "bullet";
}

export function composerMarkdownMarkAt(tree: Tree, from: number, to: number): number | null {
  if (from !== to) return null;
  const node = tree.resolveInner(from, 1);
  return marks.has(node.name) ? node.from : null;
}

/** Paint the parsed draft in CodeMirror, preserving the source for editing and clipboard. */
export function composerMarkdownDecorations(
  tree: Tree,
  text: string,
  editedMark: number | null,
  compact?: { from: number; to: number },
  recoverParagraphBold = false,
): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const replace = (from: number, to: number, glyph?: string) => {
    ranges.push(
      Decoration.replace({ widget: glyph ? new MarkdownGlyph(glyph) : undefined }).range(from, to),
    );
  };
  // Older composer versions wrapped multiple paragraphs in one pair of stars.
  // Only pair orphan delimiters at block boundaries. Never rewrite the saved draft.
  let unmatched: number | undefined;
  tree.iterate({
    enter({ node, from, to }) {
      if (from === to) return;
      if (recoverParagraphBold && node.parent?.name === "Document") {
        if (node.name !== "Paragraph") {
          unmatched = undefined;
        } else {
          if (
            text.startsWith("**", from) &&
            !/[\s*]/.test(text[from + 2] ?? " ") &&
            tree.resolveInner(from, 1).name === "Paragraph"
          )
            unmatched = from;
          if (
            unmatched !== undefined &&
            unmatched < from &&
            text.endsWith("**", to) &&
            !/[\s*\\]/.test(text[to - 3] ?? " ") &&
            tree.resolveInner(to, -1).name === "Paragraph"
          ) {
            replace(unmatched, unmatched + 2);
            replace(to - 2, to);
            ranges.push(
              Decoration.mark({
                class: styles.markdownText,
                attributes: { "data-draft-markdown": "strong" },
              }).range(unmatched + 2, to - 2),
            );
            unmatched = undefined;
          }
        }
      }
      if (compact && node.name === "CodeInfo") {
        replace(from, to);
        return;
      }
      const marker = marks.has(node.name);
      const kind = marker ? markdownMarker(node, text.slice(from, to)) : markdownFormat(node);
      if (node.name === "Link" && !kind) return false;
      if (!kind) return;
      if (compact && kind === "link") {
        const [open, close] = node.getChildren("LinkMark");
        if (open && close && text[close.from] === "]") {
          const editingDestination = compact.from > close.from && compact.to < to;
          replace(open.from, open.to);
          if (!editingDestination) replace(close.from, to);
          if (open.to < close.from) {
            ranges.push(
              Decoration.mark({
                class: styles.markdownText,
                attributes: { "data-draft-markdown": kind },
              }).range(open.to, close.from),
            );
          }
          return;
        }
      }
      if (compact && marker) {
        // Link syntax is handled by its parent so the destination stays editable.
        if (node.name === "LinkMark") return;
        const glyph = glyphs[kind];
        const end = node.name === "HeaderMark" && text[to] === " " ? to + 1 : to;
        replace(from, end, glyph);
        return;
      }
      const attributes: Record<string, string> = { "data-draft-markdown": kind };
      if (marker && from === editedMark) attributes["data-editing-mark"] = "";
      ranges.push(
        Decoration.mark({
          class: marker ? styles.markdownMarker : styles.markdownText,
          attributes,
        }).range(from, to),
      );
    },
  });
  return Decoration.set(ranges, true);
}

const glyphs: Readonly<Record<string, string>> = {
  bullet: "•",
  "quote-mark": "│",
  "task-open": "☐",
  "task-done": "☑",
};

class MarkdownGlyph extends WidgetType {
  constructor(readonly glyph: string) {
    super();
  }

  override eq(other: MarkdownGlyph) {
    return this.glyph === other.glyph;
  }

  toDOM(view: EditorView) {
    const element = view.dom.ownerDocument.createElement("span");
    element.textContent = this.glyph;
    return element;
  }
}

const formattedMarkdownView = ViewPlugin.define(
  (view) => {
    let text = view.state.doc.toString();
    let tree = markdownLanguage.parser.parse(text);
    const decorate = () => composerMarkdownDecorations(tree, text, null, view.state.selection.main);
    return {
      decorations: decorate(),
      update(update) {
        if (update.docChanged) {
          text = view.state.doc.toString();
          tree = markdownLanguage.parser.parse(text);
        }
        if (update.docChanged || update.selectionSet) this.decorations = decorate();
      },
    };
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Editable Markdown formatting with compact punctuation and the original source offsets. */
export const formattedMarkdown = [
  formattedMarkdownView,
  EditorView.editorAttributes.of({ class: "cm-formatted-markdown" }),
  EditorView.theme({
    "&.cm-editor.cm-formatted-markdown .cm-content": {
      fontFamily: "var(--font-sans)",
      fontSize: "var(--ui-font-body)",
    },
    '[data-draft-markdown="strong"]': { fontWeight: "bold", WebkitTextStroke: "0" },
    '[data-draft-markdown="fence"]': { fontFamily: "var(--font-mono)" },
  }),
];

/** Format the existing text overlay, keeping source offsets in the native input. */
export function ComposerMarkdown({
  text,
  offset,
  field,
  renderText,
}: {
  text: string;
  offset: number;
  field?: RefObject<HTMLTextAreaElement | null>;
  renderText: (text: string) => ReactNode;
}) {
  const [editedMark, setEditedMark] = useState<number | null>(null);
  const tree = markdownLanguage.parser.parse(text);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reveal just the syntax marker being edited as the native caret moves.
  useEffect(() => {
    const textarea = field?.current;
    if (!textarea) return;
    const sync = () => {
      const position = textarea.selectionStart - offset;
      if (
        textarea !== document.activeElement ||
        position < 0 ||
        textarea.selectionStart !== textarea.selectionEnd ||
        textarea.value.slice(offset) !== text
      ) {
        setEditedMark(null);
        return;
      }
      setEditedMark(composerMarkdownMarkAt(tree, position, position));
    };
    sync();
    document.addEventListener("selectionchange", sync);
    textarea.addEventListener("focus", sync);
    textarea.addEventListener("blur", sync);
    return () => {
      document.removeEventListener("selectionchange", sync);
      textarea.removeEventListener("focus", sync);
      textarea.removeEventListener("blur", sync);
    };
  }, [field, offset, text, tree]);

  function paint(node: SyntaxNode, literal = false): ReactNode | undefined {
    if (marks.has(node.name)) {
      const raw = text.slice(node.from, node.to);
      const kind = markdownMarker(node, raw);
      if (!kind) return undefined;
      return (
        <span
          className={styles.markdownMarker}
          data-draft-markdown={kind}
          data-editing-mark={editedMark === node.from ? "" : undefined}
        >
          {raw}
        </span>
      );
    }
    const format = markdownFormat(node);
    if (node.name === "Link" && !format) return undefined;
    const destination = format === "link" ? node.getChild("URL") : null;
    const rawUrl = destination ? text.slice(destination.from, destination.to) : "";
    const url = cachedUserLinkRanges(rawUrl).find(
      (range) => range.start === 0 && range.end === rawUrl.length,
    )?.link.url;
    const insideCode = literal || format === "code" || format === "fence";
    const plain = insideCode ? (value: string) => value : renderText;
    const children: ReactNode[] = [];
    let from = node.from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      const painted = paint(child, insideCode);
      if (painted === undefined) continue;
      if (from < child.from)
        children.push(<Fragment key={from}>{plain(text.slice(from, child.from))}</Fragment>);
      children.push(<Fragment key={child.from}>{painted}</Fragment>);
      from = child.to;
    }
    if (!format && !children.length) return undefined;
    if (from < node.to)
      children.push(<Fragment key={from}>{plain(text.slice(from, node.to))}</Fragment>);
    return format ? (
      <span
        className={styles.markdownText}
        data-draft-markdown={format}
        data-composer-reference={url ? "url" : undefined}
        data-reference-value={url}
      >
        {children}
      </span>
    ) : (
      children
    );
  }

  return paint(tree.topNode) ?? renderText(text);
}
