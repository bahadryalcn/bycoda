import { ignoredMentionMarkdown } from "../../../shared/lib/text/ignoredMentionMarkdown";
import type { InboxProvider } from "./githubTasks";

/** Canonical alias first; inserted code-host tokens use the familiar short alias. */
export const WORK_ITEM_ALIASES: Readonly<Record<InboxProvider, readonly string[]>> = {
  github: ["github", "gh"],
  jira: ["jira", "jr", "j"],
  linear: ["linear", "lin", "ln"],
  gitlab: ["gitlab", "gl"],
  azuredevops: ["ado", "azure", "az"],
};

export function providerForAlias(alias: string): InboxProvider | undefined {
  return (Object.keys(WORK_ITEM_ALIASES) as InboxProvider[]).find((provider) =>
    WORK_ITEM_ALIASES[provider].includes(alias.toLowerCase()),
  );
}

export type WorkItemMention = {
  provider: InboxProvider;
  alias: string;
  ref: string;
  raw: string;
  start: number;
  end: number;
};

/** The work items a text names, up to five. No tracker access, so the Host reads them too. */
export function findWorkItemMentions(text: string): WorkItemMention[] {
  const ignored = ignoredMentionMarkdown(text);
  const mentions: WorkItemMention[] = [];
  const seen = new Set<string>();
  const pattern = /(^|\s)@([a-z]+):([^\s]+)/gi;
  for (const match of text.matchAll(pattern)) {
    const start = match.index + match[1]!.length;
    if (ignored[start]) continue;
    const alias = match[2]!.toLowerCase();
    const provider = providerForAlias(alias);
    const ref = match[3]!.replace(/[.,;:!?)\]}"']+$/g, "");
    if (!provider || !ref) continue;
    const key = `${provider}:${ref.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const end = start + alias.length + 2 + ref.length;
    mentions.push({ provider, alias, ref, raw: text.slice(start, end), start, end });
    if (mentions.length === 5) break;
  }
  return mentions;
}
