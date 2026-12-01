import { afterEach, expect, it, vi } from "vitest";
import { finishDictations, reportDictation } from "./dictationActivity";

const owner = Symbol("run");
afterEach(() => {
  reportDictation(owner, undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const run = (stop: () => void | Promise<void>) =>
  reportDictation(owner, { state: "listening", visible: true, stop });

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
