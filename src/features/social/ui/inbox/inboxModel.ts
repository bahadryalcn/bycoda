import { t } from "../../../../shared/i18n";
import { SOCIAL_PLATFORM_NAMES } from "../../model/social";
import { capabilityReasonText } from "../common/capabilityText";
import type { InboxItem, InboxReplyOptions, InboxStatus, UnreadableAccount } from "./inboxTypes";

export function statusText(status: InboxStatus): string {
  switch (status) {
    case "unread":
      return t("Unread");
    case "replied":
      return t("Replied");
    case "assigned":
      return t("Assigned");
    case "done":
      return t("Done");
  }
}

/** Badge tone of a conversation status: unread needs attention, replied is active, done is settled. */
export function statusTone(status: InboxStatus): "warning" | "accent" | "info" | "success" {
  switch (status) {
    case "unread":
      return "warning";
    case "replied":
      return "accent";
    case "assigned":
      return "info";
    case "done":
      return "success";
  }
}

/** Why the reply box is blocked, in plain words. Undefined when a reply can be sent. */
export function replyBlockedText(options: InboxReplyOptions): string | undefined {
  if (options.templatesOnly)
    return t("This conversation requires a template. Template replies are unavailable here.");
  if (options.canReply) return undefined;
  switch (options.reasonCode) {
    case "window.expired":
      return t("The reply window has closed. Replies are unavailable here.");
    case "platform.reply_not_allowed":
      return t("The platform does not allow replies to this conversation.");
    case undefined:
      return t("This account cannot reply right now.");
    default:
      return capabilityReasonText({
        status: "unsupported",
        reasonCode: options.reasonCode,
      });
  }
}

/** "Can't read messages on <account>: <reason>". The reason comes from the capability code. */
export function unreadableText(account: UnreadableAccount, accountName: string): string {
  return t("Can't read messages on {p0}: {p1}", {
    p0: accountName || SOCIAL_PLATFORM_NAMES[account.platform],
    p1: capabilityReasonText({
      status: "unsupported",
      reasonCode: account.reasonCode,
    }),
  });
}

/** One message of a conversation, as the view draws it. */
export type MessageLine = {
  accountId?: string;
  kind?: "message" | "comment" | "interaction";
  platform?: string;
  id: string;
  at: number;
  direction: "inbound" | "outbound";
  text: string;
};

/** Loaded timeline pages (newest first, as fetched) as one oldest-first list. */
export function timelineLines(pages: readonly { events: readonly MessageLine[] }[]): MessageLine[] {
  return [...pages].reverse().flatMap((page) => page.events);
}

/** Conversations grouped under one post context. */
export type InboxPostGroup = {
  key: string;
  title: string;
  items: InboxItem[];
};

/** Never use sender names as post identities. Older Hosts and DMs stay flat. */
export function groupInboxItemsByPost(items: readonly InboxItem[]): InboxPostGroup[] {
  const groups: InboxPostGroup[] = [];
  const byKey = new Map<string, InboxPostGroup>();
  for (const item of items) {
    if (item.kind !== "comment" || !item.platformPostId) {
      groups.push({ key: item.threadId, title: "", items: [item] });
      continue;
    }
    const key = JSON.stringify([item.accountId, item.platformPostId]);
    let group = byKey.get(key);
    if (!group) {
      group = { key, title: t("Post {p0}", { p0: item.platformPostId }), items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}
