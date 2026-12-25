import { boundText, stripUnsafeCharacters } from "./untrusted-text";

const MAX_TITLE_CHARS = 300;
const MIN_MAIN_CONTENT_CHARS = 120;
/** Contract limit of `WebReadResponse.text` in UTF-16 units. */
const MAX_TEXT_UNITS = 20_000;
/** How many tags are scanned between two calls of the caller's `check`. */
const CHECK_INTERVAL = 256;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  bull: "\u2022",
  middot: "\u00b7",
};

const SKIP_TAGS = new Set(["noscript", "template", "svg", "canvas", "iframe", "object", "math"]);
const BOILERPLATE_TAGS = new Set(["nav", "aside", "footer"]);
const MAIN_TAGS = new Set(["main", "article"]);
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tr",
  "ul",
]);
const CELL_TAGS = new Set(["td", "th"]);

/** Open elements that a new tag closes, because HTML lets authors omit their end tags. */
const CLOSED_BY_BLOCK = ["p"];
const CLOSED_BY: Record<string, readonly string[]> = {
  li: ["p", "li"],
  dt: ["p", "dt", "dd"],
  dd: ["p", "dt", "dd"],
  td: ["p", "td", "th"],
  th: ["p", "td", "th"],
  tr: ["p", "td", "th", "tr"],
};

function decodeEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(
    /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,10});/g,
    (full, body: string) => {
      if (body[0] === "#") {
        const hex = body[1] === "x" || body[1] === "X";
        const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
        if (
          !Number.isFinite(code) ||
          code <= 0 ||
          code > 0x10ffff ||
          (code >= 0xd800 && code <= 0xdfff)
        )
          return " ";
        return String.fromCodePoint(code);
      }
      const name = body.toLowerCase();
      return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name]! : full;
    },
  );
}

function normalizeText(input: string): string {
  const lines = stripUnsafeCharacters(input)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim());
  const paragraphs: string[] = [];
  let blankPending = false;
  for (const line of lines) {
    if (!line) {
      if (paragraphs.length > 0) blankPending = true;
      continue;
    }
    if (blankPending) {
      paragraphs.push("");
      blankPending = false;
    }
    paragraphs.push(line);
  }
  return paragraphs.join("\n").trim();
}

/** Whether inline attributes hide the element. Style sheets and classes are not evaluated. */
function isHiddenTagAttrs(attrs: string): boolean {
  if (!/hidden|style/i.test(attrs)) return false;
  for (const match of attrs.matchAll(
    /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']\S*)))?/g,
  )) {
    const name = match[1]!.toLowerCase();
    if (name === "hidden") return true;
    if (name !== "aria-hidden" && name !== "style") continue;
    const value = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
    if (name === "aria-hidden" && value.trim().toLowerCase() === "true") return true;
    if (name === "style" && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(value))
      return true;
  }
  return false;
}

/** Find the closing `>`. As in browsers, a quote only opens a value directly after `=`. */
function findTagEnd(html: string, start: number): number {
  let previous = "";
  for (let i = start; i < html.length; i++) {
    const ch = html[i]!;
    if (ch === ">") return i;
    if (previous === "=" && (ch === '"' || ch === "'")) {
      i = html.indexOf(ch, i + 1);
      if (i === -1) return -1;
    }
    if (ch !== " " && ch !== "\n" && ch !== "\t" && ch !== "\r") previous = ch;
  }
  return -1;
}

const RAW_CLOSE = {
  script: /<\/script(?=[\s/>]|$)/gi,
  style: /<\/style(?=[\s/>]|$)/gi,
  title: /<\/title(?=[\s/>]|$)/gi,
};

/** Where the raw text of `<script>`, `<style>` or `<title>` ends and where its end tag ends. */
function findRawTagClose(
  html: string,
  from: number,
  tag: keyof typeof RAW_CLOSE,
): { end: number; next: number } | undefined {
  const pattern = RAW_CLOSE[tag];
  pattern.lastIndex = from;
  const match = pattern.exec(html);
  if (!match) return undefined;
  const close = html.indexOf(">", pattern.lastIndex);
  return { end: match.index, next: close === -1 ? html.length : close + 1 };
}

function byteOrderMark(body: Buffer): string | undefined {
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return "utf-8";
  if (body[0] === 0xff && body[1] === 0xfe) return "utf-16le";
  if (body[0] === 0xfe && body[1] === 0xff) return "utf-16be";
  return undefined;
}

function charsetInMarkup(body: Buffer): string | undefined {
  const head = body.subarray(0, 2048).toString("latin1");
  const charset =
    /<meta[^>]{0,200}\bcharset\s*=\s*["']?([\w-]{1,40})/i.exec(head)?.[1] ??
    /<meta[^>]{0,200}\bcontent\s*=\s*["'][^"']{0,200}charset=([\w-]{1,40})/i.exec(head)?.[1] ??
    /^\s*<\?xml[^>]{0,200}\bencoding=["']([\w-]{1,40})/i.exec(head)?.[1];
  // Markup that is readable byte by byte cannot be UTF-16, whatever it claims.
  return charset && !/^utf-?16/i.test(charset) ? charset : undefined;
}

function decoderFor(charset: string | undefined): TextDecoder | undefined {
  if (!charset) return undefined;
  try {
    return new TextDecoder(charset, { fatal: false });
  } catch {
    return undefined;
  }
}

/** Whether UTF-8 decoding produced more broken characters than real non-ASCII ones. */
function looksMisdecoded(text: string): boolean {
  let broken = 0;
  let real = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) broken++;
    else if (code > 0x7f) real++;
  }
  return broken > real;
}

export function decodeHttpBody(body: Buffer, contentType: string): string {
  const header = /charset\s*=\s*["']?([\w-]{1,40})/i.exec(contentType)?.[1];
  const markup = /html|xml/i.test(contentType) ? charsetInMarkup(body) : undefined;
  const decoder =
    decoderFor(byteOrderMark(body)) ??
    decoderFor(header) ??
    decoderFor(markup) ??
    new TextDecoder("utf-8");
  const text = decoder.decode(body);
  if (decoder.encoding !== "utf-8" || !looksMisdecoded(text)) return text;
  // Old pages often declare nothing or wrongly claim UTF-8. windows-1254 is Turkish and equals
  // windows-1252 except for six letters.
  const declared = decoderFor(markup);
  const legacy =
    declared && declared.encoding !== "utf-8" ? declared : new TextDecoder("windows-1254");
  return legacy.decode(body);
}

export type ExtractedWebPage = {
  title: string;
  text: string;
  truncated: boolean;
};

export type ExtractOptions = {
  /** Called regularly while scanning; it throws to interrupt a document that takes too long. */
  check?: () => void;
  /** XHTML honours `<div/>`; HTML ignores that slash. */
  xml?: boolean;
};

type OpenEffect = "hidden" | "main" | "boilerplate";

/**
 * The open elements of a page. An end tag closes its element and everything inside it, and is
 * ignored when nothing matches, so stray or omitted end tags neither reveal hidden text nor hide
 * visible text. Every operation is constant time per element, however deep the page nests.
 */
class OpenElements {
  readonly active: Record<OpenEffect, number> = { hidden: 0, main: 0, boilerplate: 0 };
  private readonly stack: Array<{ tag: string; effect?: OpenEffect; scope: boolean }> = [];
  private readonly positions = new Map<string, number[]>();
  private readonly scopes: number[] = [];

  open(tag: string, effect: OpenEffect | undefined): void {
    const position = this.stack.length;
    const scope = BLOCK_TAGS.has(tag) || CELL_TAGS.has(tag) || SKIP_TAGS.has(tag);
    this.stack.push({ tag, effect, scope });
    if (scope) this.scopes.push(position);
    const same = this.positions.get(tag);
    if (same) same.push(position);
    else this.positions.set(tag, [position]);
    if (effect) this.active[effect]++;
  }

  close(tag: string): void {
    const position = this.positions.get(tag)?.at(-1);
    if (position === undefined) return;
    // An inline end tag does not close the block opened after its start tag.
    if (!this.stack[position]!.scope && (this.scopes.at(-1) ?? -1) > position) return;
    this.closeFrom(position);
  }

  /** Closes the innermost blocks whose end tags may be omitted before `tag`. */
  closeOmitted(tag: string): void {
    const closed = CLOSED_BY[tag] ?? (BLOCK_TAGS.has(tag) ? CLOSED_BY_BLOCK : undefined);
    if (!closed) return;
    for (;;) {
      const position = this.scopes.at(-1);
      if (position === undefined || !closed.includes(this.stack[position]!.tag)) return;
      this.closeFrom(position);
    }
  }

  private closeFrom(position: number): void {
    while (this.stack.length > position) {
      const { tag, effect, scope } = this.stack.pop()!;
      this.positions.get(tag)!.pop();
      if (scope) this.scopes.pop();
      if (effect) this.active[effect]--;
    }
  }
}

function openEffect(tag: string, attrs: string): OpenEffect | undefined {
  if (SKIP_TAGS.has(tag)) return "hidden";
  // Scripts often reveal a page whose root starts hidden; the reader would see it.
  if (tag !== "html" && tag !== "body" && isHiddenTagAttrs(attrs)) return "hidden";
  if (MAIN_TAGS.has(tag)) return "main";
  return BOILERPLATE_TAGS.has(tag) ? "boilerplate" : undefined;
}

/**
 * Static HTML-to-text extraction with zero script execution and linear-time scanning.
 * Scripts, styles, comments, templates, SVGs and hidden elements are discarded.
 */
export function extractHtmlToText(
  html: string,
  maxChars: number,
  options: ExtractOptions = {},
): ExtractedWebPage {
  let titleRaw: string | undefined;
  let titlesClose = true;
  const elements = new OpenElements();
  const { active } = elements;
  const allParts: string[] = [];
  const mainParts: string[] = [];

  const push = (text: string) => {
    if (active.hidden > 0 || active.boilerplate > 0) return;
    allParts.push(text);
    if (active.main > 0) mainParts.push(text);
  };
  const pushBreak = (tag: string) => {
    if (BLOCK_TAGS.has(tag)) push("\n");
    else if (CELL_TAGS.has(tag)) push(" ");
  };

  let i = 0;
  for (let step = 0; i < html.length; step++) {
    if (step % CHECK_INTERVAL === 0) options.check?.();
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      push(html.slice(i));
      break;
    }
    if (lt > i) push(html.slice(i, lt));

    // Comment <!-- ... -->, also the empty forms <!--> and <!--->
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 2);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    // CDATA <![CDATA[ ... ]]>
    if (html.startsWith("<![CDATA[", lt)) {
      const end = html.indexOf("]]>", lt + 9);
      push(html.slice(lt + 9, end === -1 ? html.length : end));
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    const first = html[lt + 1] ?? "";
    // Doctype / declaration / processing instruction
    if (first === "!" || first === "?") {
      const end = html.indexOf(">", lt + 2);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    // A plain "less than" sign
    if (!/[a-z/]/i.test(first)) {
      push("<");
      i = lt + 1;
      continue;
    }

    const gt = findTagEnd(html, lt + 1);
    // An unfinished tag is not content: browsers drop it as well.
    if (gt === -1) break;
    i = gt + 1;

    const closing = first === "/";
    const inner = html.slice(closing ? lt + 2 : lt + 1, gt);
    const nameEnd = inner.search(/[\s/]/);
    const tag = (nameEnd === -1 ? inner : inner.slice(0, nameEnd)).toLowerCase();
    if (!/^[a-z][a-z0-9:-]*$/.test(tag)) continue;

    if (closing) {
      elements.close(tag);
      pushBreak(tag);
      continue;
    }
    if (tag === "title" && titlesClose) {
      const close = findRawTagClose(html, i, tag);
      if (close) {
        if (active.hidden === 0) titleRaw ??= html.slice(i, close.end);
        i = close.next;
      } else titlesClose = false;
      continue;
    }
    const selfClosing =
      inner.endsWith("/") && (options.xml === true || tag === "svg" || tag === "math");
    if ((tag === "script" || tag === "style") && !selfClosing) {
      i = findRawTagClose(html, i, tag)?.next ?? html.length;
      continue;
    }
    if (tag !== "br") elements.closeOmitted(tag);
    pushBreak(tag);
    if (!selfClosing && !VOID_TAGS.has(tag))
      elements.open(tag, openEffect(tag, nameEnd === -1 ? "" : inner.slice(nameEnd)));
  }

  options.check?.();
  const title = normalizeText(decodeEntities(titleRaw ?? "")).replace(/\n+/g, " ");
  const mainText = normalizeText(decodeEntities(mainParts.join("")));
  options.check?.();
  const text =
    mainText.length >= MIN_MAIN_CONTENT_CHARS
      ? mainText
      : normalizeText(decodeEntities(allParts.join("")));
  options.check?.();
  return boundExtractedText(boundText(title, MAX_TITLE_CHARS, MAX_TITLE_CHARS), text, maxChars);
}

/**
 * One JSON value per line, without indentation: indenting deeply nested input multiplies its size
 * by its depth and exhausts memory.
 */
function readableJson(source: string): string {
  const json = JSON.stringify(JSON.parse(source) as unknown);
  return json.replace(/"[^"\\]*(?:\\.[^"\\]*)*"|\[\]|\{\}|[[{,]|[\]}]|:/g, (token) => {
    if (token === "[" || token === "{" || token === ",") return `${token}\n`;
    if (token === "]" || token === "}") return `\n${token}`;
    return token === ":" ? ": " : token;
  });
}

export function extractDocumentText(
  body: Buffer,
  contentType: string,
  maxChars: number,
  options: Pick<ExtractOptions, "check"> = {},
): ExtractedWebPage {
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "text/plain";
  const decoded = decodeHttpBody(body, contentType);
  options.check?.();
  if (mediaType === "text/html" || mediaType === "application/xhtml+xml")
    return extractHtmlToText(decoded, maxChars, {
      ...options,
      xml: mediaType === "application/xhtml+xml",
    });
  let text = decoded;
  if (mediaType === "application/json" || mediaType.endsWith("+json")) {
    try {
      text = readableJson(decoded);
    } catch {
      // Not JSON, or nested too deeply to write again: show it as it came.
    }
  }
  options.check?.();
  return boundExtractedText("", normalizeText(text), maxChars);
}

function boundExtractedText(title: string, text: string, maxChars: number): ExtractedWebPage {
  const clipped = boundText(text, maxChars, MAX_TEXT_UNITS);
  return {
    title,
    text: clipped,
    truncated: clipped !== text,
  };
}
