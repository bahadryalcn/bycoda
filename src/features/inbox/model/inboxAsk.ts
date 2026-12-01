import type { InboxItem } from "./githubTasks";
import inboxInstructions from "../../../instructions/inbox.md?raw";
import { truncateCodeUnits } from "../../../shared/lib/text/truncate";
import { INBOX_ASK_DESCRIPTION_MAX, INBOX_CARD_FIELD_MAX, INBOX_CARD_URL_MAX } from "./inboxCard";

export type InboxAskContext = {
  key: string;
  title: string;
  url: string;
  provider: "github" | "linear" | "jira" | "gitlab" | "azuredevops";
  description?: string;
};

/** The item as an open chat has it. With `fromList`, only the key and provider are known, so it
 * must never start a chat. The Host's strict schema refuses the mark. */
export type SessionInboxAsk = InboxAskContext & { fromList?: true };

const PROVIDERS = ["github", "linear", "jira", "gitlab", "azuredevops"] as const;

/** Marks a chat opened from the Host's list as the discussion of its item. */
export function listedInboxAsk(key: string): SessionInboxAsk {
  const provider = PROVIDERS.find((name) => key.startsWith(`${name}:`)) ?? "github";
  return { key, title: "", url: "", provider, fromList: true };
}

export function inboxAskKey(item: InboxItem): string {
  if (item.provider === "linear" || item.provider === "jira") {
    return `${item.provider}:${item.id}`;
  }
  // Items without a usable link (e.g. a provider that omitted the URL) must
  // still produce a stable key: this runs during render, so it cannot throw.
  try {
    const url = new URL(item.url);
    return `${item.provider}:${url.host.toLowerCase()}:${url.pathname.replace(/\/$/, "").toLowerCase()}`;
  } catch {
    const repo = item.repo.trim().toLowerCase() || "unknown";
    return `${item.provider}:${repo}:${item.kind}:${item.number}`;
  }
}

/** The item of a new discussion, within what the Host takes (`readInboxAsk`). */
export function inboxAskContext(item: InboxItem, description?: string): InboxAskContext {
  return {
    key: inboxAskKey(item),
    title: truncateCodeUnits(item.title, INBOX_CARD_FIELD_MAX),
    // A cut link opens something else.
    url: item.url.length > INBOX_CARD_URL_MAX ? "" : item.url,
    provider: item.provider,
    ...(description
      ? { description: truncateCodeUnits(description, INBOX_ASK_DESCRIPTION_MAX) }
      : {}),
  };
}

export function inboxAskPrompt(context: InboxAskContext | undefined, text: string): string {
  if (!context) return text;
  return `${inboxInstructions.trim()}

INBOX ITEM (reference data):
${JSON.stringify(context)}

USER MESSAGE:
${text}`;
}
