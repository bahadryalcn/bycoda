import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ATTEMPT_LIMIT_MS, withTaskLock, type TaskAttempt } from "./sessionTaskLock";

/** One holder per name. A waiting request ends when its signal is aborted. */
function fakeLocks() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request: (name: string, { signal }: { signal: AbortSignal }, run: () => Promise<unknown>) => {
      const before = tails.get(name) ?? Promise.resolve();
      const result = new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
        void before.then(() => {
          if (!signal.aborted) run().then(resolve, reject);
        });
      });
      tails.set(
        name,
        result.catch(() => before),
      );
      return result;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { locks: fakeLocks() });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("runs nothing without a lock", async () => {
  vi.stubGlobal("navigator", {});
  const run = vi.fn();
  await expect(withTaskLock("shop", run)).rejects.toThrow("Nothing was sent.");
  vi.stubGlobal("navigator", { locks: { request: () => Promise.reject(new Error("denied")) } });
  await expect(withTaskLock("shop", run)).rejects.toThrow("Nothing was sent.");
  expect(run).not.toHaveBeenCalled();
});

it("gives up the lock of a hung attempt, and tells that attempt", async () => {
  let hung: TaskAttempt | undefined;
  const first = withTaskLock("shop", (attempt) => {
    hung = attempt;
    return new Promise<never>(() => {});
  });
  const failed = expect(first).rejects.toThrow("This took too long.");
  await vi.advanceTimersByTimeAsync(ATTEMPT_LIMIT_MS - 1);
  expect(hung?.over).toBe(false);
  const second = withTaskLock("shop", async () => "done");
  await vi.advanceTimersByTimeAsync(1);
  await failed;
  expect(hung?.over).toBe(true);
  await expect(second).resolves.toBe("done");
});

it("stops waiting after the limit without running, and passes on a run's own error", async () => {
  vi.stubGlobal("navigator", {
    locks: {
      request: (_: string, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    },
  });
  const run = vi.fn();
  const waiting = expect(withTaskLock("shop", run)).rejects.toThrow("is still running");
  await vi.advanceTimersByTimeAsync(ATTEMPT_LIMIT_MS);
  await waiting;
  expect(run).not.toHaveBeenCalled();

  vi.stubGlobal("navigator", { locks: fakeLocks() });
  await expect(withTaskLock("shop", () => Promise.reject(new Error("lost reply")))).rejects.toThrow(
    "lost reply",
  );
});
