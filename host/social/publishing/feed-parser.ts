import type { FeedItem, FeedPreviewResult } from "../../../src/features/social/model/publishingKit";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";

/**
 * Bounded reader for RSS 2.0 and Atom. It knows elements, attributes, text, CDATA and character
 * references, and nothing else of XML: a document type is refused, so no entity can be declared
 * and nothing outside the document is ever read.
 */
const MAX_NODES = 50_000;
const MAX_DEPTH = 64;
const MAX_ITEMS = 200;
const MAX_HTML = 20_000;
const TITLE_LENGTH = 300;
const SUMMARY_LENGTH = 2000;
const MAX_LINK = 2048;

const NOT_A_FEED = "This address does not return an RSS or Atom feed.";
const malformed = () => new Error("The feed is not well-formed XML.");

type Node = { name: string; attributes: Record<string, string>; children: Node[]; text: string };

const ENTITIES = new Map(
  Object.entries({
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ndash: "–",
    mdash: "—",
    hellip: "…",
    lsquo: "‘",
    rsquo: "’",
    sbquo: "‚",
    ldquo: "“",
    rdquo: "”",
    bdquo: "„",
    laquo: "«",
    raquo: "»",
    bull: "•",
    middot: "·",
    copy: "©",
    reg: "®",
    trade: "™",
    deg: "°",
    euro: "€",
    pound: "£",
    times: "×",
  }),
);

/** One pass: a decoded `&amp;lt;` stays the text `&lt;`. Unknown names are left as written. */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (match, name: string) => {
    if (name[0] !== "#") return ENTITIES.get(name) ?? match;
    const hex = name[1] === "x" || name[1] === "X";
    const code = hex ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
      ? String.fromCodePoint(code)
      : "\ufffd";
  });
}

/** Index of the tag's closing `>`, skipping quoted attribute values. */
function tagEnd(xml: string, from: number): number {
  let quote = "";
  for (let index = from; index < xml.length; index++) {
    const char = xml[index];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ">") return index;
    else if (char === "<") break;
  }
  throw malformed();
}

function parseXml(xml: string): Node {
  const document: Node = { name: "", attributes: {}, children: [], text: "" };
  const open: Node[] = [document];
  let nodes = 0;
  let index = 0;
  const until = (marker: string, from: number) => {
    const end = xml.indexOf(marker, from);
    if (end < 0) throw malformed();
    return end;
  };
  while (index < xml.length) {
    const current = open[open.length - 1];
    const tag = xml.indexOf("<", index);
    const textEnd = tag < 0 ? xml.length : tag;
    if (textEnd > index) current.text += decodeEntities(xml.slice(index, textEnd));
    if (tag < 0) break;
    if (xml.startsWith("<!--", tag)) index = until("-->", tag + 4) + 3;
    else if (xml.startsWith("<![CDATA[", tag)) {
      const end = until("]]>", tag + 9);
      current.text += xml.slice(tag + 9, end);
      index = end + 3;
    } else if (xml.startsWith("<?", tag)) index = until("?>", tag + 2) + 2;
    else if (xml.startsWith("<!", tag))
      throw new Error(
        /^<!doctype\s+html/i.test(xml.slice(tag, tag + 40))
          ? NOT_A_FEED
          : "Feeds with a document type or entity declarations are not supported.",
      );
    else {
      const end = tagEnd(xml, tag + 1);
      const inner = xml.slice(tag + 1, end);
      index = end + 1;
      if (inner[0] === "/") {
        if (open.length < 2 || inner.slice(1).trim() !== current.name) throw malformed();
        open.pop();
        continue;
      }
      const closed = inner.endsWith("/");
      const name = /^[^\s/]+/.exec(inner)?.[0];
      if (!name) throw malformed();
      if (++nodes > MAX_NODES || open.length > MAX_DEPTH)
        throw new Error("The feed is too large to read.");
      const node: Node = { name, attributes: {}, children: [], text: "" };
      for (const match of inner
        .slice(name.length, closed ? -1 : undefined)
        .matchAll(/([^\s=/"']{1,100})\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
        node.attributes[match[1]] = decodeEntities(match[2] ?? match[3] ?? "");
      current.children.push(node);
      if (!closed) open.push(node);
    }
  }
  if (open.length > 1) throw malformed();
  const root = document.children[0];
  if (!root || document.children.length > 1) throw new Error(NOT_A_FEED);
  return root;
}

const child = (node: Node, name: string) => node.children.find((item) => item.name === name);
const childText = (node: Node, name: string) => child(node, name)?.text.trim() ?? "";

/** Drops comments, scripts and styles. An unclosed one hides the rest, as it does in a browser. */
function visibleHtml(html: string): string {
  let visible = "";
  let index = 0;
  for (;;) {
    const start = /<(?:!--|(script|style)\b)/gi;
    start.lastIndex = index;
    const match = start.exec(html);
    if (!match) return visible + html.slice(index);
    visible += `${html.slice(index, match.index)} `;
    const end = match[1] ? new RegExp(`</${match[1]}[^<>]*>`, "gi") : /-->/g;
    end.lastIndex = match.index;
    if (!end.exec(html)) return visible;
    index = end.lastIndex;
  }
}

/** Readable text of an HTML fragment. Every pattern here is linear on hostile input. */
function htmlText(html: string): string {
  const text = visibleHtml(html.slice(0, MAX_HTML)).replace(/<[^<>]*>/g, " ");
  return (
    decodeEntities(text)
      // eslint-disable-next-line no-control-regex -- Control characters never belong in a post.
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/ ([.,;:!?])/g, "$1")
      .trim()
  );
}

/** Atom XHTML content is markup, not text: its words are read in order. */
function deepText(node: Node): string {
  return [node.text, ...node.children.map(deepText)].join(" ");
}

function webLink(value: string, base: string): string | undefined {
  if (!value || !URL.canParse(value, base)) return undefined;
  const link = new URL(value, base);
  if (!["https:", "http:"].includes(link.protocol) || link.username || link.password)
    return undefined;
  return link.href.length <= MAX_LINK ? link.href : undefined;
}

function feedItem(
  input: { ids: string[]; title: string; summary: string; date: string },
  link: string | undefined,
): FeedItem | undefined {
  const summary = truncateGraphemes(htmlText(input.summary), SUMMARY_LENGTH);
  const title = truncateGraphemes(htmlText(input.title) || summary || link || "", TITLE_LENGTH);
  if (!title) return undefined;
  const at = Date.parse(input.date);
  return {
    id: input.ids.find(Boolean) ?? link ?? title,
    title,
    summary,
    ...(link ? { link } : {}),
    ...(Number.isFinite(at) ? { at } : {}),
  };
}

function rssItem(node: Node, base: string): FeedItem | undefined {
  const guid = child(node, "guid");
  const id = guid?.text.trim() ?? "";
  const permanent = guid && guid.attributes.isPermaLink !== "false" && /^https?:/i.test(id);
  return feedItem(
    {
      ids: [id],
      title: childText(node, "title"),
      summary: childText(node, "description") || childText(node, "content:encoded"),
      date: childText(node, "pubDate") || childText(node, "dc:date"),
    },
    webLink(childText(node, "link"), base) ?? (permanent ? webLink(id, base) : undefined),
  );
}

function atomItem(node: Node, base: string): FeedItem | undefined {
  const link = node.children.find(
    (item) => item.name === "link" && (item.attributes.rel ?? "alternate") === "alternate",
  );
  const body = child(node, "summary") ?? child(node, "content");
  const title = child(node, "title");
  return feedItem(
    {
      ids: [childText(node, "id")],
      title: title ? deepText(title) : "",
      summary: body ? deepText(body) : "",
      date: childText(node, "published") || childText(node, "updated"),
    },
    webLink(link?.attributes.href ?? "", base),
  );
}

/** Items in document order, one per id. `base` resolves relative links. */
export function parseFeed(xml: string, base: string): FeedPreviewResult {
  const root = parseXml(xml.replace(/^\ufeff/, ""));
  const channel = root.name === "rss" ? child(root, "channel") : root;
  if (!channel || (root.name !== "rss" && root.name !== "feed")) throw new Error(NOT_A_FEED);
  const atom = root.name === "feed";
  const items = new Map<string, FeedItem>();
  for (const node of channel.children) {
    if (node.name !== (atom ? "entry" : "item")) continue;
    const item = atom ? atomItem(node, base) : rssItem(node, base);
    if (item && !items.has(item.id)) items.set(item.id, item);
    if (items.size >= MAX_ITEMS) break;
  }
  const title = child(channel, "title");
  return {
    title: truncateGraphemes(title ? htmlText(deepText(title)) : "", TITLE_LENGTH),
    items: [...items.values()],
  };
}
