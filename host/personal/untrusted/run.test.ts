import { expect, it, vi } from "vitest";
import { context } from "../test-support";
import { untrusted, untrustedOccurrences } from "./run";

const broken = vi.hoisted(() => ({ file: "" }));
vi.mock("node:worker_threads", async (original) => {
  const actual = await original<typeof import("node:worker_threads")>();
  class Worker extends actual.Worker {
    constructor(file: string | URL, options?: import("node:worker_threads").WorkerOptions) {
      super(broken.file ? new URL(broken.file) : file, options);
    }
  }
  return { ...actual, Worker };
});

it.each(["file:///C:/missing/personal-worker.mjs", "data:text/javascript,process.exit(0)"])(
  "says that the Host is incomplete when its worker cannot start: %s",
  async (file) => {
    const read = () =>
      untrusted(
        "body",
        { source: new Uint8Array(Buffer.from("\r\nhi")), partial: false },
        context().signal,
      );
    broken.file = file;
    await expect(read()).rejects.toMatchObject({
      code: "unavailable",
      message: expect.stringContaining("Reinstall or update the Host"),
    });
    broken.file = "";
    expect(await read()).toMatchObject({ text: expect.stringContaining("hi") });
  },
);

/** Stands in for the calendar worker: the events in `stuck` never end, all others are read. */
const stub = (stuck: number[]) =>
  "data:text/javascript," +
  encodeURIComponent(`
    import { parentPort, workerData } from "node:worker_threads";
    const { input, progress } = workerData;
    const items = [];
    parentPort.postMessage({ ready: true });
    for (let at = 0; at < 20; at++) {
      if (input.skip.includes(at) || at >= (input.limit ?? Infinity)) continue;
      Atomics.store(new Int32Array(progress), 0, at);
      while (${JSON.stringify(stuck)}.includes(at));
      items.push(at);
    }
    parentPort.postMessage({ value: { items } });
  `);
it.each([
  ["a few single events never end", [1, 4, 6, 9, 12], 15],
  ["very many never end", Array.from({ length: 12 }, (_, i) => i + 5), 5],
])(
  "keeps the calendar when %s",
  async (_name, stuck, count) => {
    broken.file = stub(stuck);
    try {
      const range = { zone: "UTC", start: 0, end: 1 };
      const result = await untrustedOccurrences(
        { rows: [], ...range },
        AbortSignal.timeout(28_000),
      );
      expect(result.items).toHaveLength(count);
    } finally {
      broken.file = "";
    }
  },
  30_000,
);
