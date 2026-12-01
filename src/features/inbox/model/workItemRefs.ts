import { z } from "zod";
import { ignoredMentionMarkdown } from "../../../shared/lib/text/ignoredMentionMarkdown";
import type { InboxProvider } from "./githubTasks";
import { INBOX_CARD_URL_MAX } from "./inboxCard";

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

/** How many work items one message may name. */
export const WORK_ITEM_MENTION_LIMIT = 5;
/** The window answers with what it has by then; the Host waits a little longer. */
export const WORK_ITEM_WINDOW_MS = 3_500;

/** What the Host asks the app window for. Without a project folder, `cwd` is `null`. */
export const DesktopWorkItemReadSchema = z.strictObject({
  cwd: z.string().min(1).max(16_384).nullable(),
  items: z
    .array(
      z.strictObject({
        provider: z.enum(["gitlab", "azuredevops", "jira", "linear"]),
        ref: z.string().min(1).max(500),
      }),
    )
    .min(1)
    .max(WORK_ITEM_MENTION_LIMIT),
});
export type DesktopWorkItemRef = z.infer<typeof DesktopWorkItemReadSchema>["items"][number];

/** A read item. The Host keeps only these fields. A field the service did not give is absent. */
export const WorkItemDetailsSchema = z.object({
  kind: z.enum(["issue", "pr"]),
  title: z.string().optional(),
  state: z.string().optional(),
  url: z.string().optional(),
  body: z.string(),
});
export type WorkItemDetails = z.infer<typeof WorkItemDetailsSchema>;

/** Stands for an item whose details could not be read, when the app already knows its link. */
export const WorkItemLinkSchema = z.object({
  url: z
    .string()
    .max(INBOX_CARD_URL_MAX)
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const { protocol, username, password } = new URL(value);
      // A link with a sign-in in it must never reach a chat.
      return (protocol === "https:" || protocol === "http:") && !username && !password;
    }),
});
/** What a read gives for one item; `null` when there is nothing to give. */
export const WorkItemReadSchema = z.union([WorkItemDetailsSchema, WorkItemLinkSchema]).nullable();
export type WorkItemRead = z.infer<typeof WorkItemReadSchema>;

/** The different work items a text names. No tracker access, so the Host reads them too. */
export function findWorkItemMentions(
  text: string,
  limit = WORK_ITEM_MENTION_LIMIT,
): WorkItemMention[] {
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
    if (mentions.length === limit) break;
  }
  return mentions;
}
