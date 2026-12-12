import DOMPurify from "dompurify";
import { createElement, type ReactNode } from "react";
import { isExternalUrl } from "../../../platform/tauri/openExternal";
import { Button } from "../../../shared/ui/Button";
import { textAttributes } from "../../../shared/ui/Text";
import type { EmailContent } from "../model/messagingTypes";
import styles from "./emailBody.module.css";

const TAGS = [
  "a",
  "b",
  "blockquote",
  "br",
  "caption",
  "center",
  "code",
  "dd",
  "div",
  "dl",
  "dt",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
];
const allowedTags = new Set(TAGS);
const PHRASING = new Set([
  "b",
  "br",
  "code",
  "em",
  "i",
  "s",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "u",
]);
const MAX_HTML_LENGTH = 256 * 1024;
const MAX_NODES = 2_000;
const MAX_DEPTH = 40;
const RASTER_DATA = /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i;
const LINK_URL = /^(?:https?:\/\/|mailto:)/i;

function inlineImageUrl(src: string, images: ReadonlyMap<string, string>): string | undefined {
  if (!/^cid:/i.test(src)) return undefined;
  try {
    return images.get(decodeURIComponent(src.slice(4)));
  } catch {
    return undefined;
  }
}

function spanSize(raw: string | null, maximum: number): number | undefined {
  const value = Number(raw);
  return Number.isInteger(value) && value > 1 && value <= maximum ? value : undefined;
}

/** Projects only allowed structure and local MIME images. Neither sender markup nor its attributes
 * are mounted, and parsing inside template contents never loads its network resources.
 */
export function projectEmailBody(
  email: EmailContent,
  limit: number,
  onOpenLink: (url: string) => void,
): { body: ReactNode[]; links: number; text: string } | null {
  if (typeof document === "undefined" || email.html.length > MAX_HTML_LENGTH) return null;
  const template = document.createElement("template");
  template.innerHTML = email.html;
  const fragment = DOMPurify.sanitize(template.content, {
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: ["alt", "colspan", "href", "rowspan", "src"],
    ALLOWED_URI_REGEXP: /^(?:https?:\/\/|mailto:|cid:)/i,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: ["form", "script", "style", "head", "title", "noscript", "template"],
    RETURN_DOM_FRAGMENT: true,
  });
  if (!fragment) return null;
  const images = new Map(
    email.inlineImages
      .slice(0, 8)
      .filter(({ dataUrl }) => dataUrl.length < 350_000 && RASTER_DATA.test(dataUrl))
      .map(({ contentId, dataUrl }) => [contentId, dataUrl]),
  );
  let links = 0;
  let nodes = 0;
  let hasContent = false;
  let exceeded = false;
  const text: string[] = [];

  function visitChildren(node: Node, depth: number, inLink: boolean): ReactNode[] {
    const children: ReactNode[] = [];
    for (const child of node.childNodes) {
      children.push(visit(child, children.length, depth, inLink));
      if (exceeded) break;
    }
    return children;
  }

  function visit(node: ChildNode, key: number, depth: number, inLink: boolean): ReactNode {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH) {
      exceeded = true;
      return null;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      text.push(node.textContent ?? "");
      hasContent ||= Boolean(node.textContent?.trim());
      return node.textContent;
    }
    if (!(node instanceof Element) || !allowedTags.has(node.localName)) return null;
    const tag = node.localName;
    if (tag === "img") {
      const alt = node.getAttribute("alt") ?? "";
      const src = inlineImageUrl(node.getAttribute("src") ?? "", images);
      hasContent ||= Boolean(src || alt.trim());
      if (!src) text.push(alt);
      return src ? <img key={key} src={src} alt={alt} loading="lazy" /> : alt;
    }
    if (tag === "br" || tag === "hr") {
      text.push("\n");
      return createElement(tag === "hr" && inLink ? "br" : tag, { key });
    }
    const href = tag === "a" && !inLink ? node.getAttribute("href")?.trim() : null;
    const active = Boolean(href && links < limit && LINK_URL.test(href) && isExternalUrl(href));
    if (active) links += 1;
    const block = tag !== "a" && !inLink && !PHRASING.has(tag);
    if (block) text.push("\n");
    const children = visitChildren(node, depth + 1, inLink || active);
    if (block) text.push("\n");
    if (href && active) {
      const image = node.querySelector("img");
      const label = node.textContent?.trim() || image?.getAttribute("alt")?.trim();
      const inlineImage = image && inlineImageUrl(image.getAttribute("src") ?? "", images);
      hasContent = true;
      return (
        <Button
          key={key}
          variant="link"
          layout="text"
          className="wrap-anywhere text-start"
          label={!label && inlineImage ? href : undefined}
          onClick={() => onOpenLink(href)}
        >
          {label || inlineImage ? children : href}
        </Button>
      );
    }
    const renderedTag =
      tag === "a" || (inLink && !PHRASING.has(tag)) ? "span" : tag === "center" ? "div" : tag;
    const isCell = renderedTag === "th" || renderedTag === "td";
    const props = isCell
      ? {
          key,
          colSpan: spanSize(node.getAttribute("colspan"), 16),
          rowSpan: spanSize(node.getAttribute("rowspan"), 100),
        }
      : { key, className: tag === "center" && !inLink ? "text-center" : undefined };
    if (renderedTag === "table") {
      return (
        <div className={styles.tableScroll} key={key}>
          {createElement("table", null, children)}
        </div>
      );
    }
    if (/^h[1-6]$/.test(renderedTag)) {
      return createElement(
        renderedTag,
        {
          key,
          ...textAttributes({
            size: renderedTag === "h1" ? "heading" : "title",
            weight: "medium",
            tone: "primary",
          }),
        },
        children,
      );
    }
    return createElement(renderedTag, props, children);
  }

  const body = visitChildren(fragment, 1, false);
  return hasContent && !exceeded ? { body, links, text: text.join("") } : null;
}
