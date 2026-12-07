/**
 * Splits a Markdown document into top-level editable blocks with exact character
 * offsets in the canonical source string. Frontmatter (if present) is kept separate
 * so inline block edits never alter YAML metadata or untouched blocks.
 */
export type MarkdownBlock = {
  from: number;
  to: number;
  raw: string;
};

export type SplitMarkdownBlocks = {
  frontmatter: string | null;
  bodyOffset: number;
  blocks: MarkdownBlock[];
};

const FRONTMATTER_RE = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const HEADING_RE = /^[ \t]{0,3}#{1,6}(?:[ \t]+|$)/;
const HR_RE = /^[ \t]{0,3}(?:[-*_][ \t]*){3,}$/;
const LIST_ITEM_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const BLOCKQUOTE_RE = /^[ \t]{0,3}>/;

type LineSpan = {
  text: string;
  from: number;
  /** End offset excluding trailing line break. */
  to: number;
  /** End offset including trailing line break. */
  nextFrom: number;
};

function scanLines(source: string, baseOffset: number): LineSpan[] {
  const lines: LineSpan[] = [];
  let cursor = 0;
  while (cursor < source.length) {
    const lf = source.indexOf("\n", cursor);
    if (lf === -1) {
      lines.push({
        text: source.slice(cursor),
        from: baseOffset + cursor,
        to: baseOffset + source.length,
        nextFrom: baseOffset + source.length,
      });
      break;
    }
    const cr = lf > cursor && source[lf - 1] === "\r" ? lf - 1 : lf;
    lines.push({
      text: source.slice(cursor, cr),
      from: baseOffset + cursor,
      to: baseOffset + cr,
      nextFrom: baseOffset + lf + 1,
    });
    cursor = lf + 1;
  }
  return lines;
}

export function splitMarkdownBlocks(source: string): SplitMarkdownBlocks {
  let frontmatter: string | null = null;
  let bodyOffset = 0;
  const fmMatch = FRONTMATTER_RE.exec(source);
  if (fmMatch) {
    frontmatter = fmMatch[1];
    bodyOffset = fmMatch[0].length;
  }
  const body = source.slice(bodyOffset);
  const lines = scanLines(body, bodyOffset);
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.text.trim() === "") {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = FENCE_OPEN_RE.exec(line.text);
    if (fence) {
      const marker = fence[1];
      const ch = marker[0];
      const len = marker.length;
      const closeRe = new RegExp(`^[ \\t]{0,3}${ch}{${len},}[ \\t]*$`);
      const start = i;
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i].text)) {
        i += 1;
      }
      if (i < lines.length) i += 1;
      const endLine = lines[i - 1];
      blocks.push({
        from: lines[start].from,
        to: endLine.to,
        raw: source.slice(lines[start].from, endLine.to),
      });
      continue;
    }

    // ATX Heading or horizontal rule: single line block
    if (HEADING_RE.test(line.text) || HR_RE.test(line.text)) {
      blocks.push({
        from: line.from,
        to: line.to,
        raw: source.slice(line.from, line.to),
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (BLOCKQUOTE_RE.test(line.text)) {
      const start = i;
      i += 1;
      while (i < lines.length && lines[i].text.trim() !== "" && BLOCKQUOTE_RE.test(lines[i].text)) {
        i += 1;
      }
      const endLine = lines[i - 1];
      blocks.push({
        from: lines[start].from,
        to: endLine.to,
        raw: source.slice(lines[start].from, endLine.to),
      });
      continue;
    }

    // List block (contiguous list items and indented continuations)
    if (LIST_ITEM_RE.test(line.text)) {
      const start = i;
      i += 1;
      while (i < lines.length) {
        const current = lines[i].text;
        if (current.trim() === "") {
          // Keep loose list items together if the next non-blank line is another list item.
          if (i + 1 < lines.length && LIST_ITEM_RE.test(lines[i + 1].text)) {
            i += 1;
            continue;
          }
          break;
        }
        if (LIST_ITEM_RE.test(current) || /^[ \t]{2,}/.test(current)) {
          i += 1;
          continue;
        }
        break;
      }
      const endLine = lines[i - 1];
      blocks.push({
        from: lines[start].from,
        to: endLine.to,
        raw: source.slice(lines[start].from, endLine.to),
      });
      continue;
    }

    // Table or paragraph: consume contiguous non-blank lines until a new block starter
    const start = i;
    i += 1;
    while (i < lines.length) {
      const current = lines[i].text;
      if (
        current.trim() === "" ||
        FENCE_OPEN_RE.test(current) ||
        HEADING_RE.test(current) ||
        HR_RE.test(current) ||
        BLOCKQUOTE_RE.test(current) ||
        LIST_ITEM_RE.test(current)
      ) {
        break;
      }
      i += 1;
    }
    const endLine = lines[i - 1];
    blocks.push({
      from: lines[start].from,
      to: endLine.to,
      raw: source.slice(lines[start].from, endLine.to),
    });
  }

  return { frontmatter, bodyOffset, blocks };
}
