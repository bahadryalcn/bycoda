import { GFM, parser } from "@lezer/markdown";
import { parseMarkdownIntoBlocks } from "streamdown";
import { foldSearchText } from "../../../shared/lib/searchFold";
import { shownMessageText } from "./messageText";
import type { Block } from "./session";
import { userTextParts } from "./userTextPreview";

function transcriptBlockParts(block: Block, text: string): string[] {
  const parts: string[] = [];
  if (text.trim()) parts.push(text);
  if (block.tool?.title) parts.push(block.tool.title);
  if (block.image?.name) parts.push(block.image.name);
  if (block.image?.alt) parts.push(block.image.alt);
  if (block.tool?.detail) parts.push(block.tool.detail);
  if (block.tool?.preview?.query) parts.push(block.tool.preview.query);
  if (block.tool?.preview?.path) parts.push(block.tool.preview.path);
  if (block.tool?.preview?.output) parts.push(block.tool.preview.output);
  if (block.tool?.preview?.title) parts.push(block.tool.preview.title);
  return parts;
}

export function transcriptBlockText(block: Block): string {
  return transcriptBlockParts(block, shownMessageText(block)).join("\n");
}

const markdownParser = parser.configure(GFM);
const MARKDOWN_SYNTAX = /[*_`~<[\\#&]/;
const MARKDOWN_MARKS = new Set([
  "CodeInfo",
  "CodeMark",
  "EmphasisMark",
  "HTMLTag",
  "LinkReference",
  "StrikethroughMark",
]);
const MAX_PARSED_CHARS = 5_000;

function shouldProjectMarkdown(block: string): boolean {
  if (!MARKDOWN_SYNTAX.test(block)) return false;
  // Keep long prose searchable as rendered. Pathological pasted bracket/space runs can make
  // the parser quadratic, so retain literal search for those blocks.
  return (
    block.length <= MAX_PARSED_CHARS ||
    ((block.match(/\[/g)?.length ?? 0) <= 256 && !/[ \t]{256}/.test(block))
  );
}

function markdownSearchText(text: string): string {
  if (!MARKDOWN_SYNTAX.test(text)) return text;
  const blocks = text.length > MAX_PARSED_CHARS ? parseMarkdownIntoBlocks(text) : [text];
  return blocks
    .map((block) => {
      if (!shouldProjectMarkdown(block)) return block;
      let out = "";
      let offset = 0;
      markdownParser.parse(block).iterate({
        enter(node) {
          if (node.name === "Link") {
            // Keep formatting inside the label and omit the destination.
            const [open, close] = node.node.getChildren("LinkMark");
            if (!open || !close || close.to === node.to) return;
            out += block.slice(offset, node.from);
            out += markdownSearchText(block.slice(open.to, close.from));
          } else {
            if (!MARKDOWN_MARKS.has(node.name) && node.name !== "Image" && node.name !== "Escape")
              return;
            out += block.slice(offset, node.from);
            if (node.name === "Escape") out += block.slice(node.from + 1, node.to);
            if (node.name === "Image" || node.name === "LinkReference") out += "\n";
          }
          offset = node.to;
          return false;
        },
      });
      return out + block.slice(offset);
    })
    .join("");
}

type FoldedBlock = { visible: string[]; legacy: string };
// Only replaced blocks are re-folded per keystroke or stream frame.
const foldedCache = new WeakMap<Block, FoldedBlock>();

function foldedBlockText(block: Block): FoldedBlock {
  let folded = foldedCache.get(block);
  if (!folded) {
    const raw = shownMessageText(block);
    const shown =
      block.role === "user"
        ? userTextParts(raw)
            .map((part) =>
              part.kind === "json" && !part.text.trimStart().startsWith("```")
                ? part.text
                : markdownSearchText(part.text),
            )
            .join("\n")
        : block.role === "assistant"
          ? markdownSearchText(raw)
          : raw;
    folded = {
      visible: [...new Set(transcriptBlockParts(block, shown))].map(foldSearchText),
      legacy: foldSearchText(transcriptBlockParts(block, raw).join("\n")),
    };
    foldedCache.set(block, folded);
  }
  return folded;
}

// Occurrences per query and block object. While a
// reply streams only its block is replaced each frame, so every other block is a
// lookup instead of a scan of its text. A few recent queries stay cached because
// several panes can search at once.
const MAX_CACHED_QUERIES = 8;
const matchCache = new Map<string, WeakMap<Block, TranscriptOccurrence[]>>();

function matchesFor(needle: string): WeakMap<Block, TranscriptOccurrence[]> {
  let results = matchCache.get(needle);
  if (results) {
    matchCache.delete(needle);
  } else {
    results = new WeakMap();
    if (matchCache.size >= MAX_CACHED_QUERIES) {
      const oldest = matchCache.keys().next().value;
      if (oldest !== undefined) matchCache.delete(oldest);
    }
  }
  matchCache.set(needle, results);
  return results;
}

export type TranscriptOccurrence = { blockId: string; occurrence: number };
export type TranscriptNavigate = (
  blockId: string | null,
  query?: string,
  occurrence?: number,
) => boolean;

export function transcriptQuery(query: string) {
  const phrase = foldSearchText(query.trim());
  return { phrase, words: phrase.split(/\s+/) };
}

/**
 * Each literal phrase occurrence in reading order. If only the words match,
 * the block remains one result, anchored to its first matching word.
 */
export function* transcriptMatchOffsets(
  texts: readonly string[],
  { phrase, words }: ReturnType<typeof transcriptQuery>,
) {
  if (!phrase) return;
  let foundPhrase = false;
  for (const [run, text] of texts.entries()) {
    for (
      let from = text.indexOf(phrase);
      from >= 0;
      from = text.indexOf(phrase, from + phrase.length)
    ) {
      foundPhrase = true;
      yield { run, from, to: from + phrase.length };
    }
  }
  if (
    foundPhrase ||
    words.length < 2 ||
    !words.every((word) => texts.some((text) => text.includes(word)))
  )
    return;
  for (const [run, text] of texts.entries()) {
    let from = text.length;
    let length = 0;
    for (const word of words) {
      const at = text.indexOf(word);
      if (at < 0 || at > from) continue;
      length = at < from ? word.length : Math.max(length, word.length);
      from = at;
    }
    if (length) {
      yield { run, from, to: from + length };
      return;
    }
  }
}

export function findTranscriptOccurrences(blocks: Block[], query: string): TranscriptOccurrence[] {
  const needle = transcriptQuery(query);
  if (!needle.phrase) return [];
  const results = matchesFor(needle.phrase);
  const found: TranscriptOccurrence[] = [];
  for (const block of blocks) {
    // A truncated preview can change its number of occurrences when its body arrives.
    if (block.remoteContent) continue;
    if (
      block.role !== "user" &&
      block.role !== "assistant" &&
      block.role !== "tool" &&
      block.role !== "tasks" &&
      block.role !== "plan" &&
      block.role !== "image"
    )
      continue;
    let matches = results.get(block);
    if (!matches) {
      matches = [];
      const { visible, legacy } = foldedBlockText(block);
      for (const _ of transcriptMatchOffsets(visible, needle)) {
        matches.push({ blockId: block.id, occurrence: matches.length });
      }
      // Cross-session search can find metadata and Markdown destinations in the source.
      // Retain the jump as a single block result when there is no displayed range.
      if (!matches.length && needle.words.every((word) => legacy.includes(word))) {
        matches.push({ blockId: block.id, occurrence: 0 });
      }
      results.set(block, matches);
    }
    for (const match of matches) found.push(match);
  }
  return found;
}

export function findTranscriptBlocks(blocks: Block[], query: string): string[] {
  return findTranscriptOccurrences(blocks, query)
    .filter(({ occurrence }) => occurrence === 0)
    .map(({ blockId }) => blockId);
}
