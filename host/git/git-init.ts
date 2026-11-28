// oxlint-disable-next-line no-restricted-imports -- creates a new project's .gitignore exclusively (flag "wx"), not a state file; an atomic rename would overwrite an existing one
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hostGitExec } from "./git-exec-pool";
import { hostGitStarts } from "./git-start-gate";

/** A project opened on a new folder starts as a repository. Only an empty folder
 * outside every work tree is initialized, so existing content and a parent
 * repository stay untouched. Opening never fails because Git could not start. A new
 * repository gets a `.gitignore` and an "Initial commit"; resolves to whether that commit
 * exists. `env` overrides the git environment (tests pin or remove the author). */
export async function initializeEmptyProjectRepository(
  path: string,
  env?: Readonly<Record<string, string | undefined>>,
): Promise<boolean> {
  const options = { cwd: path, windowsHide: true, timeout: 10_000, maxBuffer: 1024 * 1024, env };
  try {
    if ((await readdir(path)).length) return false;
    await hostGitStarts.enter();
    const plain = await hostGitExec
      .exec("git", ["rev-parse", "--is-inside-work-tree"], options)
      .then(
        () => false,
        (error: { stderr?: unknown }) =>
          /not a git repository/i.test(String(error?.stderr ?? error)),
      );
    if (!plain) return false;
    await hostGitStarts.enter();
    await hostGitExec.exec("git", ["init", "--quiet"], options);
  } catch {
    // The folder still opens; source control offers to initialize it.
    return false;
  }
  try {
    await writeFile(join(path, ".gitignore"), "node_modules/\ndist/\n", { flag: "wx" });
    await hostGitStarts.enter();
    await hostGitExec.exec("git", ["add", "--", ".gitignore"], options);
    await hostGitStarts.enter();
    await hostGitExec.exec(
      "git",
      ["commit", "--quiet", "-m", "Initial commit", "--", ".gitignore"],
      options,
    );
    return true;
  } catch {
    // No git identity yet: the repository stays valid without a commit and the caller may log it.
    return false;
  }
}
