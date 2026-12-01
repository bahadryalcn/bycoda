// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args: { text: string }) => new ArrayBuffer(8)),
  reports: undefined as
    | undefined
    | { problem: (m: string) => void; notice: (m: string) => void; replaced: () => void },
  /** The waits of `start`, one per call. */
  starts: [] as Promise<void>[],
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: mock.invoke }));
vi.mock("./voiceOutputDevice", () => ({
  VoiceOutput: class {
    context = new AudioContext();
    gain = {};
    constructor(_muted: boolean, reports: typeof mock.reports) {
      mock.reports = {
        ...reports!,
        replaced: () => {
          reports!.replaced();
          this.context = new AudioContext();
        },
      };
    }
    start = async () => mock.starts.shift();
    close = () => this.context.close();
  },
}));
import { playRenderedSpeech } from "./systemSpeechRender";

type Source = {
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  onended?: (() => void) | null;
};
let sources: Source[];
let contexts: { currentTime: number }[];
const close = vi.fn(async () => {});

beforeEach(() => {
  sources = [];
  contexts = [];
  mock.starts = [];
  mock.invoke.mockClear();
  close.mockClear();
  vi.stubGlobal(
    "AudioContext",
    class {
      currentTime = 0;
      close = close;
      constructor() {
        contexts.push(this);
      }
      decodeAudioData = async () => ({ duration: 2 });
      createBufferSource = () => {
        const source = {
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: vi.fn(),
        };
        sources.push(source);
        return source;
      };
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const play = (text: string, mayStart?: () => boolean, abort = new AbortController()) =>
  playRenderedSpeech(text, "en", { signal: abort.signal, notice: vi.fn(), mayStart });

it("renders a long text in parts and plays them one after another", async () => {
  const text = "A long briefing sentence. ".repeat(200);
  const playing = await play(text);
  const parts = mock.invoke.mock.calls.map(([, args]) => args.text);
  expect(parts.join("")).toBe(text);
  expect(parts.every((part) => part.length <= 2_000)).toBe(true);
  expect(sources.map((source) => source.start.mock.calls[0]![0])).toEqual([0.05, 2.05, 4.05]);
  expect(close).not.toHaveBeenCalled();
  sources[2]!.onended!();
  await playing!.ended;
  expect(close).toHaveBeenCalledOnce();
});

it("starts no sound before the speaker is switched", async () => {
  let switched = () => {};
  mock.starts = [new Promise((resolve) => (switched = resolve))];
  const playing = play("Hello");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sources).toEqual([]);
  switched();
  expect(await playing).toBeDefined();
  expect(sources).toHaveLength(1);
});

it("continues from its position when the output is replaced, without an overlap", async () => {
  const playing = await play("A long briefing sentence. ".repeat(200));
  // The first part of 2 s and half of the second were played; each output starts at 0.05 s.
  contexts[0]!.currentTime = 3.05;
  mock.reports!.replaced();
  // The old sound stops at once, even if its output never closes.
  for (const source of sources.slice(0, 3)) {
    expect(source.stop).toHaveBeenCalledOnce();
    expect(source.disconnect).toHaveBeenCalledOnce();
    expect(source.onended ?? null).toBeNull();
  }
  await vi.waitFor(() => expect(sources).toHaveLength(5));
  expect(sources.slice(3).map((source) => source.start.mock.calls[0])).toEqual([
    [0.05, expect.closeTo(1)],
    [expect.closeTo(1.05), 0],
  ]);
  // A second replacement adds to the first position.
  contexts[1]!.currentTime = 1.55;
  mock.reports!.replaced();
  await vi.waitFor(() => expect(sources).toHaveLength(6));
  expect(sources[5]!.start.mock.calls[0]).toEqual([0.05, expect.closeTo(0.5)]);
  expect(close).not.toHaveBeenCalled();
  sources[5]!.onended!();
  await playing!.ended;
});

it.each(["before the wait", "during the wait"])(
  "does not continue when it may not start %s",
  async (when) => {
    let allowed = true;
    const playing = await play("Hello", () => allowed);
    let switched = () => {};
    mock.starts = [new Promise((resolve) => (switched = resolve))];
    if (when === "before the wait") allowed = false;
    mock.reports!.replaced();
    allowed = false;
    switched();
    await playing!.ended;
    expect(sources).toHaveLength(1);
    expect(sources[0]!.stop).toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  },
);

it("stops for its signal during a restart and after it", async () => {
  let switched = () => {};
  const waiting = new AbortController();
  const first = await play("Hello", undefined, waiting);
  mock.starts = [new Promise((resolve) => (switched = resolve))];
  mock.reports!.replaced();
  waiting.abort();
  switched();
  await first!.ended;
  expect(sources).toHaveLength(1);

  const restarted = new AbortController();
  const second = await play("Hello", undefined, restarted);
  mock.reports!.replaced();
  await vi.waitFor(() => expect(sources).toHaveLength(3));
  restarted.abort();
  await second!.ended;
  expect(sources[2]!.stop).toHaveBeenCalledOnce();
});

it("plays once when the output is replaced again during the restart", async () => {
  await play("Hello");
  let switched = () => {};
  const waiting = new Promise<void>((resolve) => (switched = resolve));
  mock.starts = [waiting, waiting];
  mock.reports!.replaced();
  mock.reports!.replaced();
  switched();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sources).toHaveLength(2);
});

it("gives up a render that never ends, so the caller can speak another way", async () => {
  vi.useFakeTimers();
  mock.invoke.mockImplementationOnce(() => new Promise(() => {}));
  const playing = play("Hello");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await playing).toBeUndefined();
  expect(sources).toEqual([]);
});

it("does not count as started when the speaker fails while it waits", async () => {
  let switched = () => {};
  mock.starts = [new Promise((resolve) => (switched = resolve))];
  const playing = play("Hello");
  await new Promise((resolve) => setTimeout(resolve, 0));
  mock.reports!.problem("Voice playback is suspended. Start voice again.");
  switched();
  await expect(playing).rejects.toThrow("Voice playback is suspended.");
  expect(sources).toEqual([]);
});

it("fails when it can no longer be heard, and only then", async () => {
  const playing = await play("Hello");
  mock.reports!.notice("Another speaker is used.");
  expect(close).not.toHaveBeenCalled();
  mock.reports!.problem("Voice playback is suspended. Start voice again.");
  await expect(playing!.ended).rejects.toThrow("Voice playback is suspended.");
  expect(close).toHaveBeenCalledOnce();
});

it("plays nothing when it cannot render, may not start or was aborted", async () => {
  mock.invoke.mockRejectedValueOnce(new Error("unsupported"));
  expect(await play("Hello")).toBeUndefined();
  expect(await play("Hello", () => false)).toBeUndefined();
  const abort = new AbortController();
  abort.abort();
  expect(await play("Hello", undefined, abort)).toBeUndefined();
  expect(sources).toEqual([]);

  const running = new AbortController();
  const playing = await play("Hello", undefined, running);
  running.abort();
  await playing!.ended;
  expect(close).toHaveBeenCalled();
});
