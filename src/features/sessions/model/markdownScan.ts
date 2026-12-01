/**
 * Finds the images and the code of a Markdown text in time that grows with its length.
 *
 * A full Markdown parser can need seconds for 50,000 characters of brackets or spaces, so it
 * cannot read pasted text on the UI thread. This scanner knows only what decides whether an
 * image link is real: blocks (quotes, lists, fences, indented code, HTML, tables), code spans,
 * escapes, HTML tags, and link addresses. Every search below starts where the last one ended or
 * stops at a character that starts the next one, so no input is read again and again.
 *
 * It is a generator so that a caller can do the work in short parts: see `runInSlices`.
 */

export type MarkdownImage = { start: number; end: number; alt: string; url: string };
export type MarkdownScan = {
  /** In text order. An image inside another image's description is part of that description. */
  images: MarkdownImage[];
  /** Code blocks and code spans, in text order. */
  code: [number, number][];
};

/** How much is read between two pauses. */
const SLICE_CHARS = 32_768;
const LINES_PER_SLICE = 5_000;
const MAX_DEPTH = 32;

type Container = { indent: number } | "quote";
/** A line of a block without the marks of its quotes and lists. */
type Line = { from: number; to: number };
type Reference = { start: number; end: number; alt: string; url?: string; label: string };

const HTML_BLOCK =
  /^<(?:\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$))/i;
/** HTML blocks that end with a mark instead of a blank line. */
const HTML_UNTIL: [RegExp, RegExp][] = [
  [/^<(?:script|pre|style|textarea)(?:\s|>|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<![A-Z]/, />/],
  [/^<!\[CDATA\[/, /\]\]>/],
];

export function* scanMarkdown(text: string): Generator<void, MarkdownScan> {
  const references: Reference[] = [];
  const code: [number, number][] = [];
  const definitions = new Map<string, string>();
  const stack: Container[] = [];
  let paragraph: Line[] = [];
  /** False once the open paragraph is known to hold more than link definitions. */
  let mayBeDefinitions = true;
  /** The open paragraph already has a table line. */
  let inTable = false;
  let fence = "";
  let htmlEnd: RegExp | "blank" | null = null;
  let paused = 0;

  function* flush() {
    const lines = paragraph;
    paragraph = [];
    mayBeDefinitions = true;
    inTable = false;
    if (!lines.length) return;
    const table = yield* tableStart(text, lines);
    if (table !== 0) yield* inline(table < 0 ? lines : lines.slice(0, table));
    if (table < 0) return;
    let read = lines[table].from;
    for (let index = table; index < lines.length; index++) {
      for (const cell of cells(text, lines[index])) {
        if (cell.from - read > SLICE_CHARS) {
          read = cell.from;
          yield;
        }
        yield* inline([cell]);
      }
    }
  }

  /** Read at most once for each paragraph. */
  const onlyDefinitions = () => {
    if (!mayBeDefinitions || text[paragraph[0].from] !== "[") return false;
    const content = paragraph.map(({ from, to }) => text.slice(from, to)).join("\n");
    let at = 0;
    for (
      let definition = readDefinition(content, at);
      definition;
      definition = readDefinition(content, at)
    )
      at = definition.end;
    mayBeDefinitions = at >= content.length;
    return mayBeDefinitions;
  };

  /** Reads the text of one block. Code spans and links can continue on its next line. */
  function* inline(lines: Line[]): Generator<void, void> {
    const single = lines.length === 1;
    // Places in `content` are asked for in rising order, except the start of a link.
    const starts: number[] = [];
    const parts: string[] = [];
    let length = 0;
    for (const { from, to } of lines) {
      starts.push(length);
      length += to - from + 1;
      if (!single) parts.push(text.slice(from, to));
      if (starts.length % LINES_PER_SLICE === 0) {
        parts.push(parts.splice(0).join("\n"));
        yield;
      }
    }
    const content = single ? text.slice(lines[0].from, lines[0].to) : parts.join("\n");
    if (!/[`[]/.test(content)) return;
    const source = (at: number) => {
      let low = 0;
      let high = starts.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (starts[middle] <= at) low = middle;
        else high = middle - 1;
      }
      return lines[low].from + at - starts[low];
    };

    let at = 0;
    let pausedAt = 0;
    for (
      let definition = readDefinition(content, at);
      definition;
      definition = readDefinition(content, at)
    ) {
      if (!definitions.has(definition.label)) definitions.set(definition.label, definition.url);
      at = definition.end;
      if (at - pausedAt > SLICE_CHARS) {
        pausedAt = at;
        yield;
      }
    }

    const runs = backtickRuns(content);
    const htmlEnd = htmlReader(content);
    const open: { at: number; text: number; image: boolean }[] = [];
    const mark = /\\|`|!\[|[[\]<]/g;
    mark.lastIndex = at;
    for (let match = mark.exec(content); match; match = mark.exec(content)) {
      const start = match.index;
      let end = start + match[0].length;
      if (start - pausedAt > SLICE_CHARS) {
        pausedAt = start;
        yield;
      }
      switch (match[0]) {
        case "\\":
          end++;
          break;
        case "`": {
          while (content[end] === "`") end++;
          // The rest of a run whose first backtick is escaped does not start a code span.
          if (content[start - 1] === "`") break;
          const close = runs(end - start, end);
          if (close >= 0) {
            end = close + end - start;
            code.push([source(start), source(end - 1) + 1]);
          }
          break;
        }
        case "<": {
          end = Math.max(end, autolinkEnd(content, start), htmlEnd(start));
          break;
        }
        case "![":
        case "[":
          open.push({ at: start, text: end, image: match[0] !== "[" });
          break;
        default: {
          const opener = open.pop();
          if (!opener) break;
          const address = content[end] === "(" ? readAddress(content, end + 1) : null;
          const label = address ? null : readLabel(content, end);
          if (opener.image) {
            const alt = content.slice(opener.text, start);
            references.push({
              start: source(opener.at),
              end: source((address ?? label ?? { end }).end - 1) + 1,
              alt,
              url: address?.url,
              label: labelKey(label?.label || (alt.length < 1_000 ? alt : "")),
            });
          }
          end = (address ?? label ?? { end }).end;
        }
      }
      mark.lastIndex = end;
    }
  }

  const nonSpace = /[^ \t]/g;
  const nextReturn = forwardSearch(text, "\r");
  const nextNewline = forwardSearch(text, "\n");
  for (let from = 0; from <= text.length;) {
    if (from - paused > SLICE_CHARS) {
      paused = from;
      yield;
    }
    // A line ends with "\n", "\r\n" or "\r". Positions stay those of `text`.
    const to = Math.min(nextReturn(from), nextNewline(from));
    let at = from;
    let next = from;
    const skipSpace = () => {
      if (next > at) return;
      nonSpace.lastIndex = at;
      next = Math.min(nonSpace.exec(text)?.index ?? to, to);
    };
    skipSpace();
    let column = 0;
    let indent = columnsBetween(text, at, next, column);
    const take = (position: number) => {
      column += columnsBetween(text, at, position, column);
      at = position;
      skipSpace();
      indent = columnsBetween(text, at, next, column);
    };
    /** Drop up to `count` columns of leading space. A tab that is cut in half counts as used. */
    const takeSpace = (count: number) => {
      let position = at;
      for (let used = 0; position < next && used < count; position++)
        used += text[position] === "\t" ? 4 - ((column + used) % 4) : 1;
      const rest = indent - count;
      take(position);
      indent = Math.max(0, rest);
    };

    let matched = 0;
    for (; matched < stack.length; matched++) {
      const container = stack[matched];
      if (container === "quote") {
        if (indent > 3 || text[next] !== ">" || next >= to) break;
        take(next + 1);
        if (indent) takeSpace(1);
      } else if (next < to) {
        if (indent < container.indent) break;
        takeSpace(container.indent);
      }
    }
    const blank = next >= to;
    let inside = matched === stack.length;

    if (fence && inside) {
      const content = text.slice(next, Math.min(to, next + fence.length + 1));
      if (indent < 4 && content.startsWith(fence) && isRun(text, next, to, fence[0])) fence = "";
      code.push([at, to]);
    } else if (htmlEnd && inside && !(htmlEnd === "blank" && blank)) {
      if (htmlEnd !== "blank" && htmlEnd.test(text.slice(at, to))) htmlEnd = null;
    } else {
      fence = "";
      htmlEnd = null;
      // Leaf or container that starts on this line. Text alone continues an open paragraph.
      const closeUnmatched = () => {
        stack.length = matched;
        inside = true;
      };
      while (!blank && indent < 4 && matched < MAX_DEPTH) {
        if (text[next] === ">") {
          yield* flush();
          closeUnmatched();
          take(next + 1);
          if (indent) takeSpace(1);
          stack.push("quote");
        } else {
          const marker = /(?:[-+*]|(\d{1,9})[.)])(?=[ \t\r\n]|$)/y;
          marker.lastIndex = next;
          const found = marker.exec(text);
          if (!found || isRule(text, next, to)) break;
          const empty = isBlank(text, marker.lastIndex, to);
          if (paragraph.length && inside) {
            if (empty || (found[1] && Number(found[1]) !== 1)) break;
            // `- | -` below a line with a pipe starts a table. Later rows can be list items.
            const head = paragraph[paragraph.length - 1];
            if (!inTable && isTableMarks(text, head, { from: next, to })) break;
          }
          yield* flush();
          closeUnmatched();
          const before = indent + found[0].length;
          take(marker.lastIndex);
          const gap = next >= to || indent > 4 ? 1 : indent;
          takeSpace(gap);
          stack.push({ indent: before + gap });
        }
        matched = stack.length;
        if (next >= to) break;
      }
      if (next >= to) {
        yield* flush();
        // A quote needs its mark on every line. A list goes on after a blank line.
        if (!inside) closeUnmatched();
      } else if (indent >= 4 && (!paragraph.length || onlyDefinitions())) {
        yield* flush();
        closeUnmatched();
        code.push([at, to]);
      } else {
        const start = text.slice(next, Math.min(to, next + 64));
        const ticks = indent < 4 ? /^(?:`{3,}|~{3,})/.exec(start)?.[0] : undefined;
        if (ticks && isFence(text, next, to)) {
          yield* flush();
          closeUnmatched();
          let end = next;
          while (text[end] === ticks[0]) end++;
          fence = text.slice(next, end);
          code.push([at, to]);
        } else if (indent < 4 && /^#{1,6}(?:[ \t]|$)/.test(start)) {
          yield* flush();
          closeUnmatched();
          yield* inline([{ from: next, to }]);
        } else if (indent < 4 && paragraph.length && inside && isUnderline(text, next, to)) {
          yield* flush();
        } else if (indent < 4 && isRule(text, next, to)) {
          yield* flush();
          closeUnmatched();
        } else {
          const until =
            indent < 4 && start[0] === "<" ? HTML_UNTIL.find(([open]) => open.test(start)) : null;
          const html =
            !until &&
            indent < 4 &&
            start[0] === "<" &&
            (HTML_BLOCK.test(start) ||
              ((!paragraph.length || onlyDefinitions()) && isTagLine(text, next, to)));
          if (until || html) {
            yield* flush();
            closeUnmatched();
            if (!until) htmlEnd = "blank";
            else if (!until[1].test(text.slice(next, to))) htmlEnd = until[1];
          } else {
            if (!paragraph.length) closeUnmatched();
            const line = { from: next, to };
            if (!inTable && paragraph.length)
              inTable = isTableMarks(text, paragraph[paragraph.length - 1], line);
            paragraph.push(line);
          }
        }
      }
    }
    from = to + (text.startsWith("\r\n", to) ? 2 : 1);
  }
  yield* flush();

  const images: MarkdownImage[] = [];
  // An outer image is found after the ones inside it. Read backwards, it comes first.
  let covered = Infinity;
  for (let index = references.length - 1; index >= 0; index--) {
    if (index % LINES_PER_SLICE === 0) yield;
    const { start, end, alt, url, label } = references[index];
    const address = url ?? definitions.get(label);
    // Without an address this is ordinary text, so an image inside it still counts.
    if (!address || end > covered) continue;
    images.push({ start, end, alt, url: address });
    covered = start;
  }
  return { images: images.reverse(), code };
}

/** Does all the work at once. */
export function runNow<T>(work: Generator<void, T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

/** Lets the window draw and take input between short parts of the work. */
export async function runInSlices<T>(work: Generator<void, T>): Promise<T> {
  for (;;) {
    const pause = performance.now() + 8;
    do {
      const step = work.next();
      if (step.done) return step.value;
    } while (performance.now() < pause);
    await new Promise<void>((resolve) => setTimeout(resolve));
  }
}

function labelKey(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Finds the next `mark` from places that only rise, and reads each part of the text once. */
function forwardSearch(text: string, mark: string): (from: number) => number {
  let found = -1;
  return (from) => {
    if (found < from) found = text.indexOf(mark, from);
    if (found < 0) found = text.length;
    return found;
  };
}

/** The place of the first match at or after `from`. `pattern` matches one character. */
function find(pattern: RegExp, content: string, from: number): number {
  pattern.lastIndex = from;
  return pattern.exec(content)?.index ?? content.length;
}

/** Where the address in `<scheme:address>` ends, or -1. */
function autolinkEnd(content: string, start: number): number {
  const scheme = /<[a-z][a-z0-9+.-]{1,31}:/iy;
  scheme.lastIndex = start;
  if (!scheme.test(content)) return -1;
  const end = find(/[\s<>]/g, content, scheme.lastIndex);
  return content[end] === ">" ? end + 1 : -1;
}

/** Returns where the HTML at a `<` ends, or -1 when it is only text. Places must rise. */
function htmlReader(content: string): (start: number) => number {
  const tagEnd = tagReader(content);
  const marked = [
    { open: /<!--/y, close: "-->" },
    { open: /<\?/y, close: "?>" },
    { open: /<![A-Z]/y, close: ">" },
    { open: /<!\[CDATA\[/y, close: "]]>" },
  ].map(({ open, close }) => ({ open, close, next: forwardSearch(content, close) }));
  return (start) => {
    const short = /<!---?>/y;
    short.lastIndex = start;
    if (short.test(content)) return short.lastIndex;
    for (const { open, close, next } of marked) {
      open.lastIndex = start;
      if (!open.test(content)) continue;
      const end = next(open.lastIndex);
      return end < content.length ? end + close.length : -1;
    }
    return tagEnd(start);
  };
}

/**
 * Returns a function that tells where the HTML tag at a `<` ends, or -1 when it is only text.
 * Every attribute must be valid, because `if (a <b && c) return c => d` is not a tag.
 *
 * Quotes can hide a `<`, so two tries can meet. What follows an attribute's start does not
 * depend on how it was reached, so a try stops where an earlier one has already failed.
 * Two attributes with different starts share at most the space around them, so the work stays
 * linear. After a tag is found, nothing inside it is asked for.
 */
function tagReader(content: string): (start: number) => number {
  let tried: Uint8Array | undefined;
  return (start) => {
    const closes = content[start + 1] === "/";
    let at = start + (closes ? 2 : 1);
    if (!/^[a-z]$/i.test(content[at] ?? "")) return -1;
    at = find(/[^\w-]/g, content, at);
    for (;;) {
      const name = find(/\S/g, content, at);
      if (content[name] === ">") return name + 1;
      if (closes) return -1;
      if (content[name] === "/") return content[name + 1] === ">" ? name + 2 : -1;
      if (name === at || !/^[a-z_:]$/i.test(content[name] ?? "")) return -1;
      tried ??= new Uint8Array(content.length);
      if (tried[name]) return -1;
      tried[name] = 1;
      at = find(/[^\w.:-]/g, content, name);
      const equals = find(/\S/g, content, at);
      if (content[equals] !== "=") continue;
      const value = find(/\S/g, content, equals + 1);
      if (content[value] === '"' || content[value] === "'") {
        at = content.indexOf(content[value], value + 1) + 1;
        if (!at) return -1;
      } else {
        at = find(/[\s"'=<>`]/g, content, value);
        if (at === value) return -1;
      }
    }
  };
}

function columnsBetween(text: string, from: number, to: number, column: number): number {
  // Only small indents are compared, and a line can be nothing but spaces.
  const end = Math.min(to, from + 1_000);
  let at = column;
  for (let index = from; index < end; index++) at += text[index] === "\t" ? 4 - (at % 4) : 1;
  return at - column;
}

function isBlank(text: string, from: number, to: number): boolean {
  for (let at = from; at < to; at++) if (text[at] !== " " && text[at] !== "\t") return false;
  return true;
}

/** Nothing but `char`, then spaces: the end of a fence. */
function isRun(text: string, from: number, to: number, char: string): boolean {
  let at = from;
  while (at < to && text[at] === char) at++;
  return isBlank(text, at, to);
}

/** A fence of backticks has none in the rest of its line. */
function isFence(text: string, from: number, to: number): boolean {
  if (text[from] === "~") return true;
  let at = from;
  while (text[at] === "`") at++;
  const tick = text.slice(at, to).indexOf("`");
  return tick < 0;
}

function isUnderline(text: string, from: number, to: number): boolean {
  return (text[from] === "=" || text[from] === "-") && isRun(text, from, to, text[from]);
}

function isRule(text: string, from: number, to: number): boolean {
  const char = text[from];
  if (char !== "-" && char !== "*" && char !== "_") return false;
  let count = 0;
  for (let at = from; at < to; at++) {
    if (text[at] === char) count++;
    else if (text[at] !== " " && text[at] !== "\t") return false;
  }
  return count >= 3;
}

/** One complete tag and nothing else. `<br />` is left out, like in the editor's parser. */
function isTagLine(text: string, from: number, to: number): boolean {
  const line = text.slice(from, to);
  const end = tagReader(line)(0);
  return end > 0 && line[end - 2] !== "/" && isBlank(line, end, line.length);
}

/** The line with the table's headings, or -1. The line after it has only table marks. */
function* tableStart(text: string, lines: Line[]): Generator<void, number> {
  for (let index = 1; index < lines.length; index++) {
    if (index % LINES_PER_SLICE === 0) yield;
    if (isTableMarks(text, lines[index - 1], lines[index])) return index - 1;
  }
  return -1;
}

/** `line` has only table marks, and `head` above it can be the table's headings. */
function isTableMarks(text: string, head: Line, line: Line): boolean {
  if (!/[|:-]/.test(text[line.from])) return false;
  const marks = text.slice(line.from, line.to);
  return (
    marks.includes("-") &&
    marks.includes("|") &&
    !/[^|:\- \t]/.test(marks) &&
    text.slice(head.from, head.to).includes("|")
  );
}

function* cells(text: string, line: Line): Generator<Line, void> {
  // Only this row: most rows can be without a mark, and the next one can be far away.
  const content = text.slice(line.from, line.to);
  const mark = /[\\|]/g;
  let start = 0;
  for (let match = mark.exec(content); match; match = mark.exec(content)) {
    if (match[0] === "\\") mark.lastIndex++;
    else {
      yield { from: line.from + start, to: line.from + match.index };
      start = match.index + 1;
    }
  }
  yield { from: line.from + start, to: line.to };
}

/** Returns a lookup for the next run of exactly `length` backticks at or after `from`. */
function backtickRuns(content: string): (length: number, from: number) => number {
  let found: Map<number, { at: number[]; next: number }> | null = null;
  return (length, from) => {
    if (!found) {
      found = new Map();
      for (let at = content.indexOf("`"); at >= 0;) {
        let end = at + 1;
        while (content[end] === "`") end++;
        const runs = found.get(end - at);
        if (runs) runs.at.push(at);
        else found.set(end - at, { at: [at], next: 0 });
        at = content.indexOf("`", end);
      }
    }
    const runs = found.get(length);
    if (!runs) return -1;
    // Asked for in rising order, so a passed run is never needed again.
    while (runs.next < runs.at.length && runs.at[runs.next] < from) runs.next++;
    return runs.at[runs.next] ?? -1;
  };
}

function skipBlank(content: string, at: number): number {
  let end = at;
  while (/^[ \t\n]$/.test(content[end] ?? "")) end++;
  return end;
}

/** A link address at `at`, with or without `<>`. */
function readTarget(content: string, at: number): { url: string; end: number } | null {
  if (content[at] === "<") {
    const stop = /[<>\n\\]/g;
    stop.lastIndex = at + 1;
    for (let match = stop.exec(content); match; match = stop.exec(content)) {
      if (match[0] === "\\") stop.lastIndex++;
      else if (match[0] !== ">") return null;
      else return { url: content.slice(at, match.index + 1), end: match.index + 1 };
    }
    return null;
  }
  const stop = /[\s()\\]/g;
  stop.lastIndex = at;
  let depth = 0;
  let end = content.length;
  for (let match = stop.exec(content); match; match = stop.exec(content)) {
    if (match[0] === "\\") stop.lastIndex++;
    else if (match[0] === "(") {
      // More than 32 open brackets is not an address.
      if (++depth > 32) return null;
    } else if (match[0] !== ")" || --depth < 0) {
      end = match.index;
      break;
    }
  }
  return depth > 0 ? null : { url: content.slice(at, end), end };
}

/** Returns where a title ends, or `at` when there is none. */
function skipTitle(content: string, at: number): number {
  const close = { '"': '"', "'": "'", "(": ")" }[content[at]];
  if (!close) return at;
  const stop = close === '"' ? /["\\]/g : close === "'" ? /['\\]/g : /[()\\]/g;
  stop.lastIndex = at + 1;
  for (let match = stop.exec(content); match; match = stop.exec(content)) {
    if (match[0] === "\\") stop.lastIndex++;
    else return match[0] === close ? match.index + 1 : at;
  }
  return at;
}

/** `address "title")`, from after the opening bracket. */
function readAddress(content: string, from: number): { url: string; end: number } | null {
  const target = readTarget(content, skipBlank(content, from));
  if (!target) return null;
  let end = skipBlank(content, target.end);
  if (end > target.end) end = skipBlank(content, skipTitle(content, end));
  return content[end] === ")" ? { url: target.url, end: end + 1 } : null;
}

/** `[label]`, or `[]` for the link's own text. */
function readLabel(content: string, from: number): { label: string; end: number } | null {
  if (content[from] !== "[") return null;
  const label = /\[((?:[^[\]\\]|\\[^]){0,999})\]/y;
  label.lastIndex = from;
  const match = label.exec(content);
  return match && { label: match[1], end: label.lastIndex };
}

/** `[label]: address "title"` at the start of a block or after another definition. */
function readDefinition(
  content: string,
  from: number,
): { label: string; url: string; end: number } | null {
  const name = readLabel(content, from);
  if (!name?.label.trim() || content[name.end] !== ":") return null;
  const target = readTarget(content, skipBlank(content, name.end + 1));
  if (!target?.url) return null;
  const lineEnd = (at: number) => {
    let end = at;
    while (content[end] === " " || content[end] === "\t") end++;
    return end >= content.length ? end : content[end] === "\n" ? end + 1 : -1;
  };
  const space = skipBlank(content, target.end);
  const title = space > target.end ? skipTitle(content, space) : space;
  const end = title > space ? lineEnd(title) : -1;
  const plainEnd = end < 0 ? lineEnd(target.end) : end;
  return plainEnd < 0 ? null : { label: labelKey(name.label), url: target.url, end: plainEnd };
}
