import { describe, expect, it } from "vitest";
import type { ReviewDraft } from "../../../shared/model/host-contracts/pull-requests";
import { commentableLines, draftIsOutdated, reapplyDraft, type DraftDiffFile } from "./reviewDraft";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const draft: ReviewDraft = {
  ref: { host: "github.com", repo: "acme/app", number: 7 },
  headSha: OLD,
  body: "Looks close.",
  verdict: "comment",
  updatedAt: 1,
  comments: [
    { id: "1", path: "a.ts", side: "new", line: 3, body: "kept" },
    { id: "2", path: "a.ts", side: "new", line: 40, body: "line left" },
    { id: "3", path: "a.ts", side: "old", line: 2, body: "old side kept" },
    { id: "4", path: "gone.ts", side: "new", line: 1, body: "file left" },
    { id: "5", path: "a.ts", side: "new", line: 4, startLine: 1, body: "range start left" },
  ],
};
const files: DraftDiffFile[] = [
  {
    path: "a.ts",
    lines: [
      { oldNumber: 2, newNumber: null },
      { oldNumber: 3, newNumber: 3 },
      { oldNumber: null, newNumber: 4 },
    ],
  },
];

describe("reapplyDraft", () => {
  it("moves the draft to the new head and drops comments whose line left the diff", () => {
    const result = reapplyDraft(draft, NEW, files);
    expect(result.dropped).toBe(2);
    expect(result.draft.headSha).toBe(NEW);
    expect(result.draft.body).toBe("Looks close.");
    expect(result.draft.comments).toEqual([
      { id: "1", path: "a.ts", side: "new", line: 3, body: "kept" },
      { id: "3", path: "a.ts", side: "old", line: 2, body: "old side kept" },
      { id: "5", path: "a.ts", side: "new", line: 4, body: "range start left" },
    ]);
  });
});

describe("commentableLines", () => {
  it("takes only lines of the regular diff, on their own side", () => {
    const lines = commentableLines(files);
    expect(lines.has({ path: "a.ts", side: "new", line: 4 })).toBe(true);
    expect(lines.has({ path: "a.ts", side: "old", line: 2 })).toBe(true);
    // A whole-file view shows line 40, but GitHub would refuse a comment there.
    expect(lines.has({ path: "a.ts", side: "new", line: 40 })).toBe(false);
    expect(lines.has({ path: "a.ts", side: "new", line: 2 })).toBe(false);
    expect(lines.has({ path: "gone.ts", side: "new", line: 1 })).toBe(false);
  });
});

describe("draftIsOutdated", () => {
  it("is true only for a draft of another head", () => {
    expect(draftIsOutdated(draft, NEW)).toBe(true);
    expect(draftIsOutdated(draft, OLD)).toBe(false);
    expect(draftIsOutdated(null, NEW)).toBe(false);
    expect(draftIsOutdated(draft, "")).toBe(false);
  });
});
