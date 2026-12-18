import { execFileAsync as exec } from "../../src/shared/lib/processExecution.node";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostGitExec } from "../git/git-exec-pool";
import { resolveGitHeadFast, resolveGitToplevelFast } from "./checkpoint-git-root";
import { HostCheckpoints } from "./checkpoints";
import * as manifestIndex from "./manifest-index";

const roots: string[] = [];
if (process.platform === "win32") vi.setConfig({ testTimeout: 90_000 });

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

async function initRepo(cwd: string) {
  await mkdir(cwd, { recursive: true });
  const git = async (...args: string[]) =>
    String((await exec("git", args, { cwd, encoding: "utf8", windowsHide: true })).stdout);
  await git("init", "-q");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await git("config", "core.autocrlf", "false");
  await writeFile(join(cwd, "a.txt"), "base\n");
  await git("add", "--", "a.txt");
  await git("commit", "-qm", "base");
  return git;
}

describe("resolveGitToplevelFast", () => {
  it("resolves standard repositories, subdirectories, linked worktrees and non-git folders without Git", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-git-root-")));
    roots.push(dir);
    const nonGit = join(dir, "plain");
    await mkdir(nonGit);
    expect(await resolveGitToplevelFast(nonGit)).toEqual({ kind: "none" });

    const repo = join(dir, "repo");
    const git = await initRepo(repo);
    const nested = join(repo, "packages", "app");
    await mkdir(nested, { recursive: true });

    expect(await resolveGitToplevelFast(repo)).toEqual({ kind: "root", root: repo });
    expect(await resolveGitToplevelFast(nested)).toEqual({ kind: "root", root: repo });

    const worktree = join(dir, "wt-feature");
    await git("worktree", "add", "-q", "-b", "feature", worktree);
    const worktreeSub = join(worktree, "src", "nested");
    await mkdir(worktreeSub, { recursive: true });

    expect(await resolveGitToplevelFast(worktree)).toEqual({ kind: "root", root: worktree });
    expect(await resolveGitToplevelFast(worktreeSub)).toEqual({ kind: "root", root: worktree });

    // resolveGitHeadFast matches authoritative HEAD across root, subdirectory, worktree, and detached HEAD.
    const repoHead = (await git("rev-parse", "HEAD")).trim();
    const wtHead = (
      await exec("git", ["rev-parse", "HEAD"], {
        cwd: worktree,
        encoding: "utf8",
        windowsHide: true,
      })
    ).stdout.trim();
    expect(await resolveGitHeadFast(nonGit)).toBeUndefined();
    expect(await resolveGitHeadFast(repo)).toBe(repoHead);
    expect(await resolveGitHeadFast(nested)).toBe(repoHead);
    expect(await resolveGitHeadFast(worktree)).toBe(wtHead);
    expect(await resolveGitHeadFast(worktreeSub)).toBe(wtHead);

    await exec("git", ["checkout", "-q", "--detach", "HEAD"], { cwd: worktree, windowsHide: true });
    expect(await resolveGitHeadFast(worktree)).toBe(wtHead);

    // Packed-only refs, unborn repos, and ownership/config env overrides fall back to undefined.
    await git("pack-refs", "--all", "--prune");
    expect(await resolveGitHeadFast(repo)).toBeUndefined();
    const unborn = join(dir, "unborn");
    await mkdir(unborn);
    await exec("git", ["init", "-q"], { cwd: unborn, windowsHide: true });
    expect(await resolveGitHeadFast(unborn)).toBeUndefined();
    vi.stubEnv("GIT_TEST_ASSUME_DIFFERENT_OWNER", "1");
    expect(await resolveGitHeadFast(worktree)).toBeUndefined();
    vi.unstubAllEnvs();
  });

  it("falls back to Git for non-standard layouts, env overrides, bare/worktree config, includes and symlink/junction .git", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-git-root-edge-")));
    roots.push(dir);

    // 1. Inside .git/
    const repo = join(dir, "repo");
    await initRepo(repo);
    expect(await resolveGitToplevelFast(join(repo, ".git"))).toEqual({ kind: "fallback" });
    expect(await resolveGitToplevelFast(join(repo, ".git", "hooks"))).toEqual({
      kind: "fallback",
    });

    // 2. Environment overrides
    for (const envVar of ["GIT_DIR", "GIT_WORK_TREE", "GIT_CEILING_DIRECTORIES"]) {
      vi.stubEnv(envVar, dir);
      expect(await resolveGitToplevelFast(repo)).toEqual({ kind: "fallback" });
      vi.unstubAllEnvs();
    }

    // 3. core.worktree and [include] / [includeIf]
    const withWorktree = join(dir, "with-worktree");
    await initRepo(withWorktree);
    await writeFile(
      join(withWorktree, ".git", "config"),
      (await readFile(join(withWorktree, ".git", "config"), "utf8")) +
        "\nworktree = ../elsewhere\n",
    );
    expect(await resolveGitToplevelFast(withWorktree)).toEqual({ kind: "fallback" });

    const withInclude = join(dir, "with-include");
    await initRepo(withInclude);
    await writeFile(
      join(withInclude, ".git", "config"),
      (await readFile(join(withInclude, ".git", "config"), "utf8")) +
        '\n[includeIf "gitdir:./"]\n\tpath = extra.inc\n',
    );
    expect(await resolveGitToplevelFast(withInclude)).toEqual({ kind: "fallback" });

    // 4. core.bare = true
    const bareFlag = join(dir, "bare-flag");
    await initRepo(bareFlag);
    const bareConfig = (await readFile(join(bareFlag, ".git", "config"), "utf8")).replace(
      /bare\s*=\s*false/i,
      "bare = true",
    );
    await writeFile(join(bareFlag, ".git", "config"), bareConfig);
    expect(await resolveGitToplevelFast(bareFlag)).toEqual({ kind: "fallback" });

    // 5. Symlink or NTFS junction .git
    const realGitDir = join(dir, "external-git");
    const linkedRepo = join(dir, "linked-dotgit");
    await initRepo(linkedRepo);
    await mkdir(realGitDir);
    await writeFile(join(realGitDir, "HEAD"), "ref: refs/heads/main\n");
    await writeFile(join(realGitDir, "config"), "[core]\n\tbare = false\n");
    await rm(join(linkedRepo, ".git"), { recursive: true, force: true });
    await symlink(
      realGitDir,
      join(linkedRepo, ".git"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(await resolveGitToplevelFast(linkedRepo)).toEqual({ kind: "fallback" });

    // 6. Corrupt / multi-line gitfile and missing HEAD
    const corruptGitfile = join(dir, "corrupt-gitfile");
    await mkdir(corruptGitfile);
    await writeFile(join(corruptGitfile, ".git"), "gitdir: ../repo/.git\nextra line\n");
    expect(await resolveGitToplevelFast(corruptGitfile)).toEqual({ kind: "fallback" });

    const missingHead = join(dir, "missing-head");
    await initRepo(missingHead);
    await rm(join(missingHead, ".git", "HEAD"), { force: true });
    expect(await resolveGitToplevelFast(missingHead)).toEqual({ kind: "fallback" });

    // 7. Linked worktree with worktree override in config.worktree
    const wtBase = join(dir, "wt-base");
    const wtGit = await initRepo(wtBase);
    const wtDir = join(dir, "wt-custom");
    await wtGit("worktree", "add", "-q", "-b", "custom", wtDir);
    const gitfile = (await readFile(join(wtDir, ".git"), "utf8")).trim().replace(/^gitdir:\s*/, "");
    await writeFile(
      join(resolve(wtDir, gitfile), "config.worktree"),
      "[core]\n\tworktree = ../other\n",
    );
    expect(await resolveGitToplevelFast(wtDir)).toEqual({ kind: "fallback" });
  });
});

describe("cold checkpoint status startup I/O and safety", () => {
  it("avoids git rev-parse --show-toplevel, unnecessary persisted-index fsyncs, and duplicate lease scans on cold status", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-cold-status-")));
    roots.push(dir);
    const repo = join(dir, "repo");
    const git = await initRepo(repo);
    const worktree = join(dir, "wt");
    await git("worktree", "add", "-q", "-b", "wt-branch", worktree);
    const storeRoot = join(dir, "checkpoints");

    // Seed two checkpoints (repo + linked worktree) and warm the persisted active index.
    const setup = new HostCheckpoints(storeRoot, undefined, async () => {});
    try {
      await setup.begin("sess-repo", repo, "t1");
      await writeFile(join(repo, "a.txt"), "edited repo\n");
      await setup.finish("sess-repo", repo, "t1");

      await setup.begin("sess-wt", worktree, "t1");
      await writeFile(join(worktree, "a.txt"), "edited wt\n");
      await setup.finish("sess-wt", worktree, "t1");

      // Warm .active-index/index.json via one full scan.
      await setup.status("sess-repo", repo);
    } finally {
      setup.close();
    }

    // Fresh cold instance simulating Host startup.
    const cold = new HostCheckpoints(storeRoot, undefined, async () => {});
    const gitArgs: string[][] = [];
    const origExec = hostGitExec.exec.bind(hostGitExec);
    const execSpy = vi.spyOn(hostGitExec, "exec").mockImplementation((file, args, options) => {
      gitArgs.push([...args]);
      return origExec(file, args, options as never) as never;
    });
    const writeIndexSpy = vi.spyOn(manifestIndex, "writePersistedActiveIndex");
    const leases = (
      cold as unknown as {
        leases: {
          active: (...a: unknown[]) => Promise<boolean>;
          sessions: (...a: unknown[]) => Promise<string[]>;
        };
      }
    ).leases;
    const leaseActiveSpy = vi.spyOn(leases, "active");
    const leaseSessionsSpy = vi.spyOn(leases, "sessions");

    try {
      const repoStatus = await cold.status("sess-repo", repo);
      expect(repoStatus.files).toHaveLength(1);
      expect(repoStatus.files[0]).toMatchObject({
        relative: "a.txt",
        undoable: true,
        additions: 1,
        deletions: 1,
      });

      const wtStatus = await cold.status("sess-wt", worktree);
      expect(wtStatus.files).toHaveLength(1);
      expect(wtStatus.files[0]).toMatchObject({
        relative: "a.txt",
        undoable: true,
      });

      // Neither standard repo nor linked worktree spawned `git rev-parse --show-toplevel`.
      expect(gitArgs.some((args) => args.includes("--show-toplevel"))).toBe(false);
      // Warm persisted index matched disk; no redundant atomic write/fsync occurred.
      expect(writeIndexSpy).not.toHaveBeenCalled();
      // Leases were checked once per status call via leases.active(), never re-scanned via sessions().
      expect(leaseActiveSpy).toHaveBeenCalledTimes(2);
      expect(leaseSessionsSpy).not.toHaveBeenCalled();
    } finally {
      execSpy.mockRestore();
      cold.close();
    }
  });

  it("preserves escaping symlink/junction rejection, dubious ownership refusal, and abort propagation", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-cold-safety-")));
    roots.push(dir);
    const repo = join(dir, "repo");
    const outside = join(dir, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret.txt"), "edited\n");
    const git = await initRepo(repo);
    await mkdir(join(repo, "sub"), { recursive: true });
    await writeFile(join(repo, "sub", "secret.txt"), "base\n");
    await writeFile(join(repo, "sub", "gone.txt"), "gone\n");
    await git("add", "--", "sub");
    await git("commit", "-qm", "add sub");

    const storeRoot = join(dir, "checkpoints");
    const checkpoints = new HostCheckpoints(storeRoot, undefined, async () => {});
    try {
      await checkpoints.begin("s1", repo, "t1");
      await writeFile(join(repo, "sub", "secret.txt"), "edited\n");
      await rm(join(repo, "sub", "gone.txt"));
      await checkpoints.finish("s1", repo, "t1");

      // Replace `sub` with an escaping symlink/junction pointing to `outside` (which has matching bytes!).
      await rm(join(repo, "sub"), { recursive: true, force: true });
      await symlink(outside, join(repo, "sub"), process.platform === "win32" ? "junction" : "dir");

      const escapedStatus = await checkpoints.status("s1", repo);
      const secret = escapedStatus.files.find((f) => f.relative === "sub/secret.txt");
      const gone = escapedStatus.files.find((f) => f.relative === "sub/gone.txt");
      expect(secret?.undoable).toBe(false);
      expect(gone?.undoable).toBe(false);

      // Restore real `sub` directory, then simulate dubious ownership.
      await rm(join(repo, "sub"), { recursive: true, force: true });
      await mkdir(join(repo, "sub"), { recursive: true });
      await writeFile(join(repo, "sub", "secret.txt"), "edited\n");
      const trustedStatus = await checkpoints.status("s1", repo);
      expect(trustedStatus.files.find((f) => f.relative === "sub/secret.txt")?.undoable).toBe(true);

      const globalConfig = join(dir, "empty-gitconfig");
      await writeFile(globalConfig, "");
      vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
      vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
      vi.stubEnv("GIT_CONFIG_COUNT", "0");
      vi.stubEnv("GIT_TEST_ASSUME_DIFFERENT_OWNER", "1");

      const untrustedStatus = await checkpoints.status("s1", repo);
      expect(untrustedStatus.files.every((f) => !f.undoable)).toBe(true);
      await expect(
        checkpoints.change("s1", repo, "sub/secret.txt", true, untrustedStatus.expectedCheckpoint),
      ).rejects.toThrow("Cannot safely undo");
      vi.unstubAllEnvs();

      // Aborting while HEAD lookup is pending rejects with the abort reason rather than treating HEAD as null.
      const controller = new AbortController();
      const origExec = hostGitExec.exec.bind(hostGitExec);
      const execSpy = vi.spyOn(hostGitExec, "exec").mockImplementation((file, args, options) => {
        if (args.includes("HEAD")) {
          controller.abort(new Error("Status caller aborted"));
        }
        return origExec(file, args, options as never) as never;
      });
      try {
        await expect(checkpoints.status("s1", repo, undefined, controller.signal)).rejects.toThrow(
          "Status caller aborted",
        );
      } finally {
        execSpy.mockRestore();
      }
    } finally {
      checkpoints.close();
    }
  });
});
