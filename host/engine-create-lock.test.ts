import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { cleanups, setup } from "./engine-support/engine.test-support";
import { hostGitExec } from "./git/git-exec-pool";

if (process.platform === "win32") vi.setConfig({ testTimeout: 60000 });
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A project with a second checkout, and a gate that holds `git worktree list` while it is closed. */
async function project() {
  const t = await setup();
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: t.project.cwd, windowsHide: true, stdio: "ignore" });
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "bycoda-create-lock-")));
  cleanups.push(async () => {
    rmSync(parent, { recursive: true, force: true, maxRetries: 5 });
  });
  const tree = join(parent, "tree");
  git("init");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-m", "a");
  git("worktree", "add", "-b", "side", tree);
  const asked = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const exec = hostGitExec.exec.bind(hostGitExec);
  vi.spyOn(hostGitExec, "exec").mockImplementation(async (file, args, options) => {
    if (args.includes("worktree") && args.includes("list")) {
      asked.resolve();
      await gate.promise;
    }
    return exec(file, args, options);
  });
  const create = (extra: Record<string, unknown> = {}) =>
    t.engine.command({
      type: "create",
      commandId: "create-in-tree",
      workspaceMode: "current",
      worktreeCwd: tree,
      projectId: t.project.id,
      harness: "claude",
      model: "claude:test",
      runtimeMode: "supervised",
      ...extra,
    });
  return { ...t, tree, asked, gate, create };
}

it.each([
  ["a session", {}],
  ["a session with its first turn", { firstTurn: { type: "draft", commandId: "d", text: "hi" } }],
])("checks the checkout of %s before it takes the database writer", async (_name, extra) => {
  const t = await project();
  const created = t.create(extra);
  try {
    await t.asked.promise;
    let written = false;
    void t.store.db.scope(() => {
      written = true;
    });
    await vi.waitFor(() => expect(written).toBe(true), { timeout: 2000 });
  } finally {
    t.gate.resolve();
  }
  const { sessionId } = await created;
  expect((await t.store.session(sessionId)).session.cwd).toBe(t.tree);
});

it("still refuses a folder that is not a checkout of the project", async () => {
  const t = await project();
  t.gate.resolve();
  const before = (await t.store.sessions()).length;
  await expect(t.create({ worktreeCwd: tmpdir() })).rejects.toThrow(
    "Choose an available worktree of this project",
  );
  expect(await t.store.sessions()).toHaveLength(before);
});
