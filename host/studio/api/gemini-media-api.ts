import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { writeFileAtomic } from "../../storage/atomic-write";

export const GEMINI_V1BETA_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
export const GEMINI_TTS_TIMEOUT_MS = 120_000;
export const GEMINI_MEDIA_TIMEOUT_MS = 300_000;
const DEFAULT_POLL_INTERVAL_MS = 3_000;
const MAX_ERROR_BODY_CHARS = 400;

export type GeminiApiDeps = {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  /** Optional override for operation polling interval (primarily for tests). */
  pollIntervalMs?: number;
  /** Optional override for the HTTP/operation deadline (ms). */
  timeoutMs?: number;
};

export type GeminiTtsSpeaker = {
  name: string;
  voice: string;
};

export type GenerateGeminiTtsInput = {
  script: string;
  model?: "gemini-3.8-flash-tts" | "gemini-2.5-flash-tts";
  language?: string;
  speakers?: GeminiTtsSpeaker[];
  format?: "wav" | "mp3";
  outputPath: string;
  signal?: AbortSignal;
};

export type GenerateGeminiTtsResult = {
  path: string;
  mimeType: string;
  bytes: number;
  model: string;
  speakerCount: number;
};

export type GenerateLyriaApiInput = {
  prompt: string;
  model?: "lyria-4" | "lyria-3.5" | "lyria-3-clip-preview";
  durationSec?: number;
  negativePrompt?: string;
  seed?: number;
  previousInteractionId?: string;
  format?: "wav" | "mp3";
  outputPath: string;
  signal?: AbortSignal;
};

export type GenerateLyriaApiResult = {
  path: string;
  mimeType: string;
  bytes: number;
  model: string;
  interactionId?: string;
};

export type GeminiReferenceImage = {
  mimeType: string;
  dataBase64: string;
};

export type GenerateOmniVideoApiInput = {
  prompt: string;
  model?: "gemini-omni-1.2-flash";
  aspectRatio?: "16:9" | "9:16";
  durationSec?: number;
  referenceImages?: GeminiReferenceImage[];
  nativeAudio?: boolean;
  outputPath: string;
  signal?: AbortSignal;
};

export type GenerateOmniVideoApiResult = {
  path: string;
  mimeType: string;
  bytes: number;
  model: string;
};

type InlineMediaPayload = {
  mimeType: string;
  dataBase64?: string;
  uri?: string;
};

/** Returns true when GEMINI_API_KEY is configured in the given environment. */
export function geminiApiConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.GEMINI_API_KEY?.trim());
}

function resolveApiKey(deps?: GeminiApiDeps): string {
  const key = deps?.apiKey?.trim() || process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    throw new Error("GEMINI_API_KEY is not configured on the Host.");
  }
  return key;
}

function resolveFetch(deps?: GeminiApiDeps): typeof fetch {
  return deps?.fetchImpl ?? globalThis.fetch;
}

function combineSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const safeTimeout = Math.max(1, Math.round(timeoutMs));
  const timer = AbortSignal.timeout(safeTimeout);
  if (!signal) return timer;
  return AbortSignal.any([signal, timer]);
}

async function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    signal?.throwIfAborted();
    return;
  }
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(handle);
      reject(signal?.reason ?? new Error("Operation aborted."));
    };
    const handle = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseErrorDetail(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return "empty response body";
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: unknown; status?: unknown; code?: unknown };
    };
    if (parsed?.error && typeof parsed.error === "object") {
      const status = typeof parsed.error.status === "string" ? parsed.error.status : "";
      const message = typeof parsed.error.message === "string" ? parsed.error.message : "";
      const combined = [status, message].filter(Boolean).join(": ");
      if (combined) return truncateGraphemes(combined, MAX_ERROR_BODY_CHARS);
    }
  } catch {
    /* fall through to plain text */
  }
  return truncateGraphemes(trimmed, MAX_ERROR_BODY_CHARS);
}

async function postJson(
  fetchImpl: typeof fetch,
  url: string,
  apiKey: string,
  body: unknown,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(body),
    signal: combineSignal(timeoutMs, signal),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Gemini API HTTP ${response.status}: ${parseErrorDetail(text)}`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Gemini API returned a non-object JSON payload.");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Gemini API returned invalid JSON: ${parseErrorDetail(text)}`, {
        cause: error,
      });
    }
    throw error;
  }
}

async function getJson(
  fetchImpl: typeof fetch,
  url: string,
  apiKey: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      "x-goog-api-key": apiKey,
    },
    signal: combineSignal(timeoutMs, signal),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Gemini API HTTP ${response.status}: ${parseErrorDetail(text)}`);
  }
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Gemini API returned a non-object JSON payload.");
  }
  return parsed as Record<string, unknown>;
}

function validateDownloadUrl(rawUri: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    throw new Error("Gemini API returned an invalid media download URI.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Gemini API media download URI must use HTTPS.");
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "generativelanguage.googleapis.com" && !host.endsWith(".googleapis.com")) {
    throw new Error(`Refusing to download Gemini media from untrusted host: ${host}`);
  }
  return parsed.toString();
}

async function downloadMediaUri(
  fetchImpl: typeof fetch,
  rawUri: string,
  apiKey: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ bytes: Buffer; mimeType?: string }> {
  const safeUrl = validateDownloadUrl(rawUri);
  const response = await fetchImpl(safeUrl, {
    method: "GET",
    headers: {
      "x-goog-api-key": apiKey,
    },
    signal: combineSignal(timeoutMs, signal),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Gemini media download HTTP ${response.status}: ${parseErrorDetail(detail)}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const contentType = response.headers.get("content-type")?.split(";")[0]?.trim();
  return { bytes: buffer, mimeType: contentType || undefined };
}

/** Returns true if a MIME type represents raw PCM audio requiring a RIFF WAV container. */
export function isPcmMimeType(mimeType: string): boolean {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return base === "audio/l16" || base === "audio/pcm";
}

function parsePcmMimeParams(mimeType: string): {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  bigEndian: boolean;
} {
  const rateMatch = /;\s*rate=(\d+)/i.exec(mimeType);
  const channelsMatch = /;\s*channels=(\d+)/i.exec(mimeType);
  const endianMatch = /;\s*endianness=(big|little)/i.exec(mimeType);
  const sampleRate = rateMatch ? Number(rateMatch[1]) : 24_000;
  const channels = channelsMatch ? Number(channelsMatch[1]) : 1;
  return {
    sampleRate: Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 24_000,
    channels: Number.isFinite(channels) && channels > 0 ? channels : 1,
    bitsPerSample: 16,
    bigEndian: endianMatch?.[1]?.toLowerCase() === "big",
  };
}

/** Wraps raw 16-bit PCM bytes in a standard 44-byte RIFF/WAVE header. */
export function wrapPcmAsWav(
  pcm: Uint8Array,
  options: {
    sampleRate?: number;
    channels?: number;
    bitsPerSample?: number;
    bigEndian?: boolean;
  } = {},
): Buffer {
  const sampleRate = options.sampleRate ?? 24_000;
  const channels = options.channels ?? 1;
  const bitsPerSample = options.bitsPerSample ?? 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;

  let payload = Buffer.from(pcm);
  if (options.bigEndian && bitsPerSample === 16) {
    payload = Buffer.from(pcm);
    for (let i = 0; i + 1 < payload.length; i += 2) {
      const hi = payload[i];
      payload[i] = payload[i + 1];
      payload[i + 1] = hi;
    }
  }

  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + payload.byteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(payload.byteLength, 40);

  return Buffer.concat([header, payload]);
}

function checkRefusal(payload: Record<string, unknown>, contextLabel: string): void {
  const promptFeedback = payload.promptFeedback as Record<string, unknown> | undefined;
  if (
    promptFeedback &&
    typeof promptFeedback.blockReason === "string" &&
    promptFeedback.blockReason
  ) {
    const message =
      typeof promptFeedback.blockReasonMessage === "string"
        ? ` (${truncateGraphemes(promptFeedback.blockReasonMessage, 200)})`
        : "";
    throw new Error(
      `${contextLabel} blocked by Gemini API: ${promptFeedback.blockReason}${message}`,
    );
  }

  const errorField = payload.error as Record<string, unknown> | undefined;
  if (errorField && typeof errorField === "object") {
    const message =
      typeof errorField.message === "string"
        ? truncateGraphemes(errorField.message, MAX_ERROR_BODY_CHARS)
        : "unknown error";
    throw new Error(`${contextLabel} failed: ${message}`);
  }

  const candidates = Array.isArray(payload.candidates)
    ? (payload.candidates as Record<string, unknown>[])
    : [];
  const firstCandidate = candidates[0];
  if (firstCandidate && typeof firstCandidate.finishReason === "string") {
    const reason = firstCandidate.finishReason;
    if (
      reason === "SAFETY" ||
      reason === "PROHIBITED_CONTENT" ||
      reason === "RECITATION" ||
      reason === "BLOCKLIST" ||
      reason === "SPII"
    ) {
      throw new Error(`${contextLabel} refused by Gemini API (finishReason: ${reason}).`);
    }
  }

  const responseObj =
    payload.response && typeof payload.response === "object"
      ? (payload.response as Record<string, unknown>)
      : payload;
  const videoResp =
    responseObj.generateVideoResponse && typeof responseObj.generateVideoResponse === "object"
      ? (responseObj.generateVideoResponse as Record<string, unknown>)
      : undefined;
  const raiReasons = videoResp?.raiMediaFilteredReasons;
  if (Array.isArray(raiReasons) && raiReasons.length > 0) {
    const summary = raiReasons
      .filter((item): item is string => typeof item === "string")
      .join("; ");
    throw new Error(
      `${contextLabel} filtered by Gemini safety policy: ${truncateGraphemes(summary || "safety filter", 240)}`,
    );
  }
}

function extractInlineMediaFromGenerateContent(
  payload: Record<string, unknown>,
  mimePrefix: "audio/" | "video/",
): InlineMediaPayload | undefined {
  const candidates = Array.isArray(payload.candidates)
    ? (payload.candidates as Record<string, unknown>[])
    : [];
  for (const candidate of candidates) {
    const content = candidate.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? (content.parts as Record<string, unknown>[]) : [];
    for (const part of parts) {
      const inline = (part.inlineData ?? part.inline_data) as Record<string, unknown> | undefined;
      if (inline && typeof inline.data === "string" && inline.data.length > 0) {
        const mimeType =
          typeof inline.mimeType === "string"
            ? inline.mimeType
            : typeof inline.mime_type === "string"
              ? inline.mime_type
              : "";
        if (!mimeType || mimeType.toLowerCase().startsWith(mimePrefix)) {
          return {
            mimeType: mimeType || (mimePrefix === "audio/" ? "audio/wav" : "video/mp4"),
            dataBase64: inline.data,
          };
        }
      }
      const fileData = (part.fileData ?? part.file_data) as Record<string, unknown> | undefined;
      const fileUri = fileData?.fileUri ?? fileData?.file_uri;
      if (typeof fileUri === "string" && fileUri) {
        const mimeType =
          typeof fileData?.mimeType === "string"
            ? fileData.mimeType
            : typeof fileData?.mime_type === "string"
              ? fileData.mime_type
              : mimePrefix === "audio/"
                ? "audio/wav"
                : "video/mp4";
        return { mimeType, uri: fileUri };
      }
    }
  }
  return undefined;
}

function extractMediaFromInteractions(
  payload: Record<string, unknown>,
  expectedType: "audio" | "video",
): InlineMediaPayload | undefined {
  const outputs = Array.isArray(payload.outputs)
    ? (payload.outputs as Record<string, unknown>[])
    : [];
  for (const output of outputs) {
    const type = typeof output.type === "string" ? output.type.toLowerCase() : "";
    const mimeType =
      typeof output.mime_type === "string"
        ? output.mime_type
        : typeof output.mimeType === "string"
          ? output.mimeType
          : "";
    if (type !== expectedType && !mimeType.toLowerCase().startsWith(`${expectedType}/`)) continue;
    if (typeof output.data === "string" && output.data.length > 0) {
      return {
        mimeType: mimeType || (expectedType === "audio" ? "audio/wav" : "video/mp4"),
        dataBase64: output.data,
      };
    }
    const uri = output.uri ?? output.file_uri ?? output.fileUri;
    if (typeof uri === "string" && uri) {
      return {
        mimeType: mimeType || (expectedType === "audio" ? "audio/wav" : "video/mp4"),
        uri,
      };
    }
  }
  return undefined;
}

function extractVideoPayload(payload: Record<string, unknown>): InlineMediaPayload | undefined {
  const direct = extractInlineMediaFromGenerateContent(payload, "video/");
  if (direct) return direct;

  const fromOutputs = extractMediaFromInteractions(payload, "video");
  if (fromOutputs) return fromOutputs;

  const container =
    payload.response && typeof payload.response === "object"
      ? (payload.response as Record<string, unknown>)
      : payload;

  const nestedDirect = extractInlineMediaFromGenerateContent(container, "video/");
  if (nestedDirect) return nestedDirect;

  const videoResponse = container.generateVideoResponse as Record<string, unknown> | undefined;
  const samples = Array.isArray(videoResponse?.generatedSamples)
    ? (videoResponse.generatedSamples as Record<string, unknown>[])
    : Array.isArray(container.generatedVideos)
      ? (container.generatedVideos as Record<string, unknown>[])
      : [];
  for (const sample of samples) {
    const video = (sample.video ?? sample) as Record<string, unknown> | undefined;
    if (!video || typeof video !== "object") continue;
    const mimeType = typeof video.mimeType === "string" ? video.mimeType : "video/mp4";
    const base64 =
      typeof video.bytesBase64Encoded === "string"
        ? video.bytesBase64Encoded
        : typeof video.data === "string"
          ? video.data
          : undefined;
    if (base64) return { mimeType, dataBase64: base64 };
    if (typeof video.uri === "string" && video.uri) return { mimeType, uri: video.uri };
  }

  const predictions = Array.isArray(container.predictions)
    ? (container.predictions as Record<string, unknown>[])
    : [];
  for (const pred of predictions) {
    const mimeType = typeof pred.mimeType === "string" ? pred.mimeType : "video/mp4";
    if (typeof pred.bytesBase64Encoded === "string" && pred.bytesBase64Encoded) {
      return { mimeType, dataBase64: pred.bytesBase64Encoded };
    }
    if (typeof pred.uri === "string" && pred.uri) {
      return { mimeType, uri: pred.uri };
    }
  }

  return undefined;
}

function normalizeAudioBytes(
  rawBytes: Buffer,
  rawMimeType: string,
): { bytes: Buffer; mimeType: string } {
  if (isPcmMimeType(rawMimeType)) {
    const params = parsePcmMimeParams(rawMimeType);
    return {
      bytes: wrapPcmAsWav(rawBytes, params),
      mimeType: "audio/wav",
    };
  }
  const cleanMime = rawMimeType.split(";")[0]?.trim().toLowerCase() || "audio/wav";
  return {
    bytes: rawBytes,
    mimeType: cleanMime === "audio/mp3" ? "audio/mpeg" : cleanMime,
  };
}

function validateOperationName(name: string): string {
  const cleaned = name.replace(/^\/+/, "");
  if (
    !cleaned ||
    cleaned.includes("://") ||
    cleaned.includes("..") ||
    cleaned.includes("?") ||
    cleaned.includes("#") ||
    /[\r\n\0]/.test(cleaned)
  ) {
    throw new Error("Gemini API returned an invalid long-running operation name.");
  }
  return cleaned;
}

/**
 * Generates single- or multi-speaker TTS audio via Gemini v1beta `generateContent`.
 * Preserves inline expression tags (`[laugh]`, `[positive]`, `[panicked]`, etc.) and wraps
 * raw PCM (`audio/L16`, `audio/pcm`) into a valid RIFF WAV container automatically.
 */
export async function generateGeminiTts(
  input: GenerateGeminiTtsInput,
  deps?: GeminiApiDeps,
): Promise<GenerateGeminiTtsResult> {
  if (!input.script.trim()) {
    throw new Error("TTS script must not be empty.");
  }
  if (!input.outputPath.trim()) {
    throw new Error("TTS outputPath must not be empty.");
  }
  const apiKey = resolveApiKey(deps);
  const fetchImpl = resolveFetch(deps);
  const model = input.model ?? "gemini-3.8-flash-tts";
  const timeoutMs = deps?.timeoutMs ?? GEMINI_TTS_TIMEOUT_MS;

  const speakers = (input.speakers ?? []).filter(
    (speaker) => speaker.name.trim().length > 0 && speaker.voice.trim().length > 0,
  );
  const speechConfig: Record<string, unknown> =
    speakers.length > 1
      ? {
          multiSpeakerVoiceConfig: {
            speakerVoiceConfigs: speakers.map((speaker) => ({
              speaker: speaker.name.trim(),
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: speaker.voice.trim(),
                },
              },
            })),
          },
        }
      : {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: speakers[0]?.voice.trim() || "Kore",
            },
          },
        };
  if (input.language?.trim()) {
    speechConfig.languageCode = input.language.trim();
  }

  const url = `${GEMINI_V1BETA_BASE_URL}/models/${encodeURIComponent(model)}:generateContent`;
  const payload = await postJson(
    fetchImpl,
    url,
    apiKey,
    {
      contents: [
        {
          role: "user",
          parts: [{ text: input.script }],
        },
      ],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig,
      },
    },
    timeoutMs,
    input.signal,
  );

  checkRefusal(payload, "Gemini TTS");
  const audio = extractInlineMediaFromGenerateContent(payload, "audio/");
  if (!audio) {
    throw new Error("Gemini TTS response did not contain audio data.");
  }

  let rawBytes: Buffer;
  let rawMimeType = audio.mimeType;
  if (audio.dataBase64) {
    rawBytes = Buffer.from(audio.dataBase64, "base64");
  } else if (audio.uri) {
    const downloaded = await downloadMediaUri(
      fetchImpl,
      audio.uri,
      apiKey,
      timeoutMs,
      input.signal,
    );
    rawBytes = downloaded.bytes;
    rawMimeType = downloaded.mimeType ?? rawMimeType;
  } else {
    throw new Error("Gemini TTS audio part had neither inline data nor URI.");
  }

  const normalized = normalizeAudioBytes(rawBytes, rawMimeType);
  await writeFileAtomic(input.outputPath, normalized.bytes);

  return {
    path: input.outputPath,
    mimeType: normalized.mimeType,
    bytes: normalized.bytes.byteLength,
    model,
    speakerCount: Math.max(1, speakers.length),
  };
}

/**
 * Generates or iteratively edits music via the pinned Gemini v1beta Lyria endpoint.
 * Supports `previousInteractionId` for multi-turn Lyria 4 co-production with a 300s timeout.
 */
export async function generateLyriaApi(
  input: GenerateLyriaApiInput,
  deps?: GeminiApiDeps,
): Promise<GenerateLyriaApiResult> {
  if (!input.prompt.trim()) {
    throw new Error("Lyria music prompt must not be empty.");
  }
  if (!input.outputPath.trim()) {
    throw new Error("Lyria outputPath must not be empty.");
  }
  const apiKey = resolveApiKey(deps);
  const fetchImpl = resolveFetch(deps);
  const model = input.model ?? "lyria-4";
  const timeoutMs = deps?.timeoutMs ?? GEMINI_MEDIA_TIMEOUT_MS;

  const generationConfig: Record<string, unknown> = {};
  if (input.durationSec !== undefined) generationConfig.duration_seconds = input.durationSec;
  if (input.negativePrompt?.trim()) generationConfig.negative_prompt = input.negativePrompt.trim();
  if (input.seed !== undefined) generationConfig.seed = input.seed;
  if (input.format) {
    generationConfig.audio_mime_type = input.format === "mp3" ? "audio/mpeg" : "audio/wav";
  }

  const requestBody: Record<string, unknown> = {
    model,
    input: input.prompt,
    response_modalities: ["AUDIO"],
    ...(input.previousInteractionId?.trim()
      ? { previous_interaction_id: input.previousInteractionId.trim() }
      : {}),
    ...(Object.keys(generationConfig).length > 0 ? { generation_config: generationConfig } : {}),
  };

  const url = `${GEMINI_V1BETA_BASE_URL}/interactions`;
  const payload = await postJson(fetchImpl, url, apiKey, requestBody, timeoutMs, input.signal);

  checkRefusal(payload, "Gemini Lyria");

  let audio =
    extractMediaFromInteractions(payload, "audio") ??
    extractInlineMediaFromGenerateContent(payload, "audio/");
  if (!audio) {
    const predictions = Array.isArray(payload.predictions)
      ? (payload.predictions as Record<string, unknown>[])
      : [];
    const firstPred = predictions[0];
    if (firstPred && typeof firstPred.bytesBase64Encoded === "string") {
      audio = {
        mimeType: typeof firstPred.mimeType === "string" ? firstPred.mimeType : "audio/wav",
        dataBase64: firstPred.bytesBase64Encoded,
      };
    }
  }

  if (!audio) {
    throw new Error("Gemini Lyria response did not contain audio data.");
  }

  let rawBytes: Buffer;
  let rawMimeType = audio.mimeType;
  if (audio.dataBase64) {
    rawBytes = Buffer.from(audio.dataBase64, "base64");
  } else if (audio.uri) {
    const downloaded = await downloadMediaUri(
      fetchImpl,
      audio.uri,
      apiKey,
      timeoutMs,
      input.signal,
    );
    rawBytes = downloaded.bytes;
    rawMimeType = downloaded.mimeType ?? rawMimeType;
  } else {
    throw new Error("Gemini Lyria audio payload had neither inline data nor URI.");
  }

  const normalized = normalizeAudioBytes(rawBytes, rawMimeType);
  await writeFileAtomic(input.outputPath, normalized.bytes);

  const interactionId =
    typeof payload.id === "string"
      ? payload.id
      : typeof payload.interaction_id === "string"
        ? payload.interaction_id
        : typeof payload.interactionId === "string"
          ? payload.interactionId
          : undefined;

  return {
    path: input.outputPath,
    mimeType: normalized.mimeType,
    bytes: normalized.bytes.byteLength,
    model,
    ...(interactionId ? { interactionId } : {}),
  };
}

/**
 * Generates video via the pinned Gemini v1beta Omni Flash endpoint.
 * Handles both direct inline responses and long-running operation polling within a bounded 300s deadline.
 */
export async function generateOmniVideoApi(
  input: GenerateOmniVideoApiInput,
  deps?: GeminiApiDeps,
): Promise<GenerateOmniVideoApiResult> {
  if (!input.prompt.trim()) {
    throw new Error("Omni video prompt must not be empty.");
  }
  if (!input.outputPath.trim()) {
    throw new Error("Omni video outputPath must not be empty.");
  }
  const apiKey = resolveApiKey(deps);
  const fetchImpl = resolveFetch(deps);
  const model = input.model ?? "gemini-omni-1.2-flash";
  const deadlineMs = deps?.timeoutMs ?? GEMINI_MEDIA_TIMEOUT_MS;
  const pollIntervalMs = deps?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const startedAt = monotonicNow();

  const remainingMs = (): number => Math.max(0, deadlineMs - elapsedSince(startedAt));

  const instance: Record<string, unknown> = { prompt: input.prompt };
  if (input.referenceImages?.length) {
    instance.referenceImages = input.referenceImages.map((image) => ({
      image: {
        mimeType: image.mimeType,
        bytesBase64Encoded: image.dataBase64,
      },
      referenceType: "asset",
    }));
  }

  const parameters: Record<string, unknown> = {};
  if (input.aspectRatio) parameters.aspectRatio = input.aspectRatio;
  if (input.durationSec !== undefined) parameters.durationSeconds = input.durationSec;
  if (input.nativeAudio !== undefined) parameters.generateAudio = input.nativeAudio;

  const url = `${GEMINI_V1BETA_BASE_URL}/models/${encodeURIComponent(model)}:predictLongRunning`;
  let payload = await postJson(
    fetchImpl,
    url,
    apiKey,
    {
      instances: [instance],
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
    },
    Math.max(1, remainingMs()),
    input.signal,
  );

  checkRefusal(payload, "Gemini Omni video");

  let video = extractVideoPayload(payload);
  while (!video && typeof payload.name === "string" && payload.done !== true) {
    const left = remainingMs();
    if (left <= 0) {
      throw new Error(
        `Gemini Omni video generation timed out after ${Math.round(deadlineMs / 1000)}s.`,
      );
    }
    await delayWithAbort(Math.min(pollIntervalMs, left), input.signal);

    const pollBudget = remainingMs();
    if (pollBudget <= 0) {
      throw new Error(
        `Gemini Omni video generation timed out after ${Math.round(deadlineMs / 1000)}s.`,
      );
    }
    const opPath = validateOperationName(payload.name);
    payload = await getJson(
      fetchImpl,
      `${GEMINI_V1BETA_BASE_URL}/${opPath}`,
      apiKey,
      pollBudget,
      input.signal,
    );
    checkRefusal(payload, "Gemini Omni video");
    video = extractVideoPayload(payload);
  }

  if (!video) {
    throw new Error("Gemini Omni video response did not contain a video payload.");
  }

  let bytes: Buffer;
  let mimeType = video.mimeType || "video/mp4";
  if (video.dataBase64) {
    bytes = Buffer.from(video.dataBase64, "base64");
  } else if (video.uri) {
    const downloadBudget = remainingMs();
    if (downloadBudget <= 0) {
      throw new Error(
        `Gemini Omni video download timed out after ${Math.round(deadlineMs / 1000)}s.`,
      );
    }
    const downloaded = await downloadMediaUri(
      fetchImpl,
      video.uri,
      apiKey,
      downloadBudget,
      input.signal,
    );
    bytes = downloaded.bytes;
    mimeType = downloaded.mimeType ?? mimeType;
  } else {
    throw new Error("Gemini Omni video payload had neither inline data nor URI.");
  }

  await writeFileAtomic(input.outputPath, bytes);

  return {
    path: input.outputPath,
    mimeType: mimeType.split(";")[0]?.trim() || "video/mp4",
    bytes: bytes.byteLength,
    model,
  };
}
