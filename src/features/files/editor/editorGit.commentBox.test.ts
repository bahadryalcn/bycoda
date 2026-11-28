// @vitest-environment happy-dom
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import type { UnifiedLine } from "../../source-control";
import { setDiffCommentBox, stateWithGitOriginal } from "./editorGit";

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
});

function open(doc: string, original: string, line: UnifiedLine) {
  const parent = document.createElement("div");
  document.body.append(parent);
  view = new EditorView({ state: stateWithGitOriginal(doc, original), parent });
  const host = document.createElement("div");
  host.textContent = "form";
  view.dispatch({ effects: setDiffCommentBox.of({ line, host }) });
  return { dom: view.dom, host };
}

/** Text of each rendered row in document order, with the comment row as "[form]". */
function rows(dom: HTMLElement) {
  return [...dom.querySelectorAll(".cm-content > *")].map((row) =>
    row.classList.contains("cm-diffCommentBox") ? "[form]" : row.textContent,
  );
}

describe("in-code diff comment row", () => {
  it("opens under the commented added line", () => {
    const { dom } = open("alpha\nbeta\ngamma\n", "alpha\ngamma\n", {
      kind: "add",
      text: "beta",
      oldNumber: null,
      newNumber: 2,
    });
    expect(rows(dom).slice(0, 4)).toEqual(["alpha", "beta", "[form]", "gamma"]);
  });

  it("opens under the inserted lines when a replaced line is commented", () => {
    const { dom } = open("alpha\nBETA\ngamma\n", "alpha\nbeta\ngamma\n", {
      kind: "del",
      text: "beta",
      oldNumber: 2,
      newNumber: null,
    });
    expect(rows(dom).slice(0, 5)).toEqual(["alpha", "beta", "BETA", "[form]", "gamma"]);
  });

  it("opens under the removed lines of a pure deletion", () => {
    const { dom } = open("alpha\ngamma\n", "alpha\nbeta\ngamma\n", {
      kind: "del",
      text: "beta",
      oldNumber: 2,
      newNumber: null,
    });
    expect(rows(dom).slice(0, 4)).toEqual(["alpha", "beta", "[form]", "gamma"]);
  });

  it("keeps the row under its line while other lines are edited, and closes on null", () => {
    const { dom, host } = open("alpha\nbeta\ngamma\n", "alpha\ngamma\n", {
      kind: "add",
      text: "beta",
      oldNumber: null,
      newNumber: 2,
    });
    view!.dispatch({ changes: { from: view!.state.doc.length, insert: "delta\n" } });
    expect(rows(dom).slice(0, 5)).toEqual(["alpha", "beta", "[form]", "gamma", "delta"]);
    expect(host.isConnected).toBe(true);

    view!.dispatch({ effects: setDiffCommentBox.of(null) });
    expect(host.isConnected).toBe(false);
  });
});
