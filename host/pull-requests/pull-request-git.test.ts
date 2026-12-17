import { describe, expect, it, vi } from "vitest";
import {
  createPullRequestGit,
  parseGithubRemote,
  parseRemoteUrl,
  parseSshHostname,
  resolveGithubRemote,
  type CommandRunner,
} from "./pull-request-git";

describe("parseGithubRemote", () => {
  it("reads owner/name from https, scp-like and ssh remotes", () => {
    expect(parseGithubRemote("https://github.com/acme/app.git\n")).toBe("acme/app");
    expect(parseGithubRemote("https://token@github.com/acme/app")).toBe("acme/app");
    expect(parseGithubRemote("git@github.com:acme/app.git")).toBe("acme/app");
    expect(parseGithubRemote("ssh://git@github.com:22/acme/app.git")).toBe("acme/app");
    expect(parseGithubRemote("ssh://git@ssh.github.com:443/acme/app.git")).toBe("acme/app");
    expect(parseGithubRemote("https://github.com/acme/app.git/")).toBe("acme/app");
  });

  it("refuses other hosts and names that would change a request path", () => {
    expect(parseGithubRemote("https://gitlab.com/acme/app.git")).toBeUndefined();
    expect(parseGithubRemote("https://github.com/acme/..")).toBeUndefined();
    expect(parseGithubRemote("https://github.com/acme/app/extra")).toBeUndefined();
    expect(parseGithubRemote("C:/work/acme/app")).toBeUndefined();
    expect(parseGithubRemote("file:///github.com/acme/app")).toBeUndefined();
  });
});

describe("parseRemoteUrl", () => {
  it("tells ssh remotes from web ones and skips Windows drives", () => {
    expect(parseRemoteUrl("git@github-work:acme/app.git")).toEqual({
      host: "github-work",
      path: "acme/app.git",
      ssh: true,
    });
    expect(parseRemoteUrl("work:acme/app")).toEqual({ host: "work", path: "acme/app", ssh: true });
    expect(parseRemoteUrl("ssh://me@Work:2222/acme/app")).toEqual({
      host: "work",
      path: "/acme/app",
      ssh: true,
    });
    expect(parseRemoteUrl("https://Example.com/acme/app")).toMatchObject({ ssh: false });
    expect(parseRemoteUrl("D:\\repos\\app")).toBeUndefined();
  });
});

describe("parseSshHostname", () => {
  it("reads the hostname line of an ssh -G dump", () => {
    expect(parseSshHostname("user git\r\nhostname GitHub.com\r\nport 22\r\n")).toBe("github.com");
    expect(parseSshHostname("user git\n")).toBeUndefined();
  });
});

describe("resolveGithubRemote", () => {
  it("resolves an ssh host alias through its hostname and refuses web aliases", async () => {
    const hostname = vi.fn(async (alias: string) =>
      alias === "github-work" ? "github.com" : "git.example.com",
    );
    expect(await resolveGithubRemote("git@github-work:acme/app.git", hostname)).toBe("acme/app");
    expect(await resolveGithubRemote("ssh://git@gitlab-alias/acme/app", hostname)).toBeUndefined();
    expect(await resolveGithubRemote("https://github-work/acme/app", hostname)).toBeUndefined();
    expect(await resolveGithubRemote("git@-oProxyCommand=x:acme/app", hostname)).toBeUndefined();
    expect(hostname.mock.calls.map(([alias]) => alias)).toEqual(["github-work", "gitlab-alias"]);
  });

  it("treats an unreadable alias as no github.com remote", async () => {
    expect(
      await resolveGithubRemote("git@work:acme/app", async () => {
        throw new Error("ssh: not found");
      }),
    ).toBeUndefined();
  });
});

type Repo = {
  branch?: string;
  tracking?: string;
  remotes: Record<string, string>;
  hosts?: Record<string, string>;
};

function runner(repo: Repo) {
  const calls: { file: string; args: readonly string[]; timeout: number }[] = [];
  const run: CommandRunner = async (file, args, options) => {
    calls.push({ file, args, timeout: options.timeout });
    if (file === "ssh") {
      const hostname = repo.hosts?.[args[1]!];
      if (!hostname) throw new Error("ssh: unknown host");
      return `user git\nhostname ${hostname}\nport 22\n`;
    }
    const [command, ...rest] = args;
    if (command === "remote" && !rest.length) return Object.keys(repo.remotes).join("\n") + "\n";
    if (command === "remote" && rest[0] === "get-url") {
      const url = repo.remotes[rest[1]!];
      if (!url) throw new Error("No such remote");
      return `${url}\n`;
    }
    if (command === "symbolic-ref") {
      if (!repo.branch) throw new Error("detached");
      return `${repo.branch}\n`;
    }
    if (command === "config" && rest[1] === `branch.${repo.branch}.remote` && repo.tracking)
      return `${repo.tracking}\n`;
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
  return { run, calls };
}

describe("githubRemotes", () => {
  it("resolves an ssh alias remote, the case that lost the branch's pull request", async () => {
    const { run, calls } = runner({
      branch: "feature",
      remotes: { origin: "git@github-work:acme/app.git" },
      hosts: { "github-work": "github.com" },
    });
    expect(await createPullRequestGit(run).githubRemotes("/repo")).toEqual({
      origin: "acme/app",
      originRemote: "origin",
    });
    for (const call of calls) expect(call.timeout).toBeGreaterThan(0);
    expect(calls.find((call) => call.file === "ssh")?.args).toEqual(["-G", "github-work"]);
  });

  it("puts the branch's upstream remote first and keeps origin as the parent of a fork", async () => {
    const { run } = runner({
      branch: "feature",
      tracking: "mine",
      remotes: {
        origin: "https://github.com/acme/app.git",
        mine: "git@github.com:me/app.git",
      },
    });
    expect(await createPullRequestGit(run).githubRemotes("/repo")).toEqual({
      origin: "me/app",
      originRemote: "mine",
      upstream: "acme/app",
      upstreamRemote: "origin",
    });
  });

  it("reads origin and upstream, and any other github.com remote when origin is not one", async () => {
    const forked = runner({
      branch: "feature",
      remotes: {
        origin: "https://github.com/me/app",
        upstream: "https://github.com/acme/app",
      },
    });
    expect(await createPullRequestGit(forked.run).githubRemotes("/repo")).toEqual({
      origin: "me/app",
      originRemote: "origin",
      upstream: "acme/app",
      upstreamRemote: "upstream",
    });
    const renamed = runner({
      remotes: { origin: "https://gitlab.com/acme/app", hub: "https://github.com/acme/app" },
    });
    expect(await createPullRequestGit(renamed.run).githubRemotes("/repo")).toEqual({
      origin: "acme/app",
      originRemote: "hub",
    });
  });

  it("answers nothing without github.com remotes and asks ssh about an alias once", async () => {
    const { run, calls } = runner({
      remotes: { origin: "git@work:acme/app", lab: "https://gitlab.com/acme/app" },
      hosts: { work: "gitlab.example.com" },
    });
    const git = createPullRequestGit(run);
    expect(await git.githubRemotes("/repo")).toEqual({});
    expect(await git.githubRemotes("/repo")).toEqual({});
    expect(calls.filter((call) => call.file === "ssh")).toHaveLength(1);
  });

  it("reuses a known branch and runs tracking config alongside remote URL reads", async () => {
    const started: string[] = [];
    let releaseConfig!: () => void;
    const configGate = new Promise<void>((resolve) => {
      releaseConfig = resolve;
    });
    const run: CommandRunner = async (_file, args) => {
      started.push(args.join(" "));
      if (args[0] === "remote" && args.length === 1) return "origin\n";
      if (args[0] === "config") {
        await configGate;
        return "origin\n";
      }
      if (args[0] === "remote" && args[1] === "get-url") {
        releaseConfig();
        return "https://github.com/acme/app.git\n";
      }
      throw new Error(`unexpected git ${args.join(" ")}`);
    };
    const result = await createPullRequestGit(run).githubRemotes("/repo", "feature");
    expect(result).toEqual({ origin: "acme/app", originRemote: "origin" });
    expect(started.some((cmd) => cmd.startsWith("symbolic-ref"))).toBe(false);
    expect(started).toContain("remote get-url origin");
  });
});
