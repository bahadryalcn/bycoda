import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { pendingHandoff } from "../../src/features/sessions/model/handoff";
import { HostEngine } from "../engine";
import { hostGitExec } from "../git/git-exec-pool";
import { HostStore } from "../store";
import { reattachWorktreeSession } from "./worktree-reattach";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bycoda-reattach-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const main = join(root, "main");
  const removed = join(root, "removed");
  const feature = join(root, "feature");
  const git = (...args: string[]) =>
    hostGitExec.exec("git", ["-C", main, ...args], { timeout: 20_000 });
  await hostGitExec.exec("git", ["init", "-q", "-b", "main", main], { timeout: 20_000 });
  await writeFile(join(main, "file"), "one");
  await git("add", ".");
  const author = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com"];
  await git(...author, "commit", "-qm", "base");
  await git("worktree", "add", "-qb", "feature", feature);
  const store = new HostStore(join(root, "host.db"));
  const send = vi.fn(async (..._args: unknown[]) => {});
  const provider = {
    send,
    bind: vi.fn(),
    stop: async () => {},
    cancel: async () => {},
    approve: vi.fn(),
    answer: vi.fn(),
  };
  const shell = vi.fn(async () => ({ output: "", exitCode: 0, truncated: false, timedOut: false }));
  const engine = new HostEngine(
    store,
    { codex: { ...provider, compact: vi.fn() } },
    shell as never,
  );
  cleanups.push(async () => {
    await engine.close();
    await store.close();
  });
  await engine.ready;
  const project = await store.addProject(main, "shop");
  const { sessionId } = await engine.command({
    type: "create",
    commandId: "create",
    projectId: project.id,
    harness: "codex",
    model: "codex:test",
    modelSettings: {},
    runtimeMode: "supervised",
  });
  const created = await store.session(sessionId);
  await store.save(
    {
      ...created,
      revision: created.revision + 1,
      session: {
        ...created.session,
        cwd: removed,
        providerSessionId: "old-thread",
        blocks: [
          { id: "ask", role: "user", text: "Add the shop filter" },
          { id: "reply", role: "assistant", text: "The filter is added" },
        ],
      },
    },
    { type: "fixture" },
  );
  await store.detachWorktreeSession(sessionId, project.cwd, removed);
  const managedPaths = vi.fn(async (): Promise<string[]> => []);
  const authorize = vi.fn(async () => {});
  const reattach = (path: string, projectId = project.id) =>
    reattachWorktreeSession({ engine, managedPaths, authorize }, { projectId, sessionId, path });
  const read = () => store.session(sessionId);
  return {
    send,
    shell,
    store,
    engine,
    project,
    sessionId,
    main,
    feature,
    read,
    reattach,
    managedPaths,
    authorize,
  };
}

it("continues a chat whose worktree was removed in the project folder, with a recap", async () => {
  const { read, reattach, project, main } = await setup();
  expect((await read()).session.worktreeRemoved).toBe(true);
  await reattach(main);
  const { session } = await read();
  expect(session.worktreeRemoved).toBeUndefined();
  expect(session.worktreeCwd).toBeUndefined();
  expect(session.cwd).toBe(project.cwd);
  expect(session.branch).toBe("main");
  expect(session.providerSessionId).toBeUndefined();
  expect(session.blocks.map((block) => block.id)).toEqual(expect.arrayContaining(["ask", "reply"]));
  expect(pendingHandoff(session)?.text).toContain("Add the shop filter");
});

it("continues in another worktree, and a repeated request changes nothing", async () => {
  const { read, reattach, feature, main } = await setup();
  await reattach(feature);
  const first = await read();
  expect(first.session.branch).toBe("feature");
  expect(first.session.worktreeRemoved).toBeUndefined();
  await reattach(feature);
  expect((await read()).revision).toBe(first.revision);
  await expect(reattach(main)).rejects.toThrow("The session changed");
});

it("refuses a managed, unknown or foreign folder and a revoked device, and changes nothing", async () => {
  const { read, reattach, feature, main, store, managedPaths, authorize } = await setup();
  const before = await read();
  managedPaths.mockResolvedValueOnce([feature]);
  await expect(reattach(feature)).rejects.toThrow("managed workspace");
  await expect(reattach(join(main, "..", "elsewhere"))).rejects.toThrow("available worktree");
  const other = await realpath(await mkdtemp(join(tmpdir(), "bycoda-reattach-other-")));
  cleanups.push(() => rm(other, { recursive: true, force: true }));
  const foreign = await store.addProject(other, "other");
  await expect(reattach(other, foreign.id)).rejects.toThrow();
  authorize.mockRejectedValueOnce(new Error("revoked"));
  await expect(reattach(main)).rejects.toThrow("revoked");
  const after = await read();
  expect(after.revision).toBe(before.revision);
  expect(after.session.worktreeRemoved).toBe(true);
});

it("waits for a running turn", async () => {
  const { read, reattach, main, store } = await setup();
  const current = await read();
  await store.save(
    { ...current, revision: current.revision + 1, status: "running", runId: "run" },
    { type: "fixture" },
  );
  await expect(reattach(main)).rejects.toThrow("Wait for this session to finish");
});

it.each([
  ["send", { text: "Continue" }],
  ["shell", { line: "echo fixture" }],
  ["compact", {}],
] as const)("refuses %s while the chat has no folder, and writes nothing", async (type, input) => {
  const { engine, sessionId, read, send, shell, reattach, main } = await setup();
  const before = await read();
  const command = { type, commandId: `refused-${type}`, sessionId, ...input };
  await expect(engine.command(command)).rejects.toMatchObject({
    code: "COMMAND_INVALID",
    delivery: "not-sent",
  });
  expect(await engine.busyReason(sessionId)).toContain("worktree was removed");
  expect((await read()).revision).toBe(before.revision);
  expect((await read()).session.blocks).toEqual(before.session.blocks);
  expect(send).not.toHaveBeenCalled();
  expect(shell).not.toHaveBeenCalled();
  if (type !== "send") return;
  // Nothing was recorded, so the same message goes out once the owner chose a folder.
  await reattach(main);
  expect(await engine.busyReason(sessionId)).toBeUndefined();
  await engine.command(command);
  // The turn takes its Git checkpoint first, which can take seconds on a busy computer.
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce(), { timeout: 20_000 });
  expect(send.mock.calls[0]).toMatchObject([{ cwd: (await read()).session.cwd }]);
});

it("refuses a message with a deleted extra folder as not sent", async () => {
  const { engine, sessionId, reattach, main, read, send } = await setup();
  await reattach(main);
  const before = await read();
  await expect(
    engine.command({
      type: "send",
      commandId: "extra-folder",
      sessionId,
      text: "Continue",
      additionalDirs: [join(main, "..", "deleted")],
    }),
  ).rejects.toMatchObject({ code: "COMMAND_INVALID", delivery: "not-sent" });
  expect((await read()).revision).toBe(before.revision);
  expect(send).not.toHaveBeenCalled();
});
