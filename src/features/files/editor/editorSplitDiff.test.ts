// @vitest-environment happy-dom
import { openSearchPanel, getSearchQuery } from "@codemirror/search";
import type { MergeView } from "@codemirror/merge";
import type { ViewUpdate } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { editorThemeFor } from "./editorChrome";
import {
  createSplitDiff,
  setSplitOriginal,
  splitLineStats,
  splitNavigationData,
  splitNavUpdateRelevant,
  splitNavigablePositions,
} from "./editorSplitDiff";

describe("split diff", () => {
  let split: MergeView | null = null;
  afterEach(() => {
    split?.destroy();
    split = null;
  });

  function create(original: string, doc: string) {
    split = createSplitDiff({
      parent: document.body,
      original,
      doc,
      extensions: [editorThemeFor("dark")],
      originalExtensions: [editorThemeFor("dark")],
    });
    return split;
  }

  it("opens independent compact top search panels in both panes", async () => {
    const split = create("alpha alpha", "beta beta");
    for (const [pane, query] of [
      [split.a, "alpha"],
      [split.b, "beta"],
    ] as const) {
      pane.focus();
      // CodeMirror reconciles focus asynchronously before handling keyboard input.
      await expect.poll(() => pane.dom.classList.contains("cm-focused")).toBe(true);
      pane.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "f",
          code: "KeyF",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      const input = pane.dom.querySelector<HTMLInputElement>(
        '.cm-panels-top .cm-find input[name="search"]',
      );
      expect(input).not.toBeNull();
      input!.value = query;
      input!.dispatchEvent(new Event("input", { bubbles: true }));
      expect(pane.dom.querySelector(".cm-find-count")!.textContent).toContain("2");
    }
    expect(getSearchQuery(split.a.state).search).toBe("alpha");
    expect(getSearchQuery(split.b.state).search).toBe("beta");
    openSearchPanel(split.a);
    expect(split.a.state.readOnly).toBe(true);
    expect(split.a.contentDOM.contentEditable).toBe("false");
    expect(split.a.contentDOM.tabIndex).toBe(0);
    expect(split.a.state.doc.toString()).toBe("alpha alpha");
    expect(split.dom.querySelector(".cm-panels-bottom")).toBeNull();
  });

  it("starts one hunk at each changed region of the right pane", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    const edited = lines.map((line, i) => (i === 3 ? "changed" : i === 20 ? "also changed" : line));
    const view = create(lines.join("\n"), edited.join("\n"));
    expect(splitNavigablePositions(view)).toEqual([
      edited.slice(0, 3).join("\n").length + 1,
      edited.slice(0, 20).join("\n").length + 1,
    ]);
    expect(splitLineStats(view)).toEqual({ additions: 2, deletions: 2 });
  });

  it("counts a removed block as deletions only", () => {
    const view = create("a\nb\nc\nd", "a\nd");
    expect(splitLineStats(view)).toEqual({ additions: 0, deletions: 2 });
    expect(splitNavigablePositions(view)).toHaveLength(1);
  });

  it("reuses navigation data across pane updates and refreshes it when either document changes", () => {
    const view = create("a\nb\nc", "a\nB\nc");
    const initial = splitNavigationData(view);
    expect(initial).toMatchObject({ positions: [2], additions: 1, deletions: 1 });
    view.b.dispatch({ selection: { anchor: 2 } });
    expect(splitNavigationData(view)).toBe(initial);

    view.b.dispatch({ changes: { from: 2, to: 3, insert: "B\nadded" } });
    const edited = splitNavigationData(view);
    expect(edited).toMatchObject({ positions: [2], additions: 2, deletions: 1 });
    expect(edited).not.toBe(initial);

    setSplitOriginal(view, "a\nB\nadded\nc");
    expect(splitNavigationData(view)).toMatchObject({ positions: [], additions: 0, deletions: 0 });
  });

  it("does not use scroll geometry to invalidate the list of hunks", () => {
    const view = create("a\nb\nc", "a\nB\nc");
    const startState = view.b.state;
    const update = {
      startState,
      state: startState,
      docChanged: false,
      geometryChanged: true,
    } as unknown as ViewUpdate;
    expect(splitNavUpdateRelevant(update)).toBe(false);
    setSplitOriginal(view, "a\nB\nc");
    expect(
      splitNavUpdateRelevant({ ...update, state: view.b.state } as unknown as ViewUpdate),
    ).toBe(true);
  });

  it("treats an empty before as an all-added file", () => {
    const view = create("", "x\ny\n");
    expect(splitLineStats(view)).toEqual({ additions: 2, deletions: 0 });
    expect(splitNavigablePositions(view)).toEqual([0]);
  });

  it("has no hunks when both sides match", () => {
    const view = create("same\ntext", "same\ntext");
    expect(splitNavigablePositions(view)).toEqual([]);
  });

  it("lets vertical and diagonal gestures over either code pane chain to the shared scroller", () => {
    const view = create("before", "after");
    for (const pane of [view.a, view.b]) {
      // Either axis locked latches a diagonal touchpad gesture to the pane.
      const style = getComputedStyle(pane.scrollDOM);
      expect(style.overscrollBehaviorX).toBe("auto");
      expect(style.overscrollBehaviorY).toBe("auto");
    }
    expect(view.dom.style.overscrollBehavior).toBe("none");
  });

  it("leaves wheel gestures to the browser so the shared viewport scrolls off the main thread", () => {
    const view = create("before", "after");
    Object.defineProperties(view.dom, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 400 },
    });
    for (const pane of [view.a, view.b]) {
      const wheel = new WheelEvent("wheel", {
        deltaY: 50,
        deltaX: 12,
        bubbles: true,
        cancelable: true,
      });
      pane.contentDOM.dispatchEvent(wheel);
      expect(wheel.defaultPrevented).toBe(false);
      expect(view.dom.scrollTop).toBe(0);
    }
  });

  it("re-diffs when the before text changes and reports whether it did", () => {
    const view = create("a\nb\nc", "a\nB\nc");
    expect(splitNavigablePositions(view)).toHaveLength(1);
    expect(setSplitOriginal(view, "a\nb\nc")).toBe(false);
    expect(setSplitOriginal(view, "a\nB\nc")).toBe(true);
    expect(view.a.state.doc.toString()).toBe("a\nB\nc");
    expect(splitNavigablePositions(view)).toEqual([]);
  });

  it("sizes both panes' line numbers for the longer document as either side changes", () => {
    const lines = (count: number) => Array.from({ length: count }, (_, i) => `l${i}`).join("\n");
    const view = create(lines(98), lines(120));
    const digits = () => view.dom.style.getPropertyValue("--cm-line-number-digits");
    expect(digits()).toBe("3");
    view.b.dispatch({ changes: { from: 0, to: view.b.state.doc.length, insert: lines(20) } });
    expect(digits()).toBe("2");
    setSplitOriginal(view, lines(1200));
    expect(digits()).toBe("4");
  });
});
