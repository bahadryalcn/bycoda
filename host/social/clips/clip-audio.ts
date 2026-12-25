import { open } from "node:fs/promises";
import type { TranscriptPiece } from "./clip-segments";
import { AUDIO_RATE } from "./clip-ffmpeg";

const FRAME_SAMPLES = 480;
export const FRAME_SECONDS = FRAME_SAMPLES / AUDIO_RATE;
const FRAMES_PER_READ = 512;
const frames = (seconds: number) => Math.round(seconds / FRAME_SECONDS);

const MIN_WINDOW = frames(3.5);
const MAX_WINDOW = frames(9);
const PAUSE = frames(0.3);
/** A silence this long ends a window early, so no caption spans it. */
const LONG_PAUSE = frames(1.2);
const PAD = frames(0.12);
const MIN_VOICED = frames(0.2);

/** One stretch of speech, in seconds. */
export type SpeechWindow = { start: number; end: number };
/** Recognizes 16 kHz mono 16-bit audio. Text only: the window supplies the time. */
export type ClipTranscriber = {
  /** Requests that may run at once. */
  parallel: number;
  transcribe(pcm: Buffer, signal: AbortSignal): Promise<string>;
  close(): void;
};

/** Loudness per 30 ms frame in dBFS, read in small blocks so the Host keeps answering. */
export async function readLevels(path: string, signal: AbortSignal): Promise<Float32Array> {
  const file = await open(path, "r");
  try {
    const total = Math.floor((await file.stat()).size / 2 / FRAME_SAMPLES);
    const levels = new Float32Array(total);
    const buffer = Buffer.alloc(FRAMES_PER_READ * FRAME_SAMPLES * 2);
    for (let frame = 0; frame < total;) {
      signal.throwIfAborted();
      const wanted = Math.min(FRAMES_PER_READ, total - frame) * FRAME_SAMPLES * 2;
      const { bytesRead } = await file.read(buffer, 0, wanted, frame * FRAME_SAMPLES * 2);
      const count = Math.floor(bytesRead / 2 / FRAME_SAMPLES);
      if (!count) throw new Error("The extracted audio ended early.");
      for (let index = 0; index < count; index++) {
        let squares = 0;
        for (let sample = 0; sample < FRAME_SAMPLES; sample++)
          squares += buffer.readInt16LE((index * FRAME_SAMPLES + sample) * 2) ** 2;
        levels[frame + index] =
          10 * Math.log10(Math.max(1e-10, squares / FRAME_SAMPLES / 32768 ** 2));
      }
      frame += count;
    }
    return levels;
  } finally {
    await file.close();
  }
}

/**
 * Cuts the audio at pauses into windows of a few seconds. No speech engine here returns
 * timestamps, so the window a text came from is its time. Speech without a pause is cut at its
 * quietest moment. Windows never overlap, so no word is recognized twice.
 */
export function speechWindows(levels: Float32Array): SpeechWindow[] {
  const total = levels.length;
  if (!total) return [];
  const sorted = levels.slice().sort();
  const quiet = sorted[Math.floor(total * 0.1)];
  const loud = sorted[Math.min(total - 1, Math.floor(total * 0.95))];
  if (loud < -55) return [];
  // Steady background sound has no quiet frames; the second bound keeps its speech.
  const threshold = Math.min(Math.max(-55, quiet + Math.max(6, (loud - quiet) * 0.3)), loud - 10);
  const windows: SpeechWindow[] = [];
  let previousEnd = 0;
  let frame = 0;
  while (frame < total) {
    if (levels[frame] < threshold) {
      frame++;
      continue;
    }
    const first = frame;
    const limit = Math.min(total, first + MAX_WINDOW);
    let last = first;
    let silent = 0;
    let voiced = 0;
    let paused = limit === total;
    for (frame = first; frame < limit; frame++) {
      if (levels[frame] >= threshold) {
        last = frame;
        silent = 0;
        voiced++;
      } else if (++silent >= LONG_PAUSE || (silent >= PAUSE && frame - first >= MIN_WINDOW)) {
        paused = true;
        break;
      }
    }
    let end = last + 1;
    if (paused) end = Math.min(total, end + PAD);
    else frame = end = quietestFrame(levels, first + MIN_WINDOW, limit);
    const start = Math.max(previousEnd, first - PAD);
    if (voiced < MIN_VOICED) continue;
    windows.push({ start: start * FRAME_SECONDS, end: end * FRAME_SECONDS });
    previousEnd = end;
    frame = Math.max(frame, end);
  }
  return windows;
}

function quietestFrame(levels: Float32Array, from: number, to: number): number {
  let best = to;
  let level = Infinity;
  for (let frame = from + 2; frame < to - 2; frame++) {
    const mean =
      levels[frame - 2] + levels[frame - 1] + levels[frame] + levels[frame + 1] + levels[frame + 2];
    if (mean < level) {
      level = mean;
      best = frame;
    }
  }
  return best;
}

const RETRY_DELAYS_MS = [1_000, 4_000];
/** Engine messages a later attempt can fix. Any other (no sign-in, no quota) ends the job at once. */
const TRANSIENT =
  /busy|rate limited|timed out|could not be reached|is unavailable|recognition failed|disconnected|expired/i;
/** A single unreadable window is skipped; this many in a row mean the engine does not work. */
const MAX_FAILURES_IN_A_ROW = 3;

/** Recognizes every window and keeps the ones with words, in time order. */
export async function transcribeWindows(input: {
  audio: string;
  windows: SpeechWindow[];
  transcriber: ClipTranscriber;
  signal: AbortSignal;
  onProgress: (share: number) => void;
  retryDelaysMs?: number[];
}): Promise<TranscriptPiece[]> {
  const { windows, transcriber, signal } = input;
  const delays = input.retryDelaysMs ?? RETRY_DELAYS_MS;
  const texts: string[] = [];
  let next = 0;
  let done = 0;
  let failures = 0;
  let stop = false;
  const file = await open(input.audio, "r");
  const recognize = async ({ start, end }: SpeechWindow) => {
    const from = Math.round(start * AUDIO_RATE) * 2;
    const pcm = Buffer.alloc(Math.round(end * AUDIO_RATE) * 2 - from);
    const { bytesRead } = await file.read(pcm, 0, pcm.length, from);
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        const text = await transcriber.transcribe(pcm.subarray(0, bytesRead), signal);
        failures = 0;
        return text.replace(/\s+/g, " ").trim();
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof Error && TRANSIENT.test(error.message))) throw error;
        if (attempt < delays.length) {
          await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
          continue;
        }
        if (++failures >= MAX_FAILURES_IN_A_ROW || windows.length < MAX_FAILURES_IN_A_ROW)
          throw error;
        return "";
      }
    }
  };
  const worker = async () => {
    while (!stop && next < windows.length) {
      const index = next++;
      try {
        texts[index] = await recognize(windows[index]);
      } catch (error) {
        stop = true;
        throw error;
      }
      input.onProgress(++done / windows.length);
    }
  };
  try {
    const workers = await Promise.allSettled(
      Array.from({ length: Math.max(1, transcriber.parallel) }, worker),
    );
    const failed = workers.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  } finally {
    await file.close();
  }
  return windows.flatMap((window, index) =>
    texts[index] ? [{ ...window, text: texts[index] }] : [],
  );
}
