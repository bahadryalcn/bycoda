import { execFileAsync as exec } from "../../src/shared/lib/processExecution.node";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostGitExec } from "../git/git-exec-pool";
import { HostCheckpoints } from "./checkpoints";
import {
  inspectGitIndex,
  parseSnapshotConfig,
  readSnapshotConfig,
  type SnapshotGit,
} from "./checkpoint-snapshot-git";

const roots: string[] = [];
if (process.platform === "win32") vi.setConfig({ testTimeout: 90_000 });
else vi.setConfig({ testTimeout: 60_000 });

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

type SnapshotHandle = {
  snapshot(cwd: string, session: string, turn: string, phase: string): Promise<string>;
};

async function initRepo(dir: string, options?: { empty?: boolean; sha256?: boolean }) {
  const cwd = join(dir, options?.sha256 ? "repo-sha256" : "repo");
  await mkdir(cwd, { recursive: true });
  const git = async (...args: string[]) =>
    String((await exec("git", args, { cwd, encoding: "utf8", windowsHide: true })).stdout);
  await git("init", "-q", ...(options?.sha256 ? ["--object-format=sha256"] : []));
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await git("config", "core.autocrlf", "false");
  if (!options?.empty) {
    await writeFile(join(cwd, "a.txt"), "base\n");
    await writeFile(join(cwd, "b.txt"), "keep\n");
    await mkdir(join(cwd, "pkg"), { recursive: true });
    await writeFile(join(cwd, "pkg", "c.txt"), "nested\n");
    await git("add", "--", "a.txt", "b.txt", "pkg/c.txt");
    await git("commit", "-qm", "base");
  }
  return { cwd, git };
}

async function fixture(options?: { empty?: boolean; sha256?: boolean; hostOwned?: string[] }) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-snap-git-")));
  roots.push(dir);
  const { cwd, git } = await initRepo(dir, options);
  const storeRoot = join(dir, "checkpoints");
  const checkpoints = new HostCheckpoints(
    storeRoot,
    undefined,
    async () => {},
    options?.hostOwned ?? [],
  );
  const target = checkpoints as unknown as SnapshotHandle;
  return {
    dir,
    cwd,
    git,
    storeRoot,
    checkpoints,
    snapshot: (repoCwd: string, session: string, turn: string, phase: string) =>
      target.snapshot(repoCwd, session, turn, phase),
  };
}

/** Reference tree built from a cold private index (`read-tree HEAD` + `add -A` + `write-tree`). */
async function referenceTree(
  cwd: string,
  dir: string,
  hasHead: boolean,
  excludes: string[] = [],
  hostOwnedRoot = false,
): Promise<string> {
  const idx = join(dir, `ref-index-${Math.random().toString(16).slice(2)}`);
  const run = (args: string[], magic = false) =>
    exec("git", ["--no-pager", ...args], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      env: {
        ...process.env,
        GIT_INDEX_FILE: idx,
        GIT_LITERAL_PATHSPECS: magic ? "0" : "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
  try {
    await run(["read-tree", hasHead ? "HEAD" : "--empty"]);
    if (!hostOwnedRoot) {
      await run(
        ["add", "-A", "--", ":(literal).", ...excludes.map((path) => `:(exclude,literal)${path}`)],
        true,
      );
    }
    return String((await run(["write-tree"])).stdout).trim();
  } finally {
    await rm(idx, { force: true });
    await rm(`${idx}.lock`, { force: true });
  }
}

describe("checkpoint snapshot Git helper", () => {
  it("parses snapshot config precedence and falls back safely on overridden non-boolean layers", async () => {
    expect(
      parseSnapshotConfig(
        Buffer.from(
          "core.sparsecheckout\nwrong\0core.splitindex\0core.sparsecheckout\nno\0core.filemode\nfalse\0",
        ),
      ),
    ).toEqual({
      sparseCheckout: false,
      splitIndex: true,
      fileMode: false,
      customAttributes: false,
    });

    const calls: string[][] = [];
    const fallbackRunner: SnapshotGit = async (_cwd, args) => {
      calls.push(args);
      if (args.includes("--get-regexp")) {
        throw Object.assign(new Error("not supported"), { code: 128 });
      }
      if (args.includes("core.sparseCheckout")) return Buffer.from("true\n");
      return Buffer.from("false\n");
    };
    await expect(readSnapshotConfig("/repo", fallbackRunner)).resolves.toEqual({
      sparseCheckout: true,
      splitIndex: false,
      customAttributes: true,
    });
    expect(calls).toHaveLength(3);

    const timeoutRunner: SnapshotGit = async () => {
      throw Object.assign(new Error("Command timed out"), { code: "ETIMEDOUT", killed: true });
    };
    await expect(readSnapshotConfig("/repo", timeoutRunner)).rejects.toThrow("Command timed out");
  });

  it("inspects v2, v3, v4 and SHA-256 Git indexes and rejects unsafe or corrupt index states", async () => {
    const f = await fixture();
    const headTree = (await f.git("rev-parse", "HEAD^{tree}")).trim();

    for (const version of [2, 4]) {
      await f.git("update-index", "--index-version", String(version));
      const buf = await readFile(join(f.cwd, ".git", "index"));
      expect(buf.readUInt32BE(4)).toBe(version);
      expect(inspectGitIndex(buf, headTree)).toEqual({ seedable: true, matchesHeadTree: true });
    }

    // Supports both `index.skipHash=true` (all-zero trailing hash) and hashed indexes,
    // while failing closed on any corrupted non-zero checksum.
    await f.git("config", "index.skipHash", "true");
    await f.git("update-index", "--force-write-index");
    const skippedHashBuf = await readFile(join(f.cwd, ".git", "index"));
    expect(skippedHashBuf.subarray(skippedHashBuf.length - 20).every((b) => b === 0)).toBe(true);
    expect(inspectGitIndex(skippedHashBuf, headTree)).toEqual({
      seedable: true,
      matchesHeadTree: true,
    });

    await f.git("config", "index.skipHash", "false");
    await f.git("update-index", "--force-write-index");
    const valid = await readFile(join(f.cwd, ".git", "index"));
    expect(inspectGitIndex(valid, headTree)).toEqual({ seedable: true, matchesHeadTree: true });
    const corrupted = Buffer.from(valid);
    corrupted[corrupted.length - 1] ^= 0xff;
    expect(inspectGitIndex(corrupted, headTree)).toEqual({
      seedable: false,
      reason: "checksum-mismatch",
    });
    expect(inspectGitIndex(Buffer.from("NOPE"), headTree)).toEqual({
      seedable: false,
      reason: "truncated-header",
    });

    // A staged edit invalidates the cache-tree. Seeding still requires read-tree.
    await writeFile(join(f.cwd, "a.txt"), "staged\n");
    await f.git("add", "--", "a.txt");
    expect(inspectGitIndex(await readFile(join(f.cwd, ".git", "index")), headTree)).toEqual({
      seedable: true,
      matchesHeadTree: false,
    });
    await f.git("reset", "-q", "HEAD", "--", "a.txt");

    // Intent-to-add on a v2/v3 index writes version 3 with extended flags; stays seedable
    // but must not skip read-tree.
    await f.git("update-index", "--index-version", "2");
    await writeFile(join(f.cwd, "intent.txt"), "new\n");
    await f.git("add", "-N", "--", "intent.txt");
    const v3Buf = await readFile(join(f.cwd, ".git", "index"));
    expect(v3Buf.readUInt32BE(4)).toBe(3);
    expect(inspectGitIndex(v3Buf, headTree)).toEqual({
      seedable: true,
      matchesHeadTree: false,
    });
    await f.git("reset", "-q", "HEAD", "--", "intent.txt");
    await rm(join(f.cwd, "intent.txt"));

    // assume-unchanged and skip-worktree reject seeding.
    await f.git("update-index", "--assume-unchanged", "a.txt");
    expect(inspectGitIndex(await readFile(join(f.cwd, ".git", "index")), headTree)).toEqual({
      seedable: false,
      reason: "assume-unchanged",
    });
    await f.git("update-index", "--no-assume-unchanged", "a.txt");

    await f.git("update-index", "--skip-worktree", "b.txt");
    expect(inspectGitIndex(await readFile(join(f.cwd, ".git", "index")), headTree)).toEqual({
      seedable: false,
      reason: "skip-worktree",
    });
    await f.git("update-index", "--no-skip-worktree", "b.txt");

    // Split index extension rejects seeding even before config check.
    await f.git("update-index", "--split-index");
    expect(inspectGitIndex(await readFile(join(f.cwd, ".git", "index")), headTree)).toEqual({
      seedable: false,
      reason: "split-index",
    });

    // SHA-256 index support.
    const sha256 = await fixture({ sha256: true });
    const sha256Tree = (await sha256.git("rev-parse", "HEAD^{tree}")).trim();
    expect(sha256Tree).toHaveLength(64);
    expect(inspectGitIndex(await readFile(join(sha256.cwd, ".git", "index")), sha256Tree)).toEqual({
      seedable: true,
      matchesHeadTree: true,
    });
  });

  it("cuts serial Git invocations on clean and unstaged snapshots while preserving exact trees and index isolation", async () => {
    const f = await fixture();
    await writeFile(join(f.cwd, "a.txt"), "unstaged edit\n");
    await writeFile(join(f.cwd, "untracked.txt"), "new file\n");
    const indexBefore = await readFile(join(f.cwd, ".git", "index"));

    const spy = vi.spyOn(hostGitExec, "exec");
    const tree = await f.snapshot(f.cwd, "session", "t1", "before");
    const commands = spy.mock.calls.map(([, args]) => args);

    expect(commands).toHaveLength(3);
    expect(commands.some((args) => args.includes("ls-files"))).toBe(false);
    expect(commands.some((args) => args.includes("read-tree"))).toBe(false);
    expect(commands.filter((args) => args.includes("config"))).toHaveLength(1);
    // A new commit is read from its own file.
    expect(commands.filter((args) => args.includes("rev-parse"))).toHaveLength(0);

    const expected = await referenceTree(f.cwd, f.dir, true);
    expect(tree).toBe(expected);
    expect((await f.git("rev-parse", "refs/bycoda/checkpoints/session/t1/before")).trim()).toBe(
      expected,
    );
    expect(await readFile(join(f.cwd, ".git", "index"))).toEqual(indexBefore);
    const sessionEntries = await readdir(join(f.storeRoot, "session"));
    expect(sessionEntries.filter((name) => name.startsWith("index-"))).toEqual([]);
  });

  it("preserves racy-git protection for same-size edits made at the real index timestamp", async () => {
    const f = await fixture();
    const indexPath = join(f.cwd, ".git", "index");
    const filePath = join(f.cwd, "a.txt");
    const indexMeta = await stat(indexPath);

    // Same 5-byte length as "base\n", stamped to the exact index mtime.
    await writeFile(filePath, "racy\n");
    await utimes(filePath, indexMeta.atime, indexMeta.mtime);

    const tree = await f.snapshot(f.cwd, "racy", "t1", "after");
    const captured = await f.git("cat-file", "-p", `${tree}:a.txt`);
    expect(captured).toBe("racy\n");
  });

  it("handles staged changes, subdirectory cwds, HEAD moves, assume-unchanged, skip-worktree, conflicts, and split-index", async () => {
    const f = await fixture();
    const nested = join(f.cwd, "pkg");

    // 1. Changes outside pkg/ must stay out of the snapshot even when staged and edited again.
    await writeFile(join(f.cwd, "a.txt"), "staged-outside\n");
    await f.git("add", "--", "a.txt");
    await writeFile(join(f.cwd, "a.txt"), "unstaged-outside\n");
    await writeFile(join(nested, "c.txt"), "edited-inside\n");
    const stagedIndexBefore = await readFile(join(f.cwd, ".git", "index"));

    const spy = vi.spyOn(hostGitExec, "exec");
    const subdirTree = await f.snapshot(nested, "sub", "t1", "before");
    const reads = spy.mock.calls.filter(([, args]) => args.includes("read-tree"));
    expect(reads).toHaveLength(1);
    expect(reads[0][1]).not.toContain("-u");
    expect(await readFile(join(f.cwd, "a.txt"), "utf8")).toBe("unstaged-outside\n");
    expect(subdirTree).toBe(await referenceTree(nested, f.dir, true));
    expect(await f.git("cat-file", "-p", `${subdirTree}:a.txt`)).toBe("base\n");
    expect(await f.git("cat-file", "-p", `${subdirTree}:pkg/c.txt`)).toBe("edited-inside\n");
    expect(await readFile(join(f.cwd, ".git", "index"))).toEqual(stagedIndexBefore);
    spy.mockRestore();

    // 2. HEAD change via commit and soft reset (index lags behind HEAD).
    await f.git("commit", "-qm", "commit a");
    await f.git("reset", "--soft", "HEAD~1");
    const softResetTree = await f.snapshot(f.cwd, "head-move", "t1", "after");
    expect(softResetTree).toBe(await referenceTree(f.cwd, f.dir, true));
    await f.git("reset", "--hard", "-q", "HEAD");

    // 3. assume-unchanged & skip-worktree edits must still be captured via fresh fallback.
    await f.git("update-index", "--assume-unchanged", "a.txt");
    await f.git("update-index", "--skip-worktree", "b.txt");
    await writeFile(join(f.cwd, "a.txt"), "assumed-edit\n");
    await writeFile(join(f.cwd, "b.txt"), "skipped-edit\n");
    const flaggedTree = await f.snapshot(f.cwd, "flagged", "t1", "after");
    expect(flaggedTree).toBe(await referenceTree(f.cwd, f.dir, true));
    expect(await f.git("cat-file", "-p", `${flaggedTree}:a.txt`)).toBe("assumed-edit\n");
    expect(await f.git("cat-file", "-p", `${flaggedTree}:b.txt`)).toBe("skipped-edit\n");
    await f.git("update-index", "--no-assume-unchanged", "a.txt");
    await f.git("update-index", "--no-skip-worktree", "b.txt");
    await f.git("checkout", "--", "a.txt", "b.txt");

    // 4. Split-index fallback preserves exact tree and leaves split index intact.
    await f.git("config", "index.skipHash", "false");
    await f.git("config", "core.splitIndex", "true");
    await f.git("update-index", "--split-index");
    await writeFile(join(f.cwd, "a.txt"), "split-edit\n");
    const splitIndexBefore = await readFile(join(f.cwd, ".git", "index"));
    const splitTree = await f.snapshot(f.cwd, "split", "t1", "after");
    expect(splitTree).toBe(await referenceTree(f.cwd, f.dir, true));
    expect(await readFile(join(f.cwd, ".git", "index"))).toEqual(splitIndexBefore);
    await f.git("config", "core.splitIndex", "false");
    await f.git("update-index", "--no-split-index");
    await f.git("checkout", "--", "a.txt");

    // 5. Merge conflict fallback (unmerged stages in index).
    await f.git("checkout", "-qb", "side");
    await writeFile(join(f.cwd, "a.txt"), "side\n");
    await f.git("commit", "-qam", "side");
    await f.git("checkout", "-q", "-");
    await writeFile(join(f.cwd, "a.txt"), "main-edit\n");
    await f.git("commit", "-qam", "main-edit");
    await f.git("merge", "side").catch(() => undefined);
    const conflictTree = await f.snapshot(f.cwd, "conflict", "t1", "after");
    expect(conflictTree).toBe(await referenceTree(f.cwd, f.dir, true));
  });

  it("handles unborn HEAD, linked worktrees, per-worktree sparse checkouts, and Host storage exclusions", async () => {
    // 1. Unborn HEAD (empty and non-empty), skipping read-tree --empty.
    const unborn = await fixture({ empty: true });
    const spy = vi.spyOn(hostGitExec, "exec");
    const emptyTree = await unborn.snapshot(unborn.cwd, "unborn", "t1", "before");
    expect(emptyTree).toBe("4b825dc642cb6eb9a060e54bf8d69288fbee4904");
    expect(spy.mock.calls.some(([, args]) => args.includes("read-tree"))).toBe(false);
    spy.mockRestore();

    await writeFile(join(unborn.cwd, "fresh.txt"), "hello\n");
    const unbornTree = await unborn.snapshot(unborn.cwd, "unborn", "t1", "after");
    expect(unbornTree).toBe(await referenceTree(unborn.cwd, unborn.dir, false));

    // 2. Linked worktree + worktree-specific sparseCheckout config.
    const f = await fixture();
    const wt = join(f.dir, "wt");
    await f.git("worktree", "add", "-q", wt, "-b", "wt-branch");
    await writeFile(join(wt, "a.txt"), "worktree-edit\n");
    const wtIndexPath = (
      await exec("git", ["rev-parse", "--git-path", "index"], {
        cwd: wt,
        encoding: "utf8",
        windowsHide: true,
      })
    ).stdout.trim();
    const wtIndexBefore = await readFile(wtIndexPath);
    const wtTree = await f.snapshot(wt, "wt-session", "t1", "after");
    expect(wtTree).toBe(await referenceTree(wt, f.dir, true));
    expect(await readFile(wtIndexPath)).toEqual(wtIndexBefore);

    // Per-worktree sparseCheckout rejects only the sparse worktree, not main.
    await f.git("config", "extensions.worktreeConfig", "true");
    await exec("git", ["config", "--worktree", "core.sparseCheckout", "true"], {
      cwd: wt,
      windowsHide: true,
    });
    await expect(f.snapshot(wt, "wt-session", "t2", "before")).rejects.toThrow("sparse");
    const mainTree = await f.snapshot(f.cwd, "main-session", "t1", "before");
    expect(mainTree).toBe(await referenceTree(f.cwd, f.dir, true));

    // Valueless boolean key in .git/config is also treated as sparse=true.
    await appendFile(join(f.cwd, ".git", "config"), "\n[core]\n\tsparseCheckout\n");
    await expect(f.snapshot(f.cwd, "main-session", "t2", "before")).rejects.toThrow("sparse");

    // 3. Host storage exclusions and host-owned checkout root.
    const hostDir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-snap-host-")));
    roots.push(hostDir);
    const repo = await initRepo(hostDir);
    const secretDb = join(repo.cwd, "host.db");
    const attachDir = join(repo.cwd, "attachments");
    await mkdir(attachDir, { recursive: true });
    await writeFile(secretDb, "db-bytes\n");
    await writeFile(join(attachDir, "blob.bin"), "blob-bytes\n");
    await writeFile(join(repo.cwd, "visible.txt"), "visible\n");

    const hostCheckpoints = new HostCheckpoints(
      join(repo.cwd, "checkpoints"),
      undefined,
      async () => {},
      [secretDb, attachDir],
    ) as unknown as SnapshotHandle;
    const excludedTree = await hostCheckpoints.snapshot(repo.cwd, "host", "t1", "after");
    expect(excludedTree).toBe(
      await referenceTree(repo.cwd, hostDir, true, ["checkpoints", "host.db", "attachments"]),
    );
    const listed = (await repo.git("ls-tree", "-r", "--name-only", excludedTree))
      .split("\n")
      .filter(Boolean);
    expect(listed).toContain("visible.txt");
    expect(listed).not.toContain("host.db");
    expect(listed.some((p) => p.startsWith("attachments/") || p.startsWith("checkpoints/"))).toBe(
      false,
    );

    // Checkout root itself inside Host storage adds nothing (matches HEAD tree).
    const rootOwnedCheckpoints = new HostCheckpoints(
      join(hostDir, "store"),
      undefined,
      async () => {},
      [repo.cwd],
    ) as unknown as SnapshotHandle;
    const rootOwnedTree = await rootOwnedCheckpoints.snapshot(repo.cwd, "owned", "t1", "after");
    expect(rootOwnedTree).toBe((await repo.git("rev-parse", "HEAD^{tree}")).trim());
  });
});
