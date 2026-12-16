import { MessageChannel, Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import type { Row } from "./plan-filter";

/** Bounds concurrent isolated workers and their queue. */
export class WorkerSlots {
  private active = 0;
  private waiting = new Set<() => void>();
  constructor(
    private limit: number,
    private queue: number,
  ) {}
  async acquire(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.active < this.limit) {
      this.active++;
      return;
    }
    if (this.waiting.size >= this.queue) throw new Error("TypeScript worker queue is full.");
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        this.waiting.delete(start);
        reject(signal?.reason);
      };
      const start = () => {
        this.waiting.delete(start);
        signal?.removeEventListener("abort", abort);
        resolve();
      };
      this.waiting.add(start);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }
  release() {
    const next = this.waiting.values().next().value;
    if (next) next();
    else this.active--;
  }
}
const slots = new WorkerSlots(4, 32);

/** Normalizes an isolated result: a scalar, one object or up to 10000 object rows. */
export function resultRows(json: string): Row[] {
  const result: unknown = JSON.parse(json);
  if (typeof result === "number" || typeof result === "string" || typeof result === "boolean")
    return [{ value: result }];
  if (result && typeof result === "object" && !Array.isArray(result)) return [result as Row];
  if (
    !Array.isArray(result) ||
    result.length > 10000 ||
    !result.every((row) => row && typeof row === "object" && !Array.isArray(row))
  )
    throw new Error("Transform must return a scalar, a JSON object or up to 10000 object rows.");
  return result;
}

export async function transformRows(
  code: string,
  rows: Row[],
  signal?: AbortSignal,
): Promise<Row[]> {
  // A many-to-many join may repeat large objects. Bound serialization before cloning.
  const parts: string[] = [];
  let bytes = 2;
  for (const row of rows) {
    const part = JSON.stringify(row);
    bytes += Buffer.byteLength(part) + 1;
    if (bytes > 524288) throw new Error("TypeScript input exceeds 512 KiB. Narrow the query.");
    parts.push(part);
  }
  return resultRows(await requestWorker({ code, json: "[" + parts.join(",") + "]" }, signal));
}

export async function reduceRows(code: string, state: Row, rows: Row[], signal: AbortSignal) {
  let parts: string[] = [];
  let bytes = 0;
  async function flush() {
    signal.throwIfAborted();
    const json = "[" + JSON.stringify(state) + ",[" + parts.join(",") + "]]";
    const reply = await requestWorker({ code, json, reduce: true }, signal);
    if (Buffer.byteLength(reply) > 16384) throw new Error("Reducer state exceeds 16 KiB.");
    const next = JSON.parse(reply);
    if (
      !next ||
      typeof next !== "object" ||
      Array.isArray(next) ||
      Object.keys(next).length !== Object.keys(state).length ||
      Object.keys(state).some(
        (key) =>
          !Object.hasOwn(next, key) ||
          typeof next[key] !== typeof state[key] ||
          (typeof next[key] === "number" && !Number.isFinite(next[key])),
      )
    )
      throw new Error("Reducer must preserve the initial state fields and scalar types.");
    state = next;
    parts = [];
    bytes = 0;
  }
  for (const row of rows) {
    const part = JSON.stringify(row);
    const size = Buffer.byteLength(part) + 1;
    if (size > 495 * 1024) throw new Error("Single reducer row too large.");
    if (bytes + size > 495 * 1024 || parts.length >= 10000) await flush();
    parts.push(part);
    bytes += size;
  }
  if (parts.length) await flush();
  return state;
}

const checked = new Set<string>();
export async function checkTransform(
  code: string | undefined,
  types: string,
  where?: string,
  stateType?: string,
  signal?: AbortSignal,
) {
  await checkCode({ code, types, where, stateType }, signal);
}

/** Type-checks `(mcp: Mcp) => Result` against declarations that define `Mcp`. */
export async function checkProgram(code: string, types: string, signal?: AbortSignal) {
  await checkCode({ code, types, program: true }, signal);
}

async function checkCode(data: CheckData, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const key = createHash("sha256")
    .update(JSON.stringify([data.code, data.types, data.where, data.stateType, data.program]))
    .digest("hex");
  if (checked.has(key)) return;
  await requestWorker(data, signal);
  if (checked.size >= 32) checked.delete(checked.values().next().value!);
  checked.add(key);
}

// Programs wait on MCP reads, so they hold their own slots and never starve transforms.
const programSlots = new WorkerSlots(2, 16);

/**
 * Runs `(mcp) => Result` in an isolated worker. Each `mcp.<alias>(args)` blocks the worker
 * until `call` settles; a rejected call, the deadline or `signal` stops the whole program.
 */
export async function runProgramWorker(
  code: string,
  aliases: string[],
  call: (alias: string, json: string) => Promise<string>,
  deadline: number,
  signal: AbortSignal,
  inputJson: string,
): Promise<Row[]> {
  signal.throwIfAborted();
  await programSlots.acquire(signal);
  const shared = new SharedArrayBuffer(4);
  const flag = new Int32Array(shared);
  const { port1, port2 } = new MessageChannel();
  try {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./plan-worker.mjs", import.meta.url), {
      env: {},
      execArgv: [],
      workerData: { code, program: { aliases, shared, port: port2, deadline, inputJson } },
      transferList: [port2],
      resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
    });
    let timer: NodeJS.Timeout | undefined;
    let abort: () => void = () => {};
    try {
      return resultRows(
        await new Promise<string>((resolve, reject) => {
          abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          let pending = false;
          const failed = () => reject(new Error("Isolated TypeScript worker failed."));
          worker.once("error", failed);
          worker.once("exit", failed);
          worker.on(
            "message",
            (
              message:
                | { error: string }
                | { json: string }
                | { call: { alias: string; json: string } },
            ) => {
              if ("error" in message) return reject(new Error(message.error));
              if ("json" in message) return resolve(message.json);
              if (pending) return reject(new Error("Overlapping MCP program calls."));
              pending = true;
              call(message.call.alias, message.call.json).then((json) => {
                pending = false;
                if (signal.aborted) return;
                port1.postMessage({ json });
                Atomics.store(flag, 0, 1);
                Atomics.notify(flag, 0);
              }, reject);
            },
          );
          timer = setTimeout(
            () => reject(new Error("MCP program deadline exceeded.")),
            Math.max(0, deadline - Date.now()) + 1000,
          );
        }),
      );
    } finally {
      signal.removeEventListener("abort", abort);
      clearTimeout(timer);
      await worker.terminate();
    }
  } finally {
    port1.close();
    programSlots.release();
  }
}

type CheckData = {
  code: string | undefined;
  types: string;
  where?: string;
  stateType?: string;
  program?: boolean;
};

async function requestWorker(
  workerData: { code: string; json: string; reduce?: boolean } | CheckData,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  await slots.acquire(signal);
  try {
    signal?.throwIfAborted();
    const worker = new Worker(new URL("./plan-worker.mjs", import.meta.url), {
      env: {},
      execArgv: [],
      workerData,
      resourceLimits: {
        maxOldGenerationSizeMb: "types" in workerData ? 128 : 64,
        maxYoungGenerationSizeMb: 16,
      },
    });
    let timer: NodeJS.Timeout | undefined;
    let abort: () => void = () => {};
    try {
      return await new Promise<string>((resolve, reject) => {
        abort = () => reject(signal?.reason);
        signal?.addEventListener("abort", abort, { once: true });
        const failed = () => reject(new Error("Isolated TypeScript worker failed."));
        worker.once("error", failed);
        worker.once("exit", failed);
        worker.once("message", (message: { error: string } | { json: string }) => {
          if ("error" in message) reject(new Error(message.error));
          else resolve(message.json);
        });
        timer = setTimeout(() => reject(new Error("TypeScript worker time limit exceeded.")), 3000);
      });
    } finally {
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
      await worker.terminate();
    }
  } finally {
    slots.release();
  }
}
