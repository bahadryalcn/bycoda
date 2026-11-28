import { afterEach, expect, it } from "vitest";
import { lstat, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { initializeEmptyProjectRepository } from "./git-init";

// A fixed author keeps the commit independent of this machine's git config.
const author = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it("initializes only an empty folder outside every work tree", async () => {
  const root = await mkdtemp(join(tmpdir(), "bycoda-git-init-"));
  roots.push(root);
  const inside = (cwd: string) =>
    execFileAsync("git", ["rev-parse", "--show-toplevel"], { cwd, windowsHide: true }).then(
      () => true,
      () => false,
    );
  // A repository above the temporary folder would own every folder below it.
  if (await inside(root)) return;
  const filled = join(root, "filled");
  await mkdir(filled);
  await writeFile(join(filled, "notes.txt"), "existing");
  await initializeEmptyProjectRepository(filled, author);
  expect(await inside(filled)).toBe(false);
  const fresh = join(root, "fresh");
  await mkdir(fresh);
  expect(await initializeEmptyProjectRepository(fresh, author)).toBe(true);
  expect(await inside(fresh)).toBe(true);
  const subject = await execFileAsync("git", ["log", "-1", "--format=%s"], { cwd: fresh });
  expect(String(subject.stdout).trim()).toBe("Initial commit");
  expect(await readFile(join(fresh, ".gitignore"), "utf8")).toBe("node_modules/\ndist/\n");
  const nested = join(fresh, "nested");
  await mkdir(nested);
  await initializeEmptyProjectRepository(nested, author);
  await expect(lstat(join(nested, ".git"))).rejects.toThrow();
});

it("keeps the repository without a commit when no git identity exists", async () => {
  const root = await mkdtemp(join(tmpdir(), "bycoda-git-init-"));
  roots.push(root);
  const fresh = join(root, "fresh");
  await mkdir(fresh);
  // A repository above the temporary folder would make the init a no-op.
  const outer = await execFileAsync("git", ["rev-parse", "--show-toplevel"], { cwd: root }).then(
    () => true,
    () => false,
  );
  if (outer) return;
  const noIdentity = {
    HOME: root,
    USERPROFILE: root,
    GIT_CONFIG_GLOBAL: join(root, "empty-config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "user.useConfigOnly",
    GIT_CONFIG_VALUE_0: "true",
    GIT_AUTHOR_NAME: undefined,
    GIT_AUTHOR_EMAIL: undefined,
    GIT_COMMITTER_NAME: undefined,
    GIT_COMMITTER_EMAIL: undefined,
    EMAIL: undefined,
  };
  expect(await initializeEmptyProjectRepository(fresh, noIdentity)).toBe(false);
  await expect(lstat(join(fresh, ".git"))).resolves.toBeTruthy();
  await expect(
    execFileAsync("git", ["rev-parse", "--verify", "HEAD"], { cwd: fresh }),
  ).rejects.toThrow();
});
