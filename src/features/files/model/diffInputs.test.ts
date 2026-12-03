import { afterEach, describe, expect, it, vi } from "vitest";

const statFiles = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/tauri/fs", () => ({ statFiles }));

import type { GitChangedFile, GitFileDiff } from "../../../platform/tauri/fs";
import { diffInputs, diffInputsUnchanged } from "./diffInputs";

const diff = (fields: Partial<GitFileDiff>): GitFileDiff => ({
  path: "/repo/a.ts",
  relative: "a.ts",
  status: "modified",
  original: "a",
  current: "b",
  binary: false,
  tooLarge: false,
  ...fields,
});
const file = (fields: Partial<GitChangedFile>): GitChangedFile => ({
  path: "/repo/a.ts",
  relative: "a.ts",
  status: "modified",
  additions: 1,
  deletions: 1,
  staged: false,
  unstaged: true,
  ...fields,
});

describe("diff inputs", () => {
  afterEach(() => statFiles.mockReset());

  it("keeps an unstaged diff only for the same index blob and working-file time", async () => {
    const held = diffInputs(diff({ originalOid: "i1", worktreeMtimeMs: 10 }), "unstaged")!;
    statFiles.mockResolvedValue([{ path: "/repo/a.ts", mtimeMs: 10 }]);
    expect(await diffInputsUnchanged(held, "/repo/a.ts", file({ indexOid: "i1" }))).toBe(true);
    expect(await diffInputsUnchanged(held, "/repo/a.ts", file({ indexOid: "i2" }))).toBe(false);
    statFiles.mockResolvedValue([{ path: "/repo/a.ts", mtimeMs: 11 }]);
    expect(await diffInputsUnchanged(held, "/repo/a.ts", file({ indexOid: "i1" }))).toBe(false);
    statFiles.mockRejectedValue(new Error("offline"));
    expect(await diffInputsUnchanged(held, "/repo/a.ts", file({ indexOid: "i1" }))).toBe(false);
  });

  it("keeps a staged diff only for the same HEAD and index blobs, whatever the disk holds", async () => {
    const held = diffInputs(diff({ originalOid: "h1", currentOid: "i1" }), "staged")!;
    const staged = file({ staged: true, unstaged: false, headOid: "h1", indexOid: "i1" });
    expect(await diffInputsUnchanged(held, "/repo/a.ts", staged)).toBe(true);
    expect(await diffInputsUnchanged(held, "/repo/a.ts", { ...staged, indexOid: "i2" })).toBe(
      false,
    );
    expect(statFiles).not.toHaveBeenCalled();
  });

  it("never keeps a diff git did not name exactly", async () => {
    expect(diffInputs(diff({}), "unstaged")).toBeNull();
    expect(diffInputs(diff({ originalOid: "i1", worktreeMtimeMs: null }), "unstaged")).toBeNull();
    expect(diffInputs(diff({ originalOid: "h1" }), "staged")).toBeNull();
    const held = diffInputs(diff({ originalOid: "i1", worktreeMtimeMs: 10 }), "unstaged")!;
    statFiles.mockResolvedValue([{ path: "/repo/a.ts", mtimeMs: 10 }]);
    // A listing from an older host names no blobs.
    expect(await diffInputsUnchanged(held, "/repo/a.ts", file({}))).toBe(false);
  });

  it("matches an untracked file, which has no base blob", async () => {
    const held = diffInputs(
      diff({ status: "untracked", originalOid: null, worktreeMtimeMs: 3 }),
      "unstaged",
    )!;
    statFiles.mockResolvedValue([{ path: "/repo/a.ts", mtimeMs: 3 }]);
    expect(await diffInputsUnchanged(held, "/repo/a.ts", file({ status: "untracked" }))).toBe(true);
    expect(
      await diffInputsUnchanged(held, "/repo/a.ts", file({ status: "modified", indexOid: "i1" })),
    ).toBe(false);
  });
});
