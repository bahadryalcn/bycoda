import {
  inboxItemRef,
  type GithubLabel,
  type InboxItem,
  type InboxKind,
  type InboxProvider,
} from "./githubTasks";
import { truncateCodeUnits } from "../../../shared/lib/text/truncate";
import { INBOX_CARD_FIELD_MAX, INBOX_CARD_PROMPT_MAX, INBOX_CARD_URL_MAX } from "./inboxCard";

export function inboxStartDraft(item: InboxItem, body?: string): string {
  if (item.provider === "linear" || item.provider === "jira") {
    const provider = item.provider === "jira" ? "Jira" : "Linear";
    const id = item.identifier?.trim() || `${provider} #${item.number}`;
    const title = item.title.trim() || id;
    const lines = [`Work on this ${provider} issue:`, "", `${id} ${title}`];
    const url = item.url.trim();
    if (url) lines.push(url);
    const description = body?.trim();
    if (description) {
      lines.push("", description);
    }
    return `${lines.join("\n")}\n`;
  }
  const kind = item.kind === "pr" ? "pull request" : "issue";
  const provider =
    item.provider === "gitlab" ? "GitLab" : item.provider === "azuredevops" ? "ADO" : "GitHub";
  const providerKind = item.provider === "gitlab" && item.kind === "pr" ? "merge request" : kind;
  const title = item.title.trim() || `${provider} ${providerKind} #${item.number}`;
  const lines = [`Work on this ${provider} ${providerKind}:`, "", `#${item.number} ${title}`];
  const url = item.url.trim();
  if (url) lines.push(url);
  return `${lines.join("\n")}\n`;
}

/** Compact chip shown above the composer when starting from Inbox. */
export type InboxComposerCard = {
  provider: InboxProvider;
  kind: InboxKind;
  identifier: string;
  title: string;
  url: string;
  source: string;
  labels: GithubLabel[];
  prompt: string;
};

export function inboxComposerCard(item: InboxItem, body?: string): InboxComposerCard {
  const tracker = item.provider === "linear" || item.provider === "jira";
  return boundedInboxCard({
    provider: item.provider,
    kind: item.kind,
    identifier: inboxItemRef(item),
    title: item.title.trim() || inboxItemRef(item),
    url: item.url,
    source: (tracker ? item.teamName || item.repo : item.repo) ?? "",
    labels: item.labels,
    prompt: inboxStartDraft(item, body).trimEnd(),
  });
}

/** Cuts a card to the limits the Host enforces. */
export function boundedInboxCard(card: InboxComposerCard): InboxComposerCard {
  const short = (text: string) => truncateCodeUnits(text, INBOX_CARD_FIELD_MAX);
  const url = card.url.trim();
  return {
    ...card,
    identifier: short(card.identifier),
    title: short(card.title),
    // A cut link opens something else.
    url: url.length > INBOX_CARD_URL_MAX ? "" : url,
    source: short(card.source),
    labels: card.labels
      .slice(0, 2)
      .map(({ name, color }) => ({ name: short(name), color: short(color) })),
    prompt: boundedPrompt(card.prompt),
  };
}

const PROMPT_CUT = "\n\n[The rest of this item was left out. Read it in its source.]";

function boundedPrompt(prompt: string): string {
  if (prompt.length <= INBOX_CARD_PROMPT_MAX) return prompt;
  return truncateCodeUnits(prompt, INBOX_CARD_PROMPT_MAX - PROMPT_CUT.length) + PROMPT_CUT;
}

export { composeInboxMessage } from "./inboxCard";
