import { afterEach, expect, it, vi } from "vitest";
import { cancelDictations, finishDictations, reportDictation } from "./dictationActivity";

const owner = Symbol("run");
afterEach(() => {
  reportDictation(owner, undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const run = (stop: () => void | Promise<void>) =>
  reportDictation(owner, { state: "listening", visible: true, stop });

it("discards runs that can cancel and finishes the others", () => {
  const other = Symbol("other");
  const stop = vi.fn();
  const cancel = vi.fn();
  reportDictation(owner, { state: "listening", visible: true, stop: vi.fn(), cancel });
  reportDictation(other, { state: "listening", visible: false, stop });
  expect(cancelDictations()).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  reportDictation(other, undefined);
  reportDictation(owner, undefined);
  expect(cancelDictations()).toBe(false);
});

it("has nothing to wait for without dictation", () => {
  expect(finishDictations()).toBeUndefined();
});

it("waits for the last words", async () => {
  let finish!: () => void;
  const stop = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  run(stop);
  const done = vi.fn();
  const waiting = finishDictations()!.then(done);
  expect(stop).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  finish();
  await waiting;
  expect(done).toHaveBeenCalledOnce();
});

it("never blocks quitting for longer than three seconds or on a failure", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  run(() => new Promise(() => {}));
  const waiting = finishDictations()!;
  await vi.advanceTimersByTimeAsync(3_000);
  await expect(waiting).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledOnce();
  run(() => Promise.reject(new Error("synthetic")));
  await expect(finishDictations()).resolves.toBeUndefined();
});
