import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GEMINI_V1BETA_BASE_URL,
  geminiApiConfigured,
  generateGeminiTts,
  generateLyriaApi,
  generateOmniVideoApi,
  wrapPcmAsWav,
} from "./gemini-media-api";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-gemini-api-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
      () => undefined,
    );
  }
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("gemini-media-api", () => {
  it("detects whether GEMINI_API_KEY is configured", () => {
    expect(geminiApiConfigured({ GEMINI_API_KEY: "test-key" })).toBe(true);
    expect(geminiApiConfigured({ GEMINI_API_KEY: "   " })).toBe(false);
    expect(geminiApiConfigured({})).toBe(false);
  });

  it("wraps raw 16-bit PCM into a valid RIFF WAV header", () => {
    const pcm = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
    const wav = wrapPcmAsWav(pcm, { sampleRate: 24_000, channels: 1, bitsPerSample: 16 });
    expect(wav.byteLength).toBe(44 + pcm.byteLength);
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.readUInt32LE(4)).toBe(36 + pcm.byteLength);
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.subarray(12, 16).toString("ascii")).toBe("fmt ");
    expect(wav.readUInt16LE(20)).toBe(1);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(24)).toBe(24_000);
    expect(wav.readUInt32LE(28)).toBe(48_000);
    expect(wav.readUInt16LE(32)).toBe(2);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.subarray(36, 40).toString("ascii")).toBe("data");
    expect(wav.readUInt32LE(40)).toBe(pcm.byteLength);
    expect(wav.subarray(44).equals(pcm)).toBe(true);

    // Big-endian PCM bytes are swapped to little-endian for WAV.
    const swapped = wrapPcmAsWav(Buffer.from([0x12, 0x34, 0x56, 0x78]), { bigEndian: true });
    expect(swapped.subarray(44)).toEqual(Buffer.from([0x34, 0x12, 0x78, 0x56]));
  });

  it("generates multi-speaker TTS over v1beta and wraps PCM response as WAV", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "nested", "dialogue.wav");
    const rawPcm = Buffer.from([0x10, 0x00, 0x20, 0x00, 0x30, 0x00, 0x40, 0x00]);
    let capturedUrl = "";
    let capturedHeaders: Headers | undefined;
    let capturedBody: Record<string, unknown> | undefined;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = new Headers(init?.headers);
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: "audio/L16;codec=pcm;rate=24000;channels=1",
                    data: rawPcm.toString("base64"),
                  },
                },
              ],
            },
          },
        ],
      });
    }) as unknown as typeof fetch;

    const script = "Host: [positive] Welcome! [laugh]\nGuest: [panicked] We forgot the demo!";
    const result = await generateGeminiTts(
      {
        script,
        model: "gemini-3.8-flash-tts",
        language: "tr-TR",
        speakers: [
          { name: "Host", voice: "Kore" },
          { name: "Guest", voice: "Puck" },
        ],
        outputPath,
      },
      { apiKey: "secret-key", fetchImpl },
    );

    expect(capturedUrl).toBe(
      `${GEMINI_V1BETA_BASE_URL}/models/gemini-3.8-flash-tts:generateContent`,
    );
    expect(capturedHeaders?.get("x-goog-api-key")).toBe("secret-key");
    const genConfig = capturedBody?.generationConfig as Record<string, unknown>;
    expect(genConfig.responseModalities).toEqual(["AUDIO"]);
    const speechConfig = genConfig.speechConfig as Record<string, unknown>;
    expect(speechConfig.languageCode).toBe("tr-TR");
    expect(speechConfig.multiSpeakerVoiceConfig).toEqual({
      speakerVoiceConfigs: [
        { speaker: "Host", voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } },
        { speaker: "Guest", voiceConfig: { prebuiltVoiceConfig: { voiceName: "Puck" } } },
      ],
    });
    expect(JSON.stringify(capturedBody?.contents)).toContain("[laugh]");
    expect(JSON.stringify(capturedBody?.contents)).toContain("[panicked]");

    expect(result).toEqual({
      path: outputPath,
      mimeType: "audio/wav",
      bytes: 44 + rawPcm.byteLength,
      model: "gemini-3.8-flash-tts",
      speakerCount: 2,
    });
    const written = await readFile(outputPath);
    expect(written.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(written.subarray(44).equals(rawPcm)).toBe(true);
  });

  it("writes MP3 TTS audio directly without WAV wrapping", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "voice.mp3");
    const fakeMp3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]);
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: "audio/mpeg",
                    data: fakeMp3.toString("base64"),
                  },
                },
              ],
            },
          },
        ],
      }),
    ) as unknown as typeof fetch;

    const result = await generateGeminiTts(
      {
        script: "Hello world",
        model: "gemini-2.5-flash-tts",
        speakers: [{ name: "Narrator", voice: "Aoede" }],
        format: "mp3",
        outputPath,
      },
      { apiKey: "test-key", fetchImpl },
    );

    expect(result.mimeType).toBe("audio/mpeg");
    expect(result.bytes).toBe(fakeMp3.byteLength);
    expect(result.speakerCount).toBe(1);
    expect((await readFile(outputPath)).equals(fakeMp3)).toBe(true);
  });

  it("calls pinned v1beta interactions endpoint for Lyria 4 with previousInteractionId", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "track.wav");
    const fakeWav = Buffer.from("RIFFxxxxWAVEfmt ", "ascii");
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> | undefined;

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        id: "int_turn_2",
        outputs: [
          {
            type: "audio",
            mime_type: "audio/wav",
            data: fakeWav.toString("base64"),
          },
        ],
      });
    }) as unknown as typeof fetch;

    const result = await generateLyriaApi(
      {
        prompt: "Swap the drums in the chorus for punchy live acoustic drums",
        model: "lyria-4",
        durationSec: 90,
        negativePrompt: "vocals, distortion",
        seed: 42,
        previousInteractionId: "int_turn_1",
        format: "wav",
        outputPath,
      },
      { apiKey: "test-key", fetchImpl },
    );

    expect(capturedUrl).toBe(`${GEMINI_V1BETA_BASE_URL}/interactions`);
    expect(capturedBody?.model).toBe("lyria-4");
    expect(capturedBody?.previous_interaction_id).toBe("int_turn_1");
    expect(capturedBody?.generation_config).toEqual({
      duration_seconds: 90,
      negative_prompt: "vocals, distortion",
      seed: 42,
      audio_mime_type: "audio/wav",
    });
    expect(result).toEqual({
      path: outputPath,
      mimeType: "audio/wav",
      bytes: fakeWav.byteLength,
      model: "lyria-4",
      interactionId: "int_turn_2",
    });
    expect((await readFile(outputPath)).equals(fakeWav)).toBe(true);
  });

  it("polls long-running Omni video operation until completion and writes MP4", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "scene.mp4");
    const fakeMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    const calls: { url: string; method: string }[] = [];

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (calls.length === 1) {
        return jsonResponse({
          name: "models/gemini-omni-1.2-flash/operations/op-123",
          done: false,
        });
      }
      if (calls.length === 2) {
        return jsonResponse({
          name: "models/gemini-omni-1.2-flash/operations/op-123",
          done: false,
        });
      }
      if (calls.length === 3) {
        return jsonResponse({
          name: "models/gemini-omni-1.2-flash/operations/op-123",
          done: true,
          response: {
            generateVideoResponse: {
              generatedSamples: [
                {
                  video: {
                    uri: "https://generativelanguage.googleapis.com/v1beta/files/vid-123:download",
                    mimeType: "video/mp4",
                  },
                },
              ],
            },
          },
        });
      }
      return new Response(fakeMp4, {
        status: 200,
        headers: { "content-type": "video/mp4" },
      });
    }) as unknown as typeof fetch;

    const result = await generateOmniVideoApi(
      {
        prompt: "Aerial sunset over Istanbul Bosphorus",
        aspectRatio: "9:16",
        durationSec: 8,
        nativeAudio: true,
        outputPath,
      },
      { apiKey: "test-key", fetchImpl, pollIntervalMs: 1 },
    );

    expect(calls).toEqual([
      {
        url: `${GEMINI_V1BETA_BASE_URL}/models/gemini-omni-1.2-flash:predictLongRunning`,
        method: "POST",
      },
      {
        url: `${GEMINI_V1BETA_BASE_URL}/models/gemini-omni-1.2-flash/operations/op-123`,
        method: "GET",
      },
      {
        url: `${GEMINI_V1BETA_BASE_URL}/models/gemini-omni-1.2-flash/operations/op-123`,
        method: "GET",
      },
      {
        url: "https://generativelanguage.googleapis.com/v1beta/files/vid-123:download",
        method: "GET",
      },
    ]);
    expect(result).toEqual({
      path: outputPath,
      mimeType: "video/mp4",
      bytes: fakeMp4.byteLength,
      model: "gemini-omni-1.2-flash",
    });
    expect((await readFile(outputPath)).equals(fakeMp4)).toBe(true);
  });

  it("handles HTTP errors, safety refusals, and polling deadlines cleanly", async () => {
    const dir = await makeTempDir();
    const out = join(dir, "fail.wav");

    // HTTP error
    const errorFetch = vi.fn(async () =>
      jsonResponse({ error: { status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }, 429),
    ) as unknown as typeof fetch;
    await expect(
      generateGeminiTts({ script: "Hi", outputPath: out }, { apiKey: "k", fetchImpl: errorFetch }),
    ).rejects.toThrow(/HTTP 429.*RESOURCE_EXHAUSTED.*Quota exceeded/);

    // Safety refusal via promptFeedback
    const refusedFetch = vi.fn(async () =>
      jsonResponse({ promptFeedback: { blockReason: "SAFETY" } }),
    ) as unknown as typeof fetch;
    await expect(
      generateGeminiTts(
        { script: "Hi", outputPath: out },
        { apiKey: "k", fetchImpl: refusedFetch },
      ),
    ).rejects.toThrow(/blocked by Gemini API: SAFETY/);

    // Safety refusal via RAI filter on Omni video
    const raiFetch = vi.fn(async () =>
      jsonResponse({
        done: true,
        response: {
          generateVideoResponse: {
            raiMediaFilteredReasons: ["Prompt violated policy"],
          },
        },
      }),
    ) as unknown as typeof fetch;
    await expect(
      generateOmniVideoApi(
        { prompt: "test", outputPath: join(dir, "v.mp4") },
        { apiKey: "k", fetchImpl: raiFetch },
      ),
    ).rejects.toThrow(/filtered by Gemini safety policy/);

    // Polling timeout on stalled Omni video operation
    const stalledFetch = vi.fn(async () =>
      jsonResponse({ name: "models/gemini-omni-1.2-flash/operations/stalled", done: false }),
    ) as unknown as typeof fetch;
    await expect(
      generateOmniVideoApi(
        { prompt: "test", outputPath: join(dir, "timeout.mp4") },
        { apiKey: "k", fetchImpl: stalledFetch, pollIntervalMs: 15, timeoutMs: 25 },
      ),
    ).rejects.toThrow(/timed out/i);

    // Rejects untrusted download host
    const untrustedFetch = vi.fn(async () =>
      jsonResponse({
        done: true,
        response: {
          generateVideoResponse: {
            generatedSamples: [{ video: { uri: "https://evil.example/video.mp4" } }],
          },
        },
      }),
    ) as unknown as typeof fetch;
    await expect(
      generateOmniVideoApi(
        { prompt: "test", outputPath: join(dir, "bad.mp4") },
        { apiKey: "k", fetchImpl: untrustedFetch },
      ),
    ).rejects.toThrow(/untrusted host/i);
  });
});
