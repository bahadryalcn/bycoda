import { Chunk, type DiffConfig } from "@codemirror/merge";
import {
  EditorState,
  Facet,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  Text,
  type Extension,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  GutterMarker,
  ViewPlugin,
  WidgetType,
  gutter,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { t } from "../../../shared/i18n";
import type { UnifiedLine } from "../../source-control";
import { applyStageReplacements } from "../../source-control/public/selectiveStage";

/** Shared with the split layout so both draw the same hunks. */
export const DIFF_CONFIG = { scanLimit: 5_000, timeout: 100 };

const setOriginalEffect = StateEffect.define<string | null>();

type GitTextRange = { from: number; to: number };

type ChunkRange = {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
};

export type GitStageHandler = (contents: string) => Promise<void> | void;
type GitCommentTarget = { line: UnifiedLine; anchor: DOMRect };
type GitCommentHandler = (target: GitCommentTarget) => void;

const gitStageFacet = Facet.define<GitStageHandler, GitStageHandler | null>({
  combine: (values) => values[0] ?? null,
});

const gitCommentFacet = Facet.define<GitCommentHandler, GitCommentHandler | null>({
  combine: (values) => values[0] ?? null,
});

const insertedLine = Decoration.line({ class: "cm-gitInsertedLine" });
const LINE_HEIGHT = Math.round(13 * 1.6);

class GitMarker extends GutterMarker {
  constructor(
    readonly kind: string,
    readonly glyph: string,
  ) {
    super();
  }

  override eq(other: GitMarker) {
    return this.kind === other.kind && this.glyph === other.glyph;
  }

  override toDOM() {
    const el = document.createElement("div");
    el.className = `cm-gitMarker ${this.kind}`;
    el.textContent = this.glyph;
    return el;
  }
}

const addMarker = new GitMarker("cm-gitAdd", "+");
// U+2212 minus, matching the removed-line mark in the other diff views.
const delMarker = new GitMarker("cm-gitDel", "−");

const originalField = StateField.define<Text | null>({
  create() {
    return null;
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setOriginalEffect)) {
        return effect.value == null ? null : textFromString(effect.value);
      }
    }
    return value;
  },
});

const chunksField = StateField.define<readonly Chunk[]>({
  create(state) {
    return chunksFor(state.field(originalField), state.doc);
  },
  update(chunks, tr) {
    const original = tr.state.field(originalField);
    if (tr.effects.some((effect) => effect.is(setOriginalEffect))) {
      return chunksFor(original, tr.state.doc);
    }
    if (!original) return [];
    if (tr.docChanged) {
      // Disk reloads replace the whole document. Incremental updateB can
      // keep stale hunks until the editor is recreated.
      if (replacesEntireDoc(tr)) {
        return chunksFor(original, tr.state.doc);
      }
      return Chunk.updateB(chunks, original, tr.state.doc, tr.changes, DIFF_CONFIG);
    }
    return chunks;
  },
});

type GitDecorations = {
  lines: DecorationSet;
  gutter: RangeSet<GutterMarker>;
};

const gitDecorations = StateField.define<GitDecorations>({
  create(state) {
    return buildDecorations(state);
  },
  update(value, tr) {
    if (tr.docChanged || tr.state.field(chunksField) !== tr.startState.field(chunksField, false)) {
      return buildDecorations(tr.state);
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.lines),
});

// One widget per removed line so each gets its own gutter glyph, aligned
// even when the line wraps.
class DeletedLineWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly pos: number,
    readonly oldLine: number,
  ) {
    super();
  }

  override eq(other: DeletedLineWidget) {
    return this.pos === other.pos && this.oldLine === other.oldLine && this.text === other.text;
  }

  toDOM() {
    const line = document.createElement("div");
    line.className = "cm-gitDeletedLine";
    line.setAttribute("aria-hidden", "true");
    line.dataset.oldLine = String(this.oldLine);
    line.textContent = this.text || "\u00a0";
    return line;
  }

  override get estimatedHeight() {
    return LINE_HEIGHT;
  }

  override ignoreEvent() {
    return true;
  }
}

/** The open line comment form: React renders into `host`, the editor places it. */
export type DiffCommentBox = { line: UnifiedLine; host: HTMLElement };

/** Opens (or with null closes) the in-editor comment form under a diff line. */
export const setDiffCommentBox = StateEffect.define<DiffCommentBox | null>();

// The form lives in the document flow, under its line, instead of floating over the code.
class DiffCommentBoxWidget extends WidgetType {
  constructor(readonly host: HTMLElement) {
    super();
  }

  override eq(other: DiffCommentBoxWidget) {
    return other.host === this.host;
  }

  toDOM() {
    this.host.classList.add("cm-diffCommentBox");
    this.host.contentEditable = "false";
    return this.host;
  }

  override get estimatedHeight() {
    return 128;
  }

  // Typing, clicks and shortcuts inside the form belong to the form, not the editor.
  override ignoreEvent() {
    return true;
  }

  // The host is owned by React and reused; the editor must not tear its content down.
  override destroy() {}
}

/**
 * Where the form sits: under an added line, under the inserted lines of a
 * changed hunk for a deleted line, or under the removed lines of a pure deletion.
 */
export function diffCommentBoxPlacement(
  state: EditorState,
  line: UnifiedLine,
): { pos: number; side: number } | null {
  const doc = state.doc;
  if (line.kind === "add" || line.kind === "context") {
    const number = line.newNumber;
    if (number == null || number < 1 || number > doc.lines) return null;
    return { pos: doc.line(number).to, side: 1 };
  }
  if (line.kind !== "del" || line.oldNumber == null) return null;
  const original = state.field(originalField, false);
  if (!original) return null;
  for (const chunk of state.field(chunksField)) {
    if (chunk.fromA === chunk.toA) continue;
    const first = original.lineAt(Math.min(chunk.fromA, original.length)).number;
    const last = first + deletedLineTexts(original, chunk).length - 1;
    if (line.oldNumber < first || line.oldNumber > last) continue;
    if (chunk.fromB !== chunk.toB) {
      const end = Math.max(chunk.fromB, Math.min(chunk.endB, doc.length) - 1);
      return { pos: doc.lineAt(Math.min(end, doc.length)).to, side: 1 };
    }
    return { pos: widgetPos(doc, chunk), side: -1 };
  }
  return null;
}

function commentBoxDecorations(state: EditorState, box: DiffCommentBox | null): DecorationSet {
  const placement = box && diffCommentBoxPlacement(state, box.line);
  if (!box || !placement) return Decoration.none;
  return Decoration.set(
    Decoration.widget({
      widget: new DiffCommentBoxWidget(box.host),
      block: true,
      side: placement.side,
    }).range(placement.pos),
  );
}

const commentBoxField = StateField.define<{ box: DiffCommentBox | null; deco: DecorationSet }>({
  create: () => ({ box: null, deco: Decoration.none }),
  update(value, tr) {
    let box = value.box;
    for (const effect of tr.effects) if (effect.is(setDiffCommentBox)) box = effect.value;
    const chunksChanged =
      tr.state.field(chunksField, false) !== tr.startState.field(chunksField, false);
    if (box === value.box && !tr.docChanged && !chunksChanged) return value;
    return { box, deco: commentBoxDecorations(tr.state, box) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.deco),
});

/** Line-gutter comment button and inline comment box for ordinary files without a git diff. */
export function editorLineComments(onComment: GitCommentHandler): Extension {
  return [gitCommentFacet.of(onComment), commentBoxField, gitHunkActions, gitTheme];
}

export function editorGit(options?: {
  onStage?: GitStageHandler;
  onComment?: GitCommentHandler;
}): Extension {
  return [
    options?.onStage ? gitStageFacet.of(options.onStage) : [],
    options?.onComment ? gitCommentFacet.of(options.onComment) : [],
    originalField,
    chunksField,
    gitDecorations,
    commentBoxField,
    gitGutter,
    gitHunkActions,
    gitTheme,
  ];
}

/** The hunks against the diff base; empty while the diff is switched off. */
export function gitChunks(state: EditorState): readonly Chunk[] {
  return state.field(chunksField, false) ?? [];
}

export function diffNavigablePositions(view: EditorView): number[] {
  const original = view.state.field(originalField);
  if (!original) return [];
  return navigableChunkPositions(view.state.doc, view.state.field(chunksField), original);
}

export function diffActiveChunkIndex(
  view: EditorView,
  positions: number[],
  /** The element that scrolls the editor, when it is not `view.scrollDOM`. */
  scroller: HTMLElement = view.scrollDOM,
): number {
  return activeChunkIndex(view, positions, scroller);
}

export function diffScrollToChunk(view: EditorView, pos: number): void {
  view.dispatch({
    effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 48 }),
    selection: { anchor: pos },
  });
  view.focus();
}

export function diffNavUpdateRelevant(update: ViewUpdate): boolean {
  return (
    update.docChanged ||
    update.geometryChanged ||
    update.state.field(chunksField) !== update.startState.field(chunksField, false)
  );
}

export function diffLineStats(
  doc: Text,
  chunks: readonly Chunk[],
  original: Text | null,
): { additions: number; deletions: number } {
  if (!original || chunks.length === 0) {
    return { additions: 0, deletions: 0 };
  }
  let additions = 0;
  let deletions = 0;
  for (const chunk of chunks) {
    const insertion = chunk.fromB !== chunk.toB;
    const deletion = chunk.fromA !== chunk.toA;
    if (deletion) {
      deletions += deletedLineTexts(original, chunk).length;
    }
    if (insertion) {
      const pos = Math.min(Math.max(0, chunk.fromB), doc.length);
      const startLine = doc.lineAt(pos).number;
      const endPos = Math.max(pos, Math.min(chunk.endB, doc.length) - 1);
      additions += doc.lineAt(endPos).number - startLine + 1;
    }
  }
  return { additions, deletions };
}

export function diffLineStatsForView(view: EditorView): {
  additions: number;
  deletions: number;
} {
  return diffLineStatsFromState(view.state);
}

export function diffLineStatsFromState(state: EditorState): {
  additions: number;
  deletions: number;
} {
  return diffLineStats(state.doc, state.field(chunksField), state.field(originalField));
}

export function setGitOriginal(view: EditorView, original: string | null): boolean {
  const current = view.state.field(originalField);
  const next = original == null ? null : textFromString(original);
  if (sameText(current, next)) return false;
  view.dispatch({ effects: setOriginalEffect.of(original) });
  return true;
}

export function stateWithGitDoc(state: EditorState, doc: string): EditorState {
  return state.update({
    changes: { from: 0, to: state.doc.length, insert: doc },
  }).state;
}

export function stateWithGitOriginalUpdated(
  state: EditorState,
  original: string | null,
): EditorState {
  return state.update({ effects: setOriginalEffect.of(original) }).state;
}

/** Apply git original (index) text to an editor state. Used by the view and by tests. */
export function stateWithGitOriginal(doc: string, original: string | null): EditorState {
  return EditorState.create({ doc, extensions: editorGit() }).update({
    effects: setOriginalEffect.of(original),
  }).state;
}

export function revertChunkAt(view: EditorView, pos: number): boolean {
  const original = view.state.field(originalField);
  if (!original) return false;
  return revertChunkIn(view, original, pos, actionRange(view));
}

/**
 * Put the hunk at `pos` back to `original` in `view`'s document. For editors
 * that keep the "before" text somewhere other than `originalField`, such as
 * the left pane of the side-by-side layout.
 */
export function revertChunkIn(
  view: EditorView,
  original: Text,
  pos: number,
  selection?: GitTextRange | null,
): boolean {
  const changes = revertChunkChanges(
    original,
    view.state.doc,
    pos,
    selection,
    view.state.lineBreak,
  );
  if (!changes) return false;
  view.dispatch({ changes, userEvent: "revert" });
  return true;
}

export function revertChunkText(
  original: string,
  current: string,
  pos: number,
  selection?: GitTextRange | null,
): string | null {
  const orig = textFromString(original);
  const doc = textFromString(current);
  const changes = revertChunkChanges(orig, doc, pos, selection, "\n");
  if (!changes) return null;
  return doc.replace(changes.from, changes.to, changes.insert).toString();
}

export function stageChunkText(
  original: string,
  current: string,
  pos: number,
  selection?: GitTextRange | null,
  /** Must match the config that produced `pos`, so the same hunk is found. */
  diffConfig: DiffConfig = DIFF_CONFIG,
): string | null {
  const orig = textFromString(original);
  const doc = textFromString(current);
  const changes = stageChunkChanges(orig, doc, pos, selection, "\n", diffConfig);
  if (!changes) return null;
  return applyStageReplacements(orig.toString(), [
    { from: changes.from, to: changes.to, insert: changes.insert.toString() },
  ]);
}

export async function stageChunkAt(view: EditorView, pos: number): Promise<boolean> {
  const original = view.state.field(originalField, false);
  const onStage = view.state.facet(gitStageFacet);
  if (!original || !onStage) return false;
  const contents = await stageChunkIn(view, original, pos, onStage, actionRange(view));
  if (contents == null) return false;
  const current = view.state.field(originalField, false);
  if (current && current.toString() !== contents) setGitOriginal(view, contents);
  return true;
}

/**
 * Stage the hunk at `pos` of `view`'s document against `original` through
 * `onStage`. Returns the new staged text (LF, like the document; the handler
 * owns restoring the file's line endings), or null when there is no such hunk.
 */
export async function stageChunkIn(
  view: EditorView,
  original: Text,
  pos: number,
  onStage: GitStageHandler,
  selection?: GitTextRange | null,
): Promise<string | null> {
  const contents = stageChunkText(original.toString(), view.state.doc.toString(), pos, selection);
  if (contents == null) return null;
  await onStage(contents);
  return contents;
}

export function findChunk(doc: Text, chunks: readonly Chunk[], pos: number): Chunk | undefined {
  const at = Math.max(0, Math.min(pos, doc.length));
  const covering = chunks.find((chunk) => chunk.fromB <= at && chunk.endB >= at);
  if (covering) return covering;
  if (doc.length === 0) return chunks[0];
  const line = doc.lineAt(at);
  return chunks.find((chunk) => {
    if (chunk.fromB !== chunk.toB) return false;
    return chunk.fromB >= line.from && chunk.fromB <= line.to + 1;
  });
}

function chunksFor(
  original: Text | null,
  current: Text,
  diffConfig: DiffConfig = DIFF_CONFIG,
): readonly Chunk[] {
  if (!original) return [];
  return Chunk.build(original, current, diffConfig);
}

function replacesEntireDoc(tr: Transaction): boolean {
  let from = tr.startState.doc.length;
  let to = 0;
  let changed = false;
  tr.changes.iterChangedRanges((fromA, toA) => {
    changed = true;
    from = Math.min(from, fromA);
    to = Math.max(to, toA);
  });
  return changed && from === 0 && to === tr.startState.doc.length;
}

function revertChunkChanges(
  original: Text,
  doc: Text,
  pos: number,
  selection: GitTextRange | null | undefined,
  lineBreak: string,
): { from: number; to: number; insert: Text } | null {
  const range = actionChunkRange(original, doc, pos, selection);
  if (!range) return null;
  return applySide(original, doc, range.fromA, range.toA, range.fromB, range.toB, lineBreak);
}

function stageChunkChanges(
  original: Text,
  doc: Text,
  pos: number,
  selection: GitTextRange | null | undefined,
  lineBreak: string,
  diffConfig?: DiffConfig,
): { from: number; to: number; insert: Text } | null {
  const range = actionChunkRange(original, doc, pos, selection, diffConfig);
  if (!range) return null;
  return applySide(doc, original, range.fromB, range.toB, range.fromA, range.toA, lineBreak);
}

function applySide(
  source: Text,
  target: Text,
  fromS: number,
  toS: number,
  fromT: number,
  toT: number,
  lineBreak: string,
): { from: number; to: number; insert: Text } {
  let insert = source.sliceString(fromS, Math.max(fromS, toS - 1));
  if (fromS !== toS && toT <= target.length) {
    insert += lineBreak;
  }
  return {
    from: fromT,
    to: Math.min(target.length, toT),
    insert: textFromString(insert),
  };
}

function actionRange(view: EditorView): GitTextRange | null {
  const selection = view.state.selection.main;
  if (selection.empty) return null;
  return { from: selection.from, to: selection.to };
}

function actionChunkRange(
  original: Text,
  doc: Text,
  pos: number,
  selection: GitTextRange | null | undefined,
  diffConfig?: DiffConfig,
): ChunkRange | null {
  const chunk = findChunk(doc, chunksFor(original, doc, diffConfig), pos);
  if (!chunk) return null;
  return narrowChunk(original, doc, chunk, selection);
}

function narrowChunk(
  original: Text,
  doc: Text,
  chunk: Chunk,
  selection: GitTextRange | null | undefined,
): ChunkRange {
  const whole = {
    fromA: chunk.fromA,
    toA: chunk.toA,
    fromB: chunk.fromB,
    toB: chunk.toB,
  };
  const selected = selectedLines(doc, selection);
  const hunkB = hunkLines(doc, chunk.fromB, chunk.toB, chunk.endB);
  if (!selected || !hunkB) return whole;

  const fromLine = Math.max(selected.fromLine, hunkB.fromLine);
  const toLine = Math.min(selected.toLine, hunkB.toLine);
  if (fromLine > toLine) return whole;
  if (fromLine === hunkB.fromLine && toLine === hunkB.toLine) return whole;

  const nextB = offsetsForLines(doc, fromLine, toLine);
  const hunkA = hunkLines(original, chunk.fromA, chunk.toA, chunk.endA);
  if (!hunkA) {
    return {
      fromA: chunk.fromA,
      toA: chunk.toA,
      fromB: nextB.from,
      toB: nextB.to,
    };
  }

  const aCount = hunkA.toLine - hunkA.fromLine + 1;
  const bCount = hunkB.toLine - hunkB.fromLine + 1;
  if (aCount === bCount) {
    const delta = fromLine - hunkB.fromLine;
    const length = toLine - fromLine;
    const aFromLine = hunkA.fromLine + delta;
    const aToLine = aFromLine + length;
    const nextA = offsetsForLines(original, aFromLine, aToLine);
    return {
      fromA: nextA.from,
      toA: nextA.to,
      fromB: nextB.from,
      toB: nextB.to,
    };
  }

  return {
    fromA: chunk.fromA,
    toA: chunk.toA,
    fromB: nextB.from,
    toB: nextB.to,
  };
}

function selectedLines(
  doc: Text,
  range: GitTextRange | null | undefined,
): { fromLine: number; toLine: number } | null {
  if (!range || range.from === range.to) return null;
  const from = Math.min(range.from, range.to);
  const to = Math.max(range.from, range.to);
  const start = doc.lineAt(Math.min(from, doc.length)).number;
  let end = doc.lineAt(Math.min(to, doc.length)).number;
  if (to > from && doc.lineAt(Math.min(to, doc.length)).from === to) {
    end = Math.max(start, end - 1);
  }
  return { fromLine: start, toLine: end };
}

function hunkLines(
  doc: Text,
  from: number,
  to: number,
  end: number,
): { fromLine: number; toLine: number } | null {
  if (from === to) return null;
  if (doc.length === 0) return { fromLine: 1, toLine: 1 };
  const start = Math.min(from, doc.length);
  const last = Math.max(start, Math.min(end, doc.length) - 1);
  return {
    fromLine: doc.lineAt(start).number,
    toLine: doc.lineAt(last).number,
  };
}

function offsetsForLines(
  doc: Text,
  fromLine: number,
  toLine: number,
): { from: number; to: number } {
  const from = doc.line(fromLine).from;
  const last = doc.line(toLine);
  return { from, to: last.to + 1 };
}

export function deletedLineTexts(original: Text, chunk: Chunk): string[] {
  if (chunk.fromA === chunk.toA) return [];
  return original.sliceString(chunk.fromA, Math.max(chunk.fromA, chunk.toA - 1)).split("\n");
}

type OverviewTick = {
  kind: "add" | "del" | "mod";
  top: number;
  size: number;
  pos: number;
};

export function navigableChunkPositions(
  doc: Text,
  chunks: readonly Chunk[],
  original: Text | null,
): number[] {
  return overviewTicks(doc, chunks, original).map((tick) => tick.pos);
}

export function overviewTicks(
  doc: Text,
  chunks: readonly Chunk[],
  original: Text | null,
): OverviewTick[] {
  const total = Math.max(1, doc.lines);
  const ticks: OverviewTick[] = [];
  for (const chunk of chunks) {
    const insertion = chunk.fromB !== chunk.toB;
    const deletion = chunk.fromA !== chunk.toA;
    if (!insertion && !deletion) continue;
    const pos = Math.min(Math.max(0, chunk.fromB), doc.length);
    const startLine = doc.lineAt(pos).number;
    let lineCount = 1;
    if (insertion) {
      const endPos = Math.max(pos, Math.min(chunk.endB, doc.length) - 1);
      lineCount = Math.max(1, doc.lineAt(endPos).number - startLine + 1);
    } else if (original) {
      lineCount = Math.max(1, deletedLineTexts(original, chunk).length);
    }
    ticks.push({
      kind: insertion && deletion ? "mod" : deletion ? "del" : "add",
      top: (startLine - 1) / total,
      size: lineCount / total,
      pos,
    });
  }
  return ticks;
}

function buildDecorations(state: EditorState): GitDecorations {
  const original = state.field(originalField);
  const chunks = state.field(chunksField);
  if (!original || chunks.length === 0) {
    return { lines: Decoration.none, gutter: RangeSet.empty };
  }

  const lineItems: { from: number; deco: Decoration }[] = [];
  const markItems: { from: number }[] = [];

  for (const chunk of chunks) {
    const insertion = chunk.fromB !== chunk.toB;
    const widgetAt = widgetPos(state.doc, chunk);
    const deleted = chunk.fromA !== chunk.toA ? deletedLineTexts(original, chunk) : [];
    if (deleted.length > 0) {
      const firstLine = original.lineAt(Math.min(chunk.fromA, original.length)).number;
      for (const [index, text] of deleted.entries()) {
        lineItems.push({
          from: widgetAt,
          deco: Decoration.widget({
            widget: new DeletedLineWidget(text, widgetAt, firstLine + index),
            block: true,
            side: -1,
          }),
        });
      }
    }

    if (!insertion) continue;

    const start = Math.min(chunk.fromB, state.doc.length);
    const last = Math.max(start, Math.min(chunk.endB, state.doc.length) - 1);
    let line = state.doc.lineAt(start);
    while (line.from <= last) {
      lineItems.push({ from: line.from, deco: insertedLine });
      markItems.push({ from: line.from });
      if (line.number >= state.doc.lines) break;
      line = state.doc.line(line.number + 1);
    }
  }

  lineItems.sort((a, b) => a.from - b.from || a.deco.startSide - b.deco.startSide);
  markItems.sort((a, b) => a.from - b.from);

  const lines = new RangeSetBuilder<Decoration>();
  const marks = new RangeSetBuilder<GutterMarker>();
  for (const item of lineItems) lines.add(item.from, item.from, item.deco);
  for (const item of markItems) marks.add(item.from, item.from, addMarker);

  return { lines: lines.finish(), gutter: marks.finish() };
}

/** The document position that identifies a hunk to the stage/revert helpers. */
export function widgetPos(doc: Text, chunk: Chunk): number {
  if (doc.length === 0) return 0;
  return Math.min(chunk.fromB, doc.length);
}

function textFromString(value: string): Text {
  return Text.of(value.split("\n"));
}

function sameText(a: Text | null, b: Text | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.eq(b);
}

const gitGutter = gutter({
  class: "cm-gitGutter",
  markers: (view) => view.state.field(gitDecorations).gutter,
  widgetMarker: (_view, widget) => (widget instanceof DeletedLineWidget ? delMarker : null),
  lineMarkerChange: (update) =>
    update.startState.field(chunksField, false) !== update.state.field(chunksField),
});

function activeChunkIndex(view: EditorView, positions: number[], scroller: HTMLElement): number {
  if (positions.length === 0) return -1;
  const centerY = scroller.scrollTop + scroller.clientHeight * 0.35;
  const block = view.lineBlockAtHeight(centerY);
  const pos = block.from;
  let index = 0;
  for (let i = 0; i < positions.length; i++) {
    if (positions[i] <= pos) index = i;
    else break;
  }
  return index;
}

const gitHunkActions = ViewPlugin.fromClass(
  class {
    readonly bar: HTMLDivElement;
    readonly commentButton: HTMLButtonElement;
    readonly revertButton: HTMLButtonElement;
    readonly stageButton: HTMLButtonElement;
    hover = -1;
    hoverLineNumber: number | null = null;
    commentLine: UnifiedLine | null = null;
    busy = false;

    constructor(readonly view: EditorView) {
      this.bar = document.createElement("div");
      this.bar.className = "cm-gitHunkBar";
      this.bar.hidden = true;
      this.commentButton = hunkButton(t("Comment on line"), COMMENT_SVG);
      this.revertButton = hunkButton(t("Revert change"), UNDO_SVG);
      this.stageButton = hunkButton(t("Stage change"), PLUS_SVG);
      this.bar.append(this.commentButton, this.revertButton, this.stageButton);
      const bind = (button: HTMLButtonElement, action: "comment" | "revert" | "stage") => {
        button.addEventListener("mousedown", (event) => event.preventDefault());
        button.addEventListener("click", (event) => this.onAction(event, action));
      };
      bind(this.commentButton, "comment");
      bind(this.revertButton, "revert");
      bind(this.stageButton, "stage");
      this.stageButton.hidden = view.state.facet(gitStageFacet) == null;
      this.commentButton.hidden = view.state.facet(gitCommentFacet) == null;
      view.dom.appendChild(this.bar);
      view.dom.addEventListener("mousemove", this.onMove);
      view.dom.addEventListener("mouseleave", this.onLeave);
      view.scrollDOM.addEventListener("scroll", this.onScroll, {
        passive: true,
      });
    }

    update(update: ViewUpdate) {
      const chunksChanged =
        update.state.field(chunksField, false) !== update.startState.field(chunksField, false);
      if (chunksChanged) {
        this.hover = -1;
        this.hoverLineNumber = null;
        this.commentLine = null;
      }
      if (update.docChanged || update.geometryChanged || update.viewportChanged || chunksChanged) {
        this.sync();
      }
      this.stageButton.hidden = update.state.facet(gitStageFacet) == null;
      this.commentButton.hidden = update.state.facet(gitCommentFacet) == null;
    }

    destroy() {
      this.view.dom.removeEventListener("mousemove", this.onMove);
      this.view.dom.removeEventListener("mouseleave", this.onLeave);
      this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
      this.bar.remove();
    }

    onMove = (event: MouseEvent) => {
      if (this.busy) return;
      if (event.target instanceof Node && this.bar.contains(event.target)) {
        this.sync();
        return;
      }
      const chunks = this.view.state.field(chunksField, false) ?? [];
      const index = chunks.length ? hunkIndexAt(this.view, event.clientY) : -1;
      if (index !== this.hover) this.hover = index;
      const chunk = chunks[index];
      if (chunk) {
        this.hoverLineNumber = null;
        this.commentLine = commentLineAt(this.view, chunk, event);
      } else if (this.view.state.facet(gitCommentFacet) != null) {
        const line = contextLineAt(this.view, event.clientY);
        this.hoverLineNumber = line?.newNumber ?? null;
        this.commentLine = line;
      } else {
        this.hoverLineNumber = null;
        this.commentLine = null;
      }
      this.sync();
    };

    onLeave = (event: MouseEvent) => {
      if (event.relatedTarget instanceof Node && this.bar.contains(event.relatedTarget)) {
        return;
      }
      this.hover = -1;
      this.hoverLineNumber = null;
      this.commentLine = null;
      this.sync();
    };

    onScroll = () => {
      this.sync();
    };

    onAction(event: Event, action: "comment" | "revert" | "stage") {
      event.preventDefault();
      event.stopPropagation();
      if (this.busy) return;
      if (action === "comment") {
        const onComment = this.view.state.facet(gitCommentFacet);
        if (!onComment || !this.commentLine) return;
        onComment({
          line: this.commentLine,
          anchor: this.commentButton.getBoundingClientRect(),
        });
        return;
      }
      const chunks = this.view.state.field(chunksField, false) ?? [];
      const chunk = chunks[this.hover];
      if (!chunk) return;
      const pos = widgetPos(this.view.state.doc, chunk);
      if (action === "revert") {
        revertChunkAt(this.view, pos);
        return;
      }
      this.busy = true;
      void stageChunkAt(this.view, pos)
        .catch(() => {})
        .finally(() => {
          this.busy = false;
          this.sync();
        });
    }

    sync() {
      const chunks = this.view.state.field(chunksField, false) ?? [];
      const chunk = chunks[this.hover];
      const editor = this.view.dom.getBoundingClientRect();
      const scroller = this.view.scrollDOM.getBoundingClientRect();
      if (chunk) {
        const bounds = hunkScreenBounds(this.view, chunk);
        const gutter = this.view.dom.querySelector(".cm-gitGutter");
        if (!bounds || !gutter || bounds.bottom < scroller.top || bounds.top > scroller.bottom) {
          this.bar.hidden = true;
          return;
        }
        const gutterRect = gutter.getBoundingClientRect();
        this.bar.hidden = false;
        this.revertButton.hidden = false;
        this.stageButton.hidden = this.view.state.facet(gitStageFacet) == null;
        this.commentButton.hidden =
          this.view.state.facet(gitCommentFacet) == null || !this.commentLine;
        const height = this.bar.offsetHeight;
        const width = this.bar.offsetWidth;
        const mid = (bounds.top + bounds.bottom) / 2;
        this.bar.style.top = `${mid - editor.top - height / 2}px`;
        this.bar.style.left = `${gutterRect.left - editor.left + (gutterRect.width - width) / 2}px`;
        return;
      }
      if (this.hoverLineNumber != null && this.view.state.facet(gitCommentFacet) != null) {
        const bounds = lineScreenBounds(this.view, this.hoverLineNumber);
        const gutter =
          this.view.dom.querySelector(".cm-gitGutter") ??
          this.view.dom.querySelector(".cm-lineNumbers");
        if (!bounds || !gutter || bounds.bottom < scroller.top || bounds.top > scroller.bottom) {
          this.bar.hidden = true;
          return;
        }
        const gutterRect = gutter.getBoundingClientRect();
        this.bar.hidden = false;
        this.revertButton.hidden = true;
        this.stageButton.hidden = true;
        this.commentButton.hidden = !this.commentLine;
        const height = this.bar.offsetHeight;
        const width = this.bar.offsetWidth;
        const mid = (bounds.top + bounds.bottom) / 2;
        this.bar.style.top = `${mid - editor.top - height / 2}px`;
        const left = gutter.classList.contains("cm-gitGutter")
          ? gutterRect.left - editor.left + (gutterRect.width - width) / 2
          : gutterRect.right - editor.left - width / 2;
        this.bar.style.left = `${Math.max(0, left)}px`;
        return;
      }
      this.bar.hidden = true;
    }
  },
);

function hunkButton(label: string, svg: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "cm-gitHunkBtn";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = svg;
  return button;
}

function contextLineAt(view: EditorView, clientY: number): UnifiedLine | null {
  const scroller = view.scrollDOM.getBoundingClientRect();
  if (clientY < scroller.top || clientY > scroller.bottom) return null;
  const y = clientY - scroller.top + view.scrollDOM.scrollTop;
  const block = view.lineBlockAtHeight(y);
  if (y < block.top || y > block.bottom) return null;
  const line = view.state.doc.lineAt(block.from);
  return {
    kind: "context",
    oldNumber: line.number,
    newNumber: line.number,
    text: line.text,
  };
}

function lineScreenBounds(
  view: EditorView,
  lineNumber: number,
): { top: number; bottom: number } | null {
  if (lineNumber < 1 || lineNumber > view.state.doc.lines) return null;
  const block = view.lineBlockAt(view.state.doc.line(lineNumber).from);
  const scroller = view.scrollDOM.getBoundingClientRect();
  return {
    top: scroller.top + block.top - view.scrollDOM.scrollTop,
    bottom: scroller.top + block.bottom - view.scrollDOM.scrollTop,
  };
}

function hunkIndexAt(view: EditorView, clientY: number): number {
  const chunks = view.state.field(chunksField);
  for (let i = 0; i < chunks.length; i++) {
    const bounds = hunkScreenBounds(view, chunks[i]!);
    if (!bounds) continue;
    if (clientY >= bounds.top && clientY <= bounds.bottom) return i;
  }
  return -1;
}

function hunkScreenBounds(view: EditorView, chunk: Chunk): { top: number; bottom: number } | null {
  const doc = view.state.doc;
  const from = widgetPos(doc, chunk);
  const start = view.lineBlockAt(from);
  let top = start.top;
  let bottom = start.bottom;
  if (chunk.fromB !== chunk.toB) {
    const last = Math.max(from, Math.min(chunk.endB, doc.length) - 1);
    bottom = view.lineBlockAt(last).bottom;
  }
  const scroller = view.scrollDOM.getBoundingClientRect();
  return {
    top: scroller.top + top - view.scrollDOM.scrollTop,
    bottom: scroller.top + bottom - view.scrollDOM.scrollTop,
  };
}

function commentLineAt(view: EditorView, chunk: Chunk, event: MouseEvent): UnifiedLine | null {
  const original = view.state.field(originalField);
  const target = event.target instanceof Element ? event.target : null;
  const deleted = target?.closest<HTMLElement>(".cm-gitDeletedLine");
  if (deleted && view.dom.contains(deleted)) {
    const oldNumber = Number(deleted.dataset.oldLine);
    if (Number.isFinite(oldNumber)) {
      return {
        kind: "del",
        text: deleted.textContent === "\u00a0" ? "" : (deleted.textContent ?? ""),
        oldNumber,
        newNumber: null,
      };
    }
  }

  const doc = view.state.doc;
  if (chunk.fromB !== chunk.toB) {
    const content = view.contentDOM.getBoundingClientRect();
    const pos = view.posAtCoords({ x: content.left + 2, y: event.clientY }, false);
    if (pos != null) {
      const line = doc.lineAt(pos);
      const start = doc.lineAt(Math.min(chunk.fromB, doc.length)).number;
      const lastPos = Math.max(
        Math.min(chunk.fromB, doc.length),
        Math.min(chunk.endB, doc.length) - 1,
      );
      const end = doc.lineAt(lastPos).number;
      if (line.number >= start && line.number <= end) {
        return {
          kind: "add",
          text: line.text,
          oldNumber: null,
          newNumber: line.number,
        };
      }
    }
  }

  if (original && chunk.fromA !== chunk.toA) {
    const line = original.lineAt(Math.min(chunk.fromA, original.length));
    return {
      kind: "del",
      text: line.text,
      oldNumber: line.number,
      newNumber: null,
    };
  }
  return null;
}

const gitTheme = EditorView.theme({
  "&": {
    position: "relative",
  },
  ".cm-gitGutter": {
    width: "22px",
    padding: "0",
    minWidth: "22px",
    overflow: "visible",
  },
  ".cm-gitGutter .cm-gutterElement": {
    display: "flex",
    justifyContent: "flex-end",
    padding: "0",
  },
  // The +/- glyph keeps added and removed lines distinguishable without
  // relying on color; the bar on the right edge carries the color.
  ".cm-gitMarker": {
    width: "100%",
    height: "100%",
    paddingRight: "6px",
    boxSizing: "border-box",
    fontFamily: "var(--font-mono)",
    fontSize: "11px",
    fontWeight: "600",
    lineHeight: `${LINE_HEIGHT}px`,
    textAlign: "right",
  },
  ".cm-gitAdd": {
    color: "var(--color-diff-add-fg)",
    boxShadow: "inset -3px 0 0 var(--color-diff-add)",
  },
  ".cm-gitDel": {
    color: "var(--color-diff-del-fg)",
    boxShadow: "inset -3px 0 0 var(--color-diff-del)",
  },
  ".cm-gitInsertedLine": {
    backgroundColor: "var(--color-diff-add-bg)",
    boxShadow: "inset 3px 0 0 var(--color-diff-add)",
  },
  ".cm-gitDeletedLine": {
    padding: "0 12px 0 6px",
    backgroundColor: "var(--color-diff-del-bg)",
    boxShadow: "inset 3px 0 0 var(--color-diff-del)",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  ".cm-gitHunkBar": {
    position: "absolute",
    zIndex: "24",
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    userSelect: "none",
    borderRadius: "4px",
    color: "var(--color-content)",
    background: "var(--ui-surface-floating)",
    boxShadow: "0 0 0 1px var(--ui-pane-border), var(--ui-elevation-floating)",
  },
  ".cm-gitHunkBtn": {
    display: "grid",
    placeItems: "center",
    width: "18px",
    height: "18px",
    padding: "0",
    border: "none",
    color: "inherit",
    background: "transparent",
    cursor: "pointer",
  },
  ".cm-gitHunkBtn:hover": {
    backgroundColor: "var(--ui-surface-hover)",
  },
  ".cm-gitHunkBtn:focus-visible": {
    outline: "1px solid var(--color-accent)",
    outlineOffset: "-1px",
  },
  // Stays in view while long unwrapped lines scroll sideways; React sets the width.
  ".cm-diffCommentBox": {
    position: "sticky",
    left: "0",
    boxSizing: "border-box",
    maxWidth: "var(--diff-comment-box-width, 100%)",
    padding: "4px 12px 6px 6px",
    fontFamily: "var(--font-sans, sans-serif)",
    whiteSpace: "normal",
    cursor: "auto",
  },
});

export const UNDO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>';

export const PLUS_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>';

const COMMENT_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"/><path d="M12 8v6"/><path d="M9 11h6"/></svg>';
