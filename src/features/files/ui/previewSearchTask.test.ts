import { afterEach, expect, it, vi } from "vitest";
import { startPreviewSearch, PREVIEW_REGEX_DEADLINE_MS } from "./previewSearchTask";

const options = { regexp: true, wholeWord: false, caseSensitive: false };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("terminates cancelled work and ignores a late worker response", async () => {
  class ControlledWorker {
    static instance: ControlledWorker;
    onmessage?: (event: { data: unknown }) => void;
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() {
      ControlledWorker.instance = this;
    }
  }
  vi.stubGlobal("Worker", ControlledWorker);
  const task = startPreviewSearch(["text"], ".*", options);
  task.cancel();
  ControlledWorker.instance.onmessage?.({
    data: { matches: [{ run: 0, from: 0, to: 4 }], invalid: false, capped: false },
  });
  expect(await task.result).toMatchObject({ matches: [], cancelled: true });
  expect((await task.result).timedOut).toBeUndefined();
  expect((await task.result).failed).toBeUndefined();
  expect(ControlledWorker.instance.terminate).toHaveBeenCalledOnce();
});

it("terminates a worker that never responds at the deadline", async () => {
  vi.useFakeTimers();
  const terminate = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      postMessage() {}
    },
  );
  const task = startPreviewSearch(["text"], ".*", options);
  await vi.advanceTimersByTimeAsync(PREVIEW_REGEX_DEADLINE_MS);
  const result = await task.result;
  expect(result).toMatchObject({ timedOut: true });
  expect(result.failed).toBeUndefined();
  expect(terminate).toHaveBeenCalledOnce();
});

it("distinguishes worker runtime errors from regex timeouts", async () => {
  class FailingWorker {
    static instance: FailingWorker;
    onerror?: () => void;
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() {
      FailingWorker.instance = this;
    }
  }
  vi.stubGlobal("Worker", FailingWorker);
  const task = startPreviewSearch(["text"], ".*", options);
  FailingWorker.instance.onerror?.();
  const result = await task.result;
  expect(result).toMatchObject({ matches: [], failed: true });
  expect(result.timedOut).toBeUndefined();
  expect(FailingWorker.instance.terminate).toHaveBeenCalledOnce();
});

it("fails closed when workers are unavailable instead of evaluating on the UI thread", async () => {
  vi.stubGlobal("Worker", undefined);
  const result = await startPreviewSearch(["a".repeat(30) + "!"], "(a+)+$", options).result;
  expect(result).toMatchObject({ matches: [], failed: true });
  expect(result.timedOut).toBeUndefined();
});
