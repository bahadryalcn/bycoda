/**
 * Lightweight, zero-dependency OOXML (.docx) body serializer and ZIP entry replacer.
 * Preserves untouched entries (styles, relationships, media, content types) verbatim
 * while replacing `word/document.xml` with the edited rich-text body.
 */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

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

type ZipEntryRecord = {
  nameBytes: Uint8Array;
  name: string;
  flags: number;
  method: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  extra: Uint8Array;
  comment: Uint8Array;
  internalAttr: number;
  externalAttr: number;
  compressedData: Uint8Array;
};

/**
 * Replaces (or inserts) a single entry inside a ZIP archive (such as `.docx`),
 * copying all other entries verbatim so styles, rels and embedded assets survive.
 */
export function replaceZipEntry(
  zipBytes: Uint8Array,
  targetName: string,
  newData: Uint8Array,
): Uint8Array {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the end.
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBytes.byteLength - 65557);
  for (let i = zipBytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Invalid DOCX archive (missing ZIP directory).");

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();

  const entries: ZipEntryRecord[] = [];
  let cursor = cdOffset;
  let replaced = false;

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("Invalid DOCX archive (corrupt central directory).");
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const dosTime = view.getUint16(cursor + 12, true);
    const dosDate = view.getUint16(cursor + 14, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const internalAttr = view.getUint16(cursor + 36, true);
    const externalAttr = view.getUint32(cursor + 38, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameBytes = zipBytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const name = decoder.decode(nameBytes);
    const extra = zipBytes.subarray(cursor + 46 + nameLen, cursor + 46 + nameLen + extraLen);
    const comment = zipBytes.subarray(
      cursor + 46 + nameLen + extraLen,
      cursor + 46 + nameLen + extraLen + commentLen,
    );
    cursor += 46 + nameLen + extraLen + commentLen;

    if (name === targetName) {
      replaced = true;
      entries.push({
        nameBytes,
        name,
        flags: 0x0800, // UTF-8
        method: 0, // STORE
        dosTime,
        dosDate,
        crc: crc32(newData),
        compressedSize: newData.byteLength,
        uncompressedSize: newData.byteLength,
        extra: new Uint8Array(0),
        comment: new Uint8Array(0),
        internalAttr,
        externalAttr,
        compressedData: newData,
      });
      continue;
    }

    // Copy original compressed bytes verbatim using the local header's data offset.
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error("Invalid DOCX archive (corrupt local file header).");
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedData = zipBytes.subarray(dataStart, dataStart + compressedSize);

    entries.push({
      nameBytes,
      name,
      // Clear data-descriptor bit (0x08) since we write exact sizes in the local header.
      flags: flags & ~0x08,
      method,
      dosTime,
      dosDate,
      crc,
      compressedSize,
      uncompressedSize,
      extra,
      comment,
      internalAttr,
      externalAttr,
      compressedData,
    });
  }

  if (!replaced) {
    const nameBytes = encoder.encode(targetName);
    entries.push({
      nameBytes,
      name: targetName,
      flags: 0x0800,
      method: 0,
      dosTime: 0,
      dosDate: 0,
      crc: crc32(newData),
      compressedSize: newData.byteLength,
      uncompressedSize: newData.byteLength,
      extra: new Uint8Array(0),
      comment: new Uint8Array(0),
      internalAttr: 0,
      externalAttr: 0,
      compressedData: newData,
    });
  }

  // Calculate total output size.
  let localSectionSize = 0;
  let centralSectionSize = 0;
  for (const entry of entries) {
    localSectionSize += 30 + entry.nameBytes.byteLength + entry.compressedData.byteLength;
    centralSectionSize +=
      46 + entry.nameBytes.byteLength + entry.extra.byteLength + entry.comment.byteLength;
  }

  const out = new Uint8Array(localSectionSize + centralSectionSize + 22);
  const outView = new DataView(out.buffer);
  const offsets: number[] = [];
  let pos = 0;

  for (const entry of entries) {
    offsets.push(pos);
    outView.setUint32(pos, 0x04034b50, true);
    outView.setUint16(pos + 4, 20, true);
    outView.setUint16(pos + 6, entry.flags, true);
    outView.setUint16(pos + 8, entry.method, true);
    outView.setUint16(pos + 10, entry.dosTime, true);
    outView.setUint16(pos + 12, entry.dosDate, true);
    outView.setUint32(pos + 14, entry.crc, true);
    outView.setUint32(pos + 18, entry.compressedSize, true);
    outView.setUint32(pos + 22, entry.uncompressedSize, true);
    outView.setUint16(pos + 26, entry.nameBytes.byteLength, true);
    outView.setUint16(pos + 28, 0, true);
    out.set(entry.nameBytes, pos + 30);
    pos += 30 + entry.nameBytes.byteLength;
    out.set(entry.compressedData, pos);
    pos += entry.compressedData.byteLength;
  }

  const newCdOffset = pos;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    outView.setUint32(pos, 0x02014b50, true);
    outView.setUint16(pos + 4, 20, true);
    outView.setUint16(pos + 6, 20, true);
    outView.setUint16(pos + 8, entry.flags, true);
    outView.setUint16(pos + 10, entry.method, true);
    outView.setUint16(pos + 12, entry.dosTime, true);
    outView.setUint16(pos + 14, entry.dosDate, true);
    outView.setUint32(pos + 16, entry.crc, true);
    outView.setUint32(pos + 20, entry.compressedSize, true);
    outView.setUint32(pos + 24, entry.uncompressedSize, true);
    outView.setUint16(pos + 28, entry.nameBytes.byteLength, true);
    outView.setUint16(pos + 30, entry.extra.byteLength, true);
    outView.setUint16(pos + 32, entry.comment.byteLength, true);
    outView.setUint16(pos + 34, 0, true);
    outView.setUint16(pos + 36, entry.internalAttr, true);
    outView.setUint32(pos + 38, entry.externalAttr, true);
    outView.setUint32(pos + 42, offsets[i], true);
    out.set(entry.nameBytes, pos + 46);
    pos += 46 + entry.nameBytes.byteLength;
    if (entry.extra.byteLength) {
      out.set(entry.extra, pos);
      pos += entry.extra.byteLength;
    }
    if (entry.comment.byteLength) {
      out.set(entry.comment, pos);
      pos += entry.comment.byteLength;
    }
  }

  outView.setUint32(pos, 0x06054b50, true);
  outView.setUint16(pos + 4, 0, true);
  outView.setUint16(pos + 6, 0, true);
  outView.setUint16(pos + 8, entries.length, true);
  outView.setUint16(pos + 10, entries.length, true);
  outView.setUint32(pos + 12, centralSectionSize, true);
  outView.setUint32(pos + 16, newCdOffset, true);
  outView.setUint16(pos + 20, 0, true);

  return out;
}

/** Updates an existing `.docx` binary with the edited HTML content from `container`. */
export function buildUpdatedDocxBytes(
  originalBytes: Uint8Array,
  container: HTMLElement,
): Uint8Array {
  const xml = htmlToDocxDocumentXml(container);
  return replaceZipEntry(originalBytes, "word/document.xml", new TextEncoder().encode(xml));
}
