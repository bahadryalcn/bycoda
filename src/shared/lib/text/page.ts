/**
 * One page of a long text. Pages join to exactly the original: `nextOffset` starts the next one and
 * is null at the end. A character outside the basic plane is never split over two pages.
 */
export function pageText(
  text: string,
  offset: number,
  maxChars: number,
): { text: string; offset: number; totalChars: number; nextOffset: number | null } {
  const low = (index: number) => /[\uDC00-\uDFFF]/.test(text[index] ?? "");
  const start = Math.min(Math.max(0, offset), text.length);
  let end = Math.min(text.length, start + Math.max(2, maxChars));
  if (end < text.length && low(end)) end--;
  return {
    text: text.slice(start, end),
    offset: start,
    totalChars: text.length,
    nextOffset: end < text.length ? end : null,
  };
}
