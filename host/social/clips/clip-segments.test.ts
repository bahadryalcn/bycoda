import { describe, expect, it } from "vitest";
import { FRAME_SECONDS, speechWindows, transcribeWindows } from "./clip-audio";
import { assDocument, assText, clipCaptions } from "./clip-captions";
import { renderClipArgs } from "./clip-ffmpeg";
import {
  assertSegments,
  parseSegments,
  pickSegments,
  segmentPrompt,
  speechDenseSegments,
  transcriptParts,
  type TranscriptPiece,
} from "./clip-segments";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Ten lines of six seconds, one every ten seconds. */
const pieces: TranscriptPiece[] = Array.from({ length: 10 }, (_, index) => ({
  start: index * 10,
  end: index * 10 + 6,
  text: `Line ${index} says something`,
}));
const options = { count: 3, maxSeconds: 30 };
const answer = (clips: unknown) => JSON.stringify({ clips });

describe("clip selection", () => {
  it("drops choices outside the video and shortens the ones that are too long", () => {
    const parsed = parseSegments(
      `Here you go:\n${answer([
        { from: 0, to: 9, title: "Everything", score: 90 },
        { from: 8, to: 10, title: "Past the end" },
        { from: -1, to: 2 },
        { from: 5, to: 4 },
        { from: 1.5, to: 3 },
        { from: "1", to: 2 },
        null,
        { from: 4, to: 5, title: "a\u0000b\n{c}", score: 1e9 },
      ])}`,
      pieces,
      options,
    );
    expect(parsed).toEqual([
      // Lines 0 to 2 end at 26 s; line 3 would end at 36 s.
      { start: 0, end: 26, title: "Everything", score: 90 },
      { start: 40, end: 56, title: "a b {c}", score: 100 },
    ]);
  });

  it("refuses a choice shorter than a clip and an answer without clips", () => {
    const short = [{ start: 0, end: 2, text: "Hi" }];
    expect(parseSegments(answer([{ from: 0, to: 0 }]), short, options)).toEqual([]);
    expect(() => parseSegments("I cannot do that.", pieces, options)).toThrow();
    expect(() => parseSegments('{"clips":"none"}', pieces, options)).toThrow("no clips");
  });

  it("keeps the best segments that do not overlap, in time order", () => {
    const at = (start: number, end: number, score: number) => ({ start, end, title: "", score });
    const picked = pickSegments(
      [at(50, 60, 40), at(0, 20, 70), at(10, 30, 99), at(30, 45, 60), at(70, 80, 10)],
      3,
    );
    expect(picked.map(({ start }) => start)).toEqual([10, 30, 50]);
  });

  it("chooses speech-dense parts without a model, always the same way", () => {
    const dense = pieces.map((piece, index) =>
      index === 5 ? { ...piece, text: "word ".repeat(60) } : piece,
    );
    const chosen = speechDenseSegments(dense, { count: 2, maxSeconds: 20 }, 100);
    expect(chosen).toEqual(speechDenseSegments(dense, { count: 2, maxSeconds: 20 }, 100));
    expect(chosen).toHaveLength(2);
    expect(chosen[1].start).toBe(50);
    expect(() => assertSegments(chosen, { count: 2, maxSeconds: 20 }, 100)).not.toThrow();
  });

  it("refuses overlapping, reversed, overlong and out-of-range times before rendering", () => {
    const check = (...segments: [number, number][]) =>
      assertSegments(
        segments.map(([start, end]) => ({ start, end, title: "" })),
        options,
        100,
      );
    expect(check([0, 20], [20, 50])).toHaveLength(2);
    for (const bad of [
      [
        [0, 20],
        [19, 40],
      ],
      [[30, 20]],
      [[0, 31]],
      [[90, 110]],
      [[0, Number.NaN]],
      [[-1, 10]],
    ] as [number, number][][])
      expect(() => check(...bad)).toThrow("invalid");
  });

  it("splits a long transcript and keeps the line numbers of the whole", () => {
    const parts = transcriptParts(pieces, 200);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flatMap((part) => part.pieces)).toEqual(pieces);
    const second = segmentPrompt(parts[1], options);
    expect(second).toContain(`{"line":${parts[1].offset},`);
  });
});

describe("speech windows", () => {
  const level = (seconds: number, value: number) =>
    Array.from({ length: Math.round(seconds / FRAME_SECONDS) }, () => value);

  it("cuts at pauses, never overlaps and covers all speech", () => {
    const levels = Float32Array.from([
      ...level(2, -70),
      ...level(5, -20),
      ...level(0.6, -70),
      ...level(5, -20),
      ...level(3, -70),
      ...level(1, -20),
      ...level(2, -70),
    ]);
    const windows = speechWindows(levels);
    // Speech starts at 2, 7.6 and 15.6 s; a short lead-in stays in front of it.
    expect(windows.map(({ start }) => Math.floor(start))).toEqual([1, 7, 15]);
    windows.reduce((previous, window) => {
      expect(window.start).toBeGreaterThanOrEqual(previous);
      return window.end;
    }, 0);
  });

  it("still cuts speech over steady music, and finds nothing in silence", () => {
    const windows = speechWindows(Float32Array.from(level(60, -18)));
    expect(windows.length).toBeGreaterThan(5);
    expect(Math.max(...windows.map(({ start, end }) => end - start))).toBeLessThan(10);
    expect(speechWindows(Float32Array.from(level(60, -80)))).toEqual([]);
  });

  it("skips one unreadable window but reports an engine that never works", async () => {
    const folder = await mkdtemp(join(tmpdir(), "bycoda-clip-audio-"));
    try {
      const audio = join(folder, "audio.pcm");
      await writeFile(audio, Buffer.alloc(16_000 * 2 * 6));
      const windows = [0, 1, 2, 3, 4].map((start) => ({ start, end: start + 1 }));
      const listen = (fail: (call: number) => boolean, message = "The recognition failed.") => {
        let call = 0;
        return transcribeWindows({
          audio,
          windows,
          signal: new AbortController().signal,
          onProgress: () => undefined,
          retryDelaysMs: [],
          transcriber: {
            parallel: 1,
            close: () => undefined,
            transcribe: async (pcm) => {
              expect(pcm.length).toBe(32_000);
              if (fail(call++)) throw new Error(message);
              return `text ${call}`;
            },
          },
        });
      };
      expect((await listen((call) => call === 1)).map(({ start }) => start)).toEqual([0, 2, 3, 4]);
      await expect(listen(() => true)).rejects.toThrow("The recognition failed.");
      // Nothing to wait for: the owner has to act first.
      await expect(listen((call) => call === 1, "Not signed in.")).rejects.toThrow(
        "Not signed in.",
      );
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe("captions", () => {
  it("cannot be turned into style commands or extra lines by the spoken text", () => {
    expect(assText("{\\pos(1,1)}Hi\\N\r\nDialogue: 0,x, there")).toBe(
      "(/pos(1,1))Hi/N Dialogue: 0,x, there",
    );
    const document = assDocument([{ start: 1, end: 62.5, text: "a, b\n{\\b1}c" }], "9:16");
    const dialogue = document.split("\n").filter((line) => line.startsWith("Dialogue:"));
    expect(dialogue).toEqual(["Dialogue: 0,0:00:01.00,0:01:02.50,Caption,,0,0,0,,a, b (/b1)c"]);
    expect(document).toContain("PlayResX: 1080\nPlayResY: 1920");
  });

  it("times captions from the clip's start and leaves out speech outside it", () => {
    const cues = clipCaptions(
      [
        { start: 0, end: 5, text: "before" },
        { start: 10, end: 20, text: "one two three four five six seven eight nine ten eleven" },
        { start: 30, end: 35, text: "after" },
      ],
      { start: 10, end: 20 },
      "9:16",
    );
    expect(cues.map(({ text }) => text).join(" ")).toBe(
      "one two three four five six seven eight nine ten eleven",
    );
    expect(cues[0].start).toBe(0);
    expect(cues.at(-1)!.end).toBeCloseTo(10);
    expect(cues.every((cue, index) => !index || cue.start >= cues[index - 1].end - 1e-9)).toBe(
      true,
    );
  });

  it("splits text without spaces between characters", () => {
    const text = "素晴らしい".repeat(20);
    const cues = clipCaptions([{ start: 0, end: 20, text }], { start: 0, end: 20 }, "9:16");
    expect(cues.length).toBeGreaterThan(1);
    expect(cues.map((cue) => cue.text).join("")).toBe(text);
  });

  it("never puts a path in the filter", () => {
    const input = { source: "C:\\a b\\x", output: "C:\\o'ut.mp4", start: 1, end: 31 };
    const args = renderClipArgs({ ...input, aspectRatio: "9:16", captions: "captions-0.ass" });
    expect(args[args.indexOf("-vf") + 1]).toMatch(/,ass=captions-0\.ass$/);
    expect(() => renderClipArgs({ ...input, aspectRatio: "9:16", captions: "C:\\x.ass" })).toThrow(
      "caption file",
    );
  });
});
