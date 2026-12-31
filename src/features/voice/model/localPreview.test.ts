import { afterEach, beforeEach, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
  start: vi.fn(),
  release: vi.fn(async () => {}),
  keepAlive: vi.fn(async () => ({ ready: true })),
  transcribe: vi.fn(),
  detectTurn: vi.fn(),
  cloudTranscribe: vi.fn(),
  setup: vi.fn(),
}));
vi.mock("./localVoiceClient", () => ({ localVoiceBackend: backend }));
import { LocalPreview } from "./localPreview";

const RATE = 16_000;
const settle = () => vi.advanceTimersByTimeAsync(0);
/** Speech of this length, copied only when it is long enough. */
const speech = (seconds: number) =>
  vi.fn((needed: number) =>
    RATE * seconds >= needed ? new Int16Array(RATE * seconds) : undefined,
  );

beforeEach(() => {
  vi.useFakeTimers();
  backend.start.mockResolvedValue({ lease: "preview" });
  backend.transcribe.mockResolvedValue({ text: " open the shop " });
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  backend.release.mockResolvedValue(undefined);
  backend.keepAlive.mockResolvedValue({ ready: true });
});

it("detects the end locally using only eight seconds and ignores an obsolete result", async () => {
  backend.start.mockResolvedValue({ lease: "preview", detectOnly: true });
  const ready = vi.fn();
  const preview = new LocalPreview({}, "tr", ready);
  await settle();
  expect(ready).toHaveBeenCalledOnce();
  const pending = Promise.withResolvers<{ complete: boolean }>();
  backend.detectTurn.mockReturnValueOnce(pending.promise);
  const audio = new Int16Array(RATE * 10);
  const first = preview.detect(RATE, audio);
  expect(await preview.detect(RATE, audio)).toBeUndefined();
  expect(backend.detectTurn).toHaveBeenCalledOnce();
  expect(atob(backend.detectTurn.mock.calls[0][1])).toHaveLength(RATE * 8 * 2);
  preview.next();
  pending.resolve({ complete: true });
  expect(await first).toBeUndefined();
  backend.detectTurn.mockResolvedValue({ complete: true });
  expect(await preview.detect(RATE, audio)).toBe(true);
  backend.detectTurn.mockResolvedValue({ complete: false });
  expect(await preview.detect(RATE, audio)).toBe(false);
  // A Host that answers without a verdict has no detector.
  backend.detectTurn.mockResolvedValue({ text: "", language: "tr" });
  expect(await preview.detect(RATE, audio)).toBeUndefined();
  expect(backend.transcribe).not.toHaveBeenCalled();
  preview.close();
});

it("sends a pause check behind a running caption and starts no caption until it answers", async () => {
  backend.start.mockResolvedValue({ lease: "preview", detectOnly: true });
  const preview = new LocalPreview({}, "en");
  await settle();
  const caption = Promise.withResolvers<{ text: string }>();
  const check = Promise.withResolvers<{ complete: boolean }>();
  backend.transcribe.mockReturnValueOnce(caption.promise);
  backend.detectTurn.mockReturnValueOnce(check.promise);
  preview.update(RATE, speech(1), vi.fn());
  const verdict = preview.detect(RATE, new Int16Array(RATE));
  expect(backend.detectTurn).toHaveBeenCalledOnce();
  caption.resolve({ text: "open" });
  await settle();
  preview.update(RATE, speech(3), vi.fn());
  expect(backend.transcribe).toHaveBeenCalledOnce();
  check.resolve({ complete: false });
  expect(await verdict).toBe(false);
  preview.update(RATE, speech(3), vi.fn());
  expect(backend.transcribe).toHaveBeenCalledTimes(2);
  preview.close();
});

it("does not probe an older host or let a detector error interrupt speech", async () => {
  const older = new LocalPreview({}, "en");
  await settle();
  expect(await older.detect(RATE, new Int16Array(RATE))).toBeUndefined();
  expect(backend.detectTurn).not.toHaveBeenCalled();
  older.close();
  backend.start.mockResolvedValue({ lease: "new", detectOnly: true });
  backend.detectTurn.mockRejectedValue(new Error("busy"));
  const preview = new LocalPreview({}, "en");
  await settle();
  expect(await preview.detect(RATE, new Int16Array(RATE))).toBeUndefined();
  // The failed check does not hold back later captions.
  preview.update(RATE, speech(1), vi.fn());
  expect(backend.transcribe).toHaveBeenCalledOnce();
  preview.close();
});

it("shows words from the installed recognizer and never uses a provider or setup", async () => {
  const preview = new LocalPreview({ natural: false }, "en");
  expect(backend.start).toHaveBeenCalledExactlyOnceWith({ natural: false }, true);
  await settle();
  const show = vi.fn();
  preview.update(RATE, speech(0.5), show);
  expect(backend.transcribe).not.toHaveBeenCalled();
  preview.update(RATE, speech(1), show);
  preview.update(RATE, speech(3), show);
  await settle();
  // One recognition at a time.
  expect(backend.transcribe).toHaveBeenCalledExactlyOnceWith("preview", expect.any(String), "en");
  expect(show.mock.calls).toEqual([["open the shop"]]);
  preview.close();
  preview.close();
  expect(backend.release).toHaveBeenCalledExactlyOnceWith("preview");
  expect(backend.cloudTranscribe).not.toHaveBeenCalled();
  expect(backend.setup).not.toHaveBeenCalled();
});

it("locks live words to the call's spoken language when explicitly chosen", async () => {
  const preview = new LocalPreview({}, "es", undefined, "es");
  await settle();
  preview.update(RATE, speech(1), vi.fn());
  await settle();
  expect(backend.transcribe).toHaveBeenCalledExactlyOnceWith(
    "preview",
    expect.any(String),
    "es",
    "es",
  );
  preview.close();
});

it("drops words that arrive after their speech ended", async () => {
  const preview = new LocalPreview({}, undefined);
  await settle();
  const show = vi.fn();
  preview.update(RATE, speech(1), show);
  preview.next();
  await settle();
  expect(show).not.toHaveBeenCalled();
  preview.update(RATE, speech(1), show);
  preview.close();
  await settle();
  expect(show).not.toHaveBeenCalled();
});

it("stays silent when nothing is installed and releases a lease that arrives late", async () => {
  backend.start.mockRejectedValueOnce(new Error("Voice setup is incomplete"));
  const missing = new LocalPreview({}, "en");
  await settle();
  missing.update(RATE, speech(2), vi.fn());
  expect(backend.transcribe).not.toHaveBeenCalled();

  const closed = new LocalPreview({}, "en");
  closed.close();
  await settle();
  expect(backend.release).toHaveBeenCalledExactlyOnceWith("preview");
});

it("stops when the recognizer is gone", async () => {
  backend.keepAlive.mockRejectedValueOnce(new Error("expired"));
  const preview = new LocalPreview({}, "en");
  await vi.advanceTimersByTimeAsync(30_000);
  preview.update(RATE, speech(2), vi.fn());
  expect(backend.transcribe).not.toHaveBeenCalled();
});

it("tries a refused start again, with a limit", async () => {
  backend.start.mockRejectedValueOnce(new Error("in use"));
  const later = new LocalPreview({}, "en");
  await vi.advanceTimersByTimeAsync(1_000);
  later.update(RATE, speech(2), vi.fn());
  expect(backend.transcribe).toHaveBeenCalledOnce();
  later.close();
  backend.start.mockReset().mockRejectedValue(new Error("in use"));
  const refused = new LocalPreview({}, "en");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(backend.start).toHaveBeenCalledTimes(5);
  refused.close();
});

it("does not try again after it closes", async () => {
  backend.start.mockRejectedValue(new Error("in use"));
  const preview = new LocalPreview({}, "en");
  await settle();
  preview.close();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(backend.start).toHaveBeenCalledOnce();
});

it("skips previews longer than the Host audio limit and resumes on the next turn", async () => {
  const preview = new LocalPreview({}, "en");
  await settle();
  const show = vi.fn();
  preview.update(RATE, speech(26), show);
  expect(backend.transcribe).not.toHaveBeenCalled();
  preview.next();
  preview.update(RATE, speech(1.5), show);
  await settle();
  expect(backend.transcribe).toHaveBeenCalledOnce();
  expect(show).toHaveBeenCalledWith("open the shop");
  preview.close();
});
