/**
 * Pure Markdown image-block helpers for rendering consecutive image-only blocks
 * as a single responsive gallery grid instead of a tall vertical stack.
 */

const MARKDOWN_IMAGE_PATTERN =
  /!\[(?:\\[\s\S]|[^\]\\])*\]\((?:<[^>\r\n]+>|(?:\\[\s\S]|[^()\s\\]|\([^()\r\n]*\))+)(?:\s+(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'))?\)/g;

/** True when a Markdown block contains only one or more `![alt](url)` images and whitespace. */
export function isImageOnlyMarkdownBlock(block: string): boolean {
  const trimmed = block.trim();
  if (!trimmed || !trimmed.startsWith("![")) return false;
  let count = 0;
  const remainder = trimmed.replace(MARKDOWN_IMAGE_PATTERN, () => {
    count += 1;
    return "";
  });
  return count > 0 && remainder.trim().length === 0;
}

/**
 * Merges adjacent image-only Markdown blocks into one paragraph block so they
 * lay out side-by-side in a responsive gallery grid.
 */
export function mergeConsecutiveImageBlocks(blocks: readonly string[]): string[] {
  if (blocks.length < 2) return [...blocks];
  const merged: string[] = [];
  for (const block of blocks) {
    const previous = merged[merged.length - 1];
    if (
      previous !== undefined &&
      isImageOnlyMarkdownBlock(previous) &&
      isImageOnlyMarkdownBlock(block)
    ) {
      merged[merged.length - 1] = `${previous.trimEnd()}\n${block.trim()}`;
    } else {
      merged.push(block);
    }
  }
  return merged;
}
