import { hasControlCharacters } from "../lib/controlCharacters";
import { workItemLabel, type ChatWorkItemTarget } from "./workItemLinks";

const MESSAGING_LABELS = {
  email: "Email",
  slack: "Slack",
  discord: "Discord",
  teams: "Microsoft Teams",
} as const;

export type MessageThreadReference = {
  source: "message";
  provider: keyof typeof MESSAGING_LABELS;
  accountId: string;
  revision: number;
  threadId: string;
};

export type IntegrationPageLink = {
  source: "integration-page";
  label: string;
  url: string;
  icon: "mail" | "document" | "link" | "slack" | "discord" | "teams";
};

export type ChatIntegrationTarget =
  | ChatWorkItemTarget
  | MessageThreadReference
  | IntegrationPageLink;

export function integrationLabel(target: ChatIntegrationTarget): string {
  if (target.source === "integration-page") return target.label;
  if (target.source === "message") return MESSAGING_LABELS[target.provider];
  return workItemLabel(target);
}

const MESSAGE_ORIGIN = "bycoda://message/v1/";
const ACCOUNT_ID = /^[a-z0-9-]{1,64}$/i;

function validThreadId(id: string): boolean {
  return (
    id.length > 0 &&
    id.length <= 512 &&
    id.trim() === id &&
    id !== "." &&
    id !== ".." &&
    !hasControlCharacters(id)
  );
}

export function buildMessageLink(target: MessageThreadReference): string {
  const id = encodeURIComponent(target.threadId).replace(
    /[!'()*]/g,
    (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase(),
  );
  return MESSAGE_ORIGIN + [target.provider, target.accountId, target.revision, id].join("/");
}

export function parseMessageLink(href: string): MessageThreadReference | null {
  if (href.length > 4096 || !href.startsWith(MESSAGE_ORIGIN)) return null;
  const parts = href.slice(MESSAGE_ORIGIN.length).split("/");
  const [provider, accountId, revisionText, encoded] = parts;
  if (
    parts.length !== 4 ||
    !provider ||
    !Object.prototype.hasOwnProperty.call(MESSAGING_LABELS, provider) ||
    !ACCOUNT_ID.test(accountId ?? "") ||
    !/^[1-9]\d*$/.test(revisionText ?? "")
  )
    return null;
  const revision = Number(revisionText);
  if (!Number.isSafeInteger(revision)) return null;
  try {
    const threadId = decodeURIComponent(encoded!);
    if (!validThreadId(threadId)) return null;
    const target: MessageThreadReference = {
      source: "message",
      provider: provider as MessageThreadReference["provider"],
      accountId: accountId!,
      revision,
      threadId,
    };
    return buildMessageLink(target) === href ? target : null;
  } catch {
    return null;
  }
}

type IntegrationBrand = readonly [string, IntegrationPageLink["icon"]];
const INTEGRATION_HOSTS: Readonly<Record<string, IntegrationBrand>> = {
  "github.com": ["GitHub", "link"],
  "gitlab.com": ["GitLab", "link"],
  "dev.azure.com": ["Azure DevOps", "link"],
  "linear.app": ["Linear", "link"],
  "mail.google.com": ["Gmail", "mail"],
  "outlook.live.com": ["Outlook", "mail"],
  "outlook.office.com": ["Outlook", "mail"],
  "outlook.office365.com": ["Outlook", "mail"],
  "mail.yahoo.com": ["Yahoo Mail", "mail"],
  "icloud.com": ["iCloud", "link"],
  "slack.com": ["Slack", "slack"],
  "discord.com": ["Discord", "discord"],
  "teams.microsoft.com": ["Microsoft Teams", "teams"],
  "teams.live.com": ["Microsoft Teams", "teams"],
  "drive.google.com": ["Google Drive", "document"],
  "docs.google.com": ["Google Docs", "document"],
  "onedrive.live.com": ["OneDrive", "document"],
  "notion.so": ["Notion", "document"],
  "figma.com": ["Figma", "document"],
};
const INTEGRATION_SUFFIXES: readonly [string, IntegrationBrand][] = [
  [".atlassian.net", ["Jira", "link"]],
  [".slack.com", ["Slack", "slack"]],
  [".visualstudio.com", ["Azure DevOps", "link"]],
  [".sharepoint.com", ["SharePoint", "document"]],
  [".notion.site", ["Notion", "document"]],
];

/** Website identity only. Connected content is resolved by its own provider reader. */
export function parseIntegrationPage(url: string): IntegrationPageLink | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password)
    return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const brand =
    (Object.prototype.hasOwnProperty.call(INTEGRATION_HOSTS, host)
      ? INTEGRATION_HOSTS[host]
      : undefined) ?? INTEGRATION_SUFFIXES.find(([suffix]) => host.endsWith(suffix))?.[1];
  if (!brand) return null;
  const [label, icon] = brand;
  return { source: "integration-page", label, icon, url };
}
