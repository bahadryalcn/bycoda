import { describe, expect, it } from "vitest";
import type {
  ReviewGuide,
  ReviewGuideResult,
  ReviewGuideStop,
} from "../../../shared/model/host-contracts/pull-requests";
import { parsePrPatch } from "../../source-control/public/prDiff";
import {
  codeSpans,
  diffFileFor,
  excerptLines,
  guideTabView,
  markSeen,
  noteLetter,
  otherStopFiles,
  placeNotes,
} from "./guideView";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);

function stop(partial: Partial<ReviewGuideStop> = {}): ReviewGuideStop {
  return {
    title: "Stop",
    summary: "",
    attention: null,
    excerpts: [],
    files: [],
    notes: [],
    questions: [],
    ...partial,
  };
}

function guide(generatedAt = 100): ReviewGuide {
  return {
    headSha: OLD,
    generatedAt,
    model: { harness: "claude", model: "sonnet" },
    stops: [stop()],
  };
}

function result(partial: Partial<ReviewGuideResult>): ReviewGuideResult {
  return { guide: null, currentHeadSha: HEAD, stale: false, run: null, ...partial };
}

describe("guideTabView", () => {
  it("offers a guide, shows a run, or its failure while no guide exists", () => {
    expect(guideTabView(result({}))).toEqual({ kind: "empty" });
    expect(
      guideTabView(result({ run: { state: "running", headSha: HEAD, startedAt: 5 } })),
    ).toEqual({ kind: "running", startedAt: 5 });
    expect(
      guideTabView(
        result({ run: { state: "failed", headSha: HEAD, failedAt: 5, detail: "agent exited" } }),
      ),
    ).toEqual({ kind: "failed", detail: "agent exited" });
  });

  it("keeps a written guide readable under a running, failed or stale notice", () => {
    const written = guide(100);
    expect(guideTabView(result({ guide: written }))).toEqual({
      kind: "tour",
      guide: written,
      banner: null,
    });
    expect(guideTabView(result({ guide: written, stale: true }))).toMatchObject({
      banner: { kind: "stale" },
    });
    expect(
      guideTabView(
        result({
          guide: written,
          stale: true,
          run: { state: "running", headSha: HEAD, startedAt: 200 },
        }),
      ),
    ).toMatchObject({ banner: { kind: "running" } });
    expect(
      guideTabView(
        result({
          guide: written,
          stale: true,
          run: { state: "failed", headSha: HEAD, failedAt: 200, detail: "timeout" },
        }),
      ),
    ).toMatchObject({ banner: { kind: "failed", detail: "timeout" } });
  });

  it("ignores a failure the written guide already replaced", () => {
    expect(
      guideTabView(
        result({
          guide: guide(300),
          run: { state: "failed", headSha: OLD, failedAt: 200, detail: "old" },
        }),
      ),
    ).toMatchObject({ banner: null });
  });
});

const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -10,4 +10,5 @@",
  " ten",
  "-eleven",
  "+eleven changed",
  "+eleven and a half",
  " twelve",
  " thirteen",
  "diff --git a/src/old.ts b/src/new.ts",
  "similarity index 90%",
  "rename from src/old.ts",
  "rename to src/new.ts",
  "--- a/src/old.ts",
  "+++ b/src/new.ts",
  "@@ -1,1 +1,1 @@",
  "-x",
  "+y",
].join("\n");

describe("excerptLines", () => {
  const files = parsePrPatch(PATCH);
  const file = diffFileFor(files, "src/a.ts");

  it("takes the lines numbered on the excerpt's side, with the replaced lines between them", () => {
    const lines = excerptLines(file, {
      path: "src/a.ts",
      side: "new",
      start: 11,
      end: 12,
      caption: "",
    });
    expect(lines.map((line) => [line.kind, line.text])).toEqual([
      ["add", "eleven changed"],
      ["add", "eleven and a half"],
    ]);
    const wider = excerptLines(file, {
      path: "src/a.ts",
      side: "new",
      start: 10,
      end: 13,
      caption: "",
    });
    expect(wider.map((line) => line.text)).toEqual([
      "ten",
      "eleven",
      "eleven changed",
      "eleven and a half",
      "twelve",
    ]);
  });

  it("reads old line numbers for the old side and nothing outside the loaded diff", () => {
    expect(
      excerptLines(file, { path: "src/a.ts", side: "old", start: 11, end: 11, caption: "" }).map(
        (line) => line.text,
      ),
    ).toEqual(["eleven"]);
    expect(
      excerptLines(file, { path: "src/a.ts", side: "new", start: 90, end: 99, caption: "" }),
    ).toEqual([]);
    expect(
      excerptLines(undefined, { path: "x.ts", side: "new", start: 1, end: 2, caption: "" }),
    ).toEqual([]);
  });

  it("finds a renamed file by either path", () => {
    expect(diffFileFor(files, "src/new.ts")?.path).toBe("src/new.ts");
    expect(diffFileFor(files, "src/old.ts")?.path).toBe("src/new.ts");
  });
});

describe("notes", () => {
  it("letters notes in order and places each under the excerpt that shows its line", () => {
    const placed = placeNotes(
      stop({
        excerpts: [
          { path: "a.ts", side: "new", start: 1, end: 10, caption: "" },
          { path: "b.ts", side: "new", start: 5, end: 8, caption: "" },
        ],
        notes: [
          { path: "b.ts", line: 6, title: "first", body: "" },
          { path: "a.ts", line: 3, title: "second", body: "" },
          { path: "c.ts", line: 1, title: "third", body: "" },
        ],
      }),
    );
    expect(placed.byExcerpt.map((notes) => notes.map((note) => note.letter))).toEqual([
      ["B"],
      ["A"],
    ]);
    expect(placed.other.map((note) => [note.letter, note.title])).toEqual([["C", "third"]]);
  });

  it("continues past Z with two letters", () => {
    expect([0, 25, 26, 27, 51, 52].map(noteLetter)).toEqual(["A", "Z", "AA", "AB", "AZ", "BA"]);
  });
});

describe("markSeen", () => {
  it("keeps each opened stop once, in order, within the guide", () => {
    expect(markSeen([0], 2, 4)).toEqual([0, 2]);
    expect(markSeen([2, 0], 2, 4)).toEqual([0, 2]);
    expect(markSeen([0, 5], 1, 3)).toEqual([0, 1]);
  });
});

describe("otherStopFiles", () => {
  it("leaves out files an excerpt already shows", () => {
    const files = otherStopFiles(
      stop({
        excerpts: [{ path: "a.ts", side: "new", start: 1, end: 4, caption: "" }],
        files: [{ path: "a.ts", note: "loop" }, { path: "b.ts" }],
      }),
    );
    expect(files).toEqual([{ path: "b.ts" }]);
  });
});

describe("codeSpans", () => {
  it("splits Markdown code spans out of guide prose", () => {
    expect(codeSpans("Call `watch()` until `checks`.")).toEqual([
      { code: false, text: "Call " },
      { code: true, text: "watch()" },
      { code: false, text: " until " },
      { code: true, text: "checks" },
      { code: false, text: "." },
    ]);
  });

  it("matches equal backtick runs, pads, and keeps unmatched runs and markup as text", () => {
    expect(codeSpans("`` a`b `` x")).toEqual([
      { code: true, text: "a`b" },
      { code: false, text: " x" },
    ]);
    expect(codeSpans("``a` b")).toEqual([{ code: false, text: "``a` b" }]);
    expect(codeSpans("`<img src=x onerror=alert(1)>`")).toEqual([
      { code: true, text: "<img src=x onerror=alert(1)>" },
    ]);
    expect(codeSpans("")).toEqual([]);
  });
});
