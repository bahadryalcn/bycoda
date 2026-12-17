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
