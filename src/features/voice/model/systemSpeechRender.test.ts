// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args: { text: string }) => new ArrayBuffer(8)),
  reports: undefined as undefined | { problem: (m: string) => void; notice: (m: string) => void },
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: mock.invoke }));
vi.mock("./voiceOutputDevice", () => ({
  routeVoiceOutput: (_context: unknown, reports: typeof mock.reports) => {
    mock.reports = reports;
  },
}));
import { playRenderedSpeech } from "./systemSpeechRender";

type Source = { start: ReturnType<typeof vi.fn>; onended?: () => void };
let sources: Source[];
const close = vi.fn(async () => {});

beforeEach(() => {
  sources = [];
  mock.invoke.mockClear();
  close.mockClear();
  vi.stubGlobal(
    "AudioContext",
    class {
      currentTime = 0;
      destination = {};
      resume = async () => {};
      close = close;
      decodeAudioData = async () => ({ duration: 2 });
      createBufferSource = () => {
        const source = { connect: vi.fn(), start: vi.fn() };
        sources.push(source);
        return source;
      };
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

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
  sources.at(-1)!.onended!();
  await playing!.ended;
  expect(close).toHaveBeenCalledOnce();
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
