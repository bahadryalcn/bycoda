import { graphemes } from "../../../shared/lib/text/truncate";

/** The Host rejects a `browser.input` text event longer than this many UTF-16 units. */
export const BROWSER_INPUT_TEXT_LIMIT = 4096;
/** Browser inputs the panel holds while earlier ones are sent; it refuses more. */
export const BROWSER_INPUT_QUEUE_LIMIT = 32;

/**
 * The pieces of pasted text when all of them fit in `free` queue slots, else undefined: a paste
 * goes in whole or not at all, so the page never receives a truncated one.
 */
export function browserTextBatch(text: string, free: number): string[] | undefined {
  const chunks = browserTextChunks(text);
  return chunks.length <= free ? chunks : undefined;
}

/**
 * Split pasted text into pieces the Host accepts, cutting on grapheme boundaries so an emoji or a
 * combined character is never torn apart. A single grapheme longer than the limit stays whole.
 */
export function browserTextChunks(text: string, limit = BROWSER_INPUT_TEXT_LIMIT): string[] {
  if (text.length <= limit) return text ? [text] : [];
  const chunks: string[] = [];
  let current = "";
  for (const grapheme of graphemes(text)) {
    if (current && current.length + grapheme.length > limit) {
      chunks.push(current);
      current = "";
    }
    current += grapheme;
  }
  if (current) chunks.push(current);
  return chunks;
}
