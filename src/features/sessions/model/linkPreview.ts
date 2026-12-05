import { invoke } from "@tauri-apps/api/core";
import { sniffImageMime } from "../../../shared/lib/imageMime";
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

export type RemoteImageData = {
  bytes: Uint8Array<ArrayBuffer>;
  mime: string;
};

const metadataCache = new Map<string, Promise<LinkPreviewMetadata>>();
/** Each entry can hold a favicon data URL of up to 256 KB, so the cache is bounded. */
const MAX_CACHED_PREVIEWS = 200;
/** Keep recent remote image bytes under a bounded memory budget; requests in flight are shared. */
const MAX_REMOTE_IMAGE_CACHE_BYTES = 24 * 1024 * 1024;
const remoteImageCache = new Map<string, RemoteImageData>();
const remoteImageRequests = new Map<string, Promise<RemoteImageData>>();
let remoteImageCacheBytes = 0;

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

const MAX_AUTO_LOAD_URL_CHARS = 600;
const MAX_AUTO_LOAD_PARAM_VALUE_CHARS = 160;
const SUSPICIOUS_QUERY_PARAM =
  /^(?:secret|token|password|passwd|pwd|cookie|auth|authorization|payload|exfil|prompt|env|apikey|api_key|access_token|private_key)$/i;

/**
 * Returns true when an external image URL looks like prompt-injection data exfiltration
 * (oversized URL/query value or sensitive parameter names). Suspicious URLs stay behind
 * an explicit click-to-load prompt instead of fetching automatically.
 */
export function isSuspiciousRemoteImageUrl(raw: string): boolean {
  const parsed = parseHttpUrl(raw);
  if (!parsed) return true;
  if (parsed.url.length > MAX_AUTO_LOAD_URL_CHARS) return true;
  try {
    const url = new URL(parsed.url);
    for (const [key, value] of url.searchParams.entries()) {
      if (SUSPICIOUS_QUERY_PARAM.test(key) && value.length > 0) return true;
      if (value.length > MAX_AUTO_LOAD_PARAM_VALUE_CHARS) return true;
    }
  } catch {
    return true;
  }
  return false;
}

/**
 * Fetch a public remote image through the native host so the webview CSP stays narrow.
 * Returns verified raster bytes and MIME type; rejects unsupported formats or network failures.
 */
export function fetchRemoteImage(url: string): Promise<RemoteImageData> {
  const parsed = parseHttpUrl(url);
  if (!parsed) return Promise.reject(new Error("Remote image URL is invalid"));
  const key = parsed.url;
  const cached = remoteImageCache.get(key);
  if (cached) {
    remoteImageCache.delete(key);
    remoteImageCache.set(key, cached);
    return Promise.resolve(cached);
  }
  const existing = remoteImageRequests.get(key);
  if (existing) return existing;

  const pending = invoke<ArrayBuffer>("fetch_remote_image", { url: key })
    .then((buffer) => {
      const bytes = new Uint8Array(buffer);
      const mime = sniffImageMime(bytes);
      if (!mime) throw new Error("Remote image format is not supported");
      const entry: RemoteImageData = { bytes, mime };
      if (bytes.byteLength <= MAX_REMOTE_IMAGE_CACHE_BYTES) {
        remoteImageCache.set(key, entry);
        remoteImageCacheBytes += bytes.byteLength;
        while (remoteImageCacheBytes > MAX_REMOTE_IMAGE_CACHE_BYTES && remoteImageCache.size > 1) {
          const oldestKey = remoteImageCache.keys().next().value;
          if (oldestKey === undefined) break;
          const oldest = remoteImageCache.get(oldestKey);
          remoteImageCache.delete(oldestKey);
          if (oldest) remoteImageCacheBytes -= oldest.bytes.byteLength;
        }
      }
      return entry;
    })
    .finally(() => {
      remoteImageRequests.delete(key);
    });
  remoteImageRequests.set(key, pending);
  return pending;
}

/** Reset the remote image cache (for tests). */
export function clearRemoteImageCache(): void {
  remoteImageCache.clear();
  remoteImageRequests.clear();
  remoteImageCacheBytes = 0;
}
