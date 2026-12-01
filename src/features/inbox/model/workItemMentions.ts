import {
  findWorkItemMentions,
  providerForAlias,
  WORK_ITEM_ALIASES,
  type WorkItemMention,
} from "./workItemRefs";
import {
  readWithDeadline,
  searchWorkItemMentions,
  WorkItemSearchError,
} from "./workItemMentionSearch";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import { remoteMachineFor } from "../../connections/public/connections";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import {
  githubStatus,
  listInboxItems,
  peekInboxList,
  type InboxItem,
  type InboxProvider,
  type InboxQuery,
} from "./githubTasks";
import { jiraConnected, knownJiraFilterIssues } from "./jira";
import { linearConnected } from "./linear";
import { gitlabConnected } from "./gitlab";
import { azureDevOpsConnected } from "./azureDevOps";

export { findWorkItemMentions, providerForAlias, WORK_ITEM_ALIASES, type WorkItemMention };

export function parseWorkItemQuery(
  query: string,
): { provider: InboxProvider; alias: string; rest: string } | null {
  const colon = query.indexOf(":");
  if (colon < 0) return null;
  const alias = query.slice(0, colon).toLowerCase();
  const provider = providerForAlias(alias);
  return provider ? { provider, alias, rest: query.slice(colon + 1) } : null;
}

export function workItemAliasHints(
  query: string,
  connected: readonly InboxProvider[],
): { provider: InboxProvider; aliases: readonly string[]; matched: string }[] {
  const prefix = query.toLowerCase();
  return [...new Set(connected)].flatMap((provider) => {
    const aliases = WORK_ITEM_ALIASES[provider];
    const matched = aliases.find((alias) => alias.startsWith(prefix));
    return matched ? [{ provider, aliases, matched }] : [];
  });
}

export function workItemMentionToken(item: InboxItem): string {
  if (item.provider === "jira" || item.provider === "linear")
    return `${item.provider}:${item.identifier || item.number}`;
  const alias = item.provider === "github" ? "gh" : item.provider === "gitlab" ? "gl" : "ado";
  const separator = item.provider === "gitlab" && item.kind === "pr" ? "!" : "#";
  return `${alias}:${item.repo}${separator}${item.number}`;
}

export function rankWorkItemMentions(
  items: readonly InboxItem[],
  query: string,
  provider?: InboxProvider,
): InboxItem[] {
  const parsed = parseWorkItemQuery(query.replace(/^@/, ""));
  const needle = (parsed?.rest ?? query).trim().toLowerCase();
  const filter = provider ?? parsed?.provider;
  return items
    .flatMap((item, index) => {
      if (filter && item.provider !== filter) return [];
      const refs = [
        item.identifier,
        String(item.number),
        `#${item.number}`,
        workItemMentionToken(item).split(":").slice(1).join(":"),
      ]
        .filter((ref): ref is string => !!ref)
        .map((ref) => ref.toLowerCase());
      const words = needle.split(/\s+/);
      const titleWords = item.title.toLowerCase().split(/\s+/);
      const rank = !needle
        ? 3
        : refs.includes(needle)
          ? 0
          : refs.some((ref) => ref.startsWith(needle))
            ? 1
            : words.every((word) => titleWords.some((title) => title.startsWith(word)))
              ? 2
              : -1;
      const closed = /^(done|completed|canceled|cancelled|closed|merged|removed)$/i.test(
        item.stateType || item.state,
      );
      const prefixLength = Math.min(
        ...refs.filter((ref) => ref.startsWith(needle)).map((ref) => ref.length),
      );
      return rank < 0 ? [] : [{ item, rank, index, closed, prefixLength }];
    })
    .sort(
      (a, b) =>
        Number(a.closed) - Number(b.closed) ||
        a.rank - b.rank ||
        (a.rank === 1 ? a.prefixLength - b.prefixLength || a.item.number - b.item.number : 0) ||
        a.index - b.index,
    )
    .slice(0, 10)
    .map(({ item }) => item);
}

const CONNECTION_TTL_MS = 60_000;
let connections: { providers: InboxProvider[]; expires: number } | undefined;
let connectionFlight: Promise<InboxProvider[]> | undefined;

export async function connectedWorkItemProviders(cwd?: string): Promise<InboxProvider[]> {
  const providers = await localWorkItemProviders();
  return cwd && isRemoteProjectPath(cwd) && !providers.includes("github")
    ? ["github", ...providers]
    : providers;
}

async function localWorkItemProviders(): Promise<InboxProvider[]> {
  if (connections && connections.expires > Date.now()) return [...connections.providers];
  if (connectionFlight) return [...(await connectionFlight)];
  const checks: [InboxProvider, () => Promise<{ connected: boolean }>][] = [
    ["github", githubStatus],
    ["jira", jiraConnected],
    ["linear", linearConnected],
    ["gitlab", gitlabConnected],
    ["azuredevops", azureDevOpsConnected],
  ];
  connectionFlight = Promise.all(
    checks.map(async ([provider, read]) => {
      try {
        return (await readWithDeadline(read)).connected ? provider : null;
      } catch {
        return null;
      }
    }),
  ).then((values) => {
    const providers = values.filter((value): value is InboxProvider => value !== null);
    connections = { providers, expires: Date.now() + CONNECTION_TTL_MS };
    return providers;
  });
  try {
    return [...(await connectionFlight)];
  } finally {
    connectionFlight = undefined;
  }
}

const CANDIDATE_QUERY: InboxQuery = { assignedToMe: false, state: "open", search: "" };

export function mergeWorkItemMentionCandidates(
  ...sources: readonly (readonly InboxItem[])[]
): InboxItem[] {
  const items = new Map<string, InboxItem>();
  for (const source of sources)
    for (const item of source) {
      const key =
        `${item.provider}:${item.identifier || `${item.repo}:${item.kind}:${item.number}`}`.toLowerCase();
      items.set(key, item);
    }
  return [...items.values()];
}

export function peekWorkItemMentionCandidates(cwd: string, provider?: InboxProvider): InboxItem[] {
  return mergeWorkItemMentionCandidates(
    peekInboxList([{ path: cwd }], CANDIDATE_QUERY)?.items ?? [],
    peekInboxList([{ path: cwd }], { ...CANDIDATE_QUERY, assignedToMe: true })?.items ?? [],
    knownJiraFilterIssues(),
  ).filter((item) => !provider || item.provider === provider);
}

/** Cached rows plus whatever the provider search found; `failure` says why it could not answer. */
export type WorkItemMentionSearchResult = {
  items: InboxItem[];
  failure?: WorkItemSearchError;
  /** Name of the connected machine the project lives on; absent for this computer. */
  machine?: string;
};

async function failureMachineName(cwd: string): Promise<string | undefined> {
  const parsed = parseRemotePath(cwd);
  if (!parsed) return undefined;
  return (await remoteMachineFor(parsed.environmentId).catch(() => undefined))?.name;
}

/** Search tracker rows, reporting a typed failure next to the cached rows instead of hiding it. */
export async function searchWorkItemMentionCandidates(
  cwd: string,
  provider: InboxProvider | undefined,
  search: string,
  connected?: readonly InboxProvider[],
  signal?: AbortSignal,
): Promise<WorkItemMentionSearchResult> {
  const cached = peekWorkItemMentionCandidates(cwd, provider);
  try {
    const providers = provider
      ? [provider]
      : (connected ?? (await connectedWorkItemProviders(cwd)));
    const found = await searchWorkItemMentions(cwd, providers, search, signal);
    return { items: mergeWorkItemMentionCandidates(cached, found) };
  } catch (error) {
    if (error instanceof WorkItemSearchError)
      return { items: cached, failure: error, machine: await failureMachineName(cwd) };
    console.warn("Work item mention candidates unavailable", error);
    return { items: cached };
  }
}

export async function workItemMentionCandidates(
  cwd: string,
  provider?: InboxProvider,
  search?: string,
  connected?: readonly InboxProvider[],
  signal?: AbortSignal,
): Promise<InboxItem[]> {
  if (search !== undefined) {
    const result = await searchWorkItemMentionCandidates(cwd, provider, search, connected, signal);
    if (result.failure && isRemoteProjectPath(cwd)) throw result.failure;
    return result.items;
  }
  const cached = peekWorkItemMentionCandidates(cwd, provider);
  try {
    const projects = [{ path: cwd }];
    const result =
      peekInboxList(projects, CANDIDATE_QUERY) ??
      (await readWithDeadline(() => listInboxItems(projects, CANDIDATE_QUERY)));
    return result.items.filter((item) => !provider || item.provider === provider);
  } catch (error) {
    console.warn("Work item mention candidates unavailable", error);
    return cached;
  }
}
