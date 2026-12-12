// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Args = { id: number; trigger?: string; renew?: boolean };
const native = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args: Args) => Promise<unknown>>(),
  handlers: new Set<(event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("./listenWindow", () => ({
  listenWindow: (_event: string, handler: (event: { payload: unknown }) => void) => {
    native.handlers.add(handler);
    return () => native.handlers.delete(handler);
  },
}));

import { watchDictationKey, watchSleep } from "./dictationKey";

const stops: (() => void)[] = [];
const settle = () => vi.advanceTimersByTimeAsync(0);
const send = (id: number, signal: string, at = Date.now()) =>
  native.handlers.forEach((handler) => handler({ payload: { id, signal, at } }));
/** Every request as `command trigger`, with `renew` marked. */
const calls = () =>
  native.invoke.mock.calls.map(([command, { trigger, renew }]) =>
    [command.replace("dictation_key_", ""), trigger, renew && "renew"].filter(Boolean).join(" "),
  );
const idOf = (index: number) => native.invoke.mock.calls[index][1].id;
function watch(trigger: string, signals = vi.fn(), failed = vi.fn()) {
  const stop = watchDictationKey(trigger, 400, signals, failed);
  stops.push(stop);
  return stop;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  native.invoke.mockReset();
  native.invoke.mockResolvedValue(true);
});
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await settle();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("delivers only the events of its own request, until it stops", async () => {
  const signals = vi.fn();
  const stop = watch("CapsLock", signals);
  await settle();
  const id = idOf(0);
  expect(native.invoke).toHaveBeenCalledWith("dictation_key_watch", {
    trigger: "CapsLock",
    holdMs: 400,
    id,
    renew: false,
  });
  send(id - 1, "hold");
  send(id, "press");
  send(id, "hold");
  send(id, "suspended");
  expect(signals.mock.calls).toEqual([["press"], ["hold"]]);
  stop();
  stop();
  send(id, "hold");
  await settle();
  expect(signals).toHaveBeenCalledTimes(2);
  expect(calls()).toEqual(["watch CapsLock", "unwatch"]);
});

it("refuses a hold that is too old or from the future, but never a press that stops", async () => {
  const signals = vi.fn();
  watch("CapsLock", signals);
  await settle();
  send(idOf(0), "hold", Date.now() - 10_000);
  send(idOf(0), "hold", Date.now() + 10_000);
  expect(signals).not.toHaveBeenCalled();
  send(idOf(0), "press", Date.now() - 10_000);
  send(idOf(0), "hold", Date.now() - 1_000);
  expect(signals.mock.calls).toEqual([["press"], ["hold"]]);
});

it("never asks for a key that stopped before its request began", async () => {
  watch("CapsLock")();
  watch("Command+Control");
  await settle();
  expect(calls()).toEqual(["watch Command+Control"]);
});

it("renews the key only while it is wanted", async () => {
  const stop = watch("CapsLock");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(calls()).toEqual(["watch CapsLock", "watch CapsLock renew", "watch CapsLock renew"]);
  expect(idOf(1)).toBe(idOf(0));
  stop();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(calls().slice(3)).toEqual(["unwatch"]);
});

it("reclaims an expired global watch from a background window", async () => {
  const options = { global: true, tap: true, active: true };
  const stop = watchDictationKey("mod+meta", 1_000, vi.fn(), vi.fn(), options);
  stops.push(stop);
  await settle();
  vi.mocked(document.hasFocus).mockReturnValue(false);
  native.invoke.mockResolvedValueOnce(false);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(calls()).toEqual(["watch mod+meta", "watch mod+meta renew", "watch mod+meta"]);
  expect(native.invoke).toHaveBeenLastCalledWith("dictation_key_watch", {
    id: idOf(0),
    trigger: "mod+meta",
    holdMs: 1_000,
    renew: false,
    options,
  });
});

it("can pin an in-progress shortcut to its workspace without replacing its gesture", async () => {
  const signals = vi.fn();
  const options = { global: true, pushToTalk: true };
  const stop = watchDictationKey("mod+shift+m", 1_000, signals, vi.fn(), options);
  stops.push(stop);
  await settle();
  const id = idOf(0);
  send(id, "press");
  send(id, "hold");
  const subscribed = [...native.handlers];
  stop();
  stops.push(
    watchDictationKey("mod+shift+m", 1_000, signals, vi.fn(), { ...options, active: true }),
  );
  expect([...native.handlers]).toEqual(subscribed);
  await settle();
  expect(idOf(1)).toBe(id);
  expect(calls()).toEqual(["watch mod+shift+m", "watch mod+shift+m"]);
  send(id, "release");
  expect(signals.mock.calls).toEqual([["press"], ["hold"], ["release"]]);
});

it("delivers push-to-talk release only after a fresh hold and converts late release to cancellation", async () => {
  const signals = vi.fn();
  stops.push(watchDictationKey("mod+shift+m", 1_000, signals, vi.fn(), { pushToTalk: true }));
  await settle();
  const id = idOf(0);
  send(id, "release");
  send(id, "hold", Date.now() - 10_000);
  send(id, "release");
  send(id, "press", Date.now() - 10_000);
  send(id, "press");
  send(id, "hold");
  send(id, "release");
  send(id, "release");
  send(id, "hold");
  send(id, "release", Date.now() - 10_000);
  send(id, "hold");
  send(id, "cancel");
  send(id, "release");
  expect(signals.mock.calls).toEqual([
    ["press"],
    ["hold"],
    ["release"],
    ["hold"],
    ["cancel"],
    ["hold"],
    ["cancel"],
  ]);
});

it("asks again for a lost key only while its window has the focus", async () => {
  watch("CapsLock");
  await settle();
  // Another window has the key now; this one must not take it back.
  vi.mocked(document.hasFocus).mockReturnValue(false);
  native.invoke.mockResolvedValueOnce(false);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(calls()).toEqual(["watch CapsLock", "watch CapsLock renew"]);
  vi.mocked(document.hasFocus).mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(calls().slice(2)).toEqual(["watch CapsLock"]);
});

it("gives the key back when recording ends, and nothing replaces the recorder", async () => {
  watch("CapsLock");
  await settle();
  const cancelRecording = watch("Record");
  await settle();
  watch("Command+Control");
  await settle();
  expect(calls()).toEqual(["watch CapsLock", "watch Record"]);
  cancelRecording();
  await settle();
  expect(calls().slice(2)).toEqual(["watch Command+Control"]);
});

it("reports a refused key and asks for the older key again", async () => {
  watch("CapsLock");
  await settle();
  const refused = vi.fn();
  native.invoke.mockRejectedValueOnce("Windows did not allow the dictation key");
  watch("Record", vi.fn(), refused);
  await settle();
  expect(refused).toHaveBeenCalledExactlyOnceWith("Windows did not allow the dictation key");
  expect(calls()).toEqual(["watch CapsLock", "watch Record", "unwatch", "watch CapsLock"]);
});

it("reports sleep without a key, beside a key, and not after it stops", async () => {
  const slept = vi.fn();
  watch("CapsLock");
  const stop = watchSleep(slept);
  await settle();
  expect(calls()).toEqual(["watch CapsLock", "watch Sleep"]);
  send(idOf(0), "suspended");
  expect(slept).not.toHaveBeenCalled();
  send(idOf(1), "suspended");
  expect(slept).toHaveBeenCalledOnce();
  stop();
  send(idOf(1), "suspended");
  await settle();
  expect(slept).toHaveBeenCalledOnce();
  expect(native.invoke).toHaveBeenLastCalledWith("dictation_key_unwatch", { id: idOf(1) });
});

it("ignores that a system has no sleep notice", async () => {
  native.invoke.mockRejectedValueOnce("This dictation key works only on Windows");
  const stop = watchSleep(vi.fn());
  await settle();
  stop();
  await settle();
  expect(calls()).toEqual(["watch Sleep"]);
});

it("renews the sleep notice until it stops", async () => {
  const stop = watchSleep(vi.fn());
  await settle();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(calls()).toEqual(["watch Sleep", "watch Sleep"]);
  stop();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(calls().slice(2)).toEqual(["unwatch"]);
});
