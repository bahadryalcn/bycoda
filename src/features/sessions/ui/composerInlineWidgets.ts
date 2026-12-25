import {
  EditorState,
  findClusterBreak,
  StateEffect,
  StateField,
  type ChangeDesc,
  type Extension,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from "@codemirror/view";
import { openExternal } from "../../../platform/tauri/openExternal";
import {
  isInlineMentionMark,
  type InlineReference,
  type InlineReferenceContext,
} from "./composerInlineReferences";
import { createInlineScan, updateInlineScan, type InlineScan } from "./composerInlineScan";
import { composerMarkdownDecorations, composerMarkdownMarkAt } from "./ComposerMarkdown";
import styles from "../../../shared/ui/DraftToken.module.css";
import { textAttributes } from "../../../shared/ui/Text";
import { isPointerPress } from "./useReturnToText";

const namespace = "http://www.w3.org/2000/svg";
const iconPaths = {
  image: "M3 4h18v16H3z M6 17l5-5 3 3 3-4 3 4 M7 8h2v2H7z",
  file: "M6 3h8l4 4v13H6z M14 3v5h4 M9 12h6m-6 4h6",
  code: "m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16",
  spreadsheet: "M4 5h16v14H4z M4 10h16m-16 4h16M10 10v9",
  json: "M9 4H7a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h2m6-16h2a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-2",
  skill: "M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z m11.5 2-5 8",
  group:
    "M3 6a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z m9 1-4 6m13-6v12a2 2 0 0 1-2 2H7",
  link: "M10 13a3 3 0 0 0 4.2 0l4-4a3 3 0 0 0-4.2-4.2l-2 2m2 4a3 3 0 0 0-4.2 0l-4 4A3 3 0 0 0 10 19l2-2",
  external: "M14 4h6v6m0-6-9 9m7-2v8H5V6h8",
  down: "m6 9 6 6 6-6",
  quote: "M4 7h6v7l-3 3m7-10h6v7l-3 3",
  "file-comment": "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z",
  terminal: "m4 17 6-5-6-5m8 12h8",
  device: "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z m5 16h.01",
  logs: "M6 3h8l4 4v13H6z M14 3v5h4 M9 12h6m-6 4h4",
  browser:
    "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20z M2 12h20 M12 2a15 15 0 0 1 0 20 M12 2a15 15 0 0 0 0 20",
  mail: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z m18 3-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7",
};

function icon(document: Document, path: keyof typeof iconPaths) {
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const element = document.createElementNS(namespace, "path");
  element.setAttribute("d", iconPaths[path]);
  svg.append(element);
  return svg;
}

function referenceIcon(ref: InlineReference): keyof typeof iconPaths {
  switch (ref.kind) {
    case "skill":
    case "group":
    case "quote":
    case "file-comment":
    case "terminal":
      return ref.kind;
    case "tool":
      if (ref.tone === "device" || ref.tone === "logs" || ref.tone === "browser") return ref.tone;
      return "logs";
    case "url":
      return "link";
    case "mail":
      return "mail";
    case "file":
    case "mcp":
      return "code";
    case "attachment":
      if (ref.tone === "browser") return "browser";
      if (ref.tone === "image") return "image";
      if (/\.json$/i.test(ref.label)) return "json";
      if (/\.(?:csv|tsv|xlsx?)$/i.test(ref.label)) return "spreadsheet";
  }
  return "file";
}

function atomicDecorations(decorations: DecorationSet, references: readonly InlineReference[]) {
  return references.some(isInlineMentionMark)
    ? decorations.update({ filter: (_from, _to, value) => Boolean(value.spec.widget) })
    : decorations;
}

const { className: mentionClassName, "data-tone": mentionTone } = textAttributes(
  { tone: "accent" },
  styles.token,
);

type WidgetActions = {
  onInlineAttachments(ids: ReadonlySet<string>): void;
  /** `pointer` is false for a keyboard press. */
  open(reference: InlineReference, anchor: HTMLElement, pointer: boolean): void;
  remove(id: string): void;
  menu(reference: InlineReference, anchor: HTMLElement, pointer: boolean): void;
  openLabel(reference: InlineReference): string;
};

/**
 * A key that writes or pastes text belongs to the draft, also while a chip has the focus. The
 * editor takes the focus and the browser then sends the key's input to it.
 */
function typeIntoDraft(event: KeyboardEvent, view: EditorView) {
  if (event.defaultPrevented || view.state.readOnly) return;
  const command = event.ctrlKey || event.metaKey;
  // AltGr reports Ctrl and Alt together, and it writes characters such as "@".
  const altGraph = event.getModifierState("AltGraph");
  const text =
    event.key.length === 1
      ? // Space presses a focused button.
        event.key !== " " && (altGraph || !command)
      : event.key === "Dead" || event.key === "Process";
  const paste = command && !event.altKey && event.key.toLowerCase() === "v";
  if (text || paste) view.focus();
}

class ReferenceWidget extends WidgetType {
  constructor(
    readonly reference: InlineReference,
    readonly actions: WidgetActions,
  ) {
    super();
  }

  override eq(other: ReferenceWidget) {
    const a = this.reference;
    const b = other.reference;
    return (
      a.kind === b.kind &&
      a.value === b.value &&
      a.label === b.label &&
      a.detail === b.detail &&
      a.tone === b.tone
    );
  }

  toDOM(view: EditorView) {
    const { reference: ref, actions } = this;
    const document = view.dom.ownerDocument;
    const interactive = ref.kind !== "quote" && ref.kind !== "mcp" && ref.kind !== "mail";
    const chip = document.createElement(ref.kind === "url" ? "a" : interactive ? "button" : "span");
    chip.className = styles.compact;
    chip.dataset.inlineReference = ref.kind;
    chip.dataset.attachmentKind = ref.tone;
    const mark = referenceIcon(ref);
    chip.dataset.inlineIcon = mark;
    chip.contentEditable = "false";
    chip.spellcheck = false;
    if (chip instanceof HTMLButtonElement) {
      chip.type = "button";
      chip.setAttribute("aria-label", actions.openLabel(ref));
      if (ref.kind !== "file") chip.setAttribute("aria-haspopup", "dialog");
      chip.addEventListener("click", (event) => actions.open(ref, chip, isPointerPress(event)));
      if (ref.kind === "attachment")
        chip.addEventListener("keydown", (event) => {
          if (event.key === "Delete" || event.key === "Backspace") {
            event.preventDefault();
            event.stopPropagation();
            actions.remove(ref.value);
          }
        });
      if (ref.kind === "attachment")
        chip.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          event.stopPropagation();
          actions.menu(ref, chip, isPointerPress(event));
        });
    } else if (chip instanceof HTMLAnchorElement) {
      chip.href = ref.value;
      chip.setAttribute("aria-label", ref.value);
      chip.addEventListener("click", (event) => {
        event.preventDefault();
        // The link opens elsewhere, so the draft keeps the caret.
        if (isPointerPress(event)) view.focus();
        void openExternal(ref.value).catch((error: unknown) =>
          console.error("Failed to open composer link:", error),
        );
      });
      chip.addEventListener("keydown", (event) => {
        if (event.key !== "F2") return;
        event.preventDefault();
        event.stopPropagation();
        view.dispatch({ selection: { anchor: view.posAtDOM(chip) + 1 } });
        view.focus();
      });
    }
    const target: HTMLElement = chip;
    if (target.tagName !== "SPAN")
      target.addEventListener("keydown", (event) => typeIntoDraft(event, view));
    const label = document.createElement("span");
    label.textContent = ref.label;
    chip.append(icon(document, mark), label);
    if (ref.detail) {
      const detail = document.createElement("small");
      detail.textContent = ref.detail;
      chip.append(detail);
    }
    if (ref.kind === "url" || ref.kind === "group")
      chip.append(icon(document, ref.kind === "url" ? "external" : "down"));
    return chip;
  }
}

/** Whether `next` is `previous` carried through `changes` with no edit at any widget's edge. */
function sameReferences(
  previous: readonly InlineReference[],
  next: readonly InlineReference[],
  changes: ChangeDesc,
) {
  return (
    previous.length === next.length &&
    previous.every((a, index) => {
      const b = next[index]!;
      return (
        a.kind === b.kind &&
        a.value === b.value &&
        a.label === b.label &&
        a.detail === b.detail &&
        a.tone === b.tone &&
        changes.mapPos(a.start, -1) === b.start &&
        changes.mapPos(a.start, 1) === b.start &&
        changes.mapPos(a.end, -1) === b.end &&
        changes.mapPos(a.end, 1) === b.end
      );
    })
  );
}

export function inlineComposerWidgets(initial: InlineReferenceContext, actions: WidgetActions) {
  const configure = StateEffect.define<InlineReferenceContext>();
  function renderMarkdown(scan: InlineScan, selection: { from: number; to: number }) {
    const expanded = scan.context.expanded;
    const editedMark = expanded
      ? null
      : composerMarkdownMarkAt(scan.tree, selection.from, selection.to);
    const markdown = composerMarkdownDecorations(
      scan.tree,
      scan.text,
      editedMark,
      expanded ? selection : undefined,
      expanded,
    );
    // Skip hidden delimiters on cursor movement, never the editable words between them.
    const syntax = expanded
      ? markdown.update({ filter: (_from, _to, value) => value.point })
      : Decoration.none;
    return { markdown, editedMark, syntax };
  }
  const decorate = (references: InlineReference[], edited?: InlineReference): DecorationSet =>
    Decoration.set(
      references
        .filter((reference) => reference !== edited)
        .map((reference) => {
          const decoration = isInlineMentionMark(reference)
            ? Decoration.mark({
                class: mentionClassName,
                attributes: { "data-scoped-mention": reference.kind, "data-tone": mentionTone },
              })
            : Decoration.replace({ widget: new ReferenceWidget(reference, actions) });
          return decoration.range(reference.start, reference.end);
        }),
    );
  const ranges = StateField.define<{
    context: InlineReferenceContext;
    scan: InlineScan;
    references: InlineReference[];
    edited?: InlineReference;
    decorations: DecorationSet;
    atomic: DecorationSet;
    markdown: DecorationSet;
    syntax: DecorationSet;
    editedMark: number | null;
  }>({
    create(state) {
      const scan = createInlineScan(state, initial);
      const decorations = decorate(scan.references);
      return {
        context: initial,
        scan,
        references: scan.references,
        decorations,
        atomic: atomicDecorations(decorations, scan.references),
        ...renderMarkdown(scan, state.selection.main),
      };
    },
    update(value, transaction) {
      const context =
        transaction.effects.find((effect) => effect.is(configure))?.value ?? value.context;
      // Each edit rescans only the lines it touched and reparses only the blocks it changed.
      const scan =
        transaction.docChanged || context !== value.context
          ? updateInlineScan(
              value.scan,
              transaction.newDoc.toString(),
              transaction.changes,
              context,
            )
          : value.scan;
      const { references } = scan;
      const { from, to, head } = transaction.newSelection.main;
      const repaint =
        scan.tree !== value.scan.tree ||
        context.expanded !== value.context.expanded ||
        (context.expanded
          ? transaction.selection && scan.links.size > 0
          : composerMarkdownMarkAt(scan.tree, from, to) !== value.editedMark);
      const { markdown, editedMark, syntax } = repaint
        ? renderMarkdown(scan, transaction.newSelection.main)
        : value;
      const edited = references.find(
        (item) => item.kind === "url" && item.start < head && item.end > head,
      );
      if (scan === value.scan && edited === value.edited) {
        return markdown === value.markdown ? value : { ...value, markdown, editedMark, syntax };
      }
      // Typing that leaves every widget as it was keeps their decorations, shifted by the edit.
      const decorations =
        !edited &&
        !value.edited &&
        sameReferences(value.references, references, transaction.changes)
          ? value.decorations.map(transaction.changes)
          : decorate(references, edited);
      return {
        context,
        scan,
        references,
        edited,
        decorations,
        atomic: atomicDecorations(decorations, references),
        markdown,
        syntax,
        editedMark,
      };
    },
    provide: (field) => [
      EditorView.decorations.from(field, (value) => value.decorations),
      EditorView.decorations.from(field, (value) => value.markdown),
    ],
  });
  let reported: ReadonlySet<string> | undefined;
  function reportAttachments(state: EditorState) {
    const ids = state.field(ranges).scan.attachmentIds;
    if (reported && ids.size === reported.size && [...reported].every((id) => ids.has(id))) return;
    reported = ids;
    actions.onInlineAttachments(ids);
  }
  const extension: Extension = [
    ranges,
    keymap.of([
      { key: "Backspace", run: (view) => deleteVisibleCharacter(view, false) },
      { key: "Delete", run: (view) => deleteVisibleCharacter(view, true) },
    ]),
    EditorView.updateListener.of((update) => {
      if (update.state.field(ranges).scan !== update.startState.field(ranges).scan)
        reportAttachments(update.state);
    }),
    EditorView.atomicRanges.of((view) => view.state.field(ranges).atomic),
    EditorView.atomicRanges.of((view) => view.state.field(ranges).syntax),
    EditorState.transactionFilter.of((transaction) => {
      if (
        !transaction.isUserEvent("input.type") ||
        transaction.isUserEvent("input.type.compose") ||
        !transaction.docChanged
      )
        return transaction;
      let split: number | undefined;
      transaction.changes.iterChanges((from, to, _fromB, toB, inserted) => {
        if (from !== to || !inserted.length || /\s$/.test(inserted.toString())) return;
        transaction.startState
          .field(ranges)
          .decorations.between(from, from, (edge, _end, decoration) => {
            const widget = decoration.spec.widget;
            if (
              edge === from &&
              widget instanceof ReferenceWidget &&
              (widget.reference.kind === "skill" || widget.reference.kind === "group")
            )
              split = toB;
          });
      });
      if (split === undefined) return transaction;
      return [
        transaction,
        { sequential: true, changes: { from: split, insert: " " }, selection: { anchor: split } },
      ];
    }),
  ];
  // At the edge of a rendered span the normal deletion command would remove
  // its invisible delimiter (or the entire URL) instead of the visible character.
  function deleteVisibleCharacter(view: EditorView, forward: boolean) {
    const { state } = view;
    const { scan } = state.field(ranges);
    const { head, empty } = state.selection.main;
    if (!scan.context.expanded || !empty || state.readOnly || view.composing) return false;
    const node = scan.tree.resolveInner(head, forward ? 1 : -1);
    for (let span: typeof node | null = node; span; span = span.parent) {
      if (
        !["StrongEmphasis", "Emphasis", "Strikethrough", "InlineCode", "Link"].includes(span.name)
      )
        continue;
      const open = span.firstChild;
      const close = span.name === "Link" ? span.getChildren("LinkMark")[1] : span.lastChild;
      if (
        !open ||
        !close ||
        close.from <= open.to ||
        (span.name === "Link" && !span.getChild("URL"))
      )
        continue;
      const start = open.to;
      const end = close.from;
      if (forward ? head !== span.from && head !== start : head !== span.to && head !== end)
        continue;
      const edge = forward ? start : end;
      const next = findClusterBreak(scan.text, edge, forward);
      const from = Math.min(edge, next);
      const to = Math.max(edge, next);
      const last = from === start && to === end;
      if (!last && head === edge) return false;
      if (scan.references.some((item) => item.start < to && item.end > from)) return false;
      view.dispatch({
        changes: last ? { from: span.from, to: span.to } : { from, to },
        selection: { anchor: last ? span.from : from },
        userEvent: forward ? "delete.forward" : "delete.backward",
        scrollIntoView: true,
      });
      return true;
    }
    return false;
  }
  return { configure, extension, reportAttachments };
}
