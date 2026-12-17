/**
 * Compact stand-in for a large string (an attachment's base64 or a serialized
 * draft row), so the draft store can ask "is this the same content?" without
 * keeping a second copy of the content alive.
 *
 * Equal strings always give equal fingerprints. Different strings of the same
 * length collide with odds around 2^-64.
 */
// shortcut: non-cryptographic; a collision would reuse one stale spilled file or skip one
// identical-length autosave. Move to a streamed SHA-256 if drafts ever cross a trust boundary.
export function draftFingerprint(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `fp:${text.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
}

export type DraftDataMetrics = {
  /** Content fingerprint identical to `draftFingerprint(text)`. */
  fingerprint: string;
  /** Exact UTF-8 byte length of `JSON.stringify(text)` without allocating a serialized copy. */
  jsonBytes: number;
};

/**
 * Computes both the content fingerprint and exact UTF-8 JSON-encoded byte length of a string
 * in one allocation-free pass.
 */
export function inspectDraftData(text: string): DraftDataMetrics {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  let extraBytes = 2; // opening and closing JSON quotes
  const length = text.length;
  for (let index = 0; index < length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
    if ((code - 0x23) >>> 0 <= 0x5c && code !== 0x5c) continue;
    if (code >= 0x20 && code <= 0x7f) {
      if (code === 0x22 || code === 0x5c) extraBytes += 1;
    } else if (code < 0x20) {
      extraBytes += code >= 0x08 && code <= 0x0d && code !== 0x0b ? 1 : 5;
    } else if (code <= 0x7ff) {
      extraBytes += 1;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < length ? text.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        a = Math.imul(a ^ next, 2654435761);
        b = Math.imul(b ^ next, 1597334677);
        extraBytes += 2;
        index += 1;
      } else {
        extraBytes += 5;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      extraBytes += 5;
    } else {
      extraBytes += 2;
    }
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return {
    fingerprint: `fp:${length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`,
    jsonBytes: length + extraBytes,
  };
}

type CachedAttachmentData = {
  /** Bound to the Attachment's own data string reference so in-place mutation is never stale. */
  data: string;
  metrics: DraftDataMetrics;
};

/**
 * Bounded per-Attachment cache for inline `data` metrics. Keyed weakly on the Attachment
 * object so nothing is retained once the Attachment leaves the live draft.
 */
const attachmentDataCache = new WeakMap<object, CachedAttachmentData>();

export function attachmentDataMetrics(file: { data?: string }): DraftDataMetrics {
  const data = file.data;
  if (typeof data !== "string") {
    attachmentDataCache.delete(file);
    return inspectDraftData("");
  }
  const cached = attachmentDataCache.get(file);
  if (cached && cached.data === data) return cached.metrics;
  const metrics = inspectDraftData(data);
  attachmentDataCache.set(file, { data, metrics });
  return metrics;
}

export function seedAttachmentDataMetrics(
  target: { data?: string },
  data: string,
  metrics: DraftDataMetrics,
): void {
  attachmentDataCache.set(target, { data, metrics });
}

export function forgetAttachmentDataMetrics(file: object): void {
  attachmentDataCache.delete(file);
}
