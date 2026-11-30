import {
  chatCitationToken,
  chipCitationLabel,
  extractChatCitations,
  isChipCitation,
  withChatCitations,
  type ComposerCitation,
} from "./chatCitation";
import { findTokenMatches, rewriteTokenMatches, type TokenMatch } from "./attachmentTokens";

/**
 * Inline `[quote1]` references to a draft's or message's citations.
 *
 * The citation list stays the authority: a token is plain text that lets the
 * user place a quote inside a sentence. Deleting a message quote's token keeps
 * the quote; a file comment or terminal result goes with the last token a user
 * edit removes (`isChipCitation`).
 */
export function chatCitationTokens(count: number): string[] {
  return Array.from({ length: count }, (_, index) => chatCitationToken(index));
}

/** Tokens in `text` that name one of `count` citations, outside code. */
export function findCitationTokens(
  text: string,
  count: number,
  code?: readonly (readonly [number, number])[],
): TokenMatch[] {
  return findTokenMatches(text, chatCitationTokens(count), [], undefined, code);
}

/** The text cut into plain runs and the tokens that name a citation. */
export function splitCitationTokens(
  text: string,
  count: number,
  code?: readonly (readonly [number, number])[],
): ({ text: string } | { token: string; index: number })[] {
  const parts: ({ text: string } | { token: string; index: number })[] = [];
  let at = 0;
  for (const match of findCitationTokens(text, count, code)) {
    if (match.start > at) parts.push({ text: text.slice(at, match.start) });
    parts.push({ token: match.token, index: match.index });
    at = match.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/**
 * File comments and terminal results whose last token a user edit took out of the text. One
 * that had no token before the edit is kept, so a row-only citation never vanishes.
 */
export function fileCitationsDroppedByEdit(
  before: string,
  after: string,
  citations: readonly ComposerCitation[],
): number[] {
  if (before === after || !citations.some(isChipCitation)) return [];
  const had = new Set(findCitationTokens(before, citations.length).map((match) => match.index));
  const kept = new Set(findCitationTokens(after, citations.length).map((match) => match.index));
  return citations.flatMap((citation, index) =>
    isChipCitation(citation) && had.has(index) && !kept.has(index) ? [index] : [],
  );
}

/**
 * Whether `text` holds a `[quoteN]` token for every comment that the edit from
 * `before` to `after` dropped (numbered as in `before`), so undoing it may bring them back.
 */
export function citationTokensRestored(
  text: string,
  before: { citations: readonly ComposerCitation[] },
  after: { citations: readonly ComposerCitation[] },
): boolean {
  const kept = new Set(after.citations.map((citation) => citation.id));
  const present = new Set(findCitationTokens(text, before.citations.length).map((m) => m.index));
  const dropped = before.citations.flatMap((citation, index) =>
    kept.has(citation.id) ? [] : [index],
  );
  return dropped.length > 0 && dropped.every((index) => present.has(index));
}

/** Takes the citations at `indices` out of the list and renumbers the text's tokens. */
export function dropCitations(
  text: string,
  citations: readonly ComposerCitation[],
  indices: readonly number[],
): { text: string; citations: ComposerCitation[] } {
  let next = text;
  let count = citations.length;
  for (const index of [...indices].sort((a, b) => b - a)) {
    next = removeCitationFromText(next, count, index);
    count -= 1;
  }
  const dropped = new Set(indices);
  return { text: next, citations: citations.filter((_, index) => !dropped.has(index)) };
}

/** Clipboard type that carries copied quote tokens together with their snapshots. */
export const CITATION_CLIPBOARD_TYPE = "application/x-bycoda-citations";

/**
 * Clipboard contents for a selection holding file comment or terminal result chips. `payload` is
 * the selected text with those chips renumbered from `[quote1]` plus their
 * snapshots; `plain` names each chip by its label for other apps. Message quote
 * tokens stay with the draft's quote (a cut keeps it), so they are left out.
 * Null when the selection holds no such chip.
 */
export function citationClipboard(
  selected: string,
  citations: readonly ComposerCitation[],
): { payload: string; plain: string } | null {
  const matches = findCitationTokens(selected, citations.length);
  const order = [
    ...new Set(
      matches.filter((match) => isChipCitation(citations[match.index])).map((m) => m.index),
    ),
  ];
  if (!order.length) return null;
  const text = rewriteTokenMatches(selected, matches, (match) =>
    order.includes(match.index) ? chatCitationToken(order.indexOf(match.index)) : "",
  );
  const plain = rewriteTokenMatches(selected, matches, (match) => {
    const citation = citations[match.index];
    return isChipCitation(citation) ? chipCitationLabel(citation) : "";
  });
  return {
    payload: withChatCitations(
      text,
      order.map((index) => citations[index]),
    ),
    plain,
  };
}

/**
 * Reads a payload from `citationClipboard` for a draft that already holds
 * `count` citations: the text to insert, with tokens numbered after the
 * existing ones, and the snapshots to append. Null for foreign or invalid data.
 */
export function pastedCitations(
  payload: string,
  count: number,
): { text: string; citations: ComposerCitation[] } | null {
  const { text, citations } = extractChatCitations(payload);
  if (!citations.length) return null;
  const matches = findCitationTokens(text, citations.length);
  return {
    text: rewriteTokenMatches(text, matches, (match) => chatCitationToken(count + match.index)),
    // A pasted copy is its own citation, so editing one comment never edits the other.
    citations: citations.map((citation) => ({ ...citation, id: crypto.randomUUID() })),
  };
}

/** Removes the citation token at `removedIndex` and renumbers the rest to stay gapless. */
export function removeCitationFromText(text: string, count: number, removedIndex: number): string {
  if (removedIndex < 0 || removedIndex >= count) return text;
  const after = chatCitationTokens(count - 1);
  return rewriteTokenMatches(text, findCitationTokens(text, count), (match) =>
    match.index === removedIndex
      ? ""
      : after[match.index > removedIndex ? match.index - 1 : match.index],
  );
}
