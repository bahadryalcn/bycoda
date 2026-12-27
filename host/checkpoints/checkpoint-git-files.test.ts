import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { execFileAsync as exec } from "../../src/shared/lib/processExecution.node";
import { hostGitExec } from "../git/git-exec-pool";
import { HostCheckpoints } from "./checkpoints";

vi.setConfig({ testTimeout: 90_000 });
const roots: string[] = [];
const open: HostCheckpoints[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const checkpoints of open.splice(0)) checkpoints.close();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const gitIn =
  (cwd: string) =>
  async (...args: string[]) =>
    String((await exec("git", args, { cwd, encoding: "utf8", windowsHide: true })).stdout).trim();

async function fixture(...init: string[]) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-checkpoint-files-")));
  roots.push(dir);
  const cwd = join(dir, "repo");
  await mkdir(cwd);
  const git = gitIn(cwd);
  await git("init", "-q", ...init);
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await git("config", "core.autocrlf", "false");
  await writeFile(join(cwd, "a.txt"), "base\n");
  await git("add", "a.txt");
  await git("commit", "-qm", "base");
  await writeFile(join(cwd, "a.txt"), "edited\n");
  const checkpoints = new HostCheckpoints(join(dir, "store"));
  open.push(checkpoints);
  return { dir, cwd, git, checkpoints };
}

/** The Git subcommands `work` ran. */
async function commandsOf(work: () => Promise<unknown>) {
  const spy = vi.spyOn(hostGitExec, "exec");
  try {
    await work();
    return spy.mock.calls.map(([, args]) => args.find((arg) => !arg.startsWith("-")));
  } finally {
    spy.mockRestore();
  }
}

const ref = (session: string) => `refs/bycoda/checkpoints/${session}/t1/before`;

it("starts a checkpoint in a known repository without config, HEAD or ref processes", async () => {
  const f = await fixture();
  await f.checkpoints.begin("first", f.cwd, "t1");
  const commands = await commandsOf(() => f.checkpoints.begin("second", f.cwd, "t1"));
  expect(commands).not.toContain("config");
  expect(commands).not.toContain("rev-parse");
  expect(commands).not.toContain("update-ref");
  // Git itself reads the ref back, and the tree holds the edited file.
  expect(await f.git("show", `${ref("second")}:a.txt`)).toBe("edited");
  expect(await f.git("for-each-ref", "--format=%(refname)", "refs/bycoda")).toContain(
    ref("second"),
  );
  await f.git("fsck", "--strict");
});

it("adds changed files beside the status, with the same tree and nothing left behind", async () => {
  const f = await fixture();
  // A CRLF file leaves the whole tree to Git.
  await writeFile(join(f.cwd, "new.txt"), "new\r\n");
  await f.checkpoints.begin("first", f.cwd, "t1");
  let statusEnded = false;
  let addWaited: boolean | undefined;
  let addStarted!: () => void;
  const adding = new Promise<void>((resolve) => (addStarted = resolve));
  const original = hostGitExec.exec.bind(hostGitExec) as (...args: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(hostGitExec, "exec").mockImplementation((async (...call: unknown[]) => {
    const args = call[1] as string[];
    const name = args.find((arg) => arg === "add" || arg === "status");
    if (name === "add") {
      addWaited ??= statusEnded;
      addStarted();
    }
    const result = await original(...call);
    if (name === "status") {
      // Either one may be fast. The status answers late, so only an add that waits comes after it.
      await Promise.race([adding, delay(10_000)]);
      statusEnded = true;
    }
    return result;
  }) as never);
  await f.checkpoints.begin("second", f.cwd, "t1");
  spy.mockRestore();
  expect(addWaited).toBe(false);
  expect(await f.git("rev-parse", ref("second"))).toBe(await f.git("rev-parse", ref("first")));

  // Clean again: the tree is HEAD's although an add had started.
  await f.git("add", "-A");
  await f.git("commit", "-qm", "all");
  await f.checkpoints.begin("third", f.cwd, "t1");
  expect(await f.git("rev-parse", ref("third"))).toBe(await f.git("rev-parse", "HEAD^{tree}"));
  for (const session of ["first", "second", "third"])
    expect((await readdir(join(f.dir, "store", session))).join()).not.toContain("index-");
});

it("notices a new commit and a sparse checkout made since the last checkpoint", async () => {
  const f = await fixture();
  await f.checkpoints.begin("first", f.cwd, "t1");
  await f.git("commit", "-qam", "next");
  await f.checkpoints.begin("second", f.cwd, "t1");
  expect(await f.git("rev-parse", ref("second"))).toBe(await f.git("rev-parse", "HEAD^{tree}"));

  await f.git("sparse-checkout", "set", "--no-cone", "/*");
  await expect(f.checkpoints.begin("third", f.cwd, "t1")).rejects.toThrow("sparse checkouts");
});

it("asks Git for the tree of a commit that was replaced after an earlier checkpoint", async () => {
  const f = await fixture();
  await f.git("commit", "-qam", "next");
  await f.checkpoints.begin("first", f.cwd, "t1");
  // The same commit now stands for one with another file; the checkout follows it.
  await writeFile(join(f.cwd, "a.txt"), "replacement\n");
  await f.git("add", "a.txt");
  const other = await f.git("commit-tree", await f.git("write-tree"), "-m", "other");
  await f.git("replace", "HEAD", other);
  await f.checkpoints.begin("second", f.cwd, "t1");
  expect(await f.git("show", `${ref("second")}:a.txt`)).toBe("replacement");
});

it("writes the ref of a linked worktree where the whole repository sees it", async () => {
  const f = await fixture();
  const tree = join(f.dir, "linked");
  await f.git("worktree", "add", "-q", "-b", "side", tree);
  await writeFile(join(tree, "a.txt"), "linked\n");
  const commands = await commandsOf(() => f.checkpoints.begin("linked", tree, "t1"));
  expect(commands).not.toContain("update-ref");
  expect(await f.git("show", `${ref("linked")}:a.txt`)).toBe("linked");
});

it("leaves the ref to Git when a lock is held or the refs are not plain files", async () => {
  const f = await fixture();
  const lock = join(f.cwd, ".git", ...ref("locked").split("/")) + ".lock";
  await mkdir(join(lock, ".."), { recursive: true });
  await writeFile(lock, "someone else");
  await expect(f.checkpoints.begin("locked", f.cwd, "t1")).rejects.toThrow(/lock/);
  expect(await readFile(lock, "utf8")).toBe("someone else");

  const table = await fixture("--ref-format=reftable");
  const commands = await commandsOf(() => table.checkpoints.begin("table", table.cwd, "t1"));
  expect(commands).toContain("update-ref");
  expect(await table.git("show", `${ref("table")}:a.txt`)).toBe("edited");
});
