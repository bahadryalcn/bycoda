import { beforeEach, describe, expect, it, vi } from "vitest";

const fs = vi.hoisted(() => ({
  statFiles: vi.fn(),
  isGitWatched: vi.fn(() => true),
  listeners: [] as { listener: () => void; cwd?: string; released: boolean }[],
}));
vi.mock("../../../platform/tauri/fs", () => ({
  statFiles: fs.statFiles,
  isGitWatched: fs.isGitWatched,
  subscribeGitChanged: (listener: () => void, filter?: { cwd?: string }) => {
    const entry = { listener, cwd: filter?.cwd, released: false };
    fs.listeners.push(entry);
    return () => {
      entry.released = true;
    };
  },
}));

import type { DiffInputs } from "./diffInputs";
import { recallReviewDiff, rememberReviewDiff, reviewCacheEpoch } from "./reviewCache";

const unstaged = (oid: string, mtime: number): DiffInputs => ({
  kind: "unstaged",
  originalOid: oid,
  currentOid: null,
  worktreeMtimeMs: mtime,
});
const staged: DiffInputs = {
  kind: "staged",
  originalOid: "h1",
  currentOid: "i1",
  worktreeMtimeMs: null,
};
/** Report a Git change of `cwd` the way the watcher does: to every subscribed listener. */
const gitChanged = (cwd: string) =>
  fs.listeners
    .filter((entry) => !entry.released && (!entry.cwd || entry.cwd === cwd))
    .forEach((entry) => entry.listener());

describe("review diff cache", () => {
  beforeEach(() => {
    // Every test starts from an empty cache: a change of each checkout used drops its entries.
    for (const cwd of ["/a", "/b"]) gitChanged(cwd);
    fs.statFiles.mockReset();
    fs.isGitWatched.mockReturnValue(true);
  });

  it("recalls an unstaged diff only while the working file keeps its time", async () => {
    rememberReviewDiff(
      "/a",
      "/a/x.ts",
      reviewCacheEpoch(),
      { inputs: unstaged("i1", 5), base: "x" },
      1,
    );
    fs.statFiles.mockResolvedValue([{ path: "/a/x.ts", mtimeMs: 5 }]);
    expect(await recallReviewDiff("/a", "/a/x.ts", "unstaged")).toEqual({
      inputs: unstaged("i1", 5),
      base: "x",
    });
    expect(await recallReviewDiff("/a", "/a/x.ts", "staged")).toBeNull();
    fs.statFiles.mockResolvedValue([{ path: "/a/x.ts", mtimeMs: 6 }]);
    expect(await recallReviewDiff("/a", "/a/x.ts", "unstaged")).toBeNull();
    // Dropped, not just skipped: the old time no longer brings it back.
    fs.statFiles.mockResolvedValue([{ path: "/a/x.ts", mtimeMs: 5 }]);
    expect(await recallReviewDiff("/a", "/a/x.ts", "unstaged")).toBeNull();
  });

  it("recalls a staged diff without reading the disk until Git reports a change", async () => {
    rememberReviewDiff("/a", "/a/x.ts", reviewCacheEpoch(), { inputs: staged, base: "s" }, 1);
    rememberReviewDiff("/b", "/b/y.ts", reviewCacheEpoch(), { inputs: staged, base: "t" }, 1);
    expect((await recallReviewDiff("/a", "/a/x.ts", "staged"))?.base).toBe("s");
    expect(fs.statFiles).not.toHaveBeenCalled();
    gitChanged("/a");
    expect(await recallReviewDiff("/a", "/a/x.ts", "staged")).toBeNull();
    expect((await recallReviewDiff("/b", "/b/y.ts", "staged"))?.base).toBe("t");
  });

  it("never stores a diff a Git change overtook, or one of an unwatched checkout", async () => {
    const readAt = reviewCacheEpoch();
    gitChanged("/b");
    rememberReviewDiff("/a", "/a/x.ts", readAt, { inputs: staged, base: "old" }, 1);
    expect(await recallReviewDiff("/a", "/a/x.ts", "staged")).toBeNull();

    fs.isGitWatched.mockReturnValue(false);
    rememberReviewDiff("/a", "/a/x.ts", reviewCacheEpoch(), { inputs: staged, base: "s" }, 1);
    expect(await recallReviewDiff("/a", "/a/x.ts", "staged")).toBeNull();
  });

  it("holds the checkout's Git watch only while it has entries", async () => {
    const held = () => fs.listeners.filter((entry) => entry.cwd === "/a" && !entry.released);
    rememberReviewDiff("/a", "/a/x.ts", reviewCacheEpoch(), { inputs: staged, base: 1 }, 1);
    rememberReviewDiff("/a", "/a/y.ts", reviewCacheEpoch(), { inputs: staged, base: 2 }, 1);
    rememberReviewDiff("/a", "/a/x.ts", reviewCacheEpoch(), { inputs: staged, base: 3 }, 1);
    expect(held()).toHaveLength(1);
    gitChanged("/a");
    expect(held()).toHaveLength(0);
  });

  it("stays within its entry and size bounds, dropping the least recently used", async () => {
    const remember = (name: string, size: number) =>
      rememberReviewDiff(
        "/a",
        `/a/${name}`,
        reviewCacheEpoch(),
        { inputs: staged, base: name },
        size,
      );
    for (let i = 0; i < 33; i += 1) remember(`f${i}`, 1);
    expect(await recallReviewDiff("/a", "/a/f0", "staged")).toBeNull();
    expect(await recallReviewDiff("/a", "/a/f1", "staged")).not.toBeNull();
    // f1 is now the most recent; a large diff pushes out the rest first.
    remember("big", 7_999_999);
    expect(await recallReviewDiff("/a", "/a/f1", "staged")).not.toBeNull();
    expect(await recallReviewDiff("/a", "/a/f2", "staged")).toBeNull();
    remember("huge", 8_000_001);
    expect(await recallReviewDiff("/a", "/a/huge", "staged")).toBeNull();
  });
});
