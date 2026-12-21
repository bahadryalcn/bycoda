import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { hostGitExec } from "../git/git-exec-pool";
import { SessionFileRevert } from "./session-file-revert";
import {
  parseGitIndexStageEntries,
  reconstructExactWorkingTreeBytes,
} from "./session-file-revert-git";

const fsSpy = vi.hoisted(() => ({ readPaths: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      fsSpy.readPaths.push(String(args[0]).replace(/\\/g, "/"));
      return (actual.readFile as (...a: Parameters<typeof actual.readFile>) => unknown)(...args);
    }) as typeof actual.readFile,
  };
});

const roots: string[] = [];
afterEach(async () => {
  fsSpy.readPaths.length = 0;
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function gitFixture() {
  const root = await mkdtemp(join(tmpdir(), "bycoda-file-revert-git-"));
  roots.push(root);
  const repo = join(root, "repo");
  await mkdir(repo);
  const cwd = await realpath(repo);
  const git = async (...args: string[]) =>
    (await execFileAsync("git", args, { cwd, windowsHide: true, encoding: "utf8" })).stdout.trim();
  await git("init", "-q");
  await git("config", "user.name", "Test");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "core.autocrlf", "false");
  const history = new SessionFileRevert(join(root, "history"), undefined, async () => {});
  return { root, cwd, git, history };
}

describe("SessionFileRevert Git lazy baseline", () => {
  it("bounds attribute prefetch without missing a filtered file when the index overestimates size", async () => {
    const f = await gitFixture();
    await writeFile(join(f.cwd, "a.txt"), "first\n");
    await writeFile(join(f.cwd, "b.txt"), "x".repeat(2048));
    await writeFile(join(f.cwd, "z.id"), "$Id$\n");
    await writeFile(join(f.cwd, ".git", "info", "attributes"), "*.id ident\n");
    await f.git("add", ".");
    await f.git("commit", "-qm", "seed");
    const history = new SessionFileRevert(join(f.root, "bounded"), 256, async () => {});
    const gitSpy = vi.spyOn(hostGitExec, "exec");
    const pathsChecked = () =>
      gitSpy.mock.calls.flatMap(([, args, options]) =>
        args[0] === "check-attr" ? String(options?.input).split("\0").filter(Boolean) : [],
      );
    try {
      await history.begin("one", f.cwd, "first");
      expect(pathsChecked()).toEqual(["a.txt"]);
      await history.finish("one", f.cwd, "first");
      await f.git("update-index", "--assume-unchanged", "b.txt");
      await writeFile(join(f.cwd, "b.txt"), "x");
      gitSpy.mockClear();
      fsSpy.readPaths.length = 0;
      await history.begin("two", f.cwd, "next");
      expect(pathsChecked()).toEqual(["a.txt", "z.id"]);
      expect(fsSpy.readPaths).toContain(join(f.cwd, "z.id").replaceAll("\\", "/"));
      await history.finish("two", f.cwd, "next");
    } finally {
      gitSpy.mockRestore();
    }
  }, 60_000);

  it("reconstructs exact bytes for identical, pure CRLF, and pure LF deltas while rejecting mixed EOL", () => {
    const lf = Buffer.from("one\ntwo\nthree\n", "utf8");
    const crlf = Buffer.from("one\r\ntwo\r\nthree\r\n", "utf8");
    const binary = Buffer.from([0x00, 0x0a, 0x0d, 0x0a, 0xff, 0x7f]);

    expect(reconstructExactWorkingTreeBytes(lf, lf.length)).toEqual(lf);
    expect(reconstructExactWorkingTreeBytes(binary, binary.length)).toEqual(binary);
    expect(reconstructExactWorkingTreeBytes(lf, crlf.length)).toEqual(crlf);
    expect(reconstructExactWorkingTreeBytes(crlf, lf.length)).toEqual(lf);
    // Mixed CRLF+LF on disk (only some lines expanded) cannot be uniquely reconstructed.
    expect(reconstructExactWorkingTreeBytes(lf, lf.length + 1)).toBeUndefined();
    expect(reconstructExactWorkingTreeBytes(crlf, crlf.length - 1)).toBeUndefined();
    // Pre-existing CRLF in blob plus extra bytes is ambiguous.
    expect(reconstructExactWorkingTreeBytes(crlf, crlf.length + 1)).toBeUndefined();
  });

  it("avoids reading unchanged clean tracked files on disk during begin and finish", async () => {
    const f = await gitFixture();
    await mkdir(join(f.cwd, "src"));
    for (let i = 0; i < 20; i++)
      await writeFile(join(f.cwd, "src", `f${i}.ts`), `export const n = ${i};\n`);
    await f.git("add", ".");
    await f.git("commit", "-qm", "seed");

    const cwdNorm = f.cwd.replace(/\\/g, "/");
    const srcReads = () => fsSpy.readPaths.filter((p) => p.startsWith(`${cwdNorm}/src/`));
    const gitSpy = vi.spyOn(hostGitExec, "exec");
    try {
      // Unchanged turn: zero src/* disk reads and zero git cat-file calls.
      fsSpy.readPaths.length = 0;
      gitSpy.mockClear();
      await f.history.begin("s", f.cwd, "t-clean");
      expect(srcReads()).toEqual([]);
      await f.history.finish("s", f.cwd, "t-clean");
      expect(srcReads()).toEqual([]);
      expect(gitSpy.mock.calls.filter(([, args]) => args?.[0] === "cat-file")).toEqual([]);

      // Single-file edit turn: only the modified file is read on finish and restored cleanly.
      fsSpy.readPaths.length = 0;
      gitSpy.mockClear();
      await f.history.begin("s", f.cwd, "t-edit");
      expect(srcReads()).toEqual([]);
      await writeFile(join(f.cwd, "src", "f7.ts"), "export const n = 777;\n");
      await f.history.finish("s", f.cwd, "t-edit");
      expect(srcReads()).toEqual([`${cwdNorm}/src/f7.ts`]);
      expect(gitSpy.mock.calls.filter(([, args]) => args?.[0] === "cat-file")).toHaveLength(1);
    } finally {
      gitSpy.mockRestore();
    }

    const plan = await f.history.plan("s", f.cwd, "t-edit");
    expect(plan.unavailable).toBeUndefined();
    expect(plan.files).toEqual([{ path: "src/f7.ts", action: "restore", conflict: undefined }]);
    expect((await f.history.revert("s", f.cwd, "t-edit")).reverted).toEqual(["src/f7.ts"]);
    expect(await readFile(join(f.cwd, "src", "f7.ts"), "utf8")).toBe("export const n = 7;\n");
  }, 60_000);

  it("preserves exact CRLF and binary bytes under EOL normalization and fails closed on ambiguous mixed EOL", async () => {
    const f = await gitFixture();
    await f.git("config", "core.autocrlf", "true");
    await writeFile(join(f.cwd, ".gitattributes"), "*.bin binary\n");
    await writeFile(join(f.cwd, "crlf.txt"), "alpha\nbeta\ngamma\n");
    await writeFile(join(f.cwd, "mixed.txt"), "one\ntwo\nthree\n");
    const rawBin = Buffer.from([0x00, 0x0a, 0x0d, 0x0a, 0x89, 0x50, 0x4e, 0x47, 0xff]);
    await writeFile(join(f.cwd, "data.bin"), rawBin);
    await f.git("add", ".");
    await f.git("commit", "-qm", "init");

    // Re-checkout crlf.txt so working tree has CRLF while the Git blob has LF and status is clean.
    await rm(join(f.cwd, "crlf.txt"));
    await f.git("checkout", "--", "crlf.txt");
    expect(await readFile(join(f.cwd, "crlf.txt"), "utf8")).toBe("alpha\r\nbeta\r\ngamma\r\n");
    expect(await f.git("status", "--porcelain")).toBe("");

    await f.history.begin("s", f.cwd, "t-exact");
    await writeFile(join(f.cwd, "crlf.txt"), "edited\n");
    await writeFile(join(f.cwd, "data.bin"), Buffer.from([1, 2, 3]));
    await f.history.finish("s", f.cwd, "t-exact");

    expect((await f.history.revert("s", f.cwd, "t-exact")).reverted.sort()).toEqual([
      "crlf.txt",
      "data.bin",
    ]);
    expect(await readFile(join(f.cwd, "crlf.txt"), "utf8")).toBe("alpha\r\nbeta\r\ngamma\r\n");
    expect(await readFile(join(f.cwd, "data.bin"))).toEqual(rawBin);

    // Mixed CRLF+LF on disk while git status reports clean: must fail closed instead of guessing.
    await writeFile(join(f.cwd, "mixed.txt"), "one\r\ntwo\nthree\n");
    await f.git("add", "mixed.txt");
    expect(await f.git("status", "--porcelain")).toBe("");
    await f.history.begin("s", f.cwd, "t-mixed");
    await writeFile(join(f.cwd, "mixed.txt"), "changed\n");
    await f.history.finish("s", f.cwd, "t-mixed");
    expect((await f.history.plan("s", f.cwd, "t-mixed")).unavailable).toBeTruthy();
  }, 60_000);

  it("captures and reverts edits that are staged and committed during the turn", async () => {
    const f = await gitFixture();
    await writeFile(join(f.cwd, "a.txt"), "before commit\n");
    await f.git("add", ".");
    await f.git("commit", "-qm", "base");

    await f.history.begin("s", f.cwd, "t-commit");
    await writeFile(join(f.cwd, "a.txt"), "committed during turn\n");
    await f.git("add", "a.txt");
    await f.git("commit", "-qm", "in-turn commit");
    await f.history.finish("s", f.cwd, "t-commit");

    const headAfter = await f.git("rev-parse", "HEAD");
    const plan = await f.history.plan("s", f.cwd, "t-commit");
    expect(plan.unavailable).toBeUndefined();
    expect(plan.files).toEqual([{ path: "a.txt", action: "restore", conflict: undefined }]);
    expect((await f.history.revert("s", f.cwd, "t-commit")).reverted).toEqual(["a.txt"]);
    expect(await readFile(join(f.cwd, "a.txt"), "utf8")).toBe("before commit\n");
    expect(await f.git("rev-parse", "HEAD")).toBe(headAfter);
  }, 60_000);

  it("parses v2, v3, and v4 binary indexes identically to git ls-files and falls back safely on split-index or corrupt checksum", async () => {
    const f = await gitFixture();
    await mkdir(join(f.cwd, "dir", "sub"), { recursive: true });
    await writeFile(join(f.cwd, "alpha.txt"), "a\n");
    await writeFile(join(f.cwd, "dir", "beta.txt"), "b\n");
    await writeFile(join(f.cwd, "dir", "sub", "gamma.txt"), "c\n");
    await f.git("add", ".");
    await f.git("commit", "-qm", "seed");

    // Verify v2 and v4 indexes match `git ls-files -v --stage -z` entry-for-entry.
    for (const version of [2, 4]) {
      await f.git("update-index", "--index-version", String(version));
      const buf = await readFile(join(f.cwd, ".git", "index"));
      expect(buf.readUInt32BE(4)).toBe(version);
      const parsed = parseGitIndexStageEntries(buf);
      expect(parsed).toBeDefined();
      expect(parsed!.paths).toEqual(["alpha.txt", "dir/beta.txt", "dir/sub/gamma.txt"]);
      expect(parsed!.tracked.get("dir/sub/gamma.txt")?.cleanCandidate).toBe(true);
      expect(parsed!.tracked.get("dir/sub/gamma.txt")?.sizeHint).toBe(2);
    }

    // assume-unchanged and skip-worktree mark cleanCandidate=false (matching ls-files tags `h` and `S`).
    await f.git("update-index", "--assume-unchanged", "alpha.txt");
    await f.git("update-index", "--skip-worktree", "dir/beta.txt");
    const flagged = parseGitIndexStageEntries(await readFile(join(f.cwd, ".git", "index")));
    expect(flagged?.tracked.get("alpha.txt")?.cleanCandidate).toBe(false);
    expect(flagged?.tracked.get("dir/beta.txt")?.cleanCandidate).toBe(false);
    expect(flagged?.tracked.get("dir/sub/gamma.txt")?.cleanCandidate).toBe(true);
    await f.git("update-index", "--no-assume-unchanged", "alpha.txt");
    await f.git("update-index", "--no-skip-worktree", "dir/beta.txt");

    // v3 index with intent-to-add marks cleanCandidate=false.
    await f.git("update-index", "--index-version", "2");
    await writeFile(join(f.cwd, "intent.txt"), "new\n");
    await f.git("add", "-N", "--", "intent.txt");
    const v3Buf = await readFile(join(f.cwd, ".git", "index"));
    expect(v3Buf.readUInt32BE(4)).toBe(3);
    expect(parseGitIndexStageEntries(v3Buf)?.tracked.get("intent.txt")?.cleanCandidate).toBe(false);
    await f.git("reset", "-q", "HEAD", "--", "intent.txt");
    await rm(join(f.cwd, "intent.txt"));

    // Corrupt trailing checksum and split-index return undefined so callers fall back to git ls-files.
    await f.git("config", "index.skipHash", "false");
    await f.git("update-index", "--force-write-index");
    const valid = await readFile(join(f.cwd, ".git", "index"));
    const corrupt = Buffer.from(valid);
    corrupt[corrupt.length - 1] ^= 0xff;
    expect(parseGitIndexStageEntries(corrupt)).toBeUndefined();

    await f.git("config", "core.splitIndex", "true");
    await f.git("update-index", "--split-index");
    expect(parseGitIndexStageEntries(await readFile(join(f.cwd, ".git", "index")))).toBeUndefined();
  }, 60_000);

  it("captures and reverts edits in a Git subdirectory checkout", async () => {
    const f = await gitFixture();
    await mkdir(join(f.cwd, "packages", "app"), { recursive: true });
    await writeFile(join(f.cwd, "root.txt"), "root\n");
    await writeFile(join(f.cwd, "packages", "app", "index.ts"), "export const v = 1;\n");
    await f.git("add", ".");
    await f.git("commit", "-qm", "init");

    const subCwd = join(f.cwd, "packages", "app");
    await f.history.begin("s", subCwd, "t-sub");
    await writeFile(join(subCwd, "index.ts"), "export const v = 2;\n");
    await writeFile(join(subCwd, "added.ts"), "export const added = true;\n");
    await f.history.finish("s", subCwd, "t-sub");

    const plan = await f.history.plan("s", subCwd, "t-sub");
    expect(plan.unavailable).toBeUndefined();
    expect(plan.files.map((file) => [file.path, file.action])).toEqual([
      ["index.ts", "restore"],
      ["added.ts", "delete"],
    ]);
    expect((await f.history.revert("s", subCwd, "t-sub")).reverted.sort()).toEqual([
      "added.ts",
      "index.ts",
    ]);
    expect(await readFile(join(subCwd, "index.ts"), "utf8")).toBe("export const v = 1;\n");
    await expect(readFile(join(subCwd, "added.ts"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  }, 60_000);

  it("falls back to eager reads for files with Git transform attributes (ident) and assume-unchanged", async () => {
    const f = await gitFixture();
    await writeFile(join(f.cwd, ".gitattributes"), "*.id ident\n");
    await writeFile(join(f.cwd, "tagged.id"), "header $Id$\n");
    await writeFile(join(f.cwd, "assumed.txt"), "original assumed\n");
    await f.git("add", ".");
    await f.git("commit", "-qm", "init");
    // Re-checkout so Git expands $Id$ in the working tree while the blob stores literal "$Id$".
    await rm(join(f.cwd, "tagged.id"));
    await f.git("checkout", "--", "tagged.id");
    const expanded = await readFile(join(f.cwd, "tagged.id"), "utf8");
    expect(expanded).toMatch(/\$Id: [a-f0-9]{40} \$/);

    await f.git("update-index", "--assume-unchanged", "assumed.txt");

    await f.history.begin("s", f.cwd, "t-special");
    await writeFile(join(f.cwd, "tagged.id"), "overwritten\n");
    await writeFile(join(f.cwd, "assumed.txt"), "edited assumed\n");
    await f.history.finish("s", f.cwd, "t-special");

    const result = await f.history.revert("s", f.cwd, "t-special");
    expect(result.skipped).toEqual([]);
    expect(result.reverted.sort()).toEqual(["assumed.txt", "tagged.id"]);
    expect(await readFile(join(f.cwd, "tagged.id"), "utf8")).toBe(expanded);
    expect(await readFile(join(f.cwd, "assumed.txt"), "utf8")).toBe("original assumed\n");
  }, 60_000);
});
