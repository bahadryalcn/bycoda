import { graphemeLength } from "../../../shared/lib/text/truncate";

/** Links, mentions and tags in a post. Bluesky addresses them by UTF-8 byte, not by character. */
export type TextSpan = {
  kind: "link" | "mention" | "tag";
  /** The address, the handle without @, or the tag without #. */
  value: string;
  byteStart: number;
  byteEnd: number;
};

const LINK = /(^|\s|\()(https?:\/\/\S+)/gi;
const MENTION = /(^|\s|\()@([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)/gi;
const HANDLE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const TAG = /(^|\s)#([^\d\s]\S*)/g;
const TAG_LIMIT = 64;

/** Sentence punctuation after an address is not part of it; a closing bracket is when it was opened. */
function trimLink(value: string): string {
  let link = value.replace(/[.,;:!?'"]+$/, "");
  if (link.endsWith(")") && !link.includes("(")) link = link.slice(0, -1);
  return link;
}

export function textSpans(text: string): TextSpan[] {
  const encoder = new TextEncoder();
  const found: (Omit<TextSpan, "byteStart" | "byteEnd"> & { start: number; end: number })[] = [];
  const add = (kind: TextSpan["kind"], value: string, start: number, length: number) => {
    const end = start + length;
    // Spans must not overlap: a tag inside an address belongs to the address.
    if (!found.some((other) => start < other.end && other.start < end))
      found.push({ kind, value, start, end });
  };
  for (const match of text.matchAll(LINK)) {
    const link = trimLink(match[2]!);
    if (URL.canParse(link)) add("link", link, match.index + match[1]!.length, link.length);
  }
  for (const match of text.matchAll(MENTION)) {
    const handle = match[2]!;
    if (handle.length <= 253 && HANDLE.test(handle))
      add("mention", handle.toLowerCase(), match.index + match[1]!.length, handle.length + 1);
  }
  for (const match of text.matchAll(TAG)) {
    const tag = match[2]!.replace(/\p{P}+$/u, "");
    if (tag && graphemeLength(tag) <= TAG_LIMIT && encoder.encode(tag).length <= 640)
      add("tag", tag, match.index + match[1]!.length, tag.length + 1);
  }
  const bytes = (end: number) => encoder.encode(text.slice(0, end)).length;
  return found
    .sort((a, b) => a.start - b.start)
    .map(({ kind, value, start, end }) => ({
      kind,
      value,
      byteStart: bytes(start),
      byteEnd: bytes(end),
    }));
}
