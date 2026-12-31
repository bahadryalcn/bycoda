import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import {
  cleanAnalysisError,
  analysisSignal,
  DEFAULT_PROCESS_TIMEOUT_MS,
  runLocalOcr,
  runLocalPdfCli,
  runLocalTranscribe,
  runLocalVideoProbe,
  TRANSCRIBE_PROCESS_TIMEOUT_MS,
  type LocalOcrResult,
  type LocalPdfCliResult,
  type LocalTranscribeResult,
  type LocalVideoProbeResult,
} from "./tool-analysis-local";

/** Keeps each analyzed row comfortably within the 24 KB MCP plan serialization budget. */
export const MAX_ANALYSIS_TEXT_GRAPHEMES = 12_000;
export const MAX_TEXT_DOCUMENT_BYTES = 3 * 1024 * 1024;
export const MAX_PDF_PAGES = 200;
export const ANALYSIS_TOTAL_BUDGET_MS = 45_000;

export type AnalysisRuntime = {
  ocr?: (bytes: Uint8Array, mimeType: string, timeoutMs: number) => Promise<LocalOcrResult>;
  transcribe?: (
    bytes: Uint8Array,
    mimeType: string,
    timeoutMs: number,
  ) => Promise<LocalTranscribeResult>;
  pdf?: (bytes: Uint8Array, timeoutMs: number) => Promise<LocalPdfCliResult>;
  video?: (
    bytes: Uint8Array,
    mimeType: string,
    timeoutMs: number,
  ) => Promise<LocalVideoProbeResult>;
  totalBudgetMs?: number;
};

type PdfJsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfJsPromise: Promise<PdfJsModule> | undefined;

async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = (async () => {
      const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
      (globalThis as Record<string, unknown>).pdfjsWorker = worker;
      return await import("pdfjs-dist/legacy/build/pdf.mjs");
    })().catch((error) => {
      pdfJsPromise = undefined;
      throw error;
    });
  }
  return await pdfJsPromise;
}

export function truncateAnalysisText(text: string): string {
  return truncateGraphemes(text.replace(/\r\n/g, "\n").trim(), MAX_ANALYSIS_TEXT_GRAPHEMES);
}

/** Decode an embedded UTF-8 text file blob; rejects invalid UTF-8 or NUL-bearing binary data. */
export function decodeTextDocument(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength > MAX_TEXT_DOCUMENT_BYTES) return undefined;
  const decoded = decodeWholeText(bytes);
  return decoded === undefined ? undefined : truncateAnalysisText(decoded);
}

/** The same without a cut, for a reader that pages through it. */
export function decodeWholeText(bytes: Uint8Array): string | undefined {
  if (!bytes.length) return undefined;
  for (const byte of bytes) {
    if (byte === 0) return undefined;
  }
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  if (decoded.startsWith("\uFEFF")) decoded = decoded.slice(1);
  return decoded.replace(/\r\n/g, "\n").trim();
}

/** Pure-JS local PDF text extraction (no JS execution, no fonts/network fetches, page/time bounded). */
export async function extractPdfDocument(
  bytes: Uint8Array,
  timeoutMs: number = DEFAULT_PROCESS_TIMEOUT_MS,
  /** Reads until this many characters and leaves cutting them to a caller that pages. */
  pagedChars?: number,
): Promise<LocalPdfCliResult> {
  const started = monotonicNow();
  const joined = (parts: string[]) =>
    pagedChars === undefined ? truncateAnalysisText(parts.join("\n\n")) : parts.join("\n\n");
  let pdfjs: PdfJsModule;
  try {
    pdfjs = await loadPdfJs();
  } catch {
    return await runLocalPdfCli(bytes, timeoutMs);
  }
  const signal = analysisSignal.getStore();
  signal?.throwIfAborted();
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    verbosity: 0,
  });
  const cancel = () => {
    void task.destroy().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  let timedOut = false;
  const timer = setTimeout(
    () => {
      timedOut = true;
      void task.destroy().catch(() => {});
    },
    Math.max(250, timeoutMs),
  );
  timer.unref();
  try {
    const doc = await task.promise;
    const pages = doc.numPages;
    const limit = Math.min(pages, MAX_PDF_PAGES);
    const parts: string[] = [];
    let collected = 0;
    for (let pageNo = 1; pageNo <= limit; pageNo++) {
      if (timedOut || elapsedSince(started) > timeoutMs) {
        timedOut = true;
        break;
      }
      const page = await doc.getPage(pageNo);
      const content = await page.getTextContent();
      const lines: string[] = [];
      for (const item of content.items) {
        if ("str" in item && typeof item.str === "string" && item.str.length > 0) {
          lines.push(item.str);
          if ("hasEOL" in item && item.hasEOL) lines.push("\n");
        }
      }
      const pageText = lines.join(" ").replace(/ \n /g, "\n").trim();
      if (pageText) {
        parts.push(pageText);
        collected += pageText.length;
        if (collected > (pagedChars ?? MAX_ANALYSIS_TEXT_GRAPHEMES) + 512) break;
      }
    }
    if (timedOut) {
      return {
        pages,
        ...(parts.length ? { text: joined(parts) } : {}),
        analysisError: "PDF text extraction timed out.",
      };
    }
    return { pages, text: joined(parts) };
  } catch (error) {
    if (timedOut) return { analysisError: "PDF text extraction timed out." };
    const message = error instanceof Error ? error.message : String(error);
    if (/password/i.test(message)) {
      return { analysisError: "PDF is password-protected and cannot be read." };
    }
    return { analysisError: cleanAnalysisError(`PDF text extraction failed: ${message}`) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    await task.destroy().catch(() => {});
  }
}

export class AnalysisBudget {
  private readonly started = monotonicNow();
  private readonly totalMs: number;
  constructor(totalMs: number = ANALYSIS_TOTAL_BUDGET_MS) {
    this.totalMs = Math.max(0, totalMs);
  }
  remaining(capMs: number): number {
    const left = this.totalMs - elapsedSince(this.started);
    return left <= 0 ? 0 : Math.min(capMs, Math.ceil(left));
  }
}

export async function analyzeImageOcr(
  bytes: Uint8Array,
  mimeType: string,
  budget: AnalysisBudget,
  runtime?: AnalysisRuntime,
): Promise<LocalOcrResult> {
  const timeoutMs = budget.remaining(DEFAULT_PROCESS_TIMEOUT_MS);
  if (timeoutMs <= 0) return { analysisError: "Local OCR timed out." };
  try {
    const runner = runtime?.ocr ?? runLocalOcr;
    const result = await runner(bytes, mimeType, timeoutMs);
    if (result.analysisError) return { analysisError: cleanAnalysisError(result.analysisError) };
    return { text: truncateAnalysisText(result.text ?? "") };
  } catch (error) {
    return {
      analysisError: cleanAnalysisError(
        `Local OCR failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    };
  }
}

export async function analyzeAudioTranscript(
  bytes: Uint8Array,
  mimeType: string,
  budget: AnalysisBudget,
  runtime?: AnalysisRuntime,
): Promise<LocalTranscribeResult> {
  const timeoutMs = budget.remaining(TRANSCRIBE_PROCESS_TIMEOUT_MS);
  if (timeoutMs <= 0) return { analysisError: "Local transcription timed out." };
  try {
    const runner = runtime?.transcribe ?? runLocalTranscribe;
    const result = await runner(bytes, mimeType, timeoutMs);
    if (result.analysisError) return { analysisError: cleanAnalysisError(result.analysisError) };
    return { text: truncateAnalysisText(result.text ?? "") };
  } catch (error) {
    return {
      analysisError: cleanAnalysisError(
        `Local transcription failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    };
  }
}

export async function analyzePdfDocument(
  bytes: Uint8Array,
  budget: AnalysisBudget,
  runtime?: AnalysisRuntime,
): Promise<LocalPdfCliResult> {
  const timeoutMs = budget.remaining(DEFAULT_PROCESS_TIMEOUT_MS);
  if (timeoutMs <= 0) return { analysisError: "PDF text extraction timed out." };
  try {
    const runner = runtime?.pdf ?? extractPdfDocument;
    const result = await runner(bytes, timeoutMs);
    return {
      ...(typeof result.pages === "number" && Number.isInteger(result.pages) && result.pages >= 0
        ? { pages: result.pages }
        : {}),
      ...(typeof result.text === "string" ? { text: truncateAnalysisText(result.text) } : {}),
      ...(result.analysisError ? { analysisError: cleanAnalysisError(result.analysisError) } : {}),
    };
  } catch (error) {
    return {
      analysisError: cleanAnalysisError(
        `PDF text extraction failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    };
  }
}

export async function analyzeVideoMetadata(
  bytes: Uint8Array,
  mimeType: string,
  budget: AnalysisBudget,
  runtime?: AnalysisRuntime,
): Promise<LocalVideoProbeResult> {
  const timeoutMs = budget.remaining(DEFAULT_PROCESS_TIMEOUT_MS);
  if (timeoutMs <= 0) return { analysisError: "Video metadata analysis timed out." };
  try {
    const runner = runtime?.video ?? runLocalVideoProbe;
    const result = await runner(bytes, mimeType, timeoutMs);
    return {
      ...(typeof result.width === "number" && result.width > 0 ? { width: result.width } : {}),
      ...(typeof result.height === "number" && result.height > 0 ? { height: result.height } : {}),
      ...(typeof result.durationMs === "number" &&
      Number.isFinite(result.durationMs) &&
      result.durationMs >= 0
        ? { durationMs: Math.round(result.durationMs) }
        : {}),
      ...(result.analysisError ? { analysisError: cleanAnalysisError(result.analysisError) } : {}),
    };
  } catch (error) {
    return {
      analysisError: cleanAnalysisError(
        `Video metadata analysis failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    };
  }
}
