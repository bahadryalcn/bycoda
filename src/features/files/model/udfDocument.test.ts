// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";
import { DocumentProblemError } from "./documentViewer";
import {
  buildUpdatedUdfBytes,
  createUdfArchiveFromXml,
  htmlToUdfContentXml,
  parseUdfBytes,
} from "./udfDocument";
import { crc32, parseZipEntries } from "./zipArchive";

function buildDeflateZip(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const records = entries.map((entry) => {
    const nameBytes = encoder.encode(entry.name);
    const compressed = new Uint8Array(deflateRawSync(entry.data));
    return {
      nameBytes,
      crc: crc32(entry.data),
      compressed,
      uncompressedSize: entry.data.byteLength,
    };
  });
  let localSize = 0;
  let cdSize = 0;
  for (const r of records) {
    localSize += 30 + r.nameBytes.byteLength + r.compressed.byteLength;
    cdSize += 46 + r.nameBytes.byteLength;
  }
  const out = new Uint8Array(localSize + cdSize + 22);
  const view = new DataView(out.buffer);
  const offsets: number[] = [];
  let pos = 0;
  for (const r of records) {
    offsets.push(pos);
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 0x0800, true);
    view.setUint16(pos + 8, 8, true); // DEFLATE
    view.setUint32(pos + 14, r.crc, true);
    view.setUint32(pos + 18, r.compressed.byteLength, true);
    view.setUint32(pos + 22, r.uncompressedSize, true);
    view.setUint16(pos + 26, r.nameBytes.byteLength, true);
    out.set(r.nameBytes, pos + 30);
    pos += 30 + r.nameBytes.byteLength;
    out.set(r.compressed, pos);
    pos += r.compressed.byteLength;
  }
  const cdOffset = pos;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, 0x0800, true);
    view.setUint16(pos + 10, 8, true);
    view.setUint32(pos + 16, r.crc, true);
    view.setUint32(pos + 20, r.compressed.byteLength, true);
    view.setUint32(pos + 24, r.uncompressedSize, true);
    view.setUint16(pos + 28, r.nameBytes.byteLength, true);
    view.setUint32(pos + 42, offsets[i], true);
    out.set(r.nameBytes, pos + 46);
    pos += 46 + r.nameBytes.byteLength;
  }
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 8, records.length, true);
  view.setUint16(pos + 10, records.length, true);
  view.setUint32(pos + 12, cdSize, true);
  view.setUint32(pos + 16, cdOffset, true);
  return out;
}

const SAMPLE_TEXT =
  "GAZİANTEP 7. İŞ MAHKEMESİNE\n" +
  "Ek bilirkişi raporuna itirazlarımızdır.\n" +
  "Birinci talep\n" +
  "Hücre A\nHücre B\n" +
  "Üst Bilgi\nAlt Bilgi\n";

function sampleContentXml(): string {
  const t = SAMPLE_TEXT;
  const o0 = 0;
  const l0 = "GAZİANTEP 7. İŞ MAHKEMESİNE\n".length;
  const o1 = o0 + l0;
  const l1Bold = "Ek bilirkişi".length;
  const o1Rest = o1 + l1Bold;
  const l1Rest = " raporuna itirazlarımızdır.\n".length;
  const o2 = o1Rest + l1Rest;
  const l2 = "Birinci talep\n".length;
  const o3 = o2 + l2;
  const l3 = "Hücre A\n".length;
  const o4 = o3 + l3;
  const l4 = "Hücre B\n".length;
  const oH = o4 + l4;
  const lH = "Üst Bilgi\n".length;
  const oF = oH + lH;
  const lF = "Alt Bilgi\n".length;

  return `<?xml version="1.0" encoding="UTF-8" ?>
<template format_id="1.8">
  <content><![CDATA[${t}]]></content>
  <properties><pageFormat mediaSizeName="1" leftMargin="42.5" rightMargin="42.5" topMargin="42.5" bottomMargin="42.5" paperOrientation="1" /></properties>
  <elements resolver="hvl-default">
    <paragraph Alignment="1"><content startOffset="${o0}" length="${l0}" family="Times New Roman" size="12" bold="true" /></paragraph>
    <paragraph Alignment="3"><content startOffset="${o1}" length="${l1Bold}" bold="true" underline="true" /><content startOffset="${o1Rest}" length="${l1Rest}" italic="true" /></paragraph>
    <paragraph Alignment="0" Bulleted="true"><content startOffset="${o2}" length="${l2}" /></paragraph>
    <table columnCount="2" columnSpans="240,240" border="borderCell">
      <row rowType="dataRow">
        <cell><paragraph Alignment="0"><content startOffset="${o3}" length="${l3}" /></paragraph></cell>
        <cell><paragraph Alignment="2"><content startOffset="${o4}" length="${l4}" /></paragraph></cell>
      </row>
    </table>
    <header><paragraph Alignment="1"><content startOffset="${oH}" length="${lH}" /></paragraph></header>
    <footer><paragraph Alignment="2"><content startOffset="${oF}" length="${lF}" /></paragraph></footer>
  </elements>
  <styles>
    <style name="hvl-default" family="Times New Roman" size="12" bold="false" italic="false" />
  </styles>
</template>`;
}

describe("udfDocument", () => {
  it("parses DEFLATE-compressed UYAP .udf archives with Turkish characters, alignment, formatting, tables, headers and signature flag", async () => {
    const zip = buildDeflateZip([
      { name: "content.xml", data: new TextEncoder().encode(sampleContentXml()) },
      { name: "sign.sgn", data: new Uint8Array([1, 2, 3, 4]) },
    ]);
    const parsed = await parseUdfBytes(zip);
    expect(parsed.meta.isZip).toBe(true);
    expect(parsed.meta.hasSignature).toBe(true);
    expect(parsed.meta.defaultFamily).toBe("Times New Roman");
    expect(parsed.meta.defaultSize).toBe(12);
    expect(parsed.html).toContain('data-align="center"');
    expect(parsed.html).toContain("<strong>GAZİANTEP 7. İŞ MAHKEMESİNE</strong>");
    expect(parsed.html).toContain('data-align="justify"');
    expect(parsed.html).toContain("<strong><u>Ek bilirkişi</u></strong>");
    expect(parsed.html).toContain("<em> raporuna itirazlarımızdır.</em>");
    expect(parsed.html).toContain("<ul><li>Birinci talep</li></ul>");
    expect(parsed.html).toContain("<table><tbody><tr><td><p>Hücre A</p></td>");
    expect(parsed.html).toContain('<p data-align="right">Hücre B</p>');
    expect(parsed.headerHtml).toContain("Üst Bilgi");
    expect(parsed.footerHtml).toContain("Alt Bilgi");
  });

  it("round-trips edited HTML back to valid UYAP .udf with exact offsets, preserved header/footer and stripped stale signature", async () => {
    const original = createUdfArchiveFromXml(sampleContentXml(), [
      { name: "sign.sgn", data: new Uint8Array([9, 8, 7]) },
      { name: "extra.bin", data: new Uint8Array([42]) },
    ]);
    const parsed = await parseUdfBytes(original);

    const editor = document.createElement("div");
    editor.innerHTML =
      '<p data-align="center"><strong>YENİ BAŞLIK ]]> TEST</strong></p>' +
      '<p data-align="justify">Güncellenmiş <em>metin</em> ve <u>itiraz</u>.</p>' +
      "<ol><li>Madde 1</li><li>Madde 2</li></ol>" +
      "<table><tbody><tr><td><p>Sol</p></td><td><p>Sağ</p></td></tr></tbody></table>";

    const updatedBytes = buildUpdatedUdfBytes(original, editor, parsed.meta);
    const entries = parseZipEntries(updatedBytes);
    expect(entries.map((e) => e.name)).toContain("content.xml");
    expect(entries.map((e) => e.name)).toContain("extra.bin");
    expect(entries.map((e) => e.name)).not.toContain("sign.sgn");

    const reparsed = await parseUdfBytes(updatedBytes);
    expect(reparsed.meta.hasSignature).toBe(false);
    const parsedDom = document.createElement("div");
    parsedDom.innerHTML = reparsed.html;
    expect(parsedDom.querySelector("p")?.textContent).toBe("YENİ BAŞLIK ]]> TEST");
    expect(reparsed.html).toContain('data-align="center"');
    expect(reparsed.html).toContain('data-align="justify"');
    expect(reparsed.html).toContain("<em>metin</em>");
    expect(reparsed.html).toContain("<u>itiraz</u>");
    expect(reparsed.html).toContain("<ol><li>Madde 1</li><li>Madde 2</li></ol>");
    expect(reparsed.html).toContain(
      "<table><tbody><tr><td><p>Sol</p></td><td><p>Sağ</p></td></tr></tbody></table>",
    );
    // Preserved header/footer must keep accurate offsets after body length changed.
    expect(reparsed.headerHtml).toContain("Üst Bilgi");
    expect(reparsed.footerHtml).toContain("Alt Bilgi");
  });

  it("supports raw uncompressed XML .udf files", async () => {
    const raw = new TextEncoder().encode(sampleContentXml());
    const parsed = await parseUdfBytes(raw);
    expect(parsed.meta.isZip).toBe(false);
    expect(parsed.html).toContain("GAZİANTEP 7. İŞ MAHKEMESİNE");
  });

  it("rejects non-UDF bytes with a typed notUdf problem", async () => {
    await expect(parseUdfBytes(new TextEncoder().encode("not a udf"))).rejects.toMatchObject({
      problem: { reason: "notUdf" },
    } satisfies Partial<DocumentProblemError>);
  });

  it("keeps XML offsets strictly contiguous across empty paragraphs", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "<p>A</p><p><br></p><p>B</p>";
    const xml = htmlToUdfContentXml(editor, {
      isZip: true,
      hasSignature: false,
      signatureEntries: [],
      formatId: "1.8",
      resolver: "hvl-default",
      defaultFamily: "Times New Roman",
      defaultSize: 12,
      propertiesXml: "<properties />",
      stylesXml: "<styles />",
    });
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    const content = doc.querySelector("content")?.textContent ?? "";
    const runs = Array.from(doc.querySelectorAll("elements content"));
    let cursor = 0;
    for (const run of runs) {
      const start = Number(run.getAttribute("startOffset"));
      const len = Number(run.getAttribute("length"));
      expect(start).toBe(cursor);
      expect(len).toBeGreaterThan(0);
      cursor += len;
    }
    expect(cursor).toBe(content.length);
  });
});
