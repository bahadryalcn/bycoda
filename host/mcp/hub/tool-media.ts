import { fileTypeFromBuffer } from "file-type";
import { analysisSignal } from "./tool-analysis-local";
import { retainMedia } from "./plan-media-cache";
import { imageSize } from "image-size";
import { parseBuffer } from "music-metadata";
import {
  AnalysisBudget,
  analyzeAudioTranscript,
  analyzeImageOcr,
  analyzePdfDocument,
  analyzeVideoMetadata,
  decodeTextDocument,
  MAX_TEXT_DOCUMENT_BYTES,
  truncateAnalysisText,
  type AnalysisRuntime,
} from "./tool-analysis";

export type MediaAnalysis = "ocr" | "transcribe" | "document" | "video";

export type MediaPart = {
  type: "image" | "audio";
  mimeType: string;
  data: string;
};

export type MediaKind = MediaPart["type"] | "document" | "video";

export type McpMedia = {
  part?: MediaPart;
  info: {
    index: number;
    inline: boolean;
    type: MediaKind;
    mimeType: string;
    bytes: number;
    width?: number;
    height?: number;
    durationMs?: number;
    sampleRate?: number;
    channels?: number;
    levels?: { peak: number; rms: number; rmsByWindow: number[] };
    pages?: number;
    text?: string;
    analysisError?: string;
  };
};

const analysisModes = new Set<MediaAnalysis>(["ocr", "transcribe", "document", "video"]);
const audioTypes = new Set([
  "audio/wav",
  "audio/mpeg",
  "audio/ogg",
  "audio/flac",
  "audio/mp4",
  "audio/webm",
  "audio/aac",
]);
const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const videoTypes = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-matroska",
  "video/x-msvideo",
  "video/ogg",
  "video/mpeg",
  "video/3gpp",
]);
const textDocumentTypes = new Set([
  "application/json",
  "application/ld+json",
  "application/x-ndjson",
  "application/jsonl",
  "application/xml",
  "application/xhtml+xml",
  "application/rss+xml",
  "application/atom+xml",
  "application/yaml",
  "application/toml",
  "application/csv",
  "application/sql",
  "application/graphql",
  "application/javascript",
  "application/typescript",
]);
const isoBmffVideoTypes = new Set(["video/mp4", "video/quicktime", "video/3gpp"]);
const matroskaVideoTypes = new Set(["video/webm", "video/x-matroska"]);

function canonical(mime: string) {
  const base = mime.toLowerCase().split(";")[0].trim();
  switch (base) {
    case "audio/x-wav":
    case "audio/wave":
      return "audio/wav";
    case "audio/mp3":
      return "audio/mpeg";
    case "audio/x-flac":
      return "audio/flac";
    case "audio/x-m4a":
      return "audio/mp4";
    case "audio/opus":
      return "audio/ogg";
    case "image/jpg":
      return "image/jpeg";
    case "application/x-pdf":
      return "application/pdf";
    case "text/x-markdown":
      return "text/markdown";
    case "application/x-yaml":
    case "text/x-yaml":
      return "application/yaml";
    case "video/x-m4v":
      return "video/mp4";
    case "video/avi":
    case "video/msvideo":
    case "video/vnd.avi":
      return "video/x-msvideo";
    default:
      return base;
  }
}

function isTextDocumentMime(mimeType: string): boolean {
  return (
    /^text\/[a-z0-9.+-]+$/.test(mimeType) ||
    textDocumentTypes.has(mimeType) ||
    /^application\/[a-z0-9.-]+\+(?:json|xml)$/.test(mimeType)
  );
}

function isDocumentMime(mimeType: string): boolean {
  return mimeType === "application/pdf" || isTextDocumentMime(mimeType);
}

function videoMimeMatches(claimed: string, detected: string): boolean {
  const actual = canonical(detected);
  if (actual === claimed) return true;
  if (isoBmffVideoTypes.has(claimed) && isoBmffVideoTypes.has(actual)) return true;
  if (matroskaVideoTypes.has(claimed) && matroskaVideoTypes.has(actual)) return true;
  if (claimed === "video/ogg" && actual === "application/ogg") return true;
  return false;
}

async function inspect(
  value: unknown,
  budget: number,
  index: number,
  analysis: MediaAnalysis | undefined,
  analysisBudget: AnalysisBudget | undefined,
  runtime: AnalysisRuntime | undefined,
): Promise<McpMedia | undefined> {
  if (!value || typeof value !== "object") return;
  const item = value as Record<string, unknown>;
  const embedded =
    item.type === "resource" && item.resource && typeof item.resource === "object"
      ? (item.resource as Record<string, unknown>)
      : undefined;
  const mime = (embedded ?? item).mimeType;
  if (typeof mime !== "string" || mime.length > 128) return;
  const mimeType = canonical(mime);

  // Embedded plain-text MCP resources (metadata + text only, opt-in via analysis:"document").
  if (
    analysis === "document" &&
    embedded &&
    embedded.blob === undefined &&
    typeof embedded.text === "string" &&
    isTextDocumentMime(mimeType)
  ) {
    const byteLength = Buffer.byteLength(embedded.text, "utf8");
    if (byteLength > MAX_TEXT_DOCUMENT_BYTES || embedded.text.includes("\0")) return;
    const raw = embedded.text.startsWith("\uFEFF") ? embedded.text.slice(1) : embedded.text;
    return {
      info: {
        index,
        inline: false,
        type: "document",
        mimeType,
        bytes: byteLength,
        text: truncateAnalysisText(raw),
      },
    };
  }

  const data = embedded ? embedded.blob : item.data;
  if (
    typeof data !== "string" ||
    !data.length ||
    data.length > 4 * 1024 * 1024 ||
    data.length % 4 !== 0
  )
    return;

  const type: MediaKind | undefined = imageTypes.has(mimeType)
    ? "image"
    : audioTypes.has(mimeType)
      ? "audio"
      : analysis === "document" && isDocumentMime(mimeType)
        ? "document"
        : analysis === "video" && videoTypes.has(mimeType)
          ? "video"
          : undefined;
  if (!type || (!embedded && item.type !== type)) return;
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data) return;

  if (type === "document") {
    if (mimeType === "application/pdf") {
      if (bytes.length < 5 || bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return;
      const outcome = await analyzePdfDocument(bytes, analysisBudget!, runtime);
      return {
        info: {
          index,
          inline: false,
          type: "document",
          mimeType,
          bytes: bytes.length,
          ...outcome,
        },
      };
    }
    const detected = await fileTypeFromBuffer(bytes.subarray(0, 4100));
    if (detected && !isTextDocumentMime(canonical(detected.mime))) return;
    const text = decodeTextDocument(bytes);
    if (text === undefined) return;
    return {
      info: {
        index,
        inline: false,
        type: "document",
        mimeType,
        bytes: bytes.length,
        text,
      },
    };
  }

  if (type === "video") {
    const detected = await fileTypeFromBuffer(bytes.subarray(0, 4100));
    if (!detected || !videoMimeMatches(mimeType, detected.mime)) return;
    const outcome = await analyzeVideoMetadata(bytes, mimeType, analysisBudget!, runtime);
    return {
      info: {
        index,
        inline: false,
        type: "video",
        mimeType,
        bytes: bytes.length,
        ...outcome,
      },
    };
  }

  const part: MediaPart | undefined = data.length <= budget ? { type, mimeType, data } : undefined;
  const info: McpMedia["info"] = { index, type, mimeType, bytes: bytes.length, inline: !!part };
  if (type === "image") {
    const size = imageSize(bytes);
    if (
      "image/" + (size.type === "jpg" ? "jpeg" : size.type) !== mimeType ||
      !size.width ||
      !size.height ||
      size.width * size.height > 64000000
    )
      return;
    const extra =
      analysis === "ocr"
        ? await analyzeImageOcr(bytes, mimeType, analysisBudget!, runtime)
        : undefined;
    return { part, info: { ...info, width: size.width, height: size.height, ...extra } };
  }
  const detected = await fileTypeFromBuffer(bytes.subarray(0, 4100));
  if (
    !detected ||
    (canonical(detected.mime) !== mimeType &&
      !(mimeType === "audio/webm" && detected.mime === "video/webm"))
  )
    return;
  const { format } = await parseBuffer(
    bytes,
    { mimeType, size: bytes.length },
    { skipCovers: true, duration: true },
  );
  if (format.hasVideo || !format.sampleRate || !format.numberOfChannels) return;
  if (mimeType === "audio/wav") info.levels = pcmLevels(bytes);
  const extra =
    analysis === "transcribe"
      ? await analyzeAudioTranscript(bytes, mimeType, analysisBudget!, runtime)
      : undefined;
  return {
    part,
    info: {
      ...info,
      channels: format.numberOfChannels,
      sampleRate: format.sampleRate,
      ...(format.duration !== undefined && Number.isFinite(format.duration) && format.duration >= 0
        ? { durationMs: Math.round(format.duration * 1000) }
        : {}),
      ...extra,
    },
  };
}

// Linear amplitude relative to full scale. Only interpret uncompressed signed
// 16-bit PCM, never compressed WAV payloads or metadata chunks as samples.
function pcmLevels(bytes: Buffer) {
  let channels = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = bytes.toString("latin1", at, at + 4);
    const length = bytes.readUInt32LE(at + 4);
    const start = at + 8;
    if (start + length > bytes.length) return;
    if (id === "fmt ") {
      if (length < 16 || bytes.readUInt16LE(start) !== 1 || bytes.readUInt16LE(start + 14) !== 16)
        return;
      channels = bytes.readUInt16LE(start + 2);
    }
    if (id === "data" && channels && length && length % (2 * channels) === 0) {
      const frames = length / (2 * channels);
      const windows = Math.min(8, frames);
      const rmsByWindow: number[] = [];
      let peak = 0,
        energy = 0;
      for (let i = 0; i < windows; i++) {
        const from = Math.floor((i * frames) / windows) * channels;
        const to = Math.floor(((i + 1) * frames) / windows) * channels;
        let sum = 0;
        for (let sample = from; sample < to; sample++) {
          const x = bytes.readInt16LE(start + sample * 2) / 32768;
          peak = Math.max(peak, Math.abs(x));
          sum += x * x;
        }
        energy += sum;
        rmsByWindow.push(Number(Math.sqrt(sum / (to - from)).toFixed(5)));
      }
      return { peak, rms: Number(Math.sqrt(energy / (length / 2)).toFixed(5)), rmsByWindow };
    }
    at = start + length + (length % 2);
  }
}

// Preserve media order and share the existing encoded output budget across both kinds.
// No resource URI is opened. Only inline bytes are considered.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object";
export async function readMedia(
  content: unknown[],
  analysis?: MediaAnalysis,
  runtime?: AnalysisRuntime,
  signal?: AbortSignal,
) {
  if (signal) return await analysisSignal.run(signal, inspectMedia, content, analysis, runtime);
  return await inspectMedia(content, analysis, runtime);
}
async function inspectMedia(
  content: unknown[],
  analysis?: MediaAnalysis,
  runtime?: AnalysisRuntime,
) {
  const mode = analysis && analysisModes.has(analysis) ? analysis : undefined;
  const analysisBudget = mode ? new AnalysisBudget(runtime?.totalBudgetMs) : undefined;
  const media: McpMedia[] = [];
  let remaining = 512 * 1024;
  for (const item of content) {
    analysisSignal.getStore()?.throwIfAborted();
    if (media.length >= 32) break;
    try {
      const result = await inspect(item, remaining, media.length, mode, analysisBudget, runtime);
      if (!result) continue;
      if (
        !result.part &&
        (result.info.type === "image" || result.info.type === "audio") &&
        isRecord(item)
      ) {
        const data =
          item.type === "resource" && isRecord(item.resource) ? item.resource.blob : item.data;
        if (typeof data === "string")
          retainMedia(result, { type: result.info.type, mimeType: result.info.mimeType, data });
      }
      remaining -= result.part?.data.length ?? 0;
      media.push(result);
    } catch {
      // A malformed attachment must not discard text or other valid parts.
    }
  }
  analysisSignal.getStore()?.throwIfAborted();
  return media;
}
