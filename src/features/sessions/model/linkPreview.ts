import { invoke } from "@tauri-apps/api/core";
import { parseHttpUrl, type UserLink } from "./userHttpLink";
export { parseStandaloneHttpUrl, type UserLink } from "./userHttpLink";

export type UserMessageLink = {
  link: UserLink;
  beforeText: string;
  afterText: string;
};

export type LinkPreviewMetadata = {
  title: string | null;
  faviconDataUrl: string | null;
};

const metadataCache = new Map<string, Promise<LinkPreviewMetadata>>();
/** Each entry can hold a favicon data URL of up to 256 KB, so the cache is bounded. */
const MAX_CACHED_PREVIEWS = 200;

/** Find the first web URL and preserve the rest of the user's message. */
export function parseUserMessageLink(text: string): UserMessageLink | null {
  const match = /https?:\/\/[^\s<>"']+/i.exec(text);
  if (!match) return null;

  const value = trimUrlPunctuation(match[0]);
  const link = parseHttpUrl(value);
  if (!link) return null;

  return {
    link,
    beforeText: text.slice(0, match.index),
    afterText: text.slice(match.index + value.length),
  };
}

export type UserLinkRange = { start: number; end: number; link: UserLink };

/** Every web URL in the text with its source range, trimmed like `parseUserMessageLink`. */
export function userLinkRanges(text: string): UserLinkRange[] {
  const ranges: UserLinkRange[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const value = trimUrlPunctuation(match[0]);
    const link = parseHttpUrl(value);
    if (link)
      ranges.push({
        start: match.index,
        end: match.index + value.length,
        link,
      });
  }
  return ranges;
}

const rangeCache = new Map<string, readonly UserLinkRange[]>();
const MAX_CACHED_RANGE_TEXTS = 16;
// shortcut: very long drafts are tokenized on every call instead of being retained as keys; raise if profiling shows long link-heavy drafts.
const MAX_CACHED_RANGE_LENGTH = 20_000;

/**
 * `userLinkRanges` reused while the text is unchanged, so a caret move or a re-render over
 * the same draft never tokenizes (and URL-parses) it again. The result is shared: do not
 * mutate it.
 */
export function cachedUserLinkRanges(text: string): readonly UserLinkRange[] {
  const cached = rangeCache.get(text);
  if (cached) {
    // Re-insert so the least recently used text is the one evicted.
    rangeCache.delete(text);
    rangeCache.set(text, cached);
    return cached;
  }
  const ranges = userLinkRanges(text);
  if (text.length <= MAX_CACHED_RANGE_LENGTH) {
    rangeCache.set(text, ranges);
    if (rangeCache.size > MAX_CACHED_RANGE_TEXTS) {
      const oldest = rangeCache.keys().next();
      if (!oldest.done) rangeCache.delete(oldest.value);
    }
  }
  return ranges;
}

function trimUrlPunctuation(value: string): string {
  let end = value.length;
  while (end > 0 && /[.,!;:]/.test(value[end - 1])) end -= 1;

  for (const [opening, closing] of [
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
  ]) {
    while (
      value.slice(0, end).endsWith(closing) &&
      count(value.slice(0, end), closing) > count(value.slice(0, end), opening)
    ) {
      end -= 1;
    }
  }
  return value.slice(0, end);
}

function count(value: string, character: string): number {
  return value.split(character).length - 1;
}

export function fetchLinkPreviewMetadata(url: string): Promise<LinkPreviewMetadata> {
  const cached = metadataCache.get(url);
  if (cached) {
    // Reading refreshes recency: Map order is the eviction order.
    metadataCache.delete(url);
    metadataCache.set(url, cached);
    return cached;
  }

  const pending = invoke<LinkPreviewMetadata>("fetch_link_preview", { url });
  metadataCache.set(url, pending);
  while (metadataCache.size > MAX_CACHED_PREVIEWS) {
    metadataCache.delete(metadataCache.keys().next().value!);
  }
  pending.catch(() => metadataCache.delete(url));
  return pending;
}
