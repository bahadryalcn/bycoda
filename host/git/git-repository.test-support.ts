import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll } from "vitest";
import { writeFileAtomicSync } from "../storage/atomic-write";

const git = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    windowsHide: true,
    ...(env ? { env } : {}),
  }).trim();

// A fixed date keeps the base commit SHA equal across copies, files and runs.
const BASE_COMMIT_DATE = "2025-01-01T00:00:00Z";

let template: { directory: string; baseCommit: string } | undefined;

// Registered while the importing test file is collected, so import this module
// statically from the test file; each isolated test file builds its own template.
afterAll(() => {
  if (!template) return;
  rmSync(template.directory, { recursive: true, force: true, maxRetries: 3 });
  template = undefined;
});

function gitRepositoryTemplate() {
  if (template) return template;
  const directory = mkdtempSync(join(tmpdir(), "bycoda-git-template-"));
  git(directory, ["init", "-q", "-b", "main"]);
  const hooks = join(directory, ".git", "hooks");
  for (const name of existsSync(hooks) ? readdirSync(hooks) : [])
    if (name.endsWith(".sample")) rmSync(join(hooks, name), { force: true });
  appendFileSync(
    join(directory, ".git", "config"),
    [
      "[user]",
      "\tname = Test",
      "\temail = test@example.test",
      "[commit]",
      "\tgpgsign = false",
      "[core]",
      "\tautocrlf = false",
      "[gc]",
      "\tauto = 0",
      "[maintenance]",
      "\tauto = false",
      "",
    ].join("\n"),
  );
  writeFileAtomicSync(join(directory, "file.txt"), "initial\n");
  git(directory, ["add", "file.txt"]);
  git(directory, ["commit", "-q", "-m", "initial"], {
    ...process.env,
    GIT_AUTHOR_DATE: BASE_COMMIT_DATE,
    GIT_COMMITTER_DATE: BASE_COMMIT_DATE,
  });
  template = { directory, baseCommit: git(directory, ["rev-parse", "HEAD"]) };
  return template;
}

/**
 * Test fixture: makes `cwd` a Git repository by copying a template that is built
 * once per test file, instead of running init, config, add and commit per test.
 *
 * The copy is on branch `main` with one commit ("initial", dated 2025-01-01) that
 * holds `file.txt` = "initial\n", a clean index and worktree, and a repository
 * config of user.name=Test, user.email=test@example.test, commit.gpgsign=false,
 * core.autocrlf=false, gc.auto=0 and maintenance.auto=false. It has no remote and
 * no sample hooks. `files` (repository-relative path to content) are written and
 * committed on top in one commit with `message`.
 *
 * Returns the SHA of the shared base commit, which is HEAD only when no `files`
 * were passed. Every repository of every test file has that same base commit.
 */
export function createGitRepository(
  cwd: string,
  options: { files?: Record<string, string>; message?: string } = {},
): string {
  const { directory, baseCommit } = gitRepositoryTemplate();
  cpSync(directory, cwd, { recursive: true });
  const files = Object.entries(options.files ?? {});
  if (!files.length) {
    // The copied file has new timestamps; record them so the index is clean for
    // plumbing commands that do not refresh it themselves.
    git(cwd, ["update-index", "-q", "--refresh"]);
    return baseCommit;
  }
  for (const [path, content] of files) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileAtomicSync(join(cwd, path), content);
  }
  git(cwd, ["add", "-A"]);
  git(cwd, ["commit", "-q", "-m", options.message ?? "fixture files"]);
  return baseCommit;
}
