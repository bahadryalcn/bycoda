import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
const launch = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("../execution/spawn-worker", () => ({ spawnOffMainThread: launch.spawn }));
import { VoiceSpeechService } from "./voice-speech";
let service: VoiceSpeechService;
afterEach(() => {
  service?.close();
  vi.useRealTimers();
  vi.clearAllMocks();
});
it("ends a silent worker and ignores audio arriving after its deadline", async () => {
  vi.useFakeTimers();
  const child = worker();
  service = new VoiceSpeechService();
  const loading = service.start({ python: "python", ttsPath: "models" });
  child.stdout.write('{"ready":true}\n');
  await loading;
  const { id } = service.speak("one", "Merhaba");
  await vi.advanceTimersByTimeAsync(30_001);
  child.stdout.write(JSON.stringify({ id, audio: "AAAA", sampleRate: 48000 }) + "\n");
  expect(await service.next("one", id)).toEqual({
    done: true,
    error: "Speech playback timed out. Try again.",
  });
  await expect(service.next("one", id)).rejects.toThrow("expired");
});
function worker() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  launch.spawn.mockReturnValue(child);
  return child;
}
it("settles cancelled queued speech and ignores late messages from that worker", async () => {
  vi.useFakeTimers();
  const first = worker();
  service = new VoiceSpeechService();
  const stopped = service.start({ python: "python" }).catch(String);
  service.close();
  const next = worker();
  const replacement = service.start({ python: "python" });
  first.emit("close", null, "SIGTERM");
  expect(vi.getTimerCount()).toBe(1);
  await expect(stopped).resolves.toContain(
    "Natural voice disconnected. Check voice setup in Voice settings.",
  );
  first.stdout.write('{"error":"late failure"}\n');
  next.stdout.write('{"ready":true}\n');
  await replacement;
  expect(next.kill).not.toHaveBeenCalled();
  expect(service.started).toBe(true);
});

it("streams PCM only to the owning lease and cancels a waiting reader on release", async () => {
  const child = worker();
  service = new VoiceSpeechService();
  const loading = service.start({ python: "python", ttsPath: "models" });
  child.stdout.write(JSON.stringify({ ready: true }) + "\n");
  await loading;
  const { id } = service.speak("one", "Merhaba");
  await expect(service.next("two", id)).rejects.toThrow("expired");
  expect(() => service.speak("two", "Hello")).toThrow("another window");
  const next = service.next("one", id);
  child.stdout.write(JSON.stringify({ id, audio: "AAAA", sampleRate: 48000 }) + "\n");
  expect(await next).toEqual({ audio: "AAAA", sampleRate: 48000 });
  const waiting = service.next("one", id);
  service.release("one");
  expect(await waiting).toEqual({ done: true });
  await expect(service.next("one", id)).rejects.toThrow("expired");
  expect(launch.spawn.mock.calls[0][2].windowsHide).toBe(true);
});
it("bounds generated text and fails pending readers when the worker exits", async () => {
  const child = worker();
  service = new VoiceSpeechService();
  const loading = service.start({ python: "python", ttsPath: "models" });
  child.stdout.write('{"ready":true}\n');
  await loading;
  expect(() => service.speak("one", "x".repeat(701))).toThrow("Invalid speech");
  const { id } = service.speak("one", "Merhaba");
  const next = service.next("one", id);
  child.emit("exit", 1);
  expect(await next).toEqual({ done: true, error: "Local voice disconnected." });
});

it("speaks through ElevenLabs without a Python worker and requires a stored key", async () => {
  service = new VoiceSpeechService({ cloudKey: async () => undefined });
  await expect(service.start({ natural: true, engine: "elevenlabs" })).rejects.toThrow(
    "Add your ElevenLabs API key in Voice settings.",
  );
  const request = vi.fn(
    async (_url: unknown, _init?: RequestInit) =>
      new Response(new Uint8Array(48000 + 10), { status: 200 }),
  );
  service = new VoiceSpeechService({
    cloudKey: async () => "key",
    request: request as unknown as typeof fetch,
  });
  await service.start({ natural: true, engine: "elevenlabs", voiceId: "Voice123" });
  expect(launch.spawn).not.toHaveBeenCalled();
  const { id } = service.speak("one", "Merhaba", "tr");
  expect(String(request.mock.calls[0][0])).toContain("/Voice123/stream");
  expect(await service.next("one", id)).toMatchObject({ sampleRate: 24000 });
  expect(await service.next("one", id)).toMatchObject({ sampleRate: 24000 });
  const last = await service.next("one", id);
  expect(Buffer.from(last.audio!, "base64")).toHaveLength(10);
  expect(await service.next("one", id)).toEqual({ done: true });
  // A newer utterance from the same owner aborts the previous stream.
  service.speak("one", "Bir");
  service.speak("one", "İki");
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(request.mock.calls[2][1]?.signal?.aborted).toBe(false);
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
it("stops a slow local consumer with an explicit error instead of a silent expiry", async () => {
  const child = worker();
  service = new VoiceSpeechService();
  const loading = service.start({ python: "python", ttsPath: "models" });
  child.stdout.write('{"ready":true}\n');
  await loading;
  const { id } = service.speak("one", "Merhaba");
  const write = vi.spyOn(child.stdin, "write");
  for (let i = 0; i < 411; i++)
    child.stdout.write(JSON.stringify({ id, audio: "AAAA", sampleRate: 48000 }) + "\n");
  await flush();
  expect(write).toHaveBeenCalledWith(JSON.stringify({ cancel: id }) + "\n");
  // Queued audio is dropped: the reader sees the reason, never a stale chunk.
  expect(await service.next("one", id)).toEqual({
    done: true,
    error: "Speech playback fell behind and was stopped. Try again.",
  });
  await expect(service.next("one", id)).rejects.toThrow("expired");
});

it("bounds queued audio by size, not only by chunk count", async () => {
  const child = worker();
  service = new VoiceSpeechService();
  const loading = service.start({ python: "python", ttsPath: "models" });
  child.stdout.write('{"ready":true}\n');
  await loading;
  const { id } = service.speak("one", "Merhaba");
  // Each line stays under the per-line limit, but 40 of them exceed the audio budget.
  const audio = "A".repeat(262_000);
  for (let i = 0; i < 40; i++)
    child.stdout.write(JSON.stringify({ id, audio, sampleRate: 48000 }) + "\n");
  await flush();
  expect(await service.next("one", id)).toEqual({
    done: true,
    error: "Speech playback fell behind and was stopped. Try again.",
  });
});

it("reports ElevenLabs failures as a final chunk without leaking details", async () => {
  service = new VoiceSpeechService({
    cloudKey: async () => "key",
    request: (async () => new Response("quota for key", { status: 402 })) as typeof fetch,
  });
  await service.start({ natural: true, engine: "elevenlabs" });
  const { id } = service.speak("one", "Merhaba");
  expect(await service.next("one", id)).toEqual({
    done: true,
    error: "ElevenLabs has no credits left for this account.",
  });

  service.close();
  service = new VoiceSpeechService({
    cloudKey: async () => "key",
    request: (async () => new Response("unauthorized", { status: 401 })) as typeof fetch,
  });
  await service.start({ natural: true, engine: "elevenlabs" });
  const rejected = service.speak("one", "Merhaba");
  expect(await service.next("one", rejected.id)).toEqual({
    done: true,
    error: "ElevenLabs rejected the API key. Update it in Voice settings.",
  });
});

it.each(["done", "error", "overflow"] as const)(
  "unblocks another lease once synthesis ends (%s), lets the owner drain before expiry, and expires stale reads",
  async (outcome) => {
    vi.useFakeTimers();
    const child = worker();
    service = new VoiceSpeechService();
    const loading = service.start({ python: "python", ttsPath: "models" });
    child.stdout.write('{"ready":true}\n');
    await loading;

    const first = service.speak("lease-a", "Merhaba");
    // While lease-a is actively synthesizing, lease-b is still blocked.
    expect(() => service.speak("lease-b", "Hello")).toThrow("another window");

    if (outcome === "done") {
      child.stdout.write(JSON.stringify({ id: first.id, audio: "AAAA", sampleRate: 48000 }) + "\n");
      child.stdout.write(JSON.stringify({ id: first.id, done: true }) + "\n");
    } else if (outcome === "error") {
      child.stdout.write(JSON.stringify({ id: first.id, error: "worker boom" }) + "\n");
    } else {
      for (let i = 0; i < 411; i++)
        child.stdout.write(
          JSON.stringify({ id: first.id, audio: "AAAA", sampleRate: 48000 }) + "\n",
        );
    }
    await vi.advanceTimersByTimeAsync(1);

    // Lease B can now speak immediately while lease A's ended entry awaits draining.
    const second = service.speak("lease-b", "Hello");
    // Active-owner exclusion stays enforced while lease B is synthesizing.
    expect(() => service.speak("lease-a", "Again")).toThrow("another window");
    // Owner-only retrieval is preserved across both entries.
    await expect(service.next("lease-b", first.id)).rejects.toThrow("expired");
    await expect(service.next("lease-a", second.id)).rejects.toThrow("expired");

    // Lease A drains its ended entry before expiry without interrupting lease B.
    const write = vi.spyOn(child.stdin, "write");
    if (outcome === "done") {
      expect(await service.next("lease-a", first.id)).toEqual({ audio: "AAAA", sampleRate: 48000 });
      expect(await service.next("lease-a", first.id)).toEqual({ done: true });
    } else if (outcome === "error") {
      expect(await service.next("lease-a", first.id)).toEqual({ done: true, error: "worker boom" });
    } else {
      expect(await service.next("lease-a", first.id)).toEqual({
        done: true,
        error: "Speech playback fell behind and was stopped. Try again.",
      });
    }
    await expect(service.next("lease-a", first.id)).rejects.toThrow("expired");
    // Cancelling an already-drained or ended id never cancels lease B's active synthesis.
    service.cancel("lease-a", first.id);
    expect(write).not.toHaveBeenCalledWith(JSON.stringify({ cancel: second.id }) + "\n");

    // Lease B still completes normally.
    const readingB = service.next("lease-b", second.id);
    child.stdout.write(JSON.stringify({ id: second.id, audio: "BBBB", sampleRate: 48000 }) + "\n");
    expect(await readingB).toEqual({ audio: "BBBB", sampleRate: 48000 });
    child.stdout.write(JSON.stringify({ id: second.id, done: true }) + "\n");
    await vi.advanceTimersByTimeAsync(1);
    expect(await service.next("lease-b", second.id)).toEqual({ done: true });

    // An undrained ended entry expires after the bounded drain grace period.
    const third = service.speak("lease-a", "Unread");
    if (outcome === "done") {
      child.stdout.write(JSON.stringify({ id: third.id, done: true }) + "\n");
    } else if (outcome === "error") {
      child.stdout.write(JSON.stringify({ id: third.id, error: "late error" }) + "\n");
    } else {
      for (let i = 0; i < 411; i++)
        child.stdout.write(
          JSON.stringify({ id: third.id, audio: "AAAA", sampleRate: 48000 }) + "\n",
        );
    }
    await vi.advanceTimersByTimeAsync(1);
    const activeB = service.speak("lease-b", "Active while A expires");
    // Advance past drain grace while keeping lease B alive via chunk delivery.
    await vi.advanceTimersByTimeAsync(10_000);
    child.stdout.write(JSON.stringify({ id: activeB.id, audio: "CCCC", sampleRate: 48000 }) + "\n");
    await vi.advanceTimersByTimeAsync(10_000);
    child.stdout.write(JSON.stringify({ id: activeB.id, audio: "DDDD", sampleRate: 48000 }) + "\n");
    await vi.advanceTimersByTimeAsync(10_001);
    // Stale read for lease A's undrained entry is now rejected.
    await expect(service.next("lease-a", third.id)).rejects.toThrow("expired");
    // Lease B's active synthesis was not affected.
    expect(await service.next("lease-b", activeB.id)).toEqual({ audio: "CCCC", sampleRate: 48000 });
    expect(await service.next("lease-b", activeB.id)).toEqual({ audio: "DDDD", sampleRate: 48000 });
  },
);
