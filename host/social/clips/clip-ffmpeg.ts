import type { ClipOptions } from "../../../src/features/social/model/publishingKit";
import { SOCIAL_FORMAT_PRESETS } from "../../studio/compose/ffmpeg-compose";
import type { ClipCommandRunner } from "./clip-process";

export const AUDIO_RATE = 16_000;
/** Below the 64 MiB a social upload may have, with room for the container. */
const TARGET_CLIP_BYTES = 58 * 1024 * 1024;
const AUDIO_BITS_PER_SECOND = 160_000;
const MAX_VIDEO_BITS_PER_SECOND = 8_000_000;

export const CLIP_FORMATS = {
  "9:16": SOCIAL_FORMAT_PRESETS.shorts_9_16,
  "1:1": SOCIAL_FORMAT_PRESETS.square_1_1,
  "16:9": SOCIAL_FORMAT_PRESETS.youtube_16_9,
} as const satisfies Record<ClipOptions["aspectRatio"], { width: number; height: number }>;

const COMMON = ["-hide_banner", "-nostdin", "-loglevel", "error", "-y"];
/** The uploaded file is data: it may not make FFmpeg open addresses or other protocols. */
const LOCAL_ONLY = ["-protocol_whitelist", "file,pipe"];
const PROGRESS = ["-progress", "pipe:1", "-nostats"];

const NEEDED = ["libx264", "aac", "ass"];
/** Programs that have everything. Another answer is read again: the owner may install a full build. */
const complete = new Set<string>();

/** Refuses an FFmpeg build that cannot make a clip, before any work starts. */
export async function assertClipFfmpeg(
  file: string,
  run: ClipCommandRunner,
  options: { captions: boolean; cwd: string; signal: AbortSignal },
): Promise<void> {
  if (complete.has(file)) return;
  const found = new Set<string>();
  for (const list of ["-encoders", "-filters"])
    await run({
      file,
      args: ["-hide_banner", list],
      label: "The FFmpeg check",
      cwd: options.cwd,
      timeoutMs: 30_000,
      signal: options.signal,
      // " V....D libx264   description": the name is the second column of both lists.
      onLine: (line) => {
        const name = /^\s*[A-Z.|]{2,6}\s+([\w-]+)\s/.exec(line)?.[1];
        if (name) found.add(name);
      },
    });
  const absent = NEEDED.filter((name) => !found.has(name));
  if (!absent.length) complete.add(file);
  const missing = absent.filter((name) => options.captions || name !== "ass");
  if (missing.length)
    throw new Error(
      `The FFmpeg on this computer cannot make clips: ${missing.join(", ")} is missing. Install a full FFmpeg build, then try again.`,
    );
}

export function extractAudioArgs(source: string, output: string): string[] {
  return [
    ...COMMON,
    ...LOCAL_ONLY,
    "-i",
    source,
    "-map",
    "0:a:0",
    "-vn",
    // Keeps the video's clock: a late or broken audio start becomes silence, not a shift.
    "-af",
    "aresample=async=1:first_pts=0",
    "-ac",
    "1",
    "-ar",
    String(AUDIO_RATE),
    "-f",
    "s16le",
    ...PROGRESS,
    output,
  ];
}

/**
 * One pass: seek, crop to the shape, burn the captions, encode. `captions` is a plain file name in
 * the working directory, so no Windows drive letter or special character reaches the filter parser.
 */
export function renderClipArgs(input: {
  source: string;
  output: string;
  start: number;
  end: number;
  aspectRatio: ClipOptions["aspectRatio"];
  captions?: string;
}): string[] {
  if (input.captions && !/^[a-z0-9-]+\.ass$/.test(input.captions))
    throw new Error("Invalid caption file name.");
  const { width, height, fps } = CLIP_FORMATS[input.aspectRatio];
  const seconds = input.end - input.start;
  const bitrate = Math.floor(
    Math.min(MAX_VIDEO_BITS_PER_SECOND, (TARGET_CLIP_BYTES * 8) / seconds - AUDIO_BITS_PER_SECOND),
  );
  return [
    ...COMMON,
    ...LOCAL_ONLY,
    "-ss",
    input.start.toFixed(3),
    "-t",
    seconds.toFixed(3),
    "-i",
    input.source,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0",
    "-map_metadata",
    "-1",
    "-vf",
    [
      `scale=${width}:${height}:force_original_aspect_ratio=increase`,
      `crop=${width}:${height}`,
      "setsar=1",
      `fps=${fps}`,
      ...(input.captions ? [`ass=${input.captions}`] : []),
    ].join(","),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-maxrate",
    String(bitrate),
    "-bufsize",
    String(bitrate * 2),
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    String(AUDIO_BITS_PER_SECOND),
    "-ar",
    "48000",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    ...PROGRESS,
    input.output,
  ];
}

/** Images of a Studio job become JPEG when they are too large or not JPEG/PNG. */
export function compactImageArgs(source: string, output: string): string[] {
  return [
    ...COMMON,
    ...LOCAL_ONLY,
    "-i",
    source,
    "-frames:v",
    "1",
    "-vf",
    "scale=w='min(3840,iw)':h='min(3840,ih)':force_original_aspect_ratio=decrease",
    "-q:v",
    "3",
    output,
  ];
}

/** Seconds written so far, from one `-progress` line; undefined for every other line. */
export function progressSeconds(line: string): number | undefined {
  const value = /^out_time_us=(\d+)$/.exec(line)?.[1];
  return value === undefined ? undefined : Number(value) / 1_000_000;
}
