/** Reads the images of copied HTML in short parts. It never loads an address. */

export type HtmlImage = {
  name: string;
  url: string;
  /** How many non-space characters of the text come before the image. */
  offset: number;
};
export type PastedHtml = {
  /** The text without spaces, or null when the HTML was too large to read its text. */
  text: string | null;
  images: HtmlImage[];
};

/**
 * The browser parses HTML in one go, and its time grows with the square of nested tags. HTML
 * above either limit is read only for its image tags. 10,000 nested tags took about 90 ms.
 */
const MAX_PARSED_CHARS = 1_000_000;
const MAX_PARSED_TAGS = 10_000;
const MIN_DATA_CHARS = 200;
const MAX_TAG_CHARS = 10_000;
const TAGS_PER_SLICE = 250;
/** A larger image with an emoji as its description is a picture, not a character. */
const MAX_EMOJI_PIXELS = 64;
const DATA_PREFIX = "pasted-image-data:";

/** Copied HTML with its long image addresses taken out, so they are not parsed. */
export type SplitHtml = { html: string; data: string[]; large: boolean };

export function splitHtml(html: string): SplitHtml {
  if (!/<img[\s/>]/i.test(html)) return { html: "", data: [], large: false };
  const data: string[] = [];
  const out: string[] = [];
  let copied = 0;
  for (let at = html.indexOf("data:"); at >= 0; at = html.indexOf("data:", at + 5)) {
    const quote = html[at - 1];
    if (
      (quote !== '"' && quote !== "'") ||
      !/src\s{0,9}=\s{0,9}["']$/i.test(html.slice(at - 30, at))
    )
      continue;
    const end = html.indexOf(quote, at);
    if (end < 0) break;
    if (end - at >= MIN_DATA_CHARS) {
      out.push(html.slice(copied, at), DATA_PREFIX, String(data.length));
      data.push(html.slice(at, end));
      copied = end;
    }
    at = end;
  }
  out.push(html.slice(copied));
  const short = out.join("");
  let tags = 0;
  if (short.length <= MAX_PARSED_CHARS)
    for (let at = short.indexOf("<"); at >= 0 && tags <= MAX_PARSED_TAGS; tags++)
      at = short.indexOf("<", at + 1);
  return { html: short, data, large: short.length > MAX_PARSED_CHARS || tags > MAX_PARSED_TAGS };
}

export function* readPastedHtml({ html, data, large }: SplitHtml): Generator<void, PastedHtml> {
  const images: HtmlImage[] = [];
  if (!html) return { text: "", images };
  const addImage = (element: Element, offset: number) => {
    const name = element.getAttribute("alt") ?? "";
    const src = element.getAttribute("src")?.trim() ?? "";
    const stored = src.startsWith(DATA_PREFIX) ? data[Number(src.slice(DATA_PREFIX.length))] : "";
    images.push({ name, url: stored || src, offset });
  };
  if (large) {
    let tags: string[] = [];
    for (const tag of imageTags(html)) {
      tags.push(tag);
      if (tags.length < TAGS_PER_SLICE) continue;
      for (const element of parse(tags.join("")).querySelectorAll("img"))
        if (!isHidden(element) && !isEmoji(element)) addImage(element, 0);
      tags = [];
      yield;
    }
    for (const element of parse(tags.join("")).querySelectorAll("img"))
      if (!isHidden(element) && !isEmoji(element)) addImage(element, 0);
    return { text: null, images };
  }

  const text: string[] = [];
  let length = 0;
  const addText = (value: string) => {
    const part = value.replace(/\s+/g, "");
    text.push(part);
    length += part.length;
  };
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      addText(node.nodeValue ?? "");
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    if (/^(?:script|style|template|noscript|title)$/.test(tag) || isHidden(element)) return;
    if (tag !== "img") for (const child of Array.from(element.childNodes)) visit(child);
    // The plain text has the emoji itself.
    else if (isEmoji(element)) addText(element.getAttribute("alt") ?? "");
    else addImage(element, length);
  };
  const { body } = parse(html);
  yield;
  for (const child of Array.from(body.childNodes)) visit(child);
  return { text: text.join(""), images };
}

/** A parsed document is inert: it runs no scripts and loads no images. */
function parse(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

/** Finds each `<img …>` without reading any text twice. `>` can be part of a quoted value. */
function* imageTags(html: string): Generator<string, void> {
  const start = /<img(?=[\s/>])/gi;
  const stop = /["'>]/g;
  for (let match = start.exec(html); match; match = start.exec(html)) {
    let end = -1;
    stop.lastIndex = start.lastIndex;
    for (let mark = stop.exec(html); mark; mark = stop.exec(html)) {
      if (mark[0] === ">") {
        end = mark.index + 1;
        break;
      }
      const close = html.indexOf(mark[0], mark.index + 1);
      if (close < 0) break;
      stop.lastIndex = close + 1;
    }
    // The tag never ends, so nothing after it is an image. It is still named.
    if (end < 0 || end - match.index > MAX_TAG_CHARS) yield "<img>";
    else yield html.slice(match.index, end);
    if (end < 0) return;
    start.lastIndex = end;
  }
}

/** Tracking pixels and images hidden from readers are not part of what the owner copied. */
function isHidden(element: Element): boolean {
  return (
    element.hasAttribute("hidden") ||
    /display\s*:\s*none/i.test((element.getAttribute("style") ?? "").slice(0, 2_000)) ||
    (element.tagName.toLowerCase() === "img" &&
      (element.getAttribute("aria-hidden") === "true" ||
        ["width", "height"].some((name) =>
          /^\s*[01](?:px)?\s*$/.test((element.getAttribute(name) ?? "").slice(0, 100)),
        )))
  );
}

const EMOJI =
  /^(?:(?![©®™])\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[0-9#*]️?⃣|\p{Emoji_Modifier}|\u{200D}|\u{FE0F}|[\u{E0020}-\u{E007F}]|\s)+$/u;

/** Some apps show an emoji as an image. Its description is the emoji and nothing else. */
function isEmoji(element: Element): boolean {
  const name = element.getAttribute("alt")?.trim() ?? "";
  if (!name || name.length > 64 || !EMOJI.test(name)) return false;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u.test(name)) return false;
  return !["width", "height"].some(
    (size) => parseInt(element.getAttribute(size) ?? "", 10) > MAX_EMOJI_PIXELS,
  );
}
