/** Split only at whitespace where possible; never discard or reorder content. */
export function briefingChunks(text: string, limit = 3000): string[] {
  const chunks: string[] = [];
  while (text.length > limit) {
    const boundary = text.lastIndexOf(" ", limit);
    let end = boundary > limit / 2 ? boundary + 1 : limit;
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    chunks.push(text.slice(0, end));
    text = text.slice(end);
  }
  if (text) chunks.push(text);
  return chunks;
}
