/**
 * UYAP Document Format (`.udf`) parser and serializer.
 *
 * A `.udf` file is a ZIP archive containing `content.xml` (and optionally `sign.sgn` for
 * electronically signed documents). `content.xml` stores the document's plain UTF-16 text in
 * `<content><![CDATA[...]]></content>` and describes paragraphs, inline formatting runs, lists,
 * tables, images, headers and footers inside `<elements>` via `startOffset`/`length` slices.
 */

import { DocumentProblemError } from "./documentViewer";
import { checkDocxHtml } from "./docxPreview";
import {
  createZipArchive,
  hasZipSignature,
  inflateZipEntry,
  parseZipEntries,
  replaceZipEntry,
  ZipArchiveError,
} from "./zipArchive";

export type UdfAlignment = "left" | "center" | "right" | "justify";

type UdfPreservedRun =
  | {
      kind: "content" | "field" | "space" | "tab";
      text: string;
      attrs: Record<string, string>;
    }
  | {
      kind: "image";
      attrs: Record<string, string>;
    }
  | {
      kind: "page-break";
    };

type UdfPreservedParagraph = {
  attrs: Record<string, string>;
  runs: UdfPreservedRun[];
};

export type UdfPreservedSection = {
  attrs: Record<string, string>;
  paragraphs: UdfPreservedParagraph[];
};

export type UdfTemplateMeta = {
  isZip: boolean;
  hasSignature: boolean;
  signatureEntries: string[];
  formatId: string;
  resolver: string;
  defaultFamily: string;
  defaultSize: number;
  propertiesXml: string;
  stylesXml: string;
  header?: UdfPreservedSection;
  footer?: UdfPreservedSection;
};

export type ParsedUdfDocument = {
  html: string;
  headerHtml: string;
  footerHtml: string;
  meta: UdfTemplateMeta;
};

const ALIGNMENT_FROM_CODE: Record<string, UdfAlignment> = {
  "0": "left",
  "1": "center",
  "2": "right",
  "3": "justify",
};

const ALIGNMENT_TO_CODE: Record<UdfAlignment, string> = {
  left: "0",
  center: "1",
  right: "2",
  justify: "3",
};

const DEFAULT_PROPERTIES_XML =
  '<properties><pageFormat mediaSizeName="1" leftMargin="42.51968479156494" rightMargin="42.51968479156494" topMargin="42.51968479156494" bottomMargin="42.51968479156494" paperOrientation="1" headerFOffset="20.0" footerFOffset="20.0" /></properties>';

const DEFAULT_STYLES_XML =
  '<styles><style name="default" description="Geçerli" family="Dialog" size="12" bold="false" italic="false" foreground="-13421773" /><style name="hvl-default" family="Times New Roman" description="Gövde" size="12" bold="false" italic="false" /></styles>';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function escapeCdata(text: string): string {
  return text.replace(/]]>/g, "]]]]><![CDATA[>");
}

function isTrueAttr(el: Element, name: string): boolean {
  return el.getAttribute(name)?.toLowerCase() === "true";
}

function detectImageMime(base64: string): string {
  const cleaned = base64.trim();
  if (cleaned.startsWith("/9j/")) return "image/jpeg";
  if (cleaned.startsWith("R0lGOD")) return "image/gif";
  if (cleaned.startsWith("UklGR")) return "image/webp";
  return "image/png";
}

function mapZipError(error: unknown): never {
  if (error instanceof ZipArchiveError) {
    if (error.code === "notZip") throw new DocumentProblemError({ reason: "notUdf" });
    if (error.code === "incomplete")
      throw new DocumentProblemError({ reason: "archiveIncomplete" });
    if (error.code === "inconsistent")
      throw new DocumentProblemError({ reason: "archiveInconsistent" });
    if (error.code === "tooLarge") throw new DocumentProblemError({ reason: "contentTooLarge" });
  }
  throw error;
}

function serializeXmlElement(el: Element | null): string {
  if (!el) return "";
  if (typeof XMLSerializer !== "undefined") {
    return new XMLSerializer().serializeToString(el);
  }
  return el.outerHTML ?? "";
}

function readElementAttributes(el: Element, omit: readonly string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (const attr of Array.from(el.attributes)) {
    if (omit.includes(attr.name)) continue;
    out[attr.name] = attr.value;
  }
  return out;
}

function sliceUdfText(fullText: string, el: Element): string {
  const start = Number.parseInt(el.getAttribute("startOffset") ?? "", 10);
  const length = Number.parseInt(el.getAttribute("length") ?? "", 10);
  if (!Number.isFinite(start) || !Number.isFinite(length) || start < 0 || length <= 0) return "";
  return fullText.slice(start, start + length);
}

function renderRunHtml(text: string, el: Element): string {
  if (!text) return "";
  let html = escapeHtml(text).replace(/\n/g, "<br>");
  if (isTrueAttr(el, "superscript")) html = `<sup>${html}</sup>`;
  if (isTrueAttr(el, "subscript")) html = `<sub>${html}</sub>`;
  if (isTrueAttr(el, "strikethrough")) html = `<s>${html}</s>`;
  if (isTrueAttr(el, "underline")) html = `<u>${html}</u>`;
  if (isTrueAttr(el, "italic")) html = `<em>${html}</em>`;
  if (isTrueAttr(el, "bold")) html = `<strong>${html}</strong>`;
  return html;
}

function renderParagraphInnerHtml(paragraph: Element, fullText: string): string {
  type Piece =
    | { kind: "run"; raw: string; el: Element }
    | { kind: "raw"; html: string; raw: string };
  const pieces: Piece[] = [];
  for (const child of Array.from(paragraph.children)) {
    const tag = child.localName.toLowerCase();
    if (tag === "content" || tag === "field") {
      const raw = sliceUdfText(fullText, child);
      if (raw) pieces.push({ kind: "run", raw, el: child });
    } else if (tag === "space") {
      const raw = sliceUdfText(fullText, child) || " ";
      pieces.push({ kind: "raw", html: escapeHtml(raw), raw });
    } else if (tag === "tab") {
      pieces.push({ kind: "raw", html: "\t", raw: "\t" });
    } else if (tag === "image") {
      const data = child.getAttribute("imageData")?.trim();
      if (data) {
        const mime = detectImageMime(data);
        pieces.push({
          kind: "raw",
          html: `<img src="data:${mime};base64,${escapeXmlAttr(data)}" alt="" />`,
          raw: "\uFFFC",
        });
      }
    } else if (tag === "page-break") {
      pieces.push({ kind: "raw", html: "<hr />", raw: "" });
    }
  }
  // UYAP paragraphs terminate with a single trailing `\n` inside their last run.
  if (pieces.length > 0) {
    const last = pieces[pieces.length - 1];
    if (last.raw === "\n") {
      pieces.pop();
    } else if (last.kind === "run" && last.raw.endsWith("\n")) {
      pieces[pieces.length - 1] = { ...last, raw: last.raw.slice(0, -1) };
    }
  }
  return pieces.map((p) => (p.kind === "run" ? renderRunHtml(p.raw, p.el) : p.html)).join("");
}

function extractPreservedSection(sectionEl: Element, fullText: string): UdfPreservedSection {
  const paragraphs: UdfPreservedParagraph[] = [];
  for (const child of Array.from(sectionEl.children)) {
    if (child.localName.toLowerCase() !== "paragraph") continue;
    const runs: UdfPreservedRun[] = [];
    for (const runEl of Array.from(child.children)) {
      const tag = runEl.localName.toLowerCase();
      if (tag === "content" || tag === "field" || tag === "space" || tag === "tab") {
        runs.push({
          kind: tag,
          text: sliceUdfText(fullText, runEl),
          attrs: readElementAttributes(runEl, ["startOffset", "length"]),
        });
      } else if (tag === "image") {
        runs.push({ kind: "image", attrs: readElementAttributes(runEl) });
      } else if (tag === "page-break") {
        runs.push({ kind: "page-break" });
      }
    }
    paragraphs.push({
      attrs: readElementAttributes(child),
      runs,
    });
  }
  return {
    attrs: readElementAttributes(sectionEl),
    paragraphs,
  };
}

function renderSectionHtml(sectionEl: Element, fullText: string): string {
  const out: string[] = [];
  for (const child of Array.from(sectionEl.children)) {
    if (child.localName.toLowerCase() !== "paragraph") continue;
    const align = ALIGNMENT_FROM_CODE[child.getAttribute("Alignment") ?? "0"] ?? "left";
    const inner = renderParagraphInnerHtml(child, fullText);
    if (!inner.trim()) continue;
    const alignAttr = align !== "left" ? ` data-align="${align}"` : "";
    out.push(`<p${alignAttr}>${inner}</p>`);
  }
  return out.join("");
}

function renderTableHtml(tableEl: Element, fullText: string): string {
  const rows: string[] = [];
  for (const rowEl of Array.from(tableEl.children)) {
    if (rowEl.localName.toLowerCase() !== "row") continue;
    const cells: string[] = [];
    for (const cellEl of Array.from(rowEl.children)) {
      if (cellEl.localName.toLowerCase() !== "cell") continue;
      const colSpan = Number.parseInt(cellEl.getAttribute("colSpan") ?? "", 10);
      const rowSpan = Number.parseInt(cellEl.getAttribute("rowSpan") ?? "", 10);
      const attrs = [
        Number.isFinite(colSpan) && colSpan > 1 ? ` colspan="${colSpan}"` : "",
        Number.isFinite(rowSpan) && rowSpan > 1 ? ` rowspan="${rowSpan}"` : "",
      ].join("");
      const paragraphs: string[] = [];
      for (const pEl of Array.from(cellEl.children)) {
        if (pEl.localName.toLowerCase() !== "paragraph") continue;
        const align = ALIGNMENT_FROM_CODE[pEl.getAttribute("Alignment") ?? "0"] ?? "left";
        const inner = renderParagraphInnerHtml(pEl, fullText);
        const alignAttr = align !== "left" ? ` data-align="${align}"` : "";
        paragraphs.push(`<p${alignAttr}>${inner || "<br>"}</p>`);
      }
      cells.push(`<td${attrs}>${paragraphs.join("") || "<p><br></p>"}</td>`);
    }
    if (cells.length > 0) rows.push(`<tr>${cells.join("")}</tr>`);
  }
  // ui-drift-ignore: raw-table -- serialized HTML representation of a UYAP document table, not a JSX UI table
  return rows.length > 0 ? `<table><tbody>${rows.join("")}</tbody></table>` : "";
}

function renderElementsHtml(
  elementsEl: Element,
  fullText: string,
): {
  bodyHtml: string;
  headerHtml: string;
  footerHtml: string;
  header?: UdfPreservedSection;
  footer?: UdfPreservedSection;
} {
  const blocks: string[] = [];
  let activeList: "ul" | "ol" | null = null;
  let headerHtml = "";
  let footerHtml = "";
  let header: UdfPreservedSection | undefined;
  let footer: UdfPreservedSection | undefined;

  const closeList = () => {
    if (!activeList) return;
    blocks.push(`</${activeList}>`);
    activeList = null;
  };

  for (const child of Array.from(elementsEl.children)) {
    const tag = child.localName.toLowerCase();
    if (tag === "header") {
      header = extractPreservedSection(child, fullText);
      headerHtml = renderSectionHtml(child, fullText);
      continue;
    }
    if (tag === "footer") {
      footer = extractPreservedSection(child, fullText);
      footerHtml = renderSectionHtml(child, fullText);
      continue;
    }
    if (tag === "page-break") {
      closeList();
      blocks.push("<hr />");
      continue;
    }
    if (tag === "table") {
      closeList();
      const table = renderTableHtml(child, fullText);
      if (table) blocks.push(table);
      continue;
    }
    if (tag !== "paragraph") continue;

    const bulleted = isTrueAttr(child, "Bulleted");
    const numbered = isTrueAttr(child, "Numbered");
    const listTag = numbered ? "ol" : bulleted ? "ul" : null;
    const align = ALIGNMENT_FROM_CODE[child.getAttribute("Alignment") ?? "0"] ?? "left";
    const alignAttr = align !== "left" ? ` data-align="${align}"` : "";
    const inner = renderParagraphInnerHtml(child, fullText);

    if (listTag) {
      if (activeList !== listTag) {
        closeList();
        blocks.push(`<${listTag}>`);
        activeList = listTag;
      }
      blocks.push(`<li${alignAttr}>${inner || "<br>"}</li>`);
    } else {
      closeList();
      blocks.push(`<p${alignAttr}>${inner || "<br>"}</p>`);
    }
  }
  closeList();

  return { bodyHtml: blocks.join(""), headerHtml, footerHtml, header, footer };
}

function readDefaultStyle(doc: Document): { family: string; size: number } {
  const styles = Array.from(doc.getElementsByTagName("style"));
  const preferred =
    styles.find((s) => s.getAttribute("name") === "hvl-default") ??
    styles.find((s) => s.getAttribute("name") === "default") ??
    styles[0];
  const family = preferred?.getAttribute("family")?.trim() || "Times New Roman";
  const parsedSize = Number.parseFloat(preferred?.getAttribute("size") ?? "");
  const size = Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : 12;
  return { family, size };
}

function escapeXmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Normalizes `<![CDATA[...]]>` blocks into XML-escaped text so both browser and lightweight
 * DOMParser implementations decode the exact same UTF-16 text offsets without choking on CDATA
 * or stray XML 1.0 illegal control characters.
 */
function normalizeUdfXml(xmlText: string): string {
  return (
    xmlText
      .replace(/<!\[CDATA\[([\s\S]*?)]]>/g, (_match, body: string) => escapeXmlText(body))
      // oxlint-disable-next-line no-control-regex -- strips illegal XML 1.0 control characters from UYAP content.xml before DOMParser
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ")
  );
}

/** Parses UYAP `.udf` binary bytes (ZIP archive or raw XML) into safe HTML and preserved template metadata. */
export async function parseUdfBytes(bytes: Uint8Array): Promise<ParsedUdfDocument> {
  let xmlText: string;
  let isZip = false;
  let signatureEntries: string[] = [];

  if (hasZipSignature(bytes)) {
    isZip = true;
    let entries;
    try {
      entries = parseZipEntries(bytes);
    } catch (error) {
      mapZipError(error);
    }
    const contentEntry = entries.find((entry) => entry.name.toLowerCase() === "content.xml");
    if (!contentEntry) {
      throw new DocumentProblemError({ reason: "notUdf" });
    }
    signatureEntries = entries
      .filter((entry) => entry.name.toLowerCase().endsWith(".sgn"))
      .map((entry) => entry.name);
    let contentBytes: Uint8Array;
    try {
      contentBytes = await inflateZipEntry(contentEntry);
    } catch (error) {
      mapZipError(error);
    }
    xmlText = new TextDecoder("utf-8").decode(contentBytes);
  } else {
    xmlText = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
    const trimmed = xmlText.trimStart();
    if (!trimmed.startsWith("<?xml") && !trimmed.startsWith("<template")) {
      throw new DocumentProblemError({ reason: "notUdf" });
    }
  }

  const doc = new DOMParser().parseFromString(normalizeUdfXml(xmlText), "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new DocumentProblemError({ reason: "corrupt" });
  }
  const templateEl = doc.documentElement;
  if (!templateEl || templateEl.localName.toLowerCase() !== "template") {
    throw new DocumentProblemError({ reason: "notUdf" });
  }

  const contentEl = Array.from(templateEl.children).find(
    (child) => child.localName.toLowerCase() === "content",
  );
  const elementsEl = Array.from(templateEl.children).find(
    (child) => child.localName.toLowerCase() === "elements",
  );
  const propertiesEl = Array.from(templateEl.children).find(
    (child) => child.localName.toLowerCase() === "properties",
  );
  const stylesEl = Array.from(templateEl.children).find(
    (child) => child.localName.toLowerCase() === "styles",
  );

  const fullText = contentEl?.textContent ?? "";
  const { family: defaultFamily, size: defaultSize } = readDefaultStyle(doc);
  const rendered = elementsEl
    ? renderElementsHtml(elementsEl, fullText)
    : {
        bodyHtml: fullText
          ? fullText
              .split(/\r?\n/)
              .map((line) => `<p>${escapeHtml(line) || "<br>"}</p>`)
              .join("")
          : "",
        headerHtml: "",
        footerHtml: "",
      };

  checkDocxHtml(rendered.bodyHtml);
  if (rendered.headerHtml) checkDocxHtml(rendered.headerHtml);
  if (rendered.footerHtml) checkDocxHtml(rendered.footerHtml);

  return {
    html: rendered.bodyHtml,
    headerHtml: rendered.headerHtml,
    footerHtml: rendered.footerHtml,
    meta: {
      isZip,
      hasSignature: signatureEntries.length > 0,
      signatureEntries,
      formatId: templateEl.getAttribute("format_id") ?? "1.8",
      resolver: elementsEl?.getAttribute("resolver") ?? "hvl-default",
      defaultFamily,
      defaultSize,
      propertiesXml: serializeXmlElement(propertiesEl ?? null) || DEFAULT_PROPERTIES_XML,
      stylesXml: serializeXmlElement(stylesEl ?? null) || DEFAULT_STYLES_XML,
      header: rendered.header,
      footer: rendered.footer,
    },
  };
}

type RunFormat = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  superscript?: boolean;
  subscript?: boolean;
  size?: number;
};

type BufferBuilder = {
  parts: string[];
  offset: number;
  append: (text: string) => { startOffset: number; length: number };
};

function createBufferBuilder(): BufferBuilder {
  const builder: BufferBuilder = {
    parts: [],
    offset: 0,
    append(text: string) {
      const startOffset = builder.offset;
      builder.parts.push(text);
      builder.offset += text.length;
      return { startOffset, length: text.length };
    },
  };
  return builder;
}

function formatRunXml(
  text: string,
  fmt: RunFormat,
  meta: UdfTemplateMeta,
  buf: BufferBuilder,
): string {
  if (!text) return "";
  const { startOffset, length } = buf.append(text);
  const attrs: string[] = [
    `startOffset="${startOffset}"`,
    `length="${length}"`,
    `family="${escapeXmlAttr(meta.defaultFamily)}"`,
    `size="${fmt.size ?? meta.defaultSize}"`,
  ];
  if (fmt.bold) attrs.push('bold="true"');
  if (fmt.italic) attrs.push('italic="true"');
  if (fmt.underline) attrs.push('underline="true"');
  if (fmt.strikethrough) attrs.push('strikethrough="true"');
  if (fmt.superscript) attrs.push('superscript="true"');
  if (fmt.subscript) attrs.push('subscript="true"');
  return `<content ${attrs.join(" ")} />`;
}

function serializeInlineRuns(
  node: Node,
  fmt: RunFormat,
  meta: UdfTemplateMeta,
  buf: BufferBuilder,
): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const value = (node.textContent ?? "").replace(/\r\n?/g, "\n");
    if (!value) return "";
    // Split on tabs so UYAP <tab/> elements keep exact offsets.
    const segments = value.split("\t");
    const out: string[] = [];
    for (let i = 0; i < segments.length; i++) {
      if (segments[i]) out.push(formatRunXml(segments[i], fmt, meta, buf));
      if (i < segments.length - 1) {
        const { startOffset, length } = buf.append("\t");
        out.push(`<tab startOffset="${startOffset}" length="${length}" />`);
      }
    }
    return out.join("");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === "br") {
    // Ignore sentinel trailing <br> in an otherwise empty paragraph; explicit line break emits \n.
    const parent = el.parentElement;
    if (parent && parent.childNodes.length === 1) return "";
    return formatRunXml("\n", fmt, meta, buf);
  }
  if (tag === "img") {
    const src = el.getAttribute("src") ?? "";
    const match = /^data:image\/[^;]+;base64,(.+)$/i.exec(src);
    if (!match) return "";
    return `<image imageData="${escapeXmlAttr(match[1])}" />`;
  }
  const nextFmt: RunFormat = {
    ...fmt,
    bold: fmt.bold || tag === "strong" || tag === "b",
    italic: fmt.italic || tag === "em" || tag === "i",
    underline: fmt.underline || tag === "u",
    strikethrough: fmt.strikethrough || tag === "s" || tag === "strike" || tag === "del",
    superscript: fmt.superscript || tag === "sup",
    subscript: fmt.subscript || tag === "sub",
  };
  let out = "";
  for (const child of Array.from(el.childNodes)) {
    out += serializeInlineRuns(child, nextFmt, meta, buf);
  }
  return out;
}

function readBlockAlignment(el: HTMLElement): UdfAlignment {
  const attr = el.getAttribute("data-align")?.toLowerCase();
  if (attr === "left" || attr === "center" || attr === "right" || attr === "justify") return attr;
  const inline = el.style?.textAlign?.toLowerCase();
  if (inline === "center" || inline === "right" || inline === "justify") return inline;
  return "left";
}

function paragraphXml(
  innerNodes: Node[],
  meta: UdfTemplateMeta,
  buf: BufferBuilder,
  options?: {
    alignment?: UdfAlignment;
    baseFormat?: RunFormat;
    bulleted?: boolean;
    numbered?: boolean;
  },
): string {
  const alignmentCode = ALIGNMENT_TO_CODE[options?.alignment ?? "left"];
  const pAttrs: string[] = [`Alignment="${alignmentCode}"`];
  if (options?.bulleted) pAttrs.push('Bulleted="true"', 'ListLevel="1"');
  if (options?.numbered) pAttrs.push('Numbered="true"', 'ListLevel="1"');
  const runs = innerNodes
    .map((child) => serializeInlineRuns(child, options?.baseFormat ?? {}, meta, buf))
    .join("");
  const terminator = formatRunXml("\n", options?.baseFormat ?? {}, meta, buf);
  return `<paragraph ${pAttrs.join(" ")}>${runs}${terminator}</paragraph>`;
}

function headingFormat(tag: string, defaultSize: number): RunFormat {
  if (tag === "h1") return { bold: true, size: Math.max(defaultSize + 4, 16) };
  if (tag === "h2") return { bold: true, size: Math.max(defaultSize + 2, 14) };
  if (tag === "h3") return { bold: true, size: Math.max(defaultSize + 1, 13) };
  return { bold: true, size: defaultSize };
}

function serializeBlock(node: Node, meta: UdfTemplateMeta, buf: BufferBuilder): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = (node.textContent ?? "").trim();
    return text ? paragraphXml([node], meta, buf) : "";
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (tag === "hr") {
    return "<page-break />";
  }
  if (/^h[1-6]$/.test(tag)) {
    return paragraphXml(Array.from(el.childNodes), meta, buf, {
      alignment: readBlockAlignment(el),
      baseFormat: headingFormat(tag, meta.defaultSize),
    });
  }
  if (tag === "ul" || tag === "ol") {
    const items: string[] = [];
    for (const child of Array.from(el.children)) {
      if (child.tagName.toLowerCase() !== "li") continue;
      const li = child as HTMLElement;
      items.push(
        paragraphXml(Array.from(li.childNodes), meta, buf, {
          alignment: readBlockAlignment(li),
          bulleted: tag === "ul",
          numbered: tag === "ol",
        }),
      );
    }
    return items.join("");
  }
  if (tag === "table") {
    const rows: string[] = [];
    let maxCols = 0;
    for (const tr of Array.from(el.querySelectorAll("tr"))) {
      const cells: string[] = [];
      let rowCols = 0;
      for (const cell of Array.from(tr.children)) {
        const cellTag = cell.tagName.toLowerCase();
        if (cellTag !== "td" && cellTag !== "th") continue;
        const cellEl = cell as HTMLElement;
        const colSpan = Number.parseInt(cellEl.getAttribute("colspan") ?? "", 10);
        const rowSpan = Number.parseInt(cellEl.getAttribute("rowspan") ?? "", 10);
        rowCols += Number.isFinite(colSpan) && colSpan > 1 ? colSpan : 1;
        const cellAttrs = [
          Number.isFinite(colSpan) && colSpan > 1 ? `colSpan="${colSpan}"` : "",
          Number.isFinite(rowSpan) && rowSpan > 1 ? `rowSpan="${rowSpan}"` : "",
        ]
          .filter(Boolean)
          .join(" ");
        const baseFormat: RunFormat = cellTag === "th" ? { bold: true } : {};
        const blockChildren = Array.from(cellEl.children).filter((child) =>
          ["p", "div", "h1", "h2", "h3", "h4", "h5", "h6"].includes(child.tagName.toLowerCase()),
        );
        const cellParagraphs =
          blockChildren.length > 0
            ? blockChildren
                .map((child) =>
                  paragraphXml(Array.from(child.childNodes), meta, buf, {
                    alignment: readBlockAlignment(child as HTMLElement),
                    baseFormat,
                  }),
                )
                .join("")
            : paragraphXml(Array.from(cellEl.childNodes), meta, buf, { baseFormat });
        cells.push(`<cell${cellAttrs ? ` ${cellAttrs}` : ""}>${cellParagraphs}</cell>`);
      }
      if (cells.length > 0) {
        maxCols = Math.max(maxCols, rowCols);
        rows.push(`<row rowType="dataRow">${cells.join("")}</row>`);
      }
    }
    if (rows.length === 0) return "";
    const colCount = Math.max(1, maxCols);
    const colWidth = Math.max(60, Math.floor(480 / colCount));
    const colSpans = Array.from({ length: colCount }, () => String(colWidth)).join(",");
    // ui-drift-ignore: raw-table -- serialized UYAP content.xml table element, not a JSX UI table
    return `<table columnCount="${colCount}" columnSpans="${colSpans}" border="borderCell">${rows.join("")}</table>`;
  }
  if (tag === "p" || tag === "div" || tag === "blockquote") {
    return paragraphXml(Array.from(el.childNodes), meta, buf, {
      alignment: readBlockAlignment(el),
    });
  }
  return paragraphXml(Array.from(el.childNodes), meta, buf, {
    alignment: readBlockAlignment(el),
  });
}

function serializeAttrs(attrs: Record<string, string>): string {
  const entries = Object.entries(attrs);
  if (entries.length === 0) return "";
  return " " + entries.map(([k, v]) => `${k}="${escapeXmlAttr(v)}"`).join(" ");
}

function serializePreservedSection(
  tagName: "header" | "footer",
  section: UdfPreservedSection,
  buf: BufferBuilder,
): string {
  const paragraphs = section.paragraphs.map((p) => {
    const runs = p.runs.map((run) => {
      if (run.kind === "page-break") return "<page-break />";
      if (run.kind === "image") return `<image${serializeAttrs(run.attrs)} />`;
      const { startOffset, length } = buf.append(run.text);
      return `<${run.kind} startOffset="${startOffset}" length="${length}"${serializeAttrs(run.attrs)} />`;
    });
    return `<paragraph${serializeAttrs(p.attrs)}>${runs.join("")}</paragraph>`;
  });
  return `<${tagName}${serializeAttrs(section.attrs)}>${paragraphs.join("")}</${tagName}>`;
}

/** Converts an edited HTML container back into a valid UYAP `content.xml` document string. */
export function htmlToUdfContentXml(container: HTMLElement, meta: UdfTemplateMeta): string {
  const buf = createBufferBuilder();
  const bodyElements = Array.from(container.childNodes)
    .map((node) => serializeBlock(node, meta, buf))
    .filter(Boolean);
  if (bodyElements.length === 0) {
    bodyElements.push(paragraphXml([], meta, buf));
  }
  const extraSections: string[] = [];
  if (meta.header) extraSections.push(serializePreservedSection("header", meta.header, buf));
  if (meta.footer) extraSections.push(serializePreservedSection("footer", meta.footer, buf));

  const fullText = buf.parts.join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" ?>' +
    `<template format_id="${escapeXmlAttr(meta.formatId)}">` +
    `<content><![CDATA[${escapeCdata(fullText)}]]></content>` +
    meta.propertiesXml +
    `<elements resolver="${escapeXmlAttr(meta.resolver)}">${bodyElements.join("")}${extraSections.join("")}</elements>` +
    meta.stylesXml +
    "</template>"
  );
}

/**
 * Produces updated `.udf` binary bytes from the edited HTML container.
 * Drops any stale `.sgn` signature entry when saving edited content so UYAP never
 * encounters an inconsistent PKCS#7 signature over modified XML.
 */
export function buildUpdatedUdfBytes(
  originalBytes: Uint8Array,
  container: HTMLElement,
  meta: UdfTemplateMeta,
): Uint8Array {
  const xml = htmlToUdfContentXml(container, meta);
  const xmlBytes = new TextEncoder().encode(xml);
  if (!meta.isZip) return xmlBytes;
  const remove = meta.signatureEntries.length > 0 ? new Set(meta.signatureEntries) : undefined;
  return replaceZipEntry(originalBytes, "content.xml", xmlBytes, remove);
}

/** Convenience helper to build a fresh valid `.udf` ZIP archive from a `content.xml` string. */
export function createUdfArchiveFromXml(
  contentXml: string,
  extraEntries: readonly { name: string; data: Uint8Array }[] = [],
): Uint8Array {
  return createZipArchive([
    { name: "content.xml", data: new TextEncoder().encode(contentXml) },
    ...extraEntries,
  ]);
}
