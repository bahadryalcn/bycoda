// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { MICROPHONE_SWAP_MS, openVoiceMicrophone } from "./microphoneSwap";
import { openMicrophone, stopMicrophone } from "./microphoneAccess";
import { MicrophoneBusyError, onForegroundMicrophone } from "./microphoneOwnership";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Locks that queue their requests and give up a waiting one for its signal, as browsers do. */
function queueingLocks() {
  let last = Promise.resolve();
  return {
    request: async (
      name: string,
      { signal }: LockOptions,
      callback: (lock: Lock) => Promise<void>,
    ) => {
      const turn = last;
      const done = Promise.withResolvers<void>();
      last = done.promise;
      try {
        await new Promise<void>((resolve, reject) => {
          void turn.then(resolve);
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        await callback({ name, mode: "exclusive" });
      } finally {
        void turn.then(() => done.resolve());
      }
    },
  };
}

it.each([
  ["locks", queueingLocks],
  ["no locks", () => undefined],
])("gives the microphone to the next attempt when one hangs, with %s", async (_name, locks) => {
  vi.useFakeTimers();
  const late = Promise.withResolvers<{ getTracks: () => { stop: () => void }[] }>();
  const oldTrack = { stop: vi.fn() };
  const newTrack = { stop: vi.fn() };
  const getUserMedia = vi
    .fn()
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ getTracks: () => [newTrack] });
  vi.stubGlobal("navigator", { locks: locks(), mediaDevices: { getUserMedia } });
  const lifetime = new AbortController().signal;
  const refused = expect(openVoiceMicrophone("desk", lifetime)).rejects.toThrow("timed out");
  await vi.advanceTimersByTimeAsync(MICROPHONE_SWAP_MS);
  await refused;
  const next = await openVoiceMicrophone("usb", lifetime);
  expect(getUserMedia).toHaveBeenCalledTimes(2);
  late.resolve({ getTracks: () => [oldTrack] });
  await vi.advanceTimersByTimeAsync(0);
  expect(oldTrack.stop).toHaveBeenCalled();
  expect(newTrack.stop).not.toHaveBeenCalled();
  stopMicrophone(next);
});

it("never blames other apps for its own lock or for an attempt that was ended", async () => {
  const track = { stop: vi.fn() };
  const getUserMedia = vi.fn().mockResolvedValueOnce({ getTracks: () => [track] });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const first = await openMicrophone({ audio: true });
  await expect(openMicrophone({ audio: true })).rejects.toThrow(
    "bycoda is already using the microphone.",
  );
  stopMicrophone(first);

  const refused = Promise.withResolvers<never>();
  getUserMedia.mockReturnValueOnce(refused.promise);
  const lifetime = new AbortController();
  const opening = openVoiceMicrophone("desk", lifetime.signal);
  const cause = new DOMException("ended", "AbortError");
  lifetime.abort();
  refused.reject(cause);
  await expect(opening).rejects.toBe(cause);
});

it("shares the capture slot with other windows and releases it on stop", async () => {
  let held = false;
  const request = vi.fn(
    async (name: string, options: LockOptions, callback: (lock: Lock | null) => Promise<void>) => {
      if (held && options.ifAvailable) return callback(null);
      expect(held).toBe(false);
      held = true;
      try {
        await callback({ name, mode: "exclusive" });
      } finally {
        held = false;
      }
    },
  );
  const track = { stop: vi.fn() };
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track] }));
  vi.stubGlobal("navigator", { locks: { request }, mediaDevices: { getUserMedia } });
  const wake = { signal: new AbortController().signal, wake: true };
  const first = await openMicrophone({ audio: true }, wake);
  await expect(openMicrophone({ audio: true }, wake)).rejects.toBeInstanceOf(MicrophoneBusyError);
  expect(getUserMedia).toHaveBeenCalledOnce();
  stopMicrophone(first);
  await Promise.resolve();
  const next = await openMicrophone({ audio: true }, wake);
  stopMicrophone(next);
  expect(track.stop).toHaveBeenCalledTimes(2);
});

it("lets foreground capture release a background wake holder before opening", async () => {
  const track = { stop: vi.fn() };
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [track] }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const wake = await openMicrophone(
    { audio: true },
    { signal: new AbortController().signal, wake: true },
  );
  const unsubscribe = onForegroundMicrophone(() => stopMicrophone(wake));
  try {
    const foreground = await openMicrophone({ audio: true });
    expect(track.stop).toHaveBeenCalledOnce();
    stopMicrophone(foreground);
  } finally {
    unsubscribe();
    stopMicrophone(wake);
  }
});

it("releases a cancelled permission prompt and stops its late grant", async () => {
  const late = Promise.withResolvers<{ getTracks: () => { stop: () => void }[] }>();
  const oldTrack = { stop: vi.fn() };
  const newTrack = { stop: vi.fn() };
  const getUserMedia = vi
    .fn()
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ getTracks: () => [newTrack] });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const owner = new AbortController();
  const opening = openMicrophone({ audio: true }, { signal: owner.signal });
  owner.abort();
  const next = await openMicrophone({ audio: true });
  try {
    late.resolve({ getTracks: () => [oldTrack] });
    await opening;
    expect(oldTrack.stop).toHaveBeenCalledOnce();
    await expect(openMicrophone({ audio: true }, { wake: true })).rejects.toBeInstanceOf(
      MicrophoneBusyError,
    );
  } finally {
    stopMicrophone(next);
  }
});
