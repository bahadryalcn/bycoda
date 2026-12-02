export const WORK_ITEM_PROVIDER_NAMES = {
  github: "GitHub",
  jira: "Jira",
  linear: "Linear",
  gitlab: "GitLab",
  azuredevops: "Azure DevOps",
} as const;

type WorkItemProvider = keyof typeof WORK_ITEM_PROVIDER_NAMES;

type CodeHost = "github" | "gitlab" | "azuredevops";

export type CodeHostWorkItem = { kind: "issue" | "pr"; repo: string; number: number };

export type WorkItemLink = {
  source: "url";
  ref: string;
  url: string;
  scope: string;
} & (
  | { provider: "jira" | "linear"; kind: "issue"; repo?: never }
  | ({ provider: CodeHost } & CodeHostWorkItem)
);

export type ChatWorkItemTarget =
  | WorkItemLink
  | { source: "mention"; provider: WorkItemProvider; ref: string };

export function workItemLabel(target: ChatWorkItemTarget): string {
  return `${WORK_ITEM_PROVIDER_NAMES[target.provider]} · ${target.ref}`;
}

/** Only recognized work-item routes get a tracker chip and an authenticated detail read. */
export function parseWorkItemLink(url: string): WorkItemLink | null {
  if (!/^https:\/\//i.test(url) || !URL.canParse(url)) return null;
  const { pathname, hostname, origin, username, password, port } = new URL(url);
  if (username || password || port) return null;
  const host = hostname.toLowerCase();

  const jira = host.endsWith(".atlassian.net")
    ? /^\/browse\/([a-z][a-z\d_]*-\d+)\/?$/i.exec(pathname)
    : null;
  if (jira) {
    return { source: "url", provider: "jira", kind: "issue", ref: jira[1]!, url, scope: origin };
  }

  const linear =
    host === "linear.app"
      ? /^\/([^/]+)\/issue\/([a-z][a-z\d_]*-\d+)(?:\/[^/]*)?\/?$/i.exec(pathname)
      : null;
  if (linear) {
    return {
      source: "url",
      provider: "linear",
      kind: "issue",
      ref: linear[2]!,
      url,
      scope: linear[1]!,
    };
  }

  if (host === "github.com" || host === "www.github.com") {
    const match = /^\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/([1-9]\d*)(?:\/|$)/i.exec(pathname);
    return codeHostLink("github", match, url, origin);
  }
  if (host === "gitlab.com") {
    const match = /^\/((?:[^/]+\/)+[^/]+)\/-\/(issues|merge_requests)\/([1-9]\d*)(?:\/|$)/i.exec(
      pathname,
    );
    return codeHostLink("gitlab", match, url, origin);
  }
  if (host === "dev.azure.com" || host.endsWith(".visualstudio.com")) {
    const organization =
      host === "dev.azure.com"
        ? /^\/([^/]+)(?=\/)/.exec(pathname)?.[1]
        : host.slice(0, -".visualstudio.com".length);
    if (!organization) return null;
    const scope = "dev.azure.com/" + organization;
    const path = host === "dev.azure.com" ? pathname.slice(organization.length + 1) : pathname;
    const pull = /^\/([^/]+)\/_git\/([^/]+)\/(pullrequest)\/([1-9]\d*)(?:\/|$)/i.exec(path);
    if (pull) {
      return codeHostLink(
        "azuredevops",
        [path, pull[1] + "/" + pull[2], pull[3]!, pull[4]!],
        url,
        scope,
      );
    }
    const issue = /^\/([^/]+)\/_workitems\/(edit)\/([1-9]\d*)(?:\/|$)/i.exec(path);
    return codeHostLink("azuredevops", issue, url, scope);
  }
  return null;
}

function codeHostLink(
  provider: CodeHost,
  match: readonly string[] | null,
  url: string,
  scope: string,
): WorkItemLink | null {
  if (!match) return null;
  const number = Number(match[3]);
  if (!Number.isSafeInteger(number)) return null;
  let repo: string;
  try {
    const parts = match[1]!.split("/").map(decodeURIComponent);
    if (parts.some((part) => !part.trim() || /[/\\#?!]/.test(part))) return null;
    repo = parts.join("/");
  } catch {
    return null;
  }
  const kind = /^(issues|edit)$/i.test(match[2]!) ? "issue" : "pr";
  const ref = provider === "gitlab" && kind === "pr" ? "!" + number : "#" + number;
  return { source: "url", provider, kind, ref, url, scope, repo, number };
}
