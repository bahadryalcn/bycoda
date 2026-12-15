import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import type { Row } from "./plan-filter";

let active = 0;
const waiting = new Set<() => void>();
async function acquire(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (active < 4) {
    active++;
    return;
  }
  if (waiting.size >= 32) throw new Error("TypeScript worker queue is full.");
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      waiting.delete(start);
      reject(signal?.reason);
    };
    const start = () => {
      waiting.delete(start);
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    waiting.add(start);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
function release() {
  const next = waiting.values().next().value;
  if (next) next();
  else active--;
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
  const json = await requestWorker({ code, json: "[" + parts.join(",") + "]" }, signal);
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
  signal?.throwIfAborted();
  const key = createHash("sha256")
    .update(JSON.stringify([code, types, where, stateType]))
    .digest("hex");
  if (checked.has(key)) return;
  await requestWorker({ code, types, where, stateType }, signal);
  if (checked.size >= 32) checked.delete(checked.values().next().value!);
  checked.add(key);
}

async function requestWorker(
  workerData:
    | { code: string; json: string; reduce?: boolean }
    | { code: string | undefined; types: string; where?: string; stateType?: string },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  await acquire(signal);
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
    release();
  }
}
