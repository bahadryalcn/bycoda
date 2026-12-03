import { getChunks, MergeView } from "@codemirror/merge";
import { EditorState, type Extension, type Text } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { t } from "../../../shared/i18n";
import { editorSearch } from "./editorSearch";
import { editorDocChanges } from "./editorDoc";
import {
  DIFF_CONFIG,
  diffLineStats,
  navigableChunkPositions,
  PLUS_SVG,
  revertChunkIn,
  stageChunkIn,
  UNDO_SVG,
  widgetPos,
  type GitStageHandler,
} from "./editorGit";

const REMOVED = "var(--color-diff-del)";
const ADDED = "var(--color-diff-add)";

/**
 * Before/after panes with the same red and green as the inline layout. The
 * merge package's own colors are faint and tuned for a light page.
 */
const splitTheme = EditorView.theme({
  "&.cm-merge-a .cm-scroller, &.cm-merge-b .cm-scroller": {
    // The shared merge container owns scrolling, natively on the compositor.
    // A pane stays a scroll container, and the regular editor theme's overscroll
    // lock on either axis would latch a whole diagonal touchpad gesture to it.
    overscrollBehaviorX: "auto",
    overscrollBehaviorY: "auto",
  },
  "&.cm-merge-a .cm-changedLine": {
    backgroundColor: "var(--color-diff-del-bg)",
  },
  "&.cm-merge-b .cm-changedLine": {
    backgroundColor: "var(--color-diff-add-bg)",
  },
  // The package styles these per color scheme with more specific selectors.
  "&.cm-merge-a .cm-changedText": {
    background: "var(--color-diff-del-gutter) !important",
  },
  "&.cm-merge-b .cm-changedText": {
    background: "var(--color-diff-add-gutter) !important",
  },
  "&.cm-merge-a .cm-changedLineGutter": {
    background: `${REMOVED} !important`,
  },
  "&.cm-merge-b .cm-changedLineGutter": {
    background: `${ADDED} !important`,
  },
});

/**
 * Two editors side by side: `original` read-only on the left, the live
 * document on the right. Hunks are aligned with spacers and the pair scrolls
 * together as `split.dom`, not as either editor's own scroller.
 *
 * Edits to the right editor behave as in any other editor; this only adds the
 * left pane and the chunk bookkeeping.
 */
export function createSplitDiff(options: {
  parent: HTMLElement;
  original: string;
  doc: string | Text;
  /** Extensions for the editable right pane. */
  extensions: Extension;
  /** Extensions for the left pane, on top of its read-only setup. */
  originalExtensions: Extension;
  /**
   * Stages new index contents (LF, like the documents; the handler restores
   * the file's line endings). Read when a hunk is staged, so it can change
   * without rebuilding the view; undefined hides the stage control.
   */
  stage?: () => GitStageHandler | undefined;
}): MergeView {
  const lineNumberWidth = EditorView.updateListener.of((update) => {
    if (update.docChanged) syncLineNumberDigits(split);
  });
  // `renderRevertControl` and the listeners run after construction, so `split` is set by then.
  const split: MergeView = new MergeView({
    a: {
      doc: options.original,
      extensions: [
        options.originalExtensions,
        editorSearch,
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.contentAttributes.of({ "aria-label": "Before (read-only)", tabindex: "0" }),
        splitTheme,
        lineNumberWidth,
      ],
    },
    b: {
      doc: options.doc,
      extensions: [
        options.extensions,
        editorSearch,
        EditorView.contentAttributes.of({ "aria-label": "After" }),
        splitTheme,
        lineNumberWidth,
      ],
    },
    diffConfig: DIFF_CONFIG,
    parent: options.parent,
    // One small control per hunk in the gutter between the panes. The merge
    // package would revert on mousedown by itself; these stop that and go
    // through editorGit instead, so the result matches the inline layout.
    revertControls: "a-to-b",
    renderRevertControl: () =>
      hunkControl((action, index) => {
        if (action === "revert") revertSplitChunk(split, index);
        // The editor's stage handler already reports failures.
        else void stageSplitChunk(split, index, options.stage?.()).catch(() => {});
      }),
  });
  setSplitCanStage(split, options.stage?.() !== undefined);
  syncLineNumberDigits(split);
  split.dom.style.height = "100%";
  split.dom.style.overscrollBehavior = "none";
  const afterPane = split.b.dom.parentElement;
  if (afterPane) {
    afterPane.style.borderLeft = "1px solid var(--ui-pane-border)";
  }
  return split;
}

/**
 * Each pane sizes its line numbers for its own document, so 978 lines before and 1,027 after
 * gave the panes different text widths: the same unchanged line wrapped differently on each
 * side and the merge view re-aligned them with spacers on every scroll. Both panes reserve
 * the longer document's digits instead.
 */
function syncLineNumberDigits(split: MergeView) {
  const digits = String(Math.max(split.a.state.doc.lines, split.b.state.doc.lines)).length;
  if (split.dom.style.getPropertyValue("--cm-line-number-digits") !== String(digits))
    split.dom.style.setProperty("--cm-line-number-digits", String(digits));
}

const HUNK_CONTROL_CLASS = "cm-split-hunk";

function hunkControl(
  onAction: (action: "revert" | "stage", chunkIndex: number) => void,
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = HUNK_CONTROL_CLASS;
  const add = (action: "revert" | "stage", label: string, svg: string) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `${HUNK_CONTROL_CLASS}-${action}`;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = svg;
    // The merge package sets `data-chunk` on `bar` after rendering it.
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const index = Number(bar.dataset.chunk);
      if (Number.isInteger(index)) onAction(action, index);
    });
    bar.append(button);
  };
  add("revert", t("Revert change"), UNDO_SVG);
  add("stage", t("Stage change"), PLUS_SVG);
  return bar;
}

/** Show or hide the stage control on every hunk (CSS keys off this class). */
export function setSplitCanStage(split: MergeView, canStage: boolean) {
  split.dom.classList.toggle("cm-split-can-stage", canStage);
}

/** Put hunk `index` of the right pane back to the left pane's text. */
export function revertSplitChunk(split: MergeView, index: number): boolean {
  const chunk = split.chunks[index];
  if (!chunk) return false;
  return revertChunkIn(split.b, split.a.state.doc, widgetPos(split.b.state.doc, chunk));
}

/**
 * Stage hunk `index` of the right pane, then make the left pane show the
 * result so that hunk reads as unchanged right away. Whole hunks only: the
 * inline layout's "stage the selected lines" has no counterpart here.
 */
export async function stageSplitChunk(
  split: MergeView,
  index: number,
  onStage: GitStageHandler | undefined,
): Promise<boolean> {
  const chunk = split.chunks[index];
  if (!chunk || !onStage) return false;
  const contents = await stageChunkIn(
    split.b,
    split.a.state.doc,
    widgetPos(split.b.state.doc, chunk),
    onStage,
  );
  if (contents == null) return false;
  setSplitOriginal(split, contents);
  return true;
}

/** Where each hunk starts in the right pane, for next/previous navigation. */
export function splitNavigablePositions(split: MergeView): number[] {
  return navigableChunkPositions(split.b.state.doc, split.chunks, split.a.state.doc);
}

export function splitLineStats(split: MergeView): {
  additions: number;
  deletions: number;
} {
  return diffLineStats(split.b.state.doc, split.chunks, split.a.state.doc);
}

function readSplitNavigation(split: MergeView) {
  return {
    chunks: split.chunks,
    before: split.a.state.doc,
    after: split.b.state.doc,
    positions: splitNavigablePositions(split),
    ...splitLineStats(split),
  };
}

const navigationBySplit = new WeakMap<MergeView, ReturnType<typeof readSplitNavigation>>();

/** Document-based navigation data stays valid across viewport and spacer updates. */
export function splitNavigationData(split: MergeView) {
  let data = navigationBySplit.get(split);
  if (
    !data ||
    data.chunks !== split.chunks ||
    data.before !== split.a.state.doc ||
    data.after !== split.b.state.doc
  ) {
    data = readSplitNavigation(split);
    navigationBySplit.set(split, data);
  }
  return data;
}

/** Whether an update to the right pane can change the navigable hunks. */
export function splitNavUpdateRelevant(update: ViewUpdate): boolean {
  return (
    update.docChanged || getChunks(update.state)?.chunks !== getChunks(update.startState)?.chunks
  );
}

/**
 * Point the left pane at new "before" text, as a minimal edit so the chunks
 * update incrementally and the viewport stays put. Returns whether it changed.
 */
export function setSplitOriginal(split: MergeView, original: string): boolean {
  const changes = editorDocChanges(split.a.state.doc.toString(), original);
  if (changes.length === 0) return false;
  split.a.dispatch({ changes });
  return true;
}
