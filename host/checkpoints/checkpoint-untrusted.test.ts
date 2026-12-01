import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { execFileAsync as exec } from "../../src/shared/lib/processExecution.node";
import { runGitAction } from "../git/git-actions";
import type { HostStore } from "../store";
import { WorkspaceCommands } from "../workspaces/workspace-commands";
import { HostCheckpoints } from "./checkpoints";

vi.setConfig({ testTimeout: 60_000 });

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

/** A committed repository that Git refuses because it counts as owned by another user. */
async function untrustedRepository() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "bycoda-untrusted-")));
  roots.push(dir);
  const cwd = join(dir, "repo");
  await mkdir(cwd);
  const git = (...args: string[]) => exec("git", args, { cwd, windowsHide: true });
  await git("init", "-q");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await writeFile(join(cwd, "a.txt"), "base\n");
  await git("add", "--", "a.txt");
  await git("commit", "-qm", "base");
  const config = join(dir, "global-config");
  await writeFile(config, "");
  vi.stubEnv("GIT_CONFIG_GLOBAL", config);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_COUNT", "0");
  vi.stubEnv("GIT_TEST_ASSUME_DIFFERENT_OWNER", "1");
  const checkpoints = new HostCheckpoints(join(dir, "checkpoints"), undefined, async () => {});
  const store = {
    projects: async () => [{ id: "project", cwd, name: "shop" }],
    sessions: async () => [],
    attachmentDir: join(dir, "attachments"),
  } as unknown as HostStore;
  const workspace = new WorkspaceCommands(store, async (_id, work) => work(), checkpoints);
  const status = () => workspace.run("session_checkpoint_status", { sessionId: "session", cwd });
  return { cwd, checkpoints, status };
}

const turn = {
  files: (f: HostCheckpoints, cwd: string, id: string) => f.beginFilesTurn("session", cwd, id),
  exact: (f: HostCheckpoints, cwd: string, id: string) => f.begin("session", cwd, id),
};
const settle = {
  files: (f: HostCheckpoints, cwd: string, id: string) => f.finishFilesTurn("session", cwd, id),
  exact: (f: HostCheckpoints, cwd: string, id: string) => f.finish("session", cwd, id),
};

it.each(["files", "exact"] as const)(
  "reports Git's ownership refusal as its own reason and records after trust (%s turns)",
  async (mode) => {
    const f = await untrustedRepository();
    await turn[mode](f.checkpoints, f.cwd, "one").catch(() => undefined);
    await writeFile(join(f.cwd, "a.txt"), "one\n");
    await settle[mode](f.checkpoints, f.cwd, "one").catch(() => undefined);

    // An answer, not a rejection: reading it again logs no Host failure and leaks no stderr.
    for (let read = 0; read < 2; read++)
      expect(await f.status()).toEqual({ files: [], failure: "untrusted" });

    await runGitAction("git_trust_repository", f.cwd, { confirmed: true });
    // The unrecorded turn stays a plain failure; there is nothing left to trust.
    await expect(f.status()).rejects.toThrow("[CHECKPOINT_FAILED]");

    await turn[mode](f.checkpoints, f.cwd, "two");
    await writeFile(join(f.cwd, "a.txt"), "two\n");
    await settle[mode](f.checkpoints, f.cwd, "two");
    expect(await f.status()).toMatchObject({ files: [{ relative: "a.txt" }] });
  },
);
