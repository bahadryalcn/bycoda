import { hostGitExec } from "../git/git-exec-pool";
import { isRepositoryName } from "./pull-request-ref";

const READ_MS = 10_000;
const DIFF_MS = 60_000;
/** Larger local diffs fail and the provider's diff answers instead. */
const DIFF_BUFFER_BYTES = 16 * 1024 * 1024;
/** Context lines that cover any reviewable file whole. */
const FULL_CONTEXT_LINES = 1_000_000;
const SHA = /^[0-9a-f]{40}$/i;

/** Local Git reads of a project checkout the pull request service needs. */
export type PullRequestGit = {
  /** The checked-out branch, or null when HEAD is detached. */
  branch(cwd: string): Promise<string | null>;
  /** `owner/name` of the `origin` and `upstream` remotes that point at github.com. */
  githubRemotes(cwd: string): Promise<{ origin?: string; upstream?: string }>;
  /** The branch `refs/remotes/<remote>/HEAD` names (the remote's default), or null. */
  defaultBranch?(cwd: string, remote: string): Promise<string | null>;
  /** Whether every commit exists in the checkout. */
  hasCommits(cwd: string, shas: readonly string[]): Promise<boolean>;
  /** The diff with whole files as context; `threeDot` diffs from the merge base. */
  fullDiff(cwd: string, base: string, head: string, threeDot: boolean): Promise<string>;
};

/** `owner/name` of a github.com remote URL (https, scp-like or ssh), else undefined. */
export function parseGithubRemote(url: string): string | undefined {
  const match =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(
      url.trim(),
    );
  const repo = match?.[1];
  return repo && isRepositoryName(repo) ? repo : undefined;
}

async function git(cwd: string, args: string[], timeout = READ_MS, maxBuffer = 1024 * 1024) {
  const { stdout } = await hostGitExec.exec("git", ["-c", "core.pager=cat", ...args], {
    cwd,
    timeout,
    maxBuffer,
  });
  return stdout;
}

async function remote(cwd: string, name: string): Promise<string | undefined> {
  try {
    return parseGithubRemote(await git(cwd, ["config", "--get", `remote.${name}.url`]));
  } catch {
    // An unset remote exits non-zero: no such remote.
    return undefined;
  }
}

export const hostPullRequestGit: PullRequestGit = {
  async branch(cwd) {
    try {
      const name = (await git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"])).trim();
      return name || null;
    } catch {
      // Detached HEAD exits non-zero.
      return null;
    }
  },
  async githubRemotes(cwd) {
    const [origin, upstream] = await Promise.all([remote(cwd, "origin"), remote(cwd, "upstream")]);
    return { ...(origin ? { origin } : {}), ...(upstream ? { upstream } : {}) };
  },
  async defaultBranch(cwd, remote) {
    if (!/^[A-Za-z0-9._-]+$/.test(remote)) return null;
    try {
      const name = (
        await git(cwd, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`])
      ).trim();
      return name.startsWith(`${remote}/`) ? name.slice(remote.length + 1) || null : null;
    } catch {
      // A clone without a recorded remote HEAD exits non-zero.
      return null;
    }
  },
  async hasCommits(cwd, shas) {
    if (!shas.every((sha) => SHA.test(sha))) return false;
    try {
      for (const sha of shas) await git(cwd, ["cat-file", "-e", `${sha}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  },
  async fullDiff(cwd, base, head, threeDot) {
    if (!SHA.test(base) || !SHA.test(head)) throw new Error("Not a commit SHA");
    return await git(
      cwd,
      [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--find-renames",
        `--unified=${FULL_CONTEXT_LINES}`,
        ...(threeDot ? [`${base}...${head}`] : [base, head]),
      ],
      DIFF_MS,
      DIFF_BUFFER_BYTES,
    );
  },
};
