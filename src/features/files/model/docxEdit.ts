/**
 * Lightweight, zero-dependency OOXML (.docx) body serializer and ZIP entry replacer.
 * Preserves untouched entries (styles, relationships, media, content types) verbatim
 * while replacing `word/document.xml` with the edited rich-text body.
 */

import { replaceZipEntry } from "./zipArchive";

export { replaceZipEntry };

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

type RunFormat = { bold?: boolean; italic?: boolean; underline?: boolean };

function serializeInline(node: Node, fmt: RunFormat): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const value = node.textContent ?? "";
    if (!value) return "";
    const props = [
      fmt.bold ? "<w:b/>" : "",
      fmt.italic ? "<w:i/>" : "",
      fmt.underline ? '<w:u w:val="single"/>' : "",
    ].join("");
    const rPr = props ? `<w:rPr>${props}</w:rPr>` : "";
    return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r>`;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === "br") return "<w:r><w:br/></w:r>";
  const nextFmt: RunFormat = {
    bold: fmt.bold || tag === "strong" || tag === "b",
    italic: fmt.italic || tag === "em" || tag === "i",
    underline: fmt.underline || tag === "u",
  };
  let out = "";
  for (const child of el.childNodes) {
    out += serializeInline(child, nextFmt);
  }
  return out;
}

function paragraphXml(contentXml: string, style?: string): string {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : "";
  return `<w:p>${pPr}${contentXml}</w:p>`;
}

function serializeBlock(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = (node.textContent ?? "").trim();
    return text ? paragraphXml(serializeInline(node, {})) : "";
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (/^h[1-6]$/.test(tag)) {
    const level = tag.slice(1);
    const runs = [...el.childNodes].map((child) => serializeInline(child, {})).join("");
    return paragraphXml(runs, `Heading${level}`);
  }

  if (tag === "ul" || tag === "ol") {
    const items: string[] = [];
    let idx = 1;
    for (const child of el.children) {
      if (child.tagName.toLowerCase() !== "li") continue;
      const prefix = tag === "ol" ? `${idx++}. ` : "• ";
      const prefixRun = `<w:r><w:t xml:space="preserve">${escapeXml(prefix)}</w:t></w:r>`;
      const runs = [...child.childNodes].map((c) => serializeInline(c, {})).join("");
      items.push(paragraphXml(prefixRun + runs));
    }
    return items.join("");
  }

  if (tag === "table") {
    const rows: string[] = [];
    for (const tr of el.querySelectorAll("tr")) {
      const cells: string[] = [];
      for (const cell of tr.children) {
        const cellTag = cell.tagName.toLowerCase();
        if (cellTag !== "td" && cellTag !== "th") continue;
        const runs = [...cell.childNodes]
          .map((c) => serializeInline(c, { bold: cellTag === "th" }))
          .join("");
        cells.push(`<w:tc>${paragraphXml(runs)}</w:tc>`);
      }
      if (cells.length > 0) rows.push(`<w:tr>${cells.join("")}</w:tr>`);
    }
    return rows.length > 0 ? `<w:tbl>${rows.join("")}</w:tbl>` : "";
  }

  if (tag === "p" || tag === "div" || tag === "blockquote") {
    const runs = [...el.childNodes].map((child) => serializeInline(child, {})).join("");
    return paragraphXml(runs);
  }

  const runs = [...el.childNodes].map((child) => serializeInline(child, {})).join("");
  return runs ? paragraphXml(runs) : "";
}

/** Converts an edited HTML container into a valid OOXML `word/document.xml` string. */
export function htmlToDocxDocumentXml(container: HTMLElement): string {
  const blocks = [...container.childNodes].map(serializeBlock).filter(Boolean).join("");
  const body = blocks || "<w:p/>";
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${body}<w:sectPr/></w:body>` +
    "</w:document>"
  );
}

/** Updates an existing `.docx` binary with the edited HTML content from `container`. */
export function buildUpdatedDocxBytes(
  originalBytes: Uint8Array,
  container: HTMLElement,
): Uint8Array {
  const xml = htmlToDocxDocumentXml(container);
  return replaceZipEntry(originalBytes, "word/document.xml", new TextEncoder().encode(xml));
}
