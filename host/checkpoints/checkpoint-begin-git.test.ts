import { execFileAsync as exec } from "../../src/shared/lib/processExecution.node";
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyGitTimings, hostGitExec } from "../git/git-exec-pool";
import { getDefaultLogSink, LogSink, setDefaultLogSink } from "../diagnostics/logger";
import { captureBeginDirtyBaseline, parseGitStatusPorcelainV1 } from "./checkpoint-begin-git";
import { HostCheckpoints } from "./checkpoints";

const roots: string[] = [];
if (process.platform === "win32") vi.setConfig({ testTimeout: 120_000 });
else vi.setConfig({ testTimeout: 60_000 });

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function createRepo(options?: { commit?: boolean; hostOwned?: (cwd: string) => string[] }) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-begin-git-")));
  roots.push(dir);
  const cwd = join(dir, "repo");
  await mkdir(cwd, { recursive: true });
  const git = async (...args: string[]) =>
    String((await exec("git", args, { cwd, encoding: "utf8", windowsHide: true })).stdout);
  await git("init", "-q");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await git("config", "core.autocrlf", "false");
  if (options?.commit !== false) {
    await writeFile(join(cwd, "a.txt"), "base-a\n");
    await writeFile(join(cwd, "b.txt"), "base-b\n");
    await git("add", "--", "a.txt", "b.txt");
    await git("commit", "-qm", "base");
  }
  const storeRoot = join(dir, "checkpoints");
  const checkpoints = new HostCheckpoints(
    storeRoot,
    undefined,
    async () => {},
    options?.hostOwned ? options.hostOwned(cwd) : [],
  );
  const readManifest = async (session: string) =>
    JSON.parse(await readFile(join(storeRoot, session, "manifest.json"), "utf8")) as {
      cwd: string;
      head: string | null;
      error?: string;
      active?: {
        id: string;
        tree: string;
        dirty: Record<string, string>;
        modes?: Record<string, number>;
        partial?: { reason: string; base: string | null };
      };
    };
  return { dir, cwd, git, storeRoot, checkpoints, readManifest };
}

async function writeBatch(folder: string, prefix: string, count: number, content = "x\n") {
  await mkdir(folder, { recursive: true });
  for (let offset = 0; offset < count; offset += 100) {
    await Promise.all(
      Array.from({ length: Math.min(100, count - offset) }, (_, i) =>
        writeFile(join(folder, `${prefix}${String(offset + i).padStart(5, "0")}.txt`), content),
      ),
    );
  }
}

async function createEscapeLink(linkPath: string, targetDir: string) {
  if (process.platform === "win32") {
    await exec("cmd.exe", ["/d", "/c", "mklink", "/J", linkPath, targetDir], { windowsHide: true });
  } else {
    await symlink(targetDir, linkPath, "dir");
  }
}

describe("checkpoint begin() git discovery and dirty baseline capture", () => {
  it("discovers dirty, staged, and untracked files in a single git status process without redundant scans", async () => {
    const f = await createRepo();
    // Seed a realistic fixture: 200 tracked files, 100 modified, 50 staged, 150 untracked.
    await writeBatch(join(f.cwd, "src"), "mod", 200, "initial-content\n".repeat(16));
    await f.git("add", "--", "src");
    await f.git("commit", "-qm", "seed");
    for (let i = 0; i < 100; i++) {
      await writeFile(
        join(f.cwd, "src", `mod${String(i).padStart(5, "0")}.txt`),
        `unstaged-${i}\n`,
      );
    }
    for (let i = 100; i < 150; i++) {
      const rel = `src/mod${String(i).padStart(5, "0")}.txt`;
      await writeFile(join(f.cwd, rel), `staged-${i}\n`);
      await f.git("add", "--", rel);
    }
    await writeBatch(join(f.cwd, "untracked"), "u", 150, "untracked-content\n");

    const gitCalls: string[][] = [];
    const spy = vi.spyOn(hostGitExec, "exec").mockImplementation(function (
      this: typeof hostGitExec,
      file,
      args,
      options,
    ) {
      if (file === "git") gitCalls.push([...args]);
      return Object.getPrototypeOf(hostGitExec).exec.call(this, file, args, options);
    });

    const t0 = performance.now();
    await f.checkpoints.begin("bench", f.cwd, "turn-1");
    const elapsedMs = performance.now() - t0;
    spy.mockRestore();

    // Count Git calls across the entire begin() (both fileHistory.begin() and HostCheckpoints.begin()).
    const subcommandOf = (args: string[]) => args.find((a) => !a.startsWith("-"));
    const discoveryCalls = gitCalls.filter((args) => {
      const sub = subcommandOf(args);
      return (
        sub === "diff" || sub === "status" || (sub === "ls-files" && args.includes("--others"))
      );
    });
    const revParseCalls = gitCalls.filter((args) => subcommandOf(args) === "rev-parse");
    const lsFilesCalls = gitCalls.filter((args) => subcommandOf(args) === "ls-files");
    console.info(
      JSON.stringify({
        beginFixture: "200-tracked-100-mod-50-staged-150-untracked",
        beginElapsedMs: Math.round(elapsedMs),
        totalGitCalls: gitCalls.length,
        discoveryCalls: discoveryCalls.map((a) => a.join(" ")),
      }),
    );

    const manifest = await f.readManifest("bench");
    expect(Object.keys(manifest.active!.dirty)).toHaveLength(300);
    expect(discoveryCalls).toHaveLength(1);
    expect(discoveryCalls[0]).toContain("status");
    expect(lsFilesCalls).toHaveLength(0);
    expect(revParseCalls).toHaveLength(0);
    expect(gitCalls.some((args) => args.includes("--show-prefix"))).toBe(false);
  });

  it("preserves exact bytes on staged+unstaged cancel without mutating .git/index", async () => {
    const f = await createRepo();
    await writeFile(join(f.cwd, ".gitattributes"), "a.txt text eol=lf\n");
    await f.git("add", "--", ".gitattributes");
    await f.git("commit", "-qm", "attrs");

    // Stage a change, then revert worktree to HEAD's logical content but with CRLF raw bytes.
    await writeFile(join(f.cwd, "a.txt"), "staged-change\n");
    await f.git("add", "--", "a.txt");
    const diskBytes = "base-a\r\n";
    await writeFile(join(f.cwd, "a.txt"), diskBytes);
    const indexBefore = await readFile(join(f.cwd, ".git", "index"));

    await f.checkpoints.begin("cancel", f.cwd, "turn-1");
    const manifest = await f.readManifest("cancel");
    expect(Buffer.from(manifest.active!.dirty["a.txt"], "base64").toString("utf8")).toBe(diskBytes);

    await writeFile(join(f.cwd, "a.txt"), "agent-edit\n");
    await f.checkpoints.finish("cancel", f.cwd, "turn-1");
    expect((await f.checkpoints.fileDiff("cancel", f.cwd, "a.txt")).original).toBe(diskBytes);
    await f.checkpoints.change("cancel", f.cwd, "a.txt", true);
    expect(await readFile(join(f.cwd, "a.txt"), "utf8")).toBe(diskBytes);
    expect(await readFile(join(f.cwd, ".git", "index"))).toEqual(indexBefore);
  });

  it("handles staged and unstaged renames even when repo config enables copies and hides untracked files", async () => {
    const f = await createRepo();
    await f.git("config", "status.renames", "copies");
    await f.git("config", "diff.renames", "copies");
    await f.git("config", "status.showUntrackedFiles", "no");

    // Staged rename a.txt -> moved.txt, plus brand new file recreated at a.txt.
    await f.git("mv", "a.txt", "moved.txt");
    await writeFile(join(f.cwd, "a.txt"), "recreated-a\n");
    // Unstaged rename b.txt -> b-renamed.txt.
    await rm(join(f.cwd, "b.txt"));
    await writeFile(join(f.cwd, "b-renamed.txt"), "base-b\n");

    await f.checkpoints.begin("renames", f.cwd, "turn-1");
    const manifest = await f.readManifest("renames");
    expect(Object.keys(manifest.active!.dirty).sort()).toEqual([
      "a.txt",
      "b-renamed.txt",
      "moved.txt",
    ]);
    expect(Buffer.from(manifest.active!.dirty["a.txt"], "base64").toString("utf8")).toBe(
      "recreated-a\n",
    );
    expect(Buffer.from(manifest.active!.dirty["moved.txt"], "base64").toString("utf8")).toBe(
      "base-a\n",
    );
    expect(Buffer.from(manifest.active!.dirty["b-renamed.txt"], "base64").toString("utf8")).toBe(
      "base-b\n",
    );
  });

  it("excludes gitignored files while still capturing modified tracked files matching ignore rules", async () => {
    const f = await createRepo();
    await writeFile(join(f.cwd, ".gitignore"), "ignored.log\nignored-dir/\na.txt\n");
    await writeFile(join(f.cwd, ".git", "info", "exclude"), "local-secret.txt\n");
    await writeFile(join(f.cwd, "ignored.log"), "ignore-me\n");
    await mkdir(join(f.cwd, "ignored-dir"));
    await writeFile(join(f.cwd, "ignored-dir", "deep.txt"), "ignore-deep\n");
    await writeFile(join(f.cwd, "local-secret.txt"), "secret\n");
    await writeFile(join(f.cwd, "a.txt"), "tracked-modified\n");

    await f.checkpoints.begin("ignored", f.cwd, "turn-1");
    const manifest = await f.readManifest("ignored");
    expect(Object.keys(manifest.active!.dirty).sort()).toEqual([".gitignore", "a.txt"]);
    expect(Buffer.from(manifest.active!.dirty["a.txt"], "base64").toString("utf8")).toBe(
      "tracked-modified\n",
    );
  });

  it("captures staged, staged+modified, intent-to-add, and untracked files in an unborn repository", async () => {
    const f = await createRepo({ commit: false });
    await writeFile(join(f.cwd, ".gitignore"), "skip.tmp\n");
    await writeFile(join(f.cwd, "skip.tmp"), "ignored\n");
    await writeFile(join(f.cwd, "staged.txt"), "staged\n");
    await f.git("add", "--", "staged.txt");
    await writeFile(join(f.cwd, "staged-mod.txt"), "v1\n");
    await f.git("add", "--", "staged-mod.txt");
    await writeFile(join(f.cwd, "staged-mod.txt"), "v2\n");
    await writeFile(join(f.cwd, "staged-del.txt"), "gone\n");
    await f.git("add", "--", "staged-del.txt");
    await rm(join(f.cwd, "staged-del.txt"));
    await writeFile(join(f.cwd, "intent.txt"), "intent\n");
    await f.git("add", "-N", "--", "intent.txt");
    await writeFile(join(f.cwd, "untracked.txt"), "untracked\n");

    await f.checkpoints.begin("unborn", f.cwd, "turn-1");
    const manifest = await f.readManifest("unborn");
    expect(manifest.head).toBeNull();
    expect(Object.keys(manifest.active!.dirty).sort()).toEqual([
      ".gitignore",
      "intent.txt",
      "staged-mod.txt",
      "staged.txt",
      "untracked.txt",
    ]);
    expect(Buffer.from(manifest.active!.dirty["staged-mod.txt"], "base64").toString("utf8")).toBe(
      "v2\n",
    );
    expect(Buffer.from(manifest.active!.dirty["intent.txt"], "base64").toString("utf8")).toBe(
      "intent\n",
    );
  });

  it("scopes nested projects and wildcard-named subdirectories without leaking sibling prefixes", async () => {
    const f = await createRepo();
    const pkg = join(f.cwd, "pkg");
    const pkg2 = join(f.cwd, "pkg2");
    const bracket = join(f.cwd, "[ab]");
    await mkdir(pkg);
    await mkdir(pkg2);
    await mkdir(bracket);
    await writeFile(join(pkg, "tracked.txt"), "pkg-base\n");
    await writeFile(join(pkg2, "other.txt"), "pkg2-base\n");
    await writeFile(join(bracket, "wild.txt"), "wild-base\n");
    await f.git("add", "--", "pkg", "pkg2", "[ab]");
    await f.git("commit", "-qm", "nested");

    // Dirty root, sibling pkg2, pkg (staged+unstaged cancel + untracked), and [ab].
    await writeFile(join(f.cwd, "a.txt"), "root-dirty\n");
    await writeFile(join(pkg2, "other.txt"), "pkg2-dirty\n");
    await writeFile(join(pkg, "tracked.txt"), "pkg-staged\n");
    await f.git("add", "--", "pkg/tracked.txt");
    await writeFile(join(pkg, "tracked.txt"), "pkg-base\r\n");
    await writeFile(join(pkg, "fresh.txt"), "pkg-fresh\n");
    await writeFile(join(bracket, "wild.txt"), "wild-dirty\n");

    await f.checkpoints.begin("nested-pkg", pkg, "turn-1");
    const pkgManifest = await f.readManifest("nested-pkg");
    expect(Object.keys(pkgManifest.active!.dirty).sort()).toEqual(["fresh.txt", "tracked.txt"]);
    expect(Buffer.from(pkgManifest.active!.dirty["tracked.txt"], "base64").toString("utf8")).toBe(
      "pkg-base\r\n",
    );

    await f.checkpoints.begin("nested-bracket", bracket, "turn-1");
    const bracketManifest = await f.readManifest("nested-bracket");
    expect(Object.keys(bracketManifest.active!.dirty)).toEqual(["wild.txt"]);
    expect(Buffer.from(bracketManifest.active!.dirty["wild.txt"], "base64").toString("utf8")).toBe(
      "wild-dirty\n",
    );
  });

  it("rejects escaping junction/symlink ancestors while leniently skipping internal symlinks and host-owned storage", async () => {
    const f = await createRepo({
      hostOwned: (cwd) => [
        join(cwd, "host.db"),
        join(cwd, "host.db-shm"),
        join(cwd, "attachments"),
      ],
    });
    const outside = join(f.dir, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret.txt"), "outside-secret\n");

    // Host-owned files must be ignored during begin().
    await mkdir(join(f.cwd, "attachments"));
    await writeFile(join(f.cwd, "host.db"), "db\n");
    await writeFile(join(f.cwd, "host.db-shm"), "shm\n");
    await writeFile(join(f.cwd, "attachments", "blob"), "blob\n");
    await writeFile(join(f.cwd, "a.txt"), "dirty-a\n");

    await f.checkpoints.begin("safe", f.cwd, "turn-1");
    const safeManifest = await f.readManifest("safe");
    expect(Object.keys(safeManifest.active!.dirty)).toEqual(["a.txt"]);
    await f.checkpoints.finish("safe", f.cwd, "turn-1");

    // Escaping directory symlink/junction containing a dirty file must fail closed.
    const escapeDir = join(f.cwd, "escape");
    await createEscapeLink(escapeDir, outside);
    await expect(f.checkpoints.begin("escape-session", f.cwd, "turn-1")).rejects.toThrow(
      /outside/i,
    );
  });

  it("preserves exact binary bytes, modes, and 8 MB / 64 MB / 2,000 file baseline quotas", async () => {
    const f = await createRepo();
    const binary = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff, 0x0d, 0x0a, 0x61]);
    await writeFile(join(f.cwd, "bin.dat"), binary);
    if (process.platform !== "win32") {
      await chmod(join(f.cwd, "bin.dat"), 0o755);
    }
    // One file > 8 MB (per-file cap) should degrade to partial without failing begin().
    await writeFile(join(f.cwd, "01-over-8mb.bin"), Buffer.alloc(9 * 1024 * 1024, 0x41));
    await writeFile(join(f.cwd, "a.txt"), "after-large\n");

    await f.checkpoints.begin("limits-8mb", f.cwd, "turn-1");
    const m8 = await f.readManifest("limits-8mb");
    expect(m8.active!.partial?.reason).toContain("8 MB checkpoint limit");
    expect(m8.active!.dirty["01-over-8mb.bin"]).toBeUndefined();
    expect(Buffer.from(m8.active!.dirty["bin.dat"], "base64")).toEqual(binary);
    expect(Buffer.from(m8.active!.dirty["a.txt"], "base64").toString("utf8")).toBe("after-large\n");
    if (process.platform !== "win32") {
      expect(m8.active!.modes!["bin.dat"] & 0o111).not.toBe(0);
    }
    await f.checkpoints.finish("limits-8mb", f.cwd, "turn-1");

    // 64 MB cumulative baseline cap: 7 files of 7.5 MB each (~10 MB base64 each = 70 MB > 64 MB)
    // skips the 7th file with continue, and STILL captures a small trailing file z-small.txt.
    await rm(join(f.cwd, "01-over-8mb.bin"));
    await rm(join(f.cwd, "bin.dat"));
    const chunk = Buffer.alloc(Math.floor(7.5 * 1024 * 1024), 0x42);
    for (let i = 0; i < 7; i++) {
      await writeFile(join(f.cwd, `m-${i}.bin`), chunk);
    }
    await writeFile(join(f.cwd, "z-small.txt"), "fits-after-cap\n");

    await f.checkpoints.begin("limits-64mb", f.cwd, "turn-1");
    const m64 = await f.readManifest("limits-64mb");
    expect(m64.active!.partial?.reason).toContain("64 MB baseline limit");
    expect(m64.active!.dirty["m-0.bin"]).toBeDefined();
    expect(m64.active!.dirty["m-6.bin"]).toBeUndefined();
    expect(Buffer.from(m64.active!.dirty["z-small.txt"], "base64").toString("utf8")).toBe(
      "fits-after-cap\n",
    );
  });

  it("captures worktree bytes for UD merge conflicts and submodule-replaced-by-file typechanges", async () => {
    const f = await createRepo();
    // Create a branch that modifies a.txt and another that deletes a.txt -> UD conflict on merge.
    await f.git("checkout", "-qb", "side");
    await f.git("rm", "-q", "a.txt");
    await f.git("commit", "-qm", "delete a");
    await f.git("checkout", "-q", "-");
    await writeFile(join(f.cwd, "a.txt"), "ours-conflict-content\n");
    await f.git("add", "--", "a.txt");
    await f.git("commit", "-qm", "modify a");
    await f.git("merge", "side").catch(() => undefined);

    // Also add a tracked gitlink and replace it on disk with a regular file.
    const sub = join(f.dir, "sub");
    await mkdir(sub);
    const subGit = async (...args: string[]) =>
      String((await exec("git", args, { cwd: sub, encoding: "utf8", windowsHide: true })).stdout);
    await subGit("init", "-q");
    await writeFile(join(sub, "s.txt"), "s\n");
    await subGit("add", "s.txt");
    await subGit("-c", "user.email=t@e.invalid", "-c", "user.name=T", "commit", "-qm", "s");
    const subSha = (await subGit("rev-parse", "HEAD")).trim();
    await f.git("update-index", "--add", "--cacheinfo", `160000,${subSha},mysub`);
    await writeFile(join(f.cwd, "mysub"), "submodule-now-file\n");

    await f.checkpoints.begin("conflict-sub", f.cwd, "turn-1");
    const manifest = await f.readManifest("conflict-sub");
    expect(Buffer.from(manifest.active!.dirty["a.txt"], "base64").toString("utf8")).toBe(
      "ours-conflict-content\n",
    );
    expect(Buffer.from(manifest.active!.dirty["mysub"], "base64").toString("utf8")).toBe(
      "submodule-now-file\n",
    );
  });

  it("enforces exact maxFiles boundary without spuriously setting partial at the exact limit", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-begin-quota-")));
    roots.push(dir);
    await writeFile(join(dir, "f1.txt"), "1");
    await writeFile(join(dir, "f2.txt"), "2");
    await writeFile(join(dir, "f3.txt"), "3");

    const exact = await captureBeginDirtyBaseline({
      cwd: dir,
      paths: ["f1.txt", "f2.txt"],
      maxFiles: 2,
      maxBytes: 1024,
      maxBaselineBytes: 1024,
      isHostOwned: async () => false,
    });
    expect(exact.reason).toBeUndefined();
    expect(Object.keys(exact.dirty)).toEqual(["f1.txt", "f2.txt"]);

    const over = await captureBeginDirtyBaseline({
      cwd: dir,
      paths: ["f1.txt", "f2.txt", "f3.txt"],
      maxFiles: 2,
      maxBytes: 1024,
      maxBaselineBytes: 1024,
      isHostOwned: async () => false,
    });
    expect(over.reason).toContain("more than 2 files");
    expect(Object.keys(over.dirty)).toEqual(["f1.txt", "f2.txt"]);
  });

  it("parses porcelain v1 -z records with special paths, duplicates, defensive renames, and nested prefixes", () => {
    const raw = [
      " M  leading-space.txt",
      "?? line1\nline2.txt",
      "D  dup.txt",
      "?? dup.txt",
      "R  moved-to.txt",
      "moved-from.txt",
      "!! ignored.txt",
      " M Şehir/file.txt",
      "",
    ].join("\0");
    expect(parseGitStatusPorcelainV1(raw, "", false)).toEqual([
      " leading-space.txt",
      "line1\nline2.txt",
      "dup.txt",
      "moved-to.txt",
      "Şehir/file.txt",
    ]);

    const nestedRaw = [" M pkg/a.txt", " M pkg2/b.txt", " M PKG/c.txt", "?? root.txt", ""].join(
      "\0",
    );
    expect(parseGitStatusPorcelainV1(nestedRaw, "pkg/", false)).toEqual(["a.txt"]);
    expect(parseGitStatusPorcelainV1(nestedRaw, "pkg/", true)).toEqual(["a.txt", "c.txt"]);
  });

  it("feeds large verified dirty lists to the private index as literal NUL-separated paths", async () => {
    const f = await createRepo();
    try {
      await writeBatch(join(f.cwd, "many"), "new", 201, "new\n");
      // A CRLF file leaves the whole tree to Git.
      await writeFile(join(f.cwd, "[wild] name.txt"), "literal\r\n");
      await writeFile(join(f.cwd, "a.txt"), "edited\n");
      await rm(join(f.cwd, "b.txt"));
      const spy = vi.spyOn(hostGitExec, "exec");
      await f.checkpoints.begin("many", f.cwd, "one");
      const adds = spy.mock.calls.filter(([, args]) => args.includes("add"));
      expect(adds).toHaveLength(1);
      expect(adds[0][1]).toContain("--pathspec-file-nul");
      expect(adds[0][2].input).toContain("[wild] name.txt\0");
      const tree = (await f.readManifest("many")).active!.tree;
      expect(await f.git("show", tree + ":[wild] name.txt")).toBe("literal\r\n");
      expect(await f.git("show", tree + ":a.txt")).toBe("edited\n");
      const names = await f.git("ls-tree", "-r", "-z", "--name-only", tree);
      expect(names.split("\0").filter(Boolean)).toHaveLength(203);
      expect(await f.git("diff", "--cached", "--name-only")).toBe("");
    } finally {
      f.checkpoints.close();
    }
  });

  it("uses clean-repo fast path and skips read-tree after git reset while preserving exact trees and fallback safety", async () => {
    const f = await createRepo();
    const headTree = (await f.git("rev-parse", "HEAD^{tree}")).trim();
    const subcommandOf = (args: string[]) => args.find((a) => !a.startsWith("-"));

    // 1. Completely clean root checkout: reuses HEAD^{tree} directly (no read-tree/add/write-tree).
    const cleanCalls: string[][] = [];
    const spy1 = vi.spyOn(hostGitExec, "exec").mockImplementation(function (
      this: typeof hostGitExec,
      file,
      args,
      options,
    ) {
      if (file === "git") cleanCalls.push([...args]);
      return Object.getPrototypeOf(hostGitExec).exec.call(this, file, args, options);
    });
    await f.checkpoints.begin("clean", f.cwd, "t1");
    spy1.mockRestore();

    const cleanManifest = await f.readManifest("clean");
    expect(cleanManifest.active?.tree).toBe(headTree);
    expect(cleanCalls.some((a) => subcommandOf(a) === "read-tree")).toBe(false);
    expect(cleanCalls.some((a) => subcommandOf(a) === "add")).toBe(false);
    expect(cleanCalls.some((a) => subcommandOf(a) === "write-tree")).toBe(false);
    expect(cleanCalls.some((a) => subcommandOf(a) === "ls-files")).toBe(false);

    await writeFile(join(f.cwd, "a.txt"), "agent-edit\n");
    await f.checkpoints.finish("clean", f.cwd, "t1");
    await f.checkpoints.change("clean", f.cwd, "a.txt", true);
    expect(await readFile(join(f.cwd, "a.txt"), "utf8")).toBe("base-a\n");

    // 2. After `git add` + `git reset` (invalidates cache-tree) with unstaged edit, deletion, and
    // wildcard-named untracked file: skips `read-tree` and uses targeted `add -A -- <paths>`,
    // because a CRLF file leaves the whole tree to Git.
    await writeFile(join(f.cwd, "a.txt"), "unstaged-after-reset\n");
    await f.git("add", "--", "a.txt");
    await f.git("reset", "-q");
    await rm(join(f.cwd, "b.txt"));
    await writeFile(join(f.cwd, "[wild].txt"), "wild\r\n");

    const resetCalls: string[][] = [];
    const spy2 = vi.spyOn(hostGitExec, "exec").mockImplementation(function (
      this: typeof hostGitExec,
      file,
      args,
      options,
    ) {
      if (file === "git") resetCalls.push([...args]);
      return Object.getPrototypeOf(hostGitExec).exec.call(this, file, args, options);
    });
    await f.checkpoints.begin("after-reset", f.cwd, "t1");
    spy2.mockRestore();

    expect(resetCalls.some((a) => subcommandOf(a) === "read-tree")).toBe(false);
    const addCall = resetCalls.find((a) => subcommandOf(a) === "add");
    expect(addCall).toBeDefined();
    expect(addCall).toContain("a.txt");
    expect(addCall).toContain("b.txt");
    expect(addCall).toContain("[wild].txt");

    const resetManifest = await f.readManifest("after-reset");
    expect(await f.git("cat-file", "-p", `${resetManifest.active!.tree}:a.txt`)).toBe(
      "unstaged-after-reset\n",
    );
    expect(await f.git("cat-file", "-p", `${resetManifest.active!.tree}:[wild].txt`)).toBe(
      "wild\r\n",
    );
    await expect(f.git("cat-file", "-e", `${resetManifest.active!.tree}:b.txt`)).rejects.toThrow();

    await writeFile(join(f.cwd, "a.txt"), "agent-after-reset\n");
    await f.checkpoints.finish("after-reset", f.cwd, "t1");
    await f.checkpoints.change("after-reset", f.cwd, "a.txt", true);
    expect(await readFile(join(f.cwd, "a.txt"), "utf8")).toBe("unstaged-after-reset\n");

    // 3. assume-unchanged file modified while status looks clean: must NOT trust clean fast path.
    await f.git("checkout", "-fq", "--", "a.txt", "b.txt");
    await rm(join(f.cwd, "[wild].txt"), { force: true });
    await f.git("update-index", "--assume-unchanged", "a.txt");
    await writeFile(join(f.cwd, "a.txt"), "hidden-assume-edit\n");

    await f.checkpoints.begin("assumed", f.cwd, "t1");
    const assumedManifest = await f.readManifest("assumed");
    expect(assumedManifest.active!.tree).not.toBe(headTree);
    expect(await f.git("cat-file", "-p", `${assumedManifest.active!.tree}:a.txt`)).toBe(
      "hidden-assume-edit\n",
    );
    await f.checkpoints.finish("assumed", f.cwd, "t1");
  });

  it("avoids duplicate manifest load when begin does not wait on overlap and logs begin stage timings", async () => {
    const f = await createRepo();
    await f.checkpoints.begin("reuse-load", f.cwd, "t1");
    await writeFile(join(f.cwd, "a.txt"), "edit-1\n");
    await f.checkpoints.finish("reuse-load", f.cwd, "t1");

    const target = f.checkpoints as unknown as {
      load: (session: string) => Promise<unknown>;
      finishTimings: (timings: Record<string, unknown>, outcome: string) => void;
    };
    const loadSpy = vi.spyOn(target, "load");
    await f.checkpoints.begin("reuse-load", f.cwd, "t2");
    const selfLoads = loadSpy.mock.calls.filter(([session]) => session === "reuse-load");
    expect(selfLoads).toHaveLength(1);
    loadSpy.mockRestore();

    // Verify slow-begin log includes narrow stage attribution without hiding warnings.
    const previous = getDefaultLogSink();
    const sink = new LogSink({ dir: join(f.dir, "logs"), minLevel: "info", mirror: false });
    setDefaultLogSink(sink);
    try {
      target.finishTimings(
        {
          op: "begin",
          startedAt: performance.now() - 2_500,
          fastPath: false,
          sessionQueueMs: 0,
          rootResolveMs: 1,
          overlapQueueMs: 0,
          readMs: 10,
          computeMs: 2_489,
          fileHistoryMs: 300,
          overlapMs: 40,
          baselineMs: 2,
          snapshotMs: 200,
          saveMs: 8,
          git: { ...emptyGitTimings(), commands: 4, launchWaitMs: 900 },
        },
        "ok",
      );
      await sink.flush();
      const output = await readFile(sink.path, "utf8");
      expect(output).toContain("slow checkpoint operation");
      expect(output).toContain("fileHistoryMs=300");
      expect(output).toContain("overlapMs=40");
      expect(output).toContain("baselineMs=2");
      expect(output).toContain("snapshotMs=200");
      expect(output).toContain("saveMs=8");
      expect(output).toContain("gitCommands=4");
      expect(output).toContain("gitLaunchWaitMs=900");
    } finally {
      setDefaultLogSink(previous);
      sink.close();
    }
  });
});
