import {
  chatCitationPreview,
  chatCitationToken,
  chipCitationLabel,
  extractChatCitations,
  isChipCitation,
  withChatCitations,
  type ComposerCitation,
} from "./chatCitation";
import {
  findTokenMatches,
  insertAtSelection,
  rewriteTokenMatches,
  type TextSelection,
  type TokenMatch,
} from "./attachmentTokens";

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
 * A stored message as a person reads it, for copies, search and labels: each token becomes the
 * name on its chip. File comments and terminal results the text does not mention follow it.
 */
export function citationPlainText(value: string): string {
  const { text, citations } = extractChatCitations(value);
  if (!citations.length) return value;
  const name = (citation: ComposerCitation) =>
    isChipCitation(citation) ? chipCitationLabel(citation) : chatCitationPreview(citation);
  const matches = findCitationTokens(text, citations.length);
  const used = new Set(matches.map((match) => match.index));
  const prose = rewriteTokenMatches(text, matches, (match) => name(citations[match.index]));
  const rest = citations
    .filter((citation, index) => !used.has(index) && (isChipCitation(citation) || !prose.trim()))
    .map(name);
  return [...(prose.trim() ? [prose] : []), ...rest].join("\n");
}

/** Only the words the user typed, for places that do not restore the citations. */
export function citationProse(value: string): string {
  const { text, citations } = extractChatCitations(value);
  if (!citations.length) return value;
  return rewriteTokenMatches(text, findCitationTokens(text, citations.length), () => "");
}

/**
 * The citation list after a user edit, or the same list when nothing changed. A file comment
 * or terminal result whose last token the edit removed is marked dropped; one whose token is
 * back (undo) is live again. Numbers never move, so undo and redo cannot rebind a token. One
 * that had no token before the edit is kept, so a row-only citation never vanishes.
 */
export function citationsAfterEdit(
  before: string,
  after: string,
  citations: ComposerCitation[],
): ComposerCitation[] {
  if (before === after || !citations.some(isChipCitation)) return citations;
  const had = new Set(findCitationTokens(before, citations.length).map((match) => match.index));
  const kept = new Set(findCitationTokens(after, citations.length).map((match) => match.index));
  let changed = false;
  const next = citations.map((citation, index) => {
    if (!isChipCitation(citation)) return citation;
    const dropped = !kept.has(index) && (!!citation.dropped || had.has(index));
    if (dropped === !!citation.dropped) return citation;
    changed = true;
    return withDropped(citation, dropped);
  });
  return changed ? next : citations;
}

function withDropped(citation: ComposerCitation, dropped: boolean): ComposerCitation {
  const next = { ...citation };
  if (dropped) next.dropped = true;
  else delete next.dropped;
  return next;
}

/** The citations the user still has; `dropped` ones only hold their number. */
export function liveCitations(citations: readonly ComposerCitation[]): ComposerCitation[] {
  return citations.filter((citation) => !citation.dropped);
}

/**
 * Removes the citation at `index` with its tokens. A file comment or terminal result keeps
 * its number for undo; removing a message quote renumbers the tokens after it.
 */
export function removeCitation(
  text: string,
  citations: readonly ComposerCitation[],
  index: number,
): { text: string; citations: ComposerCitation[] } {
  const removed = citations[index];
  if (!removed || !isChipCitation(removed))
    return {
      text: removeCitationFromText(text, citations.length, index),
      citations: citations.filter((_, at) => at !== index),
    };
  return {
    text: rewriteTokenMatches(text, findCitationTokens(text, citations.length), (match) =>
      match.index === index ? "" : match.token,
    ),
    citations: citations.map((citation, at) =>
      at === index ? withDropped(citation, true) : citation,
    ),
  };
}

/** The draft as it is saved and sent: dropped citations gone, tokens numbered without gaps. */
export function compactCitations(
  text: string,
  citations: readonly ComposerCitation[],
): { text: string; citations: ComposerCitation[] } {
  let next = text;
  let count = citations.length;
  for (let index = citations.length - 1; index >= 0; index--) {
    if (!citations[index].dropped) continue;
    next = removeCitationFromText(next, count, index);
    count -= 1;
  }
  return { text: next, citations: liveCitations(citations) };
}

/** `withChatCitations` for an open draft, which may hold dropped citations. */
export function serializeCitationDraft(
  text: string,
  citations: readonly ComposerCitation[],
): string {
  const draft = compactCitations(text, citations);
  return withChatCitations(draft.text, draft.citations);
}

/**
 * Several stored messages as one. Every message numbers its tokens from `[quote1]`, so each
 * one's tokens move past the citations before it and still name their own.
 */
export function joinCitationMessages(texts: readonly string[]): string {
  const prose: string[] = [];
  const all: ComposerCitation[] = [];
  for (const value of texts) {
    const { text, citations } = extractChatCitations(value);
    const offset = all.length;
    const moved = rewriteTokenMatches(text, findCitationTokens(text, citations.length), (match) =>
      chatCitationToken(offset + match.index),
    );
    if (moved) prose.push(moved);
    all.push(...citations);
  }
  return withChatCitations(prose.join("\n\n"), all);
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

/** Puts pasted chips into the text; one against a word gets a space, or it would not be a token. */
export function insertPastedCitations(
  text: string,
  selection: TextSelection,
  pasted: string,
): { text: string; caret: number } {
  if (pasted.startsWith("[")) return insertAtSelection(text, selection, pasted);
  return {
    text: text.slice(0, selection.start) + pasted + text.slice(selection.end),
    caret: selection.start + pasted.length,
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
