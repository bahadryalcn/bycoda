import { describe, expect, it } from "vitest";
import type { FilesViewed } from "../../../shared/model/host-contracts/pull-requests";
import {
  EMPTY_VIEWED_OVERLAY,
  overlayViewed,
  settleViewed,
  viewedChunks,
  viewedCount,
  viewedRange,
  viewedStates,
} from "./viewedFiles";

const server: FilesViewed = {
  headSha: "a".repeat(40),
  truncated: false,
  files: [
    { path: "a.ts", state: "viewed" },
    { path: "b.ts", state: "changed" },
    { path: "c.ts", state: "unviewed" },
  ],
};
const ORDER = ["a.ts", "b.ts", "c.ts", "d.ts"];

describe("viewed overlay", () => {
  it("shows unconfirmed changes over the server state", () => {
    const overlay = overlayViewed(EMPTY_VIEWED_OVERLAY, ["a.ts", "c.ts"], false, 1);
    const states = viewedStates(ORDER, server, overlay);
    expect([...states]).toEqual([
      ["a.ts", "unviewed"],
      ["b.ts", "changed"],
      ["c.ts", "unviewed"],
      ["d.ts", "unviewed"],
    ]);
    expect(viewedCount(viewedStates(ORDER, server, EMPTY_VIEWED_OVERLAY))).toEqual({
      viewed: 1,
      total: 4,
    });
  });

  it("drops only the settled request's entries", () => {
    let overlay = overlayViewed(EMPTY_VIEWED_OVERLAY, ["a.ts", "b.ts"], true, 1);
    overlay = overlayViewed(overlay, ["b.ts"], false, 2);
    overlay = settleViewed(overlay, 1);
    expect([...overlay]).toEqual([["b.ts", { viewed: false, seq: 2 }]]);
    expect(settleViewed(overlay, 1)).toBe(overlay);
    expect(settleViewed(overlay, 2).size).toBe(0);
  });
});

describe("viewedRange", () => {
  it("covers anchor to target in either direction", () => {
    expect(viewedRange(ORDER, "b.ts", "d.ts")).toEqual(["b.ts", "c.ts", "d.ts"]);
    expect(viewedRange(ORDER, "c.ts", "a.ts")).toEqual(["a.ts", "b.ts", "c.ts"]);
  });

  it("changes only the target without a usable anchor", () => {
    expect(viewedRange(ORDER, null, "c.ts")).toEqual(["c.ts"]);
    expect(viewedRange(ORDER, "gone.ts", "c.ts")).toEqual(["c.ts"]);
    expect(viewedRange(ORDER, "a.ts", "new.ts")).toEqual(["new.ts"]);
  });
});

describe("viewedChunks", () => {
  it("splits changes into calls of at most 100 files", () => {
    const paths = Array.from({ length: 205 }, (_, index) => `f${index}.ts`);
    const chunks = viewedChunks(paths, true);
    expect(chunks.map((chunk) => chunk.length)).toEqual([100, 100, 5]);
    expect(chunks[2]![4]).toEqual({ path: "f204.ts", viewed: true });
  });
});
