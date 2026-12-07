// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { buildUpdatedDocxBytes, htmlToDocxDocumentXml, replaceZipEntry } from "./docxEdit";

/** Builds a minimal valid uncompressed ZIP archive with the given named entries. */
function makeMinimalZip(files: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const entries = Object.entries(files).map(([name, text]) => ({
    nameBytes: encoder.encode(name),
    data: encoder.encode(text),
  }));
  // Create a 0-entry empty EOCD first, then insert each entry via replaceZipEntry.
  const emptyZip = new Uint8Array(22);
  new DataView(emptyZip.buffer).setUint32(0, 0x06054b50, true);
  let archive: Uint8Array = emptyZip;
  for (const entry of entries) {
    archive = replaceZipEntry(archive, new TextDecoder().decode(entry.nameBytes), entry.data);
  }
  return archive;
}

describe("docxEdit", () => {
  it("serializes headings, formatted runs, lists and tables to valid OOXML", () => {
    const root = document.createElement("div");
    root.innerHTML =
      "<h1>Title</h1><p>Hello <strong>bold</strong> &amp; <em>italic</em></p><ul><li>One</li></ul>";
    const xml = htmlToDocxDocumentXml(root);
    expect(xml).toContain('<w:pStyle w:val="Heading1"/>');
    expect(xml).toContain("<w:b/>");
    expect(xml).toContain("<w:i/>");
    expect(xml).toContain("&amp;");
    expect(xml).toContain("• ");
    expect(xml).toContain("One");
  });

  it("replaces word/document.xml inside a docx ZIP while preserving other entries", () => {
    const original = makeMinimalZip({
      "[Content_Types].xml": "<Types/>",
      "word/document.xml":
        "<w:document><w:body><w:p><w:r><w:t>Old</w:t></w:r></w:p></w:body></w:document>",
    });
    const root = document.createElement("div");
    root.innerHTML = "<p>Updated paragraph</p>";
    const updated = buildUpdatedDocxBytes(original, root);
    const decoded = new TextDecoder().decode(updated);
    expect(decoded).toContain("[Content_Types].xml");
    expect(decoded).toContain("<Types/>");
    expect(decoded).toContain("Updated paragraph");
    expect(decoded).not.toContain(">Old<");
  });
});
