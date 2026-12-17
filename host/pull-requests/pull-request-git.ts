import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { hostGitExec } from "../git/git-exec-pool";
import { isRepositoryName } from "./pull-request-ref";

const READ_MS = 10_000;
/** `ssh -G` only evaluates the ssh config; it never connects. */
const SSH_MS = 5_000;
const DIFF_MS = 60_000;
/** Larger local diffs fail and the provider's diff answers instead. */
const DIFF_BUFFER_BYTES = 16 * 1024 * 1024;
/** Context lines that cover any reviewable file whole. */
const FULL_CONTEXT_LINES = 1_000_000;
const SHA = /^[0-9a-f]{40}$/i;
/** Remotes resolved per read; the rest of an unusually long list is skipped. */
const MAX_REMOTES = 16;
const REMOTE_NAME = /^(?!-)[A-Za-z0-9._-]{1,100}$/;
/** An ssh host alias that can never be read as an option of `ssh`. */
const SSH_ALIAS = /^(?!-)[A-Za-z0-9._-]{1,253}$/;
const ALIAS_TTL_MS = 5 * 60_000;
const ALIAS_ENTRIES = 64;
/** Hosts that serve github.com repositories: the site and its ssh-over-443 host. */
const GITHUB_HOSTS = new Set(["github.com", "www.github.com", "ssh.github.com"]);

/** The project checkout's github.com repositories and the remotes that name them. */
export type GithubRemotes = {
  /**
   * `owner/name` of the repository the checked-out branch is pushed to: the branch's upstream
   * remote, else `origin`, else another github.com remote (never `upstream` unless tracked).
   */
  origin?: string;
  /** `owner/name` of the parent: the `upstream` remote, else `origin` when it names another repository. */
  upstream?: string;
  /** The remote names behind `origin` and `upstream`. */
  originRemote?: string;
  upstreamRemote?: string;
};

/** Runs one command with its deadline and returns its stdout; a non-zero exit rejects. */
export type CommandRunner = (
  file: "git" | "ssh",
  args: readonly string[],
  options: { cwd?: string; timeout: number; maxBuffer?: number },
) => Promise<string>;

/** Local Git reads of a project checkout the pull request service needs. */
export type PullRequestGit = {
  /** The checked-out branch, or null when HEAD is detached. */
  branch(cwd: string): Promise<string | null>;
  /** The checkout's github.com repositories; see `GithubRemotes`. Pass `knownBranch` to skip a second HEAD read. */
  githubRemotes(cwd: string, knownBranch?: string | null): Promise<GithubRemotes>;
  /** The branch `refs/remotes/<remote>/HEAD` names (the remote's default), or null. */
  defaultBranch?(cwd: string, remote: string): Promise<string | null>;
  /** Whether every commit exists in the checkout. */
  hasCommits(cwd: string, shas: readonly string[]): Promise<boolean>;
  /** The diff with whole files as context; `threeDot` diffs from the merge base. */
  fullDiff(cwd: string, base: string, head: string, threeDot: boolean): Promise<string>;
};

export type RemoteUrl = { host: string; path: string; ssh: boolean };

/** Host and path of a remote URL: `scheme://[user@]host[:port]/path` or scp-like `[user@]host:path`. */
export function parseRemoteUrl(url: string): RemoteUrl | undefined {
  const value = url.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/:@]+)(?::\d*)?(\/.*)$/i.exec(value);
  if (scheme) {
    const protocol = scheme[1]!.toLowerCase();
    const ssh = ["ssh", "git+ssh", "ssh+git"].includes(protocol);
    if (!ssh && !["https", "http", "git"].includes(protocol)) return undefined;
    return { host: scheme[2]!.toLowerCase(), path: scheme[3]!, ssh };
  }
  if (value.includes("://")) return undefined;
  // A single letter before the colon is a Windows drive, not a host.
  const scp = /^(?:[^@/:]+@)?([^/:@]+):(.+)$/.exec(value);
  if (!scp || scp[1]!.length < 2) return undefined;
  return { host: scp[1]!.toLowerCase(), path: scp[2]!, ssh: true };
}

function repoOf(path: string): string | undefined {
  const repo = path
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  return isRepositoryName(repo) ? repo : undefined;
}

/** `owner/name` of a remote URL whose host is github.com itself, else undefined. */
export function parseGithubRemote(url: string): string | undefined {
  const parsed = parseRemoteUrl(url);
  return parsed && GITHUB_HOSTS.has(parsed.host) ? repoOf(parsed.path) : undefined;
}

/** The `hostname` an `ssh -G <alias>` configuration dump names. */
export function parseSshHostname(config: string): string | undefined {
  return /^hostname\s+(\S+)\s*$/im.exec(config)?.[1]?.toLowerCase();
}

/**
 * `owner/name` of a github.com remote URL. An ssh host other than github.com is an alias
 * (`Host github-work` in the ssh config) resolved through `hostname`; GitHub Enterprise hosts
 * stay unsupported.
 */
export async function resolveGithubRemote(
  url: string,
  hostname: (alias: string) => Promise<string | undefined>,
): Promise<string | undefined> {
  const parsed = parseRemoteUrl(url);
  const repo = parsed && repoOf(parsed.path);
  if (!parsed || !repo) return undefined;
  if (GITHUB_HOSTS.has(parsed.host)) return repo;
  if (!parsed.ssh || !SSH_ALIAS.test(parsed.host)) return undefined;
  const resolved = await hostname(parsed.host).catch(() => undefined);
  return resolved && GITHUB_HOSTS.has(resolved) ? repo : undefined;
}

/** Local Git reads through `run`; every command carries its own deadline. */
export function createPullRequestGit(run: CommandRunner): PullRequestGit {
  const git = (cwd: string, args: string[], timeout = READ_MS, maxBuffer?: number) =>
    run("git", args, { cwd, timeout, ...(maxBuffer ? { maxBuffer } : {}) });
  const aliases = new Map<string, { at: number; hostname: Promise<string | undefined> }>();
  // An unreadable alias (no ssh, a broken config) resolves to nothing and is not retried soon.
  const sshHostname = (alias: string) => {
    const cached = aliases.get(alias);
    if (cached && elapsedSince(cached.at) < ALIAS_TTL_MS) return cached.hostname;
    aliases.delete(alias);
    const hostname = run("ssh", ["-G", alias], { timeout: SSH_MS }).then(
      parseSshHostname,
      () => undefined,
    );
    aliases.set(alias, { at: monotonicNow(), hostname });
    while (aliases.size > ALIAS_ENTRIES) aliases.delete(aliases.keys().next().value!);
    return hostname;
  };
  const branchFlights = new Map<string, Promise<string | null>>();
  const branch = (cwd: string) => {
    const existing = branchFlights.get(cwd);
    if (existing) return existing;
    const lookup = (async () => {
      try {
        const name = (await git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"])).trim();
        return name || null;
      } catch {
        // Detached HEAD exits non-zero.
        return null;
      }
    })();
    branchFlights.set(cwd, lookup);
    void lookup
      .finally(() => {
        if (branchFlights.get(cwd) === lookup) branchFlights.delete(cwd);
      })
      .catch(() => {});
    return lookup;
  };
  // An unset key or a missing remote exits non-zero: nothing to read.
  const read = (cwd: string, args: string[]) =>
    git(cwd, args).then(
      (out) => out.split(/\r?\n/)[0]!.trim(),
      () => "",
    );

  return {
    branch,
    async githubRemotes(cwd, knownBranch) {
      const [rawNames, current] = await Promise.all([
        git(cwd, ["remote"]).catch(() => ""),
        knownBranch !== undefined ? Promise.resolve(knownBranch) : branch(cwd),
      ]);
      const names = rawNames
        .split(/\r?\n/)
        .map((name) => name.trim())
        .filter((name) => REMOTE_NAME.test(name));
      if (!names.length) return {};
      const baseOrder = [...new Set(["origin", "upstream", ...[...names].sort()])]
        .filter((name) => names.includes(name))
        .slice(0, MAX_REMOTES);
      const repos = new Map<string, string>();
      const resolveRemote = async (name: string) => {
        // `get-url` applies `url.<base>.insteadOf` rewrites.
        const url = await read(cwd, ["remote", "get-url", name]);
        const repo = url ? await resolveGithubRemote(url, sshHostname) : undefined;
        if (repo) repos.set(name, repo);
      };
      const [tracking] = await Promise.all([
        current ? read(cwd, ["config", "--get", `branch.${current}.remote`]) : Promise.resolve(""),
        ...baseOrder.map(resolveRemote),
      ]);
      if (tracking && names.includes(tracking) && !baseOrder.includes(tracking))
        await resolveRemote(tracking);
      const order = [...new Set([tracking, ...baseOrder])]
        .filter((name) => names.includes(name))
        .slice(0, MAX_REMOTES);
      const head = order.find(
        (name) => repos.has(name) && (name !== "upstream" || name === tracking),
      );
      const parent = repos.has("upstream")
        ? "upstream"
        : head &&
            head !== "origin" &&
            repos.has("origin") &&
            repos.get("origin") !== repos.get(head)
          ? "origin"
          : undefined;
      return {
        ...(head ? { origin: repos.get(head)!, originRemote: head } : {}),
        ...(parent ? { upstream: repos.get(parent)!, upstreamRemote: parent } : {}),
      };
    },
    async defaultBranch(cwd, remote) {
      if (!REMOTE_NAME.test(remote)) return null;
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
}

const hostRun: CommandRunner = async (file, args, options) => {
  const { stdout } = await hostGitExec.exec(
    file,
    file === "git" ? ["-c", "core.pager=cat", ...args] : args,
    {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      timeout: options.timeout,
      maxBuffer: options.maxBuffer ?? 1024 * 1024,
      windowsHide: true,
      ...(file === "git" ? { env: { GIT_TERMINAL_PROMPT: "0" } } : {}),
    },
  );
  return stdout;
};

export const hostPullRequestGit: PullRequestGit = createPullRequestGit(hostRun);
