import type { RankedFile } from "../../files";
import { fuzzyMatch } from "../../../shared/lib/fuzzy";
import {
  findMailMentions,
  parseMailRef,
  subscribeMailInvalidation,
} from "../../messaging/public/mailRefs";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { getGroupLockView, subscribeGroupLock } from "../../group-lock/public/projectLock";
import {
  isMessagingExperimentalEnabled,
  subscribeExperimentalFeature,
} from "../../settings/public/experimentalFeatures";
import { isMarkdownBlockquotePosition } from "./quoteDraft";

export const MAIL_MENTION_ALIASES = ["mail", "email"] as const;
export const MAIL_MENTION_HINT_PATH = "mail-mention-hint/";
export const MAIL_MENTION_ITEM_PREFIX = "mail-mention/";

export type MailMentionOption = {
  token: string;
  title: string;
  subtitle: string;
};

export type MailMentionTarget =
  | { kind: "hint"; token: string }
  | { kind: "item"; token: string; title: string; subtitle: string };

export type MailMentionRow = RankedFile & { mail: MailMentionTarget };

export type ParsedMailMention = {
  accountId: string;
  accountRevision: number;
  threadId: string;
  ref: string;
};

export type MailMentionRange = {
  raw: string;
  ref: string;
  start: number;
  end: number;
};

const MAX_REMEMBERED_MAIL_TITLES = 100;
const MAX_MAIL_CHIP_TITLE_GRAPHEMES = 36;
const rememberedMailTitles = new Map<string, string>();
const titleListeners = new Set<() => void>();
let titlesVersion = 0;

function notifyMailTitlesChanged() {
  titlesVersion += 1;
  for (const listener of titleListeners) listener();
}

export function isMailMentionUnlocked(): boolean {
  const view = getGroupLockView();
  return view.storageAvailable !== false && view.lock.lockedGroupIds.size === 0;
}

// The picker and chips subscribe to availability. Keep the same snapshot for non-React callers.
let titlesAllowed = isMailMentionUnlocked() && isMessagingExperimentalEnabled("email");

export function clearMailMentionTitles(): void {
  if (rememberedMailTitles.size === 0) return;
  rememberedMailTitles.clear();
  notifyMailTitlesChanged();
}

subscribeMailInvalidation(clearMailMentionTitles);

function syncTitleAccess() {
  titlesAllowed = isMailMentionUnlocked() && isMessagingExperimentalEnabled("email");
  if (!titlesAllowed) clearMailMentionTitles();
}
subscribeGroupLock(syncTitleAccess);
subscribeExperimentalFeature("messaging-email", syncTitleAccess);

export function subscribeMailMentionTitles(listener: () => void): () => void {
  titleListeners.add(listener);
  return () => {
    titleListeners.delete(listener);
  };
}

export function getMailMentionTitlesVersion(): number {
  return titlesVersion;
}

export function parseMailMentionToken(value: string): ParsedMailMention | null {
  const parsed = parseMailRef(value);
  if (!parsed) return null;
  const { accountId, accountRevision, threadId } = parsed;
  return { ...parsed, ref: `${accountId}_${accountRevision}_${threadId.slice(2)}` };
}

export function findMailMentionRanges(
  text: string,
  { markdownTree = false } = {},
): MailMentionRange[] {
  return findMailMentions(text, markdownTree ? isMarkdownBlockquotePosition : undefined);
}

export function rememberMailMentionTitle(token: string, title: string): void {
  if (!titlesAllowed) return;
  const parsed = parseMailMentionToken(token);
  const clean = title.trim();
  if (!parsed || !clean) return;
  const existing = rememberedMailTitles.get(parsed.ref);
  if (existing === clean) return;
  if (rememberedMailTitles.has(parsed.ref)) rememberedMailTitles.delete(parsed.ref);
  rememberedMailTitles.set(parsed.ref, clean);
  if (rememberedMailTitles.size > MAX_REMEMBERED_MAIL_TITLES) {
    const oldest = rememberedMailTitles.keys().next().value;
    if (oldest !== undefined) rememberedMailTitles.delete(oldest);
  }
  notifyMailTitlesChanged();
}

export function peekMailMentionTitle(token: string, allowTitle = true): string | undefined {
  if (!allowTitle || !titlesAllowed) return undefined;
  const parsed = parseMailMentionToken(token);
  return parsed ? rememberedMailTitles.get(parsed.ref) : undefined;
}

/** Compact readable chip label for an opaque `@mail:` token; never leaks titles when locked. */
export function mailMentionChipLabel(token: string, fallback = "Mail", allowTitle = true): string {
  const title = peekMailMentionTitle(token, allowTitle);
  return title
    ? `${fallback} · ${truncateGraphemes(title, MAX_MAIL_CHIP_TITLE_GRAPHEMES)}`
    : fallback;
}

export function mailMentionOf(file: { path: string }): MailMentionTarget | undefined {
  return (file as Partial<MailMentionRow>).mail;
}

export function parseMailMentionQuery(query: string): { alias: string; needle: string } | null {
  const match = /^(mail|email):(.*)$/i.exec(query);
  return match ? { alias: match[1]!.toLowerCase(), needle: match[2]! } : null;
}

export function mailMentionAliasHint(
  query: string,
): (typeof MAIL_MENTION_ALIASES)[number] | undefined {
  const prefix = query.toLowerCase();
  return MAIL_MENTION_ALIASES.find((alias) => alias.startsWith(prefix));
}

/** Token text without its leading `@`, ready for `replaceMentionToken`. */
export function mailMentionInsertLabel(target: MailMentionTarget): string {
  return target.token.startsWith("@") ? target.token.slice(1) : target.token;
}

/** Discoverable Mail shortcut row for `@`, `@ma`, `@email` before entering explicit scope. */
export function mailMentionHintRows(query: string): MailMentionRow[] {
  if (parseMailMentionQuery(query)) return [];
  const alias = mailMentionAliasHint(query);
  if (!alias) return [];
  return [
    {
      name: "Mail",
      path: `${MAIL_MENTION_HINT_PATH}mail`,
      relative: "mail:",
      score: 0,
      positions: [],
      mail: { kind: "hint", token: "mail:" },
    },
  ];
}

export function mailMentionItemRows(
  options: readonly MailMentionOption[],
  needle: string,
): MailMentionRow[] {
  const trimmed = needle.trim();
  return options.flatMap((option): MailMentionRow[] => {
    if (!parseMailMentionToken(option.token)) return [];
    const match = trimmed ? fuzzyMatch(trimmed, option.title) : null;
    const relative = option.token.startsWith("@") ? option.token.slice(1) : option.token;
    return [
      {
        name: option.title,
        path: `${MAIL_MENTION_ITEM_PREFIX}${option.token}`,
        relative,
        score: match?.score ?? 0,
        positions: match?.positions ?? [],
        mail: {
          kind: "item",
          token: option.token,
          title: option.title,
          subtitle: option.subtitle,
        },
      },
    ];
  });
}
