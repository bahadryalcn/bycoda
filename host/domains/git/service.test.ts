import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileAsync as exec } from "../../../src/shared/lib/processExecution.node";
import { hostBranches, createHostBranch, switchHostBranch } from "../../git/git-branches";
import {
  hostWorktreesWithState,
  resolveHostWorktreeAsync,
  createHostWorktree,
} from "../../git/git-worktrees";
import { hostGitExec } from "../../git/git-exec-pool";
import { withHostGitMutation } from "../../git/git-mutations";
import { hostGitAction, hostGitIndex, hostFileDiff } from "../../workspaces/workspace";
import { createHostGitService, type HostGitServicePorts } from "./service";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bycoda-git-domain-"));
  roots.push(root);
  const git = (...args: string[]) => exec("git", args, { cwd: root, windowsHide: true });
  await git("init", "-b", "main");
  await writeFile(join(root, "file.txt"), "fixture\n");
  const release = vi.fn(async () => {});
  const ports: HostGitServicePorts = {
    project: async () => ({ id: "project", cwd: root }),
    resolveWorktree: resolveHostWorktreeAsync,
    withIdleProject: async (_id, work) => work(),
    withStableCheckout: async (_id, work) => work(),
    serializeMutation: (cwd, work, scope) => withHostGitMutation(cwd, work, undefined, scope),
    startActivity: vi.fn(async () => release),
    invalidateRoots: vi.fn(),
    diff: async (cwd) =>
      (await exec("git", ["diff", "--", "."], { cwd, windowsHide: true })).stdout,
    branches: hostBranches,
    switch: switchHostBranch,
    createBranch: createHostBranch,
    worktrees: hostWorktreesWithState,
    worktreeCreate: createHostWorktree,
    index: hostGitIndex,
    fileDiff: hostFileDiff,
    action: hostGitAction,
  };
  const context = { authorized: vi.fn(async () => true) };
  return { root, git, ports, context, release, service: createHostGitService(ports) };
}
it("uses real repository owners for reads and index mutations, preserving strict/legacy params", async () => {
  const f = await fixture();
  expect(await f.service.branches({ projectId: "project" }, f.context)).toMatchObject({
    current: "main",
  });
  await expect(
    f.service.branches({ projectId: "project", extra: true }, f.context),
  ).rejects.toThrow();
  await f.service.branches({ projectId: "project", extra: true }, f.context, { legacy: true });
  await f.service.action({ projectId: "project", action: "stage", path: "file.txt" }, f.context);
  expect((await f.git("diff", "--cached", "--name-only")).stdout.trim()).toBe("file.txt");
  expect(f.release).toHaveBeenCalledTimes(1);
});
it("lists four checkouts once for selection and probes each for full status", async () => {
  const f = await fixture();
  await f.git("add", ".");
  await f.git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-m", "base");
  for (const branch of ["one", "two", "three"]) {
    const path = f.root + "-" + branch;
    roots.push(path);
    await f.git("worktree", "add", "-b", branch, path);
  }
  const exec = vi.spyOn(hostGitExec, "exec");
  try {
    const params = { projectId: "project" };
    const light = await f.service.worktrees({ ...params, light: true }, f.context);
    expect(light.worktrees).toHaveLength(4);
    expect(exec.mock.calls.map(([, args]) => args[0])).toEqual(["worktree"]);
    const full = await f.service.worktrees(params, f.context);
    expect(full.worktrees).toMatchObject(light.worktrees);
    expect(full.worktrees.every((tree) => tree.dirty === false)).toBe(true);
    expect(exec).toHaveBeenCalledTimes(9);
  } finally {
    exec.mockRestore();
  }
});

it("checks the generation checkout and rejects revoked readers before returning text", async () => {
  const f = await fixture(),
    other = await fixture();
  const generateText = vi.fn(async () => ({ message: "Generated" }));
  f.ports.generateText = generateText;
  await expect(
    f.service.generateText({ projectId: "project", cwd: other.root, kind: "commit" }, f.context),
  ).rejects.toThrow();
  expect(generateText).not.toHaveBeenCalled();
  await expect(
    f.service.generateText({ projectId: "project", kind: "commit" }, f.context),
  ).resolves.toEqual({ message: "Generated" });
  generateText.mockImplementationOnce(async () => {
    f.context.authorized.mockResolvedValue(false);
    return { message: "Discard revoked result" };
  });
  await expect(
    f.service.generateText({ projectId: "project", kind: "commit" }, f.context),
  ).rejects.toThrow();
});
it("reports a provider failure as a definitive outcome with its own message", async () => {
  const f = await fixture();
  f.ports.generateText = vi.fn(async () => {
    throw new Error("You've hit your usage limit.");
  });
  await expect(
    f.service.generateText({ projectId: "project", kind: "commit" }, f.context),
  ).rejects.toMatchObject({
    name: "HostDomainOutcomeError",
    message: "You've hit your usage limit.",
    delivery: "not-sent",
  });
});
it("rejects foreign checkout and traversal before any owner mutation", async () => {
  const f = await fixture(),
    other = await fixture();
  const action = vi.spyOn(f.ports, "action");
  await expect(
    f.service.action({ projectId: "project", cwd: other.root, action: "stageAll" }, f.context),
  ).rejects.toThrow();
  await expect(
    f.service.action({ projectId: "project", action: "stage", path: "../outside" }, f.context),
  ).rejects.toThrow();
  expect(action).toHaveBeenCalledTimes(1); // Owner's safeGitPath rejects the relative escape.
  expect((await f.git("ls-files")).stdout).toBe("");
});
it("rechecks a revoked device after the real repository mutex without staging", async () => {
  const f = await fixture(),
    entered = gate(),
    release = gate();
  const blocker = withHostGitMutation(f.root, async () => {
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  const queued = gate();
  const serialize = f.ports.serializeMutation;
  f.ports.serializeMutation = (cwd, work, scope) => {
    queued.resolve();
    return serialize(cwd, work, scope);
  };
  const action = vi.spyOn(f.ports, "action");
  const pending = f.service.action({ projectId: "project", action: "stageAll" }, f.context);
  await queued.promise;
  f.context.authorized.mockResolvedValue(false);
  release.resolve();
  await blocker;
  await expect(pending).rejects.toThrow("revoked");
  expect(action).not.toHaveBeenCalled();
  expect(f.release).toHaveBeenCalledTimes(1);
  expect((await f.git("ls-files")).stdout).toBe("");
});
it("lets index, commit and push run beside an active session, but not file rewrites", async () => {
  const f = await fixture();
  const busy = new Error("Wait for running sessions");
  f.ports.withIdleProject = async () => {
    throw busy;
  };
  const action = vi.fn<HostGitServicePorts["action"]>(async () => undefined);
  f.ports.action = action;
  for (const name of ["stage", "stageAll", "unstageAll", "commit", "push", "createPr"])
    await f.service.action({ projectId: "project", action: name, path: "file.txt" }, f.context);
  expect(action).toHaveBeenCalledTimes(6);
  for (const name of ["discard", "discardFiles", "discardAll", "resolveContents"])
    await expect(
      f.service.action({ projectId: "project", action: name, path: "file.txt" }, f.context),
    ).rejects.toBe(busy);
  await expect(f.service.switch({ projectId: "project", branch: "other" }, f.context)).rejects.toBe(
    busy,
  );
  expect(action).toHaveBeenCalledTimes(6);
});
it("refuses a commit during a branch switch without touching the repository", async () => {
  const f = await fixture();
  const switching = new Error("A branch switch is already in progress");
  f.ports.withStableCheckout = async () => {
    throw switching;
  };
  const action = vi.fn<HostGitServicePorts["action"]>(async () => undefined);
  f.ports.action = action;
  await expect(
    f.service.action({ projectId: "project", action: "commit", message: "Fix" }, f.context),
  ).rejects.toBe(switching);
  expect(action).not.toHaveBeenCalled();
});
it("rechecks idle-project wait and refuses delayed query disclosure", async () => {
  const f = await fixture();
  f.ports.withIdleProject = async (_id, work) => {
    f.context.authorized.mockResolvedValue(false);
    return work();
  };
  const action = vi.spyOn(f.ports, "action");
  await expect(
    f.service.action({ projectId: "project", action: "discardAll" }, f.context),
  ).rejects.toThrow("revoked");
  expect(action).not.toHaveBeenCalled();
  f.context.authorized.mockResolvedValue(true);
  f.ports.branches = async () => {
    f.context.authorized.mockResolvedValue(false);
    return { current: "main", branches: [], remotes: [] };
  };
  await expect(f.service.branches({ projectId: "project" }, f.context)).rejects.toThrow("revoked");
});
it("never replays an owner failure and releases workspace activity", async () => {
  const f = await fixture();
  f.ports.action = vi.fn(async () => {
    throw new Error("uncertain effect");
  });
  await expect(
    f.service.action({ projectId: "project", action: "commit", message: "fixture" }, f.context),
  ).rejects.toThrow("uncertain effect");
  expect(f.ports.action).toHaveBeenCalledTimes(1);
  expect(f.release).toHaveBeenCalledTimes(1);
});
