import { describe, expect, it } from "vitest";
import { ReviewGuideStopSchema } from "../../../src/shared/model/host-contracts/pull-requests";
import {
  GUIDE_LIMITS,
  OTHER_FILES_TITLE,
  clampToHunks,
  normalizeGuideStops,
  parseGuideJson,
  parseNameOnly,
  parseZeroContextHunks,
  unquoteGitPath,
  type GuideDiff,
} from "./guide-normalize";

const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1111111..2222222 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -10,2 +10,40 @@ export function app() {",
  "-old one",
  "-old two",
  ...Array.from({ length: 40 }, (_, index) => `+new ${index}`),
  "@@ -80 +118,0 @@",
  "-removed",
  "diff --git a/db/schema.sql b/db/schema.sql",
  "--- a/db/schema.sql",
  "+++ b/db/schema.sql",
  "@@ -3,2 +3 @@",
  // A removed SQL comment reads like a header but sits inside the hunk.
  "--- a comment line",
  "-+++ b/not-a-file",
  "+select 1;",
  "diff --git a/gone.txt b/gone.txt",
  "deleted file mode 100644",
  "--- a/gone.txt",
  "+++ /dev/null",
  "@@ -1,3 +0,0 @@",
  "-a",
  "-b",
  "-c",
  "diff --git a/assets/logo.png b/assets/logo.png",
  "Binary files a/assets/logo.png and b/assets/logo.png differ",
  'diff --git "a/docs/caf\\303\\251 \\"x\\".md" "b/docs/caf\\303\\251 \\"x\\".md"',
  '--- "a/docs/caf\\303\\251 \\"x\\".md"',
  '+++ "b/docs/caf\\303\\251 \\"x\\".md"',
  "@@ -0,0 +1,2 @@",
  "+hello",
  "+world",
  "\\ No newline at end of file",
  "",
].join("\n");

const FILES = [
  "src/app.ts",
  "db/schema.sql",
  "gone.txt",
  "assets/logo.png",
  'docs/café "x".md',
  "README.md",
];

function diff(): GuideDiff {
  return { files: FILES, hunks: parseZeroContextHunks(PATCH) };
}

const stop = (overrides: Record<string, unknown> = {}) => ({
  title: "Core change",
  summary: "What changes.",
  attention: null,
  excerpts: [],
  files: [],
  notes: [],
  questions: [],
  ...overrides,
});

describe("diff parsing", () => {
  it("splits -z names, dropping empties and repeats", () => {
    expect(parseNameOnly("a.ts\0b c.ts\0a.ts\0")).toEqual(["a.ts", "b c.ts"]);
    expect(parseNameOnly("")).toEqual([]);
  });

  it("undoes git path quoting with octal UTF-8 bytes and escapes", () => {
    expect(unquoteGitPath('"caf\\303\\251 \\"x\\"\\ttab\\\\.md"')).toBe('café "x"\ttab\\.md');
    expect(unquoteGitPath("plain path.md")).toBe("plain path.md");
  });

  it("reads exact changed ranges per side and never takes hunk lines for headers", () => {
    const hunks = parseZeroContextHunks(PATCH);
    expect(hunks.get("src/app.ts")).toEqual({
      old: [
        { start: 10, end: 11 },
        { start: 80, end: 80 },
      ],
      new: [{ start: 10, end: 49 }],
    });
    expect(hunks.get("db/schema.sql")).toEqual({
      old: [{ start: 3, end: 4 }],
      new: [{ start: 3, end: 3 }],
    });
    expect(hunks.has("b/not-a-file")).toBe(false);
    expect(hunks.has("not-a-file")).toBe(false);
    // A deletion is keyed by its old path and has only old lines.
    expect(hunks.get("gone.txt")).toEqual({ old: [{ start: 1, end: 3 }], new: [] });
    expect(hunks.has("assets/logo.png")).toBe(false);
    expect(hunks.get('docs/café "x".md')).toEqual({ old: [], new: [{ start: 1, end: 2 }] });
  });
});

describe("parseGuideJson", () => {
  it("takes the object out of fences and surrounding words", () => {
    expect(parseGuideJson('Here it is:\n```json\n{"stops":[]}\n```\nDone.')).toEqual({
      stops: [],
    });
  });

  it("fails on an answer without valid JSON", () => {
    expect(() => parseGuideJson("no json here")).toThrow("no JSON object");
    expect(() => parseGuideJson("{ stops: [ }")).toThrow("not valid JSON");
  });
});

describe("clampToHunks", () => {
  const hunks = [
    { start: 10, end: 20 },
    { start: 30, end: 90 },
  ];

  it("keeps the part inside the hunk it overlaps most", () => {
    expect(clampToHunks({ start: 5, end: 15 }, hunks)).toEqual({ start: 10, end: 15 });
    expect(clampToHunks({ start: 18, end: 40 }, hunks)).toEqual({ start: 30, end: 40 });
  });

  it("cuts to 25 lines from the start", () => {
    expect(clampToHunks({ start: 30, end: 90 }, hunks)).toEqual({ start: 30, end: 54 });
    expect(clampToHunks({ start: 30, end: 90 }, hunks)!.end - 30 + 1).toBe(
      GUIDE_LIMITS.excerptLines,
    );
  });

  it("drops a range outside every hunk", () => {
    expect(clampToHunks({ start: 21, end: 29 }, hunks)).toBeUndefined();
    expect(clampToHunks({ start: 1, end: 5 }, [])).toBeUndefined();
  });
});

describe("normalizeGuideStops", () => {
  it("keeps a valid stop as the contract expects it", () => {
    const stops = normalizeGuideStops(
      {
        stops: [
          stop({
            attention: { kind: "contract", note: "The app API changes." },
            excerpts: [
              { path: "src/app.ts", side: "new", start: 12, end: 20, caption: "New body" },
            ],
            files: [{ path: "src/app.ts", note: "Entry point" }],
            notes: [{ path: "src/app.ts", line: 14, title: "Loop", body: "Runs once per item." }],
            questions: ["Why now?"],
          }),
        ],
      },
      diff(),
    );
    expect(stops[0]).toEqual({
      title: "Core change",
      summary: "What changes.",
      attention: { kind: "contract", note: "The app API changes." },
      excerpts: [{ path: "src/app.ts", side: "new", start: 12, end: 20, caption: "New body" }],
      files: [{ path: "src/app.ts", note: "Entry point" }],
      notes: [{ path: "src/app.ts", line: 14, title: "Loop", body: "Runs once per item." }],
      questions: ["Why now?"],
    });
    for (const item of stops) expect(ReviewGuideStopSchema.safeParse(item).success).toBe(true);
  });

  it("clamps excerpts to hunks per side, swaps reversed ranges and drops the rest", () => {
    const [first] = normalizeGuideStops(
      [
        stop({
          excerpts: [
            { path: "src/app.ts", start: 1, end: 60, caption: "default side is new" },
            { path: "src/app.ts", side: "old", start: 11, end: 9, caption: "reversed" },
            { path: "src/app.ts", side: "old", start: 50, end: 60, caption: "outside" },
            { path: "gone.txt", side: "new", start: 1, end: 3, caption: "no new lines" },
            { path: "gone.txt", side: "old", start: 1, end: 3, caption: "deleted lines" },
            { path: "unknown.ts", start: 1, end: 3, caption: "unknown" },
            { path: "src/app.ts", start: 0, end: 3, caption: "bad line" },
            { path: "src/app.ts", start: 1, end: 60, caption: "repeat" },
          ],
        }),
      ],
      diff(),
    );
    expect(first!.excerpts).toEqual([
      { path: "src/app.ts", side: "new", start: 10, end: 34, caption: "default side is new" },
      { path: "src/app.ts", side: "old", start: 10, end: 11, caption: "reversed" },
      { path: "gone.txt", side: "old", start: 1, end: 3, caption: "deleted lines" },
    ]);
  });

  it("accepts paths with ./, a/ or b/ prefixes and backslashes, and drops unknown ones", () => {
    const [first] = normalizeGuideStops(
      [
        stop({
          files: [
            "./src/app.ts",
            { path: "b/db/schema.sql" },
            { path: "src\\app.ts" },
            { path: "nope.ts" },
            { path: 'docs/café "x".md', note: "  Docs  " },
          ],
        }),
      ],
      diff(),
    );
    expect(first!.files).toEqual([
      { path: "src/app.ts" },
      { path: "db/schema.sql" },
      { path: 'docs/café "x".md', note: "Docs" },
    ]);
  });

  it("keeps notes only on lines the stop's own excerpts show", () => {
    const [first, second] = normalizeGuideStops(
      [
        stop({
          excerpts: [{ path: "src/app.ts", start: 10, end: 15, caption: "" }],
          notes: [
            { path: "src/app.ts", line: 12, title: "In", body: "kept" },
            { path: "src/app.ts", line: 16, title: "After", body: "dropped" },
            { path: "db/schema.sql", line: 3, title: "Other file", body: "dropped" },
            { path: "src/app.ts", line: 13, title: "", body: "" },
          ],
        }),
        stop({
          title: "Schema",
          files: [{ path: "db/schema.sql" }],
          notes: [{ path: "db/schema.sql", line: 3, title: "No excerpt", body: "dropped" }],
        }),
      ],
      diff(),
    );
    expect(first!.notes).toEqual([{ path: "src/app.ts", line: 12, title: "In", body: "kept" }]);
    expect(second!.notes).toEqual([]);
  });

  it("drops stops without a title or any known file and caps the stop count", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      stop({ title: `Stop ${index}`, files: [{ path: FILES[index % FILES.length] }] }),
    );
    const stops = normalizeGuideStops(
      [stop({ title: "  " }), stop({ title: "Empty", files: [{ path: "nope" }] }), ...many],
      diff(),
    );
    expect(stops.map((item) => item.title)).toEqual(
      Array.from({ length: GUIDE_LIMITS.stops }, (_, index) => `Stop ${index}`),
    );
  });

  it("places every changed file: the unplaced ones go to a last Other files stop", () => {
    const stops = normalizeGuideStops(
      {
        stops: [
          stop({
            excerpts: [{ path: "src/app.ts", start: 10, end: 12, caption: "" }],
            files: [{ path: "gone.txt" }],
          }),
        ],
      },
      diff(),
    );
    expect(stops).toHaveLength(2);
    expect(stops[1]).toEqual({
      title: OTHER_FILES_TITLE,
      summary: "",
      attention: null,
      excerpts: [],
      files: [
        { path: "db/schema.sql" },
        { path: "assets/logo.png" },
        { path: 'docs/café "x".md' },
        { path: "README.md" },
      ],
      notes: [],
      questions: [],
    });
  });

  it("adds no Other files stop when every file is placed", () => {
    const stops = normalizeGuideStops([stop({ files: FILES.map((path) => ({ path })) })], diff());
    expect(stops.map((item) => item.title)).toEqual(["Core change"]);
  });

  it("drops a bad attention, clips long text and keeps at most ten questions", () => {
    const long = "x".repeat(5_000);
    const [first] = normalizeGuideStops(
      [
        stop({
          title: long,
          summary: long,
          attention: { kind: "bug", note: "not a kind" },
          files: [{ path: "README.md", note: long }],
          questions: [...Array.from({ length: 12 }, (_, index) => `Q${index}`), "", 4],
        }),
      ],
      diff(),
    );
    expect(first!.title).toHaveLength(200);
    expect(first!.summary).toHaveLength(4_000);
    expect(first!.files[0]!.note).toHaveLength(1_000);
    expect(first!.attention).toBeNull();
    expect(first!.questions).toEqual(Array.from({ length: 10 }, (_, index) => `Q${index}`));
    expect(ReviewGuideStopSchema.safeParse(first).success).toBe(true);
  });

  it("caps excerpts per stop", () => {
    const excerpts = Array.from({ length: 30 }, (_, index) => ({
      path: "src/app.ts",
      start: 10 + index,
      end: 10 + index,
      caption: "",
    }));
    const [first] = normalizeGuideStops([stop({ excerpts })], diff());
    expect(first!.excerpts).toHaveLength(GUIDE_LIMITS.excerpts);
  });

  it("fails when no stop survives, so a useless answer is never saved", () => {
    expect(() => normalizeGuideStops({ stops: [] }, diff())).toThrow("no stop");
    expect(() => normalizeGuideStops({ nothing: true }, diff())).toThrow("no stop");
    expect(() => normalizeGuideStops([stop({ files: [{ path: "unknown.ts" }] })], diff())).toThrow(
      "no stop",
    );
  });
});
