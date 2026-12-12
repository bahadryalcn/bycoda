import {
  chatCitationToken,
  extractChatCitations,
  isChipCitation,
  withChatCitations,
  type ComposerCitation,
} from "./chatCitation";
import { insertAtSelection, type TextSelection } from "./attachmentTokens";

export const ADD_TO_CHAT_EVENT = "bycoda:add-to-chat";

export type AddToChatMode = "quote" | "plain";

export type AddToChatRequest = {
  text: string;
  mode: AddToChatMode;
};

export type QuoteRequest = {
  id: number;
  text: string;
  mode?: AddToChatMode | "reply";
};

/**
 * Normalizes line endings and drops only leading/trailing blank lines. Leading
 * indentation of the first content line is meaningful for code, terminal output
 * and YAML, so the text is never `trim()`med; `trim()` only decides emptiness.
 */
export function normalizeSelectedText(text: string): string {
  if (!text.trim()) return "";
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/^(?:[ \t]*\n)+/, "")
    .replace(/(?:\n[ \t]*)+$/, "");
}

export function requestAddToChat(text: string, mode: AddToChatMode = "quote") {
  if (typeof window === "undefined") return;
  const value = normalizeSelectedText(text);
  if (!value) return;
  window.dispatchEvent(
    new CustomEvent<AddToChatRequest>(ADD_TO_CHAT_EVENT, {
      detail: { text: value, mode },
    }),
  );
}

/** Initial composer text for an add-to-chat request that opens a new session. */
export function composerSeedForAddToChat(text: string, mode: AddToChatMode = "quote"): string {
  return consumeQuoteRequest("", null, { id: 0, text, mode }).draft;
}

export type QuoteConsumption = {
  draft: string;
  consumedId: number | null;
  changed: boolean;
  /** Caret in the draft's editable text after inserting citation tokens. */
  caret?: number;
  /** The request repeated a citation the draft already shows: nothing changed, but the composer takes focus. */
  focus?: true;
};

function sameMessageQuote(a: ComposerCitation, b: ComposerCitation): boolean {
  return (
    !isChipCitation(a) &&
    !isChipCitation(b) &&
    a.sessionId === b.sessionId &&
    a.blockId === b.blockId &&
    a.occurrence === b.occurrence &&
    a.text === b.text &&
    a.comment === b.comment
  );
}

export function isMarkdownBlockquotePosition(text: string, position: number): boolean {
  const index = Math.max(0, Math.min(position, text.length));
  const lineStart = text.lastIndexOf("\n", Math.max(0, index - 1)) + 1;
  return /^ {0,3}>/.test(text.slice(lineStart, index));
}

export function appendSelectionQuote(draft: string, text: string): string {
  const selected = normalizeSelectedText(text);
  if (!selected) return draft;

  const quote = selected
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
  return joinComposerInsert(draft, quote);
}

export function appendComposerInsert(draft: string, text: string): string {
  const selected = normalizeSelectedText(text);
  if (!selected) return draft;
  return joinComposerInsert(draft, selected);
}

/**
 * Citations arrive as `[quoteN]` tokens at `selection` (or the end), so they
 * can sit inside a sentence the way `[image1]` tokens do.
 */
export function consumeQuoteRequest(
  draft: string,
  consumedId: number | null,
  request: QuoteRequest | undefined,
  selection: TextSelection | null = null,
): QuoteConsumption {
  if (!request || request.id === consumedId) {
    return { draft, consumedId, changed: false };
  }

  const incoming = extractChatCitations(request.text);
  if (incoming.citations.length) {
    const existing = extractChatCitations(draft);
    // The same passage with the same comment is one citation: a repeated Reply or quote reuses
    // it, and only brings its token back when the user had deleted it from the prose.
    const added: ComposerCitation[] = [];
    const tokens = incoming.citations
      .flatMap((citation) => {
        const same = existing.citations.findIndex((item) => sameMessageQuote(item, citation));
        if (same < 0) {
          added.push(citation);
          return [chatCitationToken(existing.citations.length + added.length - 1)];
        }
        const token = chatCitationToken(same);
        return existing.text.includes(token) ? [] : [token];
      })
      .join(" ");
    if (!tokens && !incoming.text) {
      return { draft, consumedId: request.id, changed: false, focus: true };
    }
    const prose = incoming.text
      ? appendComposerInsert(existing.text, incoming.text)
      : existing.text;
    // Reply is initiated outside the editor. A stale selection must never replace draft words.
    const edit = insertAtSelection(
      prose,
      incoming.text || request.mode === "reply" ? null : selection,
      tokens,
    );
    // A token at the end gets a space so the next typed word stays separate.
    const text = edit.caret === edit.text.length ? `${edit.text} ` : edit.text;
    const next = withChatCitations(text, [...existing.citations, ...added]);
    return {
      draft: next,
      consumedId: request.id,
      changed: next !== draft,
      caret: edit.caret === edit.text.length ? text.length : edit.caret,
    };
  }
  const next =
    request.mode === "plain"
      ? appendComposerInsert(draft, request.text)
      : appendSelectionQuote(draft, request.text);
  return {
    draft: next,
    consumedId: request.id,
    changed: next !== draft,
  };
}

export function acknowledgeQuoteRequest(
  current: QuoteRequest | undefined,
  handledId: number,
): QuoteRequest | undefined {
  return current?.id === handledId ? undefined : current;
}

function joinComposerInsert(draft: string, block: string): string {
  const separator =
    draft.length === 0 ? "" : draft.endsWith("\n\n") ? "" : draft.endsWith("\n") ? "\n" : "\n\n";
  return `${draft}${separator}${block}\n\n`;
}
