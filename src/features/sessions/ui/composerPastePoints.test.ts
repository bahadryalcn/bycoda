import { describe, expect, it } from "vitest";
import { insertAtSelection, type TextSelection } from "../model/attachmentTokens";
import { createPastePoints } from "./composerPastePoints";

const at = (caret: number): TextSelection => ({ start: caret, end: caret });

function landing(points: ReturnType<typeof createPastePoints>) {
  return (point: ReturnType<typeof points.add>, text: string, caret: number, token: string) =>
    points.land(point, text, at(caret), (range) => insertAtSelection(text, range, token, true));
}

describe("createPastePoints", () => {
  it("puts a file before text typed at its place and keeps the typing caret", () => {
    const points = createPastePoints();
    const point = points.add("", 0, 0);
    for (const text of ["h", "he", "hello"]) points.follow(text);
    const result = landing(points)(point, "hello", 5, "[a]");
    expect(result).toMatchObject({ text: "[a] hello", caret: 9 });
  });

  it("keeps its place when text before it changes", () => {
    const points = createPastePoints();
    const point = points.add("one two", 3, 3);
    points.follow("one two!");
    points.follow("1 two!");
    points.follow("0 1 two!");
    expect(landing(points)(point, "0 1 two!", 0, "[a]")).toMatchObject({
      text: "0 1 [a] two!",
      caret: 0,
    });
  });

  it("keeps the paste order of files at one place, whichever is saved first", () => {
    for (const firstDone of [0, 1]) {
      const points = createPastePoints();
      const pasted = [points.add("", 0, 0), points.add("", 0, 0)];
      const names = ["[a]", "[b]"];
      const land = landing(points);
      const first = land(pasted[firstDone]!, "", 0, names[firstDone]!)!;
      const second = land(pasted[1 - firstDone]!, first.text, first.caret, names[1 - firstDone]!)!;
      expect(second.text.trim()).toBe("[a] [b]");
    }
  });

  it("replaces the selection it was pasted over, unless the owner left it", () => {
    const over = (selection: TextSelection) => {
      const points = createPastePoints();
      const point = points.add("keep this word", 5, 9);
      return points.land(point, "keep this word", selection, (range) =>
        insertAtSelection("keep this word", range, "[a]"),
      )!.text;
    };
    expect(over({ start: 5, end: 9 })).toBe("keep [a] word");
    expect(over(at(14))).toBe("keep this [a] word");
  });

  it("does not replace text typed over the selection", () => {
    const points = createPastePoints();
    const point = points.add("keep this word", 5, 9);
    points.follow("keep X word");
    expect(landing(points)(point, "keep X word", 6, "[a]")!.text).toContain("X");
  });

  it("stops following a dropped paste", () => {
    const points = createPastePoints();
    const point = points.add("a", 1, 1);
    points.drop(point);
    expect(landing(points)(point, "a", 1, "[a]")).toBeUndefined();
  });
});
