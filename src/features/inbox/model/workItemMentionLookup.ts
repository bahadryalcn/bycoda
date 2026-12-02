import {
  githubWorkItem,
  GITHUB_WORK_ITEM_FRESH_MS,
  inboxItemKey,
  type InboxItem,
  type InboxProvider,
} from "./githubTasks";
import { searchWorkItemMentions } from "./workItemMentionSearch";
import { parseWorkItemLink, type ChatWorkItemTarget } from "../../../shared/model/workItemLinks";
import {
  findWorkItemMentions,
  peekWorkItemMentionCandidates,
  workItemMentionCandidates,
  workItemMentionToken,
  type WorkItemMention,
} from "./workItemMentions";

// shortcut: session-lifetime memory of picked rows, cleared on reload; persist with the
// message if transcript chips must open instantly after a restart.
const picked = new Map<string, InboxItem>();

function mentionKey(mention: Pick<WorkItemMention, "provider" | "ref">): string {
  return `${mention.provider}:${mention.ref.toLowerCase()}`;
}

/** Parses one `@alias:ref` token; `null` when the alias names no provider. */
export function parseWorkItemMentionToken(token: string): WorkItemMention | null {
  return findWorkItemMentions(token.trim())[0] ?? null;
}

/** Remembers a row picked in the composer so its chip opens without a provider read. */
export function rememberWorkItemMention(item: InboxItem): void {
  const mention = parseWorkItemMentionToken(`@${workItemMentionToken(item)}`);
  if (mention) picked.set(mentionKey(mention), item);
}

/** Whether `item` is the work item the token names; repository-less refs match any repo. */
export function workItemMatchesMention(
  item: InboxItem,
  mention: Pick<WorkItemMention, "provider" | "ref">,
): boolean {
  if (item.provider !== mention.provider) return false;
  if (mention.provider === "jira" || mention.provider === "linear")
    return item.identifier?.toLowerCase() === mention.ref.toLowerCase();
  const match = /^(?:(.+)([#!])|#?)(\d+)$/.exec(mention.ref);
  if (!match || item.number !== Number(match[3])) return false;
  if (match[1] && item.repo.toLowerCase() !== match[1].toLowerCase()) return false;
  if (mention.provider === "gitlab" && match[2])
    return item.kind === (match[2] === "!" ? "pr" : "issue");
  return true;
}

function searchText(provider: InboxProvider, ref: string): string {
  if (provider === "jira" || provider === "linear") return ref;
  return /(\d+)$/.exec(ref)?.[1] ?? ref;
}

/** Synchronous hit from picked rows or cached Inbox lists. */
export function peekWorkItemMention(token: string, cwd: string): InboxItem | null {
  const mention = parseWorkItemMentionToken(token);
  if (!mention) return null;
  return (
    picked.get(mentionKey(mention)) ??
    peekWorkItemMentionCandidates(cwd, mention.provider).find((item) =>
      workItemMatchesMention(item, mention),
    ) ??
    null
  );
}

/** Finds the Inbox item behind a chat token; `null` when the provider has no match. */
export async function lookupWorkItemMention(
  token: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<InboxItem | null> {
  const known = peekWorkItemMention(token, cwd);
  if (known) return known;
  const mention = parseWorkItemMentionToken(token);
  if (!mention) return null;
  const found = await workItemMentionCandidates(
    cwd,
    mention.provider,
    searchText(mention.provider, mention.ref),
    [mention.provider],
    signal,
  );
  const item = found.find((entry) => workItemMatchesMention(entry, mention)) ?? null;
  if (item) picked.set(mentionKey(mention), item);
  return item;
}

/** Resolve under the current Inbox access before displaying a work item in chat. */
export async function resolveChatWorkItem(
  target: ChatWorkItemTarget,
  cwd: string,
  signal: AbortSignal,
): Promise<InboxItem | null> {
  if (target.source === "url" && target.provider === "github") {
    const item = await githubWorkItem(cwd, target.repo, target.kind, target.number, {
      maxAgeMs: GITHUB_WORK_ITEM_FRESH_MS,
    });
    signal.throwIfAborted();
    return { ...item, provider: target.provider, projectPath: cwd };
  }

  const { provider, ref } = target;
  const query =
    target.source === "url" &&
    (provider === "gitlab" || (provider === "azuredevops" && target.kind === "pr"))
      ? target.repo + ref
      : ref;
  const items = await searchWorkItemMentions(cwd, [provider], query, signal);
  signal.throwIfAborted();
  if (target.source === "mention") {
    const matches = new Map(
      items
        .filter((item) => workItemMatchesMention(item, target))
        .map((item) => [inboxItemKey(item), item]),
    );
    return matches.size === 1 ? (matches.values().next().value ?? null) : null;
  }
  return (
    items.find((item) => {
      if (item.provider !== provider || !item.url) return false;
      const candidate = parseWorkItemLink(item.url);
      return (
        candidate?.provider === provider &&
        candidate.kind === target.kind &&
        candidate.scope.toLowerCase() === target.scope.toLowerCase() &&
        candidate.ref.toLowerCase() === ref.toLowerCase() &&
        candidate.repo?.toLowerCase() === target.repo?.toLowerCase()
      );
    }) ?? null
  );
}
