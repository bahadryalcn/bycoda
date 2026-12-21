import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  active: 0,
  peak: 0,
  args: [] as { args: string[]; options: Record<string, unknown> }[],
}));
vi.mock("../git/git-exec-pool", async (importOriginal) => {
  const original = await importOriginal<typeof import("../git/git-exec-pool")>();
  return {
    ...original,
    hostGitExec: {
      exec: async (file: string, args: string[], options: Record<string, unknown>) => {
        calls.args.push({ args, options });
        calls.active++;
        calls.peak = Math.max(calls.peak, calls.active);
        try {
          return await original.hostGitExec.exec(file, args, options as never);
        } finally {
          calls.active--;
        }
      },
    },
  };
});
const { execFileAsync: exec } = await import("../../src/shared/lib/processExecution.node");
const { HostCheckpoints } = await import("./checkpoints");

const roots: string[] = [];
if (process.platform === "win32") vi.setConfig({ testTimeout: 60_000 });
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

it("bounds git processes for checkpoint status and gives numstat a deadline", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-checkpoint-bound-")));
  roots.push(dir);
  const cwd = join(dir, "repo");
  await mkdir(cwd);
  const git = (...args: string[]) =>
    exec("git", args, { cwd, encoding: "utf8", windowsHide: true });
  await git("init", "-q");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await git("config", "core.autocrlf", "false");
  const names = Array.from({ length: 24 }, (_, index) => `file-${index}.txt`);
  for (const name of names) await writeFile(join(cwd, name), "base\n");
  await git("add", "--", ...names);
  await git("commit", "-qm", "base");
  const checkpoints = new HostCheckpoints(join(dir, "checkpoints"), undefined, async () => {});
  await checkpoints.begin("session", cwd, "one");
  for (const name of names) await writeFile(join(cwd, name), "base\nchanged\n");
  await checkpoints.finish("session", cwd, "one");

  calls.peak = 0;
  calls.args = [];
  const status = await checkpoints.status("session", cwd);
  expect(status.files).toHaveLength(names.length);
  expect(status.files.map((file) => file.relative).sort()).toEqual([...names].sort());
  expect(status.files.every((file) => file.additions === 1 && file.deletions === 0)).toBe(true);
  // Four files at a time, each with at most both sides reading in parallel.
  expect(calls.peak).toBeLessThanOrEqual(8);
  const prefixes = calls.args.filter(({ args }) => args.includes("--show-prefix"));
  expect(prefixes.length).toBeLessThanOrEqual(1);
  const numstat = calls.args.filter(({ args }) => args.includes("--numstat"));
  expect(numstat).toHaveLength(0);

  calls.args = [];
  const diff = await checkpoints.fileDiff("session", cwd, "file-0.txt");
  expect(diff.original).toBe("base\n");
  expect(diff.current).toBe("base\nchanged\n");
  expect(calls.args.filter(({ args }) => args.includes("--numstat"))).toHaveLength(0);
});

it("reads HEAD once when starting a file-history turn with unresolved changes", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-history-head-")));
  roots.push(dir);
  const cwd = join(dir, "repo");
  await mkdir(cwd);
  const git = (...args: string[]) =>
    exec("git", args, { cwd, encoding: "utf8", windowsHide: true });
  await git("init", "-q");
  await writeFile(join(cwd, "a.txt"), "old\n");
  await git("add", "--", "a.txt");
  await git(
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "user.name=Test",
    "commit",
    "-qm",
    "base",
  );
  const checkpoints = new HostCheckpoints(join(dir, "checkpoints"), undefined, async () => {});
  try {
    await checkpoints.beginFilesTurn("session", cwd, "one");
    await writeFile(join(cwd, "a.txt"), "new\n");
    await checkpoints.finishFilesTurn("session", cwd, "one");
    expect((await checkpoints.status("session", cwd)).files).toHaveLength(1);
    calls.args = [];
    await checkpoints.beginFilesTurn("session", cwd, "two");
    expect(
      calls.args.filter(({ args }) => args.includes("--verify") && args.includes("HEAD")),
    ).toHaveLength(1);
    await checkpoints.finishFilesTurn("session", cwd, "two");
    expect((await checkpoints.status("session", cwd)).files).toHaveLength(1);
    await git("add", "--", "a.txt");
    await git(
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "user.name=Test",
      "commit",
      "-qm",
      "accept",
    );
    calls.peak = 0;
    calls.args = [];
    expect((await checkpoints.status("session", cwd)).files).toHaveLength(0);
    expect(calls.peak).toBeGreaterThan(1);
    expect(
      calls.args.filter(({ args }) => args.includes("--verify") && args.includes("HEAD")),
    ).toHaveLength(2);
  } finally {
    checkpoints.close();
  }
});

it("records the latest edit without reloading or rewriting a manifest for a repeated claim", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bycoda-repeat-claim-")));
  roots.push(root);
  const cwd = join(root, "repo");
  await mkdir(cwd);
  await exec("git", ["init", "-q"], { cwd, windowsHide: true });
  const checkpoints = new HostCheckpoints(join(root, "checkpoints"), undefined, async () => {});
  try {
    await checkpoints.begin("session", cwd, "one");
    const path = join(cwd, "a.txt");
    await writeFile(path, "first\n");
    await checkpoints.claim("session", cwd, "one", ["a.txt"]);
    const target = checkpoints as unknown as {
      load: (id: string) => Promise<unknown>;
      save: (id: string) => Promise<void>;
    };
    const load = vi.spyOn(target, "load");
    const save = vi.spyOn(target, "save");
    await writeFile(path, "last\n");
    await checkpoints.claim("session", cwd, "one", [path]);
    expect(load).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    // Another process can replace the manifest between two notifications.
    const manifest = join(root, "checkpoints", "session", "manifest.json");
    const prior = JSON.parse(await readFile(manifest, "utf8"));
    delete prior.active.claimed;
    await writeFile(manifest, JSON.stringify(prior));
    await checkpoints.claim("session", cwd, "one", [path]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
    await writeFile(join(cwd, "b.txt"), "second file\n");
    await checkpoints.claim("session", cwd, "one", ["b.txt"]);
    expect(save).toHaveBeenCalledTimes(2);
    load.mockClear();
    await checkpoints.claim("session", cwd, "one", ["a.txt", "b.txt"]);
    await checkpoints.claim("session", cwd, "one", [path]);
    expect(load).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(2);
    await checkpoints.finish("session", cwd, "one");
    expect((await checkpoints.status("session", cwd)).files).toHaveLength(2);
    expect((await checkpoints.fileDiff("session", cwd, "a.txt")).current).toBe("last\n");
  } finally {
    checkpoints.close();
  }
});

it("skips active-index and head probes when a checkpoint has no changed files", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-checkpoint-empty-")));
  roots.push(dir);
  const cwd = join(dir, "repo");
  await mkdir(cwd);
  const git = (...args: string[]) =>
    exec("git", args, { cwd, encoding: "utf8", windowsHide: true });
  await git("init", "-q");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await writeFile(join(cwd, "a.txt"), "base\n");
  await git("add", "--", "a.txt");
  await git("commit", "-qm", "base");
  const checkpoints = new HostCheckpoints(join(dir, "checkpoints"), undefined, async () => {});
  await checkpoints.begin("session", cwd, "one");
  await checkpoints.finish("session", cwd, "one");

  const target = checkpoints as unknown as { refreshActiveIndex: () => Promise<void> };
  const refreshSpy = vi.spyOn(target, "refreshActiveIndex");
  calls.args = [];
  try {
    const status = await checkpoints.status("session", cwd);
    expect(status.files).toEqual([]);
    expect(status.expectedCheckpoint).toMatch(/^[a-f0-9]{64}$/);
    expect(refreshSpy).not.toHaveBeenCalled();
    expect(calls.args.filter(({ args }) => args.includes("HEAD"))).toHaveLength(0);
  } finally {
    refreshSpy.mockRestore();
  }
});

it("scopes retireResolved git diff and ls-files to recorded paths across tracked, staged, untracked, and subdirectory changes", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-retire-scoped-")));
  roots.push(dir);
  const cwd = join(dir, "repo");
  const sub = join(cwd, "sub");
  await mkdir(sub, { recursive: true });
  const git = (...args: string[]) =>
    exec("git", args, { cwd, encoding: "utf8", windowsHide: true });
  await git("init", "-q");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await git("config", "core.autocrlf", "false");
  await writeFile(join(cwd, "tracked-keep.txt"), "base\n");
  await writeFile(join(cwd, "tracked-commit.txt"), "base\n");
  await writeFile(join(cwd, "staged-del.txt"), "base\n");
  await writeFile(join(cwd, "special[1].txt"), "base\n");
  await writeFile(join(sub, "in-sub.txt"), "base\n");
  await git("add", "-A");
  await git("commit", "-qm", "base");

  const checkpoints = new HostCheckpoints(join(dir, "checkpoints"), undefined, async () => {});
  try {
    await checkpoints.begin("root-session", cwd, "t1");
    await writeFile(join(cwd, "tracked-keep.txt"), "edited\n");
    await writeFile(join(cwd, "tracked-commit.txt"), "committed\n");
    await writeFile(join(cwd, "staged-del.txt"), "edited\n");
    await writeFile(join(cwd, "special[1].txt"), "edited\n");
    await mkdir(join(cwd, "newdir"), { recursive: true });
    await writeFile(join(cwd, "newdir", "untracked.txt"), "fresh\n");
    await checkpoints.finish("root-session", cwd, "t1");

    await checkpoints.begin("sub-session", sub, "t1");
    await writeFile(join(sub, "in-sub.txt"), "sub-edited\n");
    await writeFile(join(sub, "sub-new.txt"), "sub-untracked\n");
    await checkpoints.finish("sub-session", sub, "t1");

    // Unrelated untracked noise must not interfere with scoped retirement.
    await writeFile(join(cwd, "unrelated-noise.txt"), "noise\n");

    // Commit tracked-commit.txt and sub/in-sub.txt, moving HEAD, and stage deletion of staged-del.txt while keeping it on disk.
    await git("add", "--", "tracked-commit.txt", "sub/in-sub.txt");
    await git("commit", "-qm", "partial commit");
    await git("rm", "--cached", "-q", "staged-del.txt");

    calls.args = [];
    const rootStatus = await checkpoints.status("root-session", cwd);
    expect(rootStatus.files.map((f) => f.relative).sort()).toEqual([
      "newdir/untracked.txt",
      "special[1].txt",
      "staged-del.txt",
      "tracked-keep.txt",
    ]);
    expect(rootStatus.files.every((f) => !f.undoable)).toBe(true);

    const diffCalls = calls.args.filter(({ args }) => args.includes("diff"));
    const lsFilesCalls = calls.args.filter(({ args }) => args.includes("ls-files"));
    expect(diffCalls.length).toBe(1);
    expect(lsFilesCalls.length).toBe(1);
    const diffPaths = diffCalls[0].args.slice(diffCalls[0].args.indexOf("--") + 1);
    const lsFilesPaths = lsFilesCalls[0].args.slice(lsFilesCalls[0].args.indexOf("--") + 1);
    expect(diffPaths).not.toContain(".");
    expect(lsFilesPaths).not.toContain(".");
    expect(diffPaths.sort()).toEqual([
      "newdir/untracked.txt",
      "special[1].txt",
      "staged-del.txt",
      "tracked-commit.txt",
      "tracked-keep.txt",
    ]);
    expect(lsFilesPaths.sort()).toEqual(diffPaths.sort());

    // Reverting tracked-keep.txt and committing remaining files immediately retires them (no stale status).
    await git("checkout", "--", "tracked-keep.txt");
    await git("add", "--", "newdir/untracked.txt", "special[1].txt", "staged-del.txt");
    await git("commit", "-qm", "commit rest");
    const rootAfter = await checkpoints.status("root-session", cwd);
    expect(rootAfter.files).toEqual([]);

    // Subdirectory session also scopes diff/ls-files and retires committed in-sub.txt while keeping sub-new.txt.
    calls.args = [];
    const subStatus = await checkpoints.status("sub-session", sub);
    expect(subStatus.files.map((f) => f.relative)).toEqual(["sub-new.txt"]);
    const subDiff = calls.args.filter(({ args }) => args.includes("diff"));
    const subLs = calls.args.filter(({ args }) => args.includes("ls-files"));
    expect(subDiff[0].args.slice(subDiff[0].args.indexOf("--") + 1)).not.toContain(".");
    expect(subLs[0].args.slice(subLs[0].args.indexOf("--") + 1)).not.toContain(".");
  } finally {
    checkpoints.close();
  }
});

it("skips cold active-index scans when HEAD moved or a lease is active, and reuses signature-keyed stats across recordCache expiry", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-status-caches-")));
  roots.push(dir);
  const cwd = join(dir, "repo");
  await mkdir(cwd);
  const git = (...args: string[]) =>
    exec("git", args, { cwd, encoding: "utf8", windowsHide: true });
  await git("init", "-q");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await git("config", "core.autocrlf", "false");

  const largeLines = Array.from(
    { length: 12_000 },
    (_, i) => `row-${String(i).padStart(6, "0")}-content\n`,
  );
  const highDistBefore = Array.from({ length: 1_200 }, (_, i) => `old-${i}\n`).join("");
  const highDistAfter = Array.from({ length: 1_200 }, (_, i) => `new-${i}\n`).join("");
  await writeFile(join(cwd, "large.txt"), largeLines.join(""));
  await writeFile(join(cwd, "high-dist.txt"), highDistBefore);
  await writeFile(join(cwd, "other.txt"), "v1\n");
  await git("add", "-A");
  await git("commit", "-qm", "base");

  const storeRoot = join(dir, "checkpoints");
  const writer = new HostCheckpoints(storeRoot, undefined, async () => {});
  try {
    await writer.begin("sess", cwd, "t1");
    const editedLarge = [...largeLines];
    editedLarge[5_000] = "changed-line\n";
    await writeFile(join(cwd, "large.txt"), editedLarge.join(""));
    await writeFile(join(cwd, "high-dist.txt"), highDistAfter);
    await writer.finish("sess", cwd, "t1");

    // 1. Localized edit in >256 KiB file uses in-memory diff; only high-dist.txt triggers gitNumstat once.
    calls.args = [];
    const first = await writer.status("sess", cwd);
    expect(first.files.find((f) => f.relative === "large.txt")).toMatchObject({
      additions: 1,
      deletions: 1,
    });
    expect(first.files.find((f) => f.relative === "high-dist.txt")).toMatchObject({
      additions: 1_200,
      deletions: 1_200,
    });
    expect(calls.args.filter(({ args }) => args.includes("--numstat"))).toHaveLength(1);
    const dirtyWatch = (writer as unknown as { watchDirtySessions: Set<string> })
      .watchDirtySessions;
    expect([...dirtyWatch].some((name) => name.startsWith("diff-"))).toBe(false);

    // 2. Evicting recordCache (simulating 30s TTL expiry) reuses signature-keyed stats & token without re-running gitNumstat.
    (writer as unknown as { dropCachedRecord: (id: string) => void }).dropCachedRecord("sess");
    calls.args = [];
    const afterEvict = await writer.status("sess", cwd);
    expect(afterEvict.expectedCheckpoint).toBe(first.expectedCheckpoint);
    expect(afterEvict.files.find((f) => f.relative === "high-dist.txt")).toMatchObject({
      additions: 1_200,
      deletions: 1_200,
    });
    expect(calls.args.filter(({ args }) => args.includes("--numstat"))).toHaveLength(0);

    // 3. Cold instance skips refreshActiveIndex when an active lease already makes undo unsafe.
    const coldLease = new HostCheckpoints(storeRoot, undefined, async () => {});
    const leases = (
      coldLease as unknown as {
        leases: {
          publish: (s: string, t: string, c: string) => Promise<boolean>;
          release: (s: string, t: string) => Promise<void>;
        };
      }
    ).leases;
    const coldLeaseRefresh = vi.spyOn(
      coldLease as unknown as { refreshActiveIndex: () => Promise<void> },
      "refreshActiveIndex",
    );
    try {
      await leases.publish("peer", "t-peer", cwd);
      const leaseStatus = await coldLease.status("sess", cwd);
      expect(leaseStatus.files.every((f) => !f.undoable)).toBe(true);
      expect(coldLeaseRefresh).not.toHaveBeenCalled();
    } finally {
      await leases.release("peer", "t-peer");
      coldLeaseRefresh.mockRestore();
      coldLease.close();
    }

    // 4. Cold instance skips refreshActiveIndex when HEAD moved (safe is false).
    await writeFile(join(cwd, "other.txt"), "v2\n");
    await git("add", "--", "other.txt");
    await git("commit", "-qm", "advance head");

    const coldMoved = new HostCheckpoints(storeRoot, undefined, async () => {});
    const coldMovedRefresh = vi.spyOn(
      coldMoved as unknown as { refreshActiveIndex: () => Promise<void> },
      "refreshActiveIndex",
    );
    try {
      calls.args = [];
      const reads = Array.from({ length: 3 }, () => coldMoved.status("sess", cwd, 1));
      const [movedStatus, second, third] = await Promise.all(reads);
      expect(second).toEqual(movedStatus);
      expect(third).toEqual(movedStatus);
      expect(
        calls.args.filter(({ args }) => args.includes("--verify") && args.includes("HEAD")),
      ).toHaveLength(1);
      expect(movedStatus.files).toHaveLength(2);
      expect(movedStatus.files.every((f) => !f.undoable)).toBe(true);
      expect(coldMovedRefresh).not.toHaveBeenCalled();
    } finally {
      coldMovedRefresh.mockRestore();
      coldMoved.close();
    }
  } finally {
    writer.close();
  }
});
