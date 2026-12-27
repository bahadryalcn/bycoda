import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executePlan } from "./execution-plan";
import { HubExternalMcpTools } from "./external-tools";
import { McpHub } from "./hub";
import type { InventoryDefinition } from "./inventory";
import { callResult } from "./tool-results";
import { appToolResult } from "./app-resource";
import { readMedia, type MediaAnalysis } from "./tool-media";
import { resolveMedia } from "./plan-media-cache";
import { extractPdfDocument, MAX_ANALYSIS_TEXT_GRAPHEMES } from "./tool-analysis";
import {
  findExecutableOnPath,
  runGuardedProcess,
  analysisSignal,
  runLocalOcr,
  runLocalPdfCli,
  runLocalTranscribe,
  runLocalVideoProbe,
  withScratchDir,
  writeScratchFile,
} from "./tool-analysis-local";

const read = (path: string) =>
  readFileSync(new URL("../../../public/" + path, import.meta.url), "base64");
const sound = { type: "audio", mimeType: "audio/wav", data: read("sounds/bycoda-v2/toggle.wav") };
const picture = { type: "image", mimeType: "image/png", data: read("brand/bycoda/favicon-32.png") };
const source = {
  server: "local",
  tool: "sample",
  arguments: {},
  requestId: "sample",
  format: "media",
};

it("keeps native audio and image order without exposing resource URIs or arbitrary fields", async () => {
  const embedded = {
    type: "resource",
    resource: { uri: "file:///private", mimeType: "audio/x-wav", blob: sound.data },
  };
  const content = [
    embedded,
    { ...picture, _meta: { private: true } },
    { type: "resource_link", uri: "https://example.test" },
  ];
  const media = await readMedia(content);
  const result = callResult({}, content, undefined, true, media);
  expect(result.omittedParts).toBe(1);
  expect(appToolResult(result)).toEqual({ content: [sound, picture] });
  expect(media.map((m) => m.info)).toMatchObject([
    { index: 0, type: "audio", durationMs: 76, channels: 1, sampleRate: 48000 },
    { index: 1, type: "image", width: 32, height: 32 },
  ]);
});

it("refuses malformed data, mismatched types and oversized parts without losing later valid media", async () => {
  const content = [
    { ...picture, data: "invalid!" },
    { ...sound, data: picture.data },
    { ...picture, data: sound.data },
    { ...sound, type: "image" },
    { ...picture, mimeType: "image/jpeg" },
    { ...sound, data: "AAAA" },
    { ...sound, data: "A".repeat(524292) },
    picture,
  ];
  const media = await readMedia(content);
  expect(media.map((m) => m.part)).toEqual([picture]);
  expect(callResult({}, content, undefined, true, media).omittedParts).toBe(content.length - 1);
});

it("shares the encoded budget across images and audio", async () => {
  const large = { ...sound, data: read("sounds/bycoda-v2/update.wav") };
  const media = await readMedia([...Array(5).fill(large), picture]);
  expect(media.flatMap((m) => m.part ?? [])).toEqual([large, large, large, large, picture]);
  expect(media[4].info.inline).toBe(false);
  expect(media[4].part).toBeUndefined();
  expect(await readMedia(Array(40).fill(picture))).toHaveLength(32);
});

it("returns only selected originals and rejects transform access to their bytes", async () => {
  const content = [sound, picture];
  const reply = callResult({}, content, undefined, true, await readMedia(content));
  const request = vi.fn(async () => reply);
  const check = async () => ({});
  const input = { sources: [source], sortBy: "bytes", limit: 1, includeMedia: true };
  const first = await executePlan(input, check, request);
  expect(first.media?.map((m) => m.part)).toEqual([picture]);
  const last = await executePlan(
    { ...input, offset: first.nextOffset, cachedOnly: true },
    check,
    request,
  );
  expect(last.media?.map((m) => m.part)).toEqual([sound]);
  const summary = await executePlan(
    { sources: [source], transform: "rows=>rows.map(r=>({encoded:'data' in r}))" },
    check,
    request,
  );
  expect(summary.rows).toEqual([{ encoded: false }, { encoded: false }]);
  expect(summary).not.toHaveProperty("media");
  request.mockClear();
  await expect(executePlan({ ...input, transform: "rows=>rows" }, check, request)).rejects.toThrow(
    "includeMedia",
  );
  await expect(
    executePlan({ sources: [source], transform: "rows=>rows[0].data" }, check, request),
  ).rejects.toThrow("TS2339");
  expect(request).not.toHaveBeenCalled();
});

it("measures signed PCM amplitude across equal windows, including leading silence", async () => {
  const wav = Buffer.from(sound.data, "base64");
  const start = wav.indexOf("data") + 8;
  const samples = (wav.length - start) / 2;
  wav.fill(0, start);
  for (let i = Math.floor(samples / 2); i < samples; i++) wav.writeInt16LE(-16384, start + 2 * i);
  const [item] = await readMedia([{ ...sound, data: wav.toString("base64") }]);
  expect(item.info.levels?.peak).toBe(0.5);
  expect(item.info.levels?.rms).toBeCloseTo(Math.sqrt(Math.ceil(samples / 2) / samples) * 0.5, 4);
  expect(item.info.levels?.rmsByWindow).toEqual([0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5]);
});

it("preserves metadata but never attaches a large animation", async () => {
  const gif = { type: "image", mimeType: "image/gif", data: read("brand/bycoda-themes.gif") };
  const media = await readMedia([gif]);
  expect(media[0].info).toMatchObject({
    inline: false,
    mimeType: "image/gif",
    width: expect.any(Number),
  });
  expect(media[0].part).toBeUndefined();
  expect(resolveMedia(media[0])?.data === gif.data).toBe(true);
  expect(resolveMedia({ ...media[0] })).toBeUndefined();
  const input = {
    sources: [
      {
        server: "demo",
        tool: "look",
        arguments: {},
        requestId: "original",
        format: "media",
        mediaRef: 0,
        analysis: "ocr",
      },
    ],
  };
  const fetch = vi.fn(async () => callResult({}, [gif], undefined, true, media));
  await expect(executePlan(input, async () => {}, fetch)).rejects.toThrow("cachedOnly");
  expect(fetch).not.toHaveBeenCalled();
  const result = await executePlan({ ...input, cachedOnly: true }, async () => {}, fetch);
  expect(fetch).toHaveBeenCalledWith(
    expect.objectContaining({ analysis: undefined, requestId: "original" }),
    true,
    expect.any(AbortSignal),
  );
  expect(result.rows[0]).toMatchObject({ index: 0, inline: false });
  expect(JSON.stringify(result)).not.toContain(gif.data);
  expect(callResult({}, [gif], undefined, true, media).omittedParts).toBe(1);
});

it("follows media cursors for summaries and never mixes binary content into reducer input", async () => {
  const first = callResult(
    { structuredContent: { nextCursor: "two" } },
    [sound],
    undefined,
    true,
    await readMedia([sound]),
  );
  const second = callResult({}, [picture], undefined, true, await readMedia([picture]));
  const input = {
    sources: [
      {
        ...source,
        stream: true,
        reduce: {
          initial: { bytes: 0 },
          code: "(state,rows)=>({bytes:state.bytes+rows.reduce((n,r)=>n+r.bytes,0)})",
        },
      },
    ],
  };
  const output = await executePlan(
    input,
    async () => ({}),
    async (s) => (s.arguments.cursor === "two" ? second : first),
  );
  expect(output.rows).toEqual([
    {
      bytes: Buffer.from(sound.data, "base64").length + Buffer.from(picture.data, "base64").length,
    },
  ]);
  expect(output).not.toHaveProperty("media");
  await expect(
    executePlan(
      input,
      async () => ({}),
      async () => ({ ...first, omittedParts: 1 }),
    ),
  ).rejects.toThrow("Incomplete media");
});

function buildSamplePdf(pages: string[]): Buffer {
  const objects: string[] = [];
  const pageIds: number[] = [];
  const fontId = 3 + pages.length * 2;
  for (let i = 0; i < pages.length; i++) {
    const pageId = 3 + i * 2;
    const contentId = pageId + 1;
    pageIds.push(pageId);
    const escaped = pages[i].replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const stream = `BT /F1 16 Tf 20 100 Td (${escaped}) Tj ET`;
    objects.push(
      `${pageId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 240 160] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >> endobj\n`,
    );
    objects.push(
      `${contentId} 0 obj << /Length ${Buffer.byteLength(stream, "latin1")} >> stream\n${stream}\nendstream endobj\n`,
    );
  }
  const all = [
    `1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n`,
    `2 0 obj << /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >> endobj\n`,
    ...objects,
    `${fontId} 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of all) {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += obj;
  }
  const xrefAt = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer << /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

// Minimal valid ISO-BMFF ftyp header recognized as video/mp4 by file-type.
const minimalMp4Header = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
]);

describe("opt-in local media and document analysis", () => {
  const dirs: string[] = [];
  const hubs: McpHub[] = [];
  afterEach(() => {
    for (const hub of hubs.splice(0)) hub.shutdown();
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  it("preserves direct normal media handling without analysis and never triggers runners", async () => {
    const pdfBlob = buildSamplePdf(["Secret"]).toString("base64");
    const txtBlob = Buffer.from("plain text note", "utf8").toString("base64");
    const vidBlob = minimalMp4Header.toString("base64");
    const ocr = vi.fn(async () => ({ text: "SHOULD NOT RUN" }));
    const transcribe = vi.fn(async () => ({ text: "SHOULD NOT RUN" }));
    const pdf = vi.fn(async () => ({ pages: 1, text: "SHOULD NOT RUN" }));
    const video = vi.fn(async () => ({ width: 100, height: 100, durationMs: 1000 }));
    const content = [
      picture,
      sound,
      { type: "resource", resource: { mimeType: "application/pdf", blob: pdfBlob } },
      { type: "resource", resource: { mimeType: "text/plain", blob: txtBlob } },
      { type: "resource", resource: { mimeType: "video/mp4", blob: vidBlob } },
    ];
    const media = await readMedia(content, undefined, { ocr, transcribe, pdf, video });
    expect(media).toHaveLength(2);
    expect(media.map((m) => m.info.type)).toEqual(["image", "audio"]);
    expect(media[0].info.text).toBeUndefined();
    expect(media[1].info.text).toBeUndefined();
    expect(ocr).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
    expect(pdf).not.toHaveBeenCalled();
    expect(video).not.toHaveBeenCalled();
  });

  it("extracts PDF pages/text and embedded text file blobs in document mode without sending binaries", async () => {
    const pdfBytes = buildSamplePdf(["Page One Report", "Page Two Totals"]);
    const csvBytes = Buffer.from("\uFEFFname,count\r\nalpha,7\r\n", "utf8");
    const longText = "x".repeat(MAX_ANALYSIS_TEXT_GRAPHEMES + 500);
    const content = [
      {
        type: "resource",
        resource: {
          uri: "file:///private/report.pdf",
          mimeType: "application/pdf",
          blob: pdfBytes.toString("base64"),
        },
      },
      {
        type: "resource",
        resource: {
          uri: "file:///private/data.csv",
          mimeType: "text/csv; charset=utf-8",
          blob: csvBytes.toString("base64"),
        },
      },
      {
        type: "resource",
        resource: {
          uri: "file:///private/notes.md",
          mimeType: "text/x-markdown",
          text: longText,
        },
      },
      {
        type: "resource",
        resource: {
          mimeType: "application/pdf",
          blob: picture.data, // Spoofed PNG as PDF -> rejected.
        },
      },
      {
        type: "resource",
        resource: {
          mimeType: "text/plain",
          blob: Buffer.from([0x68, 0x69, 0x00, 0xff, 0xfe]).toString("base64"), // Binary/NUL -> rejected.
        },
      },
      {
        type: "resource",
        resource: {
          mimeType: "application/pdf",
          blob: Buffer.from("%PDF-1.4\nnot-a-valid-pdf-body", "latin1").toString("base64"),
        },
      },
    ];
    // The product stops after 15s; loading the PDF reader alone has taken that long on a busy
    // Windows runner, and this test is about what is extracted.
    const media = await readMedia(content, "document", {
      pdf: (bytes) => extractPdfDocument(bytes, 60_000),
    });
    expect(media).toHaveLength(4);
    for (const item of media) {
      expect(item.part).toBeUndefined();
      expect(item.info.inline).toBe(false);
      expect(item.info.type).toBe("document");
      expect("uri" in item.info).toBe(false);
    }
    expect(media[0].info).toMatchObject({
      index: 0,
      mimeType: "application/pdf",
      bytes: pdfBytes.length,
      pages: 2,
    });
    expect(media[0].info.text).toContain("Page One Report");
    expect(media[0].info.text).toContain("Page Two Totals");
    expect(media[0].info.analysisError).toBeUndefined();

    expect(media[1].info).toMatchObject({
      index: 1,
      mimeType: "text/csv",
      bytes: csvBytes.length,
      text: "name,count\nalpha,7",
    });

    expect(media[2].info.mimeType).toBe("text/markdown");
    expect([...(media[2].info.text ?? "")].length).toBeLessThanOrEqual(MAX_ANALYSIS_TEXT_GRAPHEMES);

    expect(media[3].info.mimeType).toBe("application/pdf");
    expect(media[3].info.analysisError).toBeTruthy();

    // Never forwards document binary to model or app view.
    const result = callResult({}, content, undefined, true, media);
    expect(appToolResult(result)).toEqual({ content: [] });
  });

  it("runs opt-in OCR and transcription with bounded text and explicit errors while preserving parts", async () => {
    const ocrMedia = await readMedia([picture, sound], "ocr", {
      ocr: async () => ({ text: "  Invoice #99  " }),
    });
    expect(ocrMedia[0].part).toEqual(picture);
    expect(ocrMedia[0].info).toMatchObject({
      type: "image",
      inline: true,
      width: 32,
      height: 32,
      text: "Invoice #99",
    });
    expect(ocrMedia[1].info.text).toBeUndefined();

    const ocrErr = await readMedia([picture], "ocr", {
      ocr: async () => ({ analysisError: "OCR tool missing" }),
    });
    expect(ocrErr[0].part).toEqual(picture);
    expect(ocrErr[0].info.text).toBeUndefined();
    expect(ocrErr[0].info.analysisError).toBe("OCR tool missing");

    const sttMedia = await readMedia([sound, picture], "transcribe", {
      transcribe: async () => ({ text: "Hello from audio" }),
    });
    expect(sttMedia[0].part).toEqual(sound);
    expect(sttMedia[0].info).toMatchObject({
      type: "audio",
      inline: true,
      sampleRate: 48000,
      channels: 1,
      text: "Hello from audio",
    });
    expect(sttMedia[1].info.text).toBeUndefined();

    const expired = await readMedia([picture], "ocr", {
      totalBudgetMs: 0,
      ocr: vi.fn(async () => ({ text: "late" })),
    });
    expect(expired[0].info.analysisError).toMatch(/timed out/i);
  });

  it("validates video containers and returns metadata only (never binary part)", async () => {
    const probe = vi.fn(async () => ({ width: 640, height: 360, durationMs: 4250 }));
    const content = [
      {
        type: "resource",
        resource: {
          uri: "https://example.test/video.mp4",
          mimeType: "video/mp4",
          blob: minimalMp4Header.toString("base64"),
        },
      },
      {
        type: "resource",
        resource: {
          mimeType: "video/mp4",
          blob: picture.data, // Spoofed PNG -> rejected before probe.
        },
      },
    ];
    const media = await readMedia(content, "video", { video: probe });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(media).toHaveLength(1);
    expect(media[0].part).toBeUndefined();
    expect(media[0].info).toEqual({
      index: 0,
      inline: false,
      type: "video",
      mimeType: "video/mp4",
      bytes: minimalMp4Header.length,
      width: 640,
      height: 360,
      durationMs: 4250,
    });
    expect(appToolResult(callResult({}, content, undefined, true, media))).toEqual({ content: [] });
  });

  it("reports explicit graceful unsupported states when local tools or models are unavailable", async () => {
    const emptyHome = mkdtempSync(join(tmpdir(), "bycoda-analysis-empty-"));
    dirs.push(emptyHome);
    const emptyEnv: NodeJS.ProcessEnv = {
      PATH: "",
      Path: "",
      HOME: emptyHome,
      USERPROFILE: emptyHome,
      SystemRoot: join(emptyHome, "missing-win"),
    };
    const ocr = await runLocalOcr(
      Buffer.from(picture.data, "base64"),
      "image/png",
      2_000,
      emptyEnv,
      "linux",
    );
    expect(ocr.analysisError).toMatch(/unavailable/i);
    expect(ocr.text).toBeUndefined();

    const stt = await runLocalTranscribe(
      Buffer.from(sound.data, "base64"),
      "audio/wav",
      2_000,
      emptyEnv,
      "linux",
    );
    expect(stt.analysisError).toMatch(/unavailable/i);
    expect(stt.text).toBeUndefined();

    const vid = await runLocalVideoProbe(minimalMp4Header, "video/mp4", 2_000, emptyEnv, "linux");
    expect(vid.analysisError).toMatch(/ffprobe/i);

    const pdfCli = await runLocalPdfCli(buildSamplePdf(["hi"]), 2_000, emptyEnv, "linux");
    expect(pdfCli.analysisError).toMatch(/unavailable/i);
  });

  it("guards external processes with timeouts, output caps, shell:false and temp-only scratch cleanup", async () => {
    const cancel = new AbortController();
    const pending = analysisSignal.run(cancel.signal, () =>
      runGuardedProcess(process.execPath, ["-e", "setTimeout(()=>{},30000)"], { timeoutMs: 10000 }),
    );
    cancel.abort();
    expect((await pending).timedOut).toBe(false);
    await expect(readMedia([picture], "ocr", undefined, cancel.signal)).rejects.toThrow();
    const timed = await runGuardedProcess(
      process.execPath,
      ["-e", "setTimeout(() => console.log('late'), 5000)"],
      { timeoutMs: 300 },
    );
    expect(timed.timedOut).toBe(true);

    const capped = await runGuardedProcess(
      process.execPath,
      ["-e", "process.stdout.write('A'.repeat(20000))"],
      { timeoutMs: 5_000, maxStdoutBytes: 1024 },
    );
    expect(capped.outputExceeded).toBe(true);
    expect(Buffer.byteLength(capped.stdout, "utf8")).toBeLessThanOrEqual(1024);

    // Arguments with shell metacharacters are passed verbatim without a shell.
    const arg = "$(echo pwned) & echo injected";
    const literal = await runGuardedProcess(
      process.execPath,
      ["-e", "process.stdout.write(process.argv[1])", arg],
      { timeoutMs: 5_000 },
    );
    expect(literal.exitCode).toBe(0);
    expect(literal.stdout).toBe(arg);

    let capturedDir = "";
    await expect(
      withScratchDir(async (dir) => {
        capturedDir = dir;
        await expect(writeScratchFile(dir, "../escape.txt", Buffer.from("x"))).rejects.toThrow(
          /Invalid scratch filename/,
        );
        const safe = await writeScratchFile(dir, "input.txt", Buffer.from("ok"));
        expect(existsSync(safe)).toBe(true);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(existsSync(capturedDir)).toBe(false);
  });

  it("includes analysis in external-tools receipt fingerprint and forwards analysis to readMedia", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-analysis-ext-"));
    dirs.push(dir);
    const fixture = fileURLToPath(new URL("./fixtures/annotated-mcp-server.mjs", import.meta.url));
    const def: InventoryDefinition = {
      name: "ann",
      source: "claude",
      sources: ["claude"],
      aliases: [{ provider: "claude", name: "ann" }],
      kind: "stdio",
      command: process.execPath,
      args: [fixture],
    };
    const hub = new McpHub({
      dataDir: dir,
      inventory: async () => [def],
      files: {
        claudeConfig: join(dir, "no.json"),
        pluginsDir: join(dir, "no"),
        codexConfig: join(dir, "c.toml"),
      },
      accountDirs: async () => ({ claude: [], codex: [] }),
      policy: async () => ({ version: 1, mode: "onDemand", direct: [] }),
    });
    hubs.push(hub);
    const tools = new HubExternalMcpTools({ hub });
    const ctx = { sessionId: "s1", projectId: "p1", provider: "claude" };

    expect(await tools.classify(ctx, "ann", "look")).toBe("read");
    const plain = await tools.call(ctx, {
      server: "ann",
      tool: "look",
      arguments: {},
      requestId: "req-plain",
    });
    expect(plain.media?.[0]?.info.text).toBeUndefined();
    expect(plain.media?.[0]?.info.analysisError).toBeUndefined();

    // Reusing the same requestId with a different analysis mode must be rejected.
    const nextAnalysis: MediaAnalysis = "ocr";
    await expect(
      tools.call(ctx, {
        server: "ann",
        tool: "look",
        arguments: {},
        requestId: "req-plain",
        forPlan: true,
        analysis: nextAnalysis,
      }),
    ).rejects.toThrow(/different call/);

    // Same requestId with identical analysis reuses the receipt.
    const analyzed = await tools.call(ctx, {
      server: "ann",
      tool: "look",
      arguments: {},
      requestId: "req-ocr",
      forPlan: true,
      analysis: "ocr",
    });
    expect(
      analyzed.media?.[0]?.info.text !== undefined ||
        analyzed.media?.[0]?.info.analysisError !== undefined,
    ).toBe(true);
    const cached = await tools.call(ctx, {
      server: "ann",
      tool: "look",
      arguments: {},
      requestId: "req-ocr",
      cachedOnly: true,
      forPlan: true,
      analysis: "ocr",
    });
    expect(cached).toEqual(analyzed);
  });

  it("exercises available local OCR, video probe, and offline transcription tools end-to-end", async () => {
    const fixtureDir = fileURLToPath(new URL("../../../temp/local/mcp-plans/", import.meta.url));
    const pngFixture = join(fixtureDir, "analysis-probe.png");
    if (process.platform === "win32" && existsSync(pngFixture)) {
      const pngData = readFileSync(pngFixture).toString("base64");
      const [img] = await readMedia(
        [{ type: "image", mimeType: "image/png", data: pngData }],
        "ocr",
      );
      expect(img.info.type).toBe("image");
      expect(img.info.analysisError).toBeUndefined();
      expect(img.info.text).toMatch(/HELLO\s*42/i);
    }

    const mp4Fixture = join(fixtureDir, "analysis-probe.mp4");
    const ffprobe = await findExecutableOnPath(["ffprobe"]);
    if (ffprobe && existsSync(mp4Fixture)) {
      const mp4Data = readFileSync(mp4Fixture).toString("base64");
      const [vid] = await readMedia(
        [{ type: "resource", resource: { mimeType: "video/mp4", blob: mp4Data } }],
        "video",
      );
      expect(vid.part).toBeUndefined();
      expect(vid.info).toMatchObject({
        type: "video",
        inline: false,
        mimeType: "video/mp4",
        width: 160,
        height: 120,
      });
      expect(vid.info.durationMs).toBeGreaterThanOrEqual(1200);
      expect(vid.info.durationMs).toBeLessThanOrEqual(1400);
      expect(vid.info.analysisError).toBeUndefined();
    }

    const wavFixture = join(fixtureDir, "analysis-speech.wav");
    if (existsSync(wavFixture)) {
      const wavData = readFileSync(wavFixture).toString("base64");
      const [aud] = await readMedia(
        [{ type: "audio", mimeType: "audio/wav", data: wavData }],
        "transcribe",
      );
      expect(aud.info.type).toBe("audio");
      expect(aud.info.analysisError).toBeUndefined();
      expect(aud.info.text).toMatch(/hello/i);
      expect(aud.info.text).toMatch(/42|forty[- ]?two/i);
    }
  }, 30_000);
});
