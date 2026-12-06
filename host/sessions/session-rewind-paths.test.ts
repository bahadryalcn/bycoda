import { describe, expect, it } from "vitest";
import { changedPaths } from "./session-rewind";

describe("changedPaths", () => {
  it("lists modified, added and removed paths once, sorted", () => {
    const current = [
      { path: "same.txt", fingerprint: "1" },
      { path: "edited.txt", fingerprint: "2" },
      { path: "gone-in-target.txt", fingerprint: "3" },
    ];
    const target = [
      { path: "same.txt", fingerprint: "1" },
      { path: "edited.txt", fingerprint: "9" },
      { path: "only-in-target.txt", fingerprint: "4" },
    ];
    expect(changedPaths(current, target)).toEqual([
      "edited.txt",
      "gone-in-target.txt",
      "only-in-target.txt",
    ]);
  });

  it("stays linear for a large workspace", () => {
    const paths = Array.from({ length: 20_000 }, (_, i) => ({ path: `f${i}`, fingerprint: "x" }));
    const started = performance.now();
    expect(changedPaths(paths, paths)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
