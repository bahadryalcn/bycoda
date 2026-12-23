import { MessageChannel, Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import type { Row } from "./plan-filter";

const WORKER_URL = new URL("./plan-worker.mjs", import.meta.url);
const IDLE_WORKER_TTL_MS = 30_000;
// Keep one compiler available between user turns. Extra workers and all
// execution workers retain the shorter idle lifetime.
const IDLE_COMPILER_TTL_MS = 120_000;
const noop = () => {};

/** Bounds concurrent isolated workers and their queue. */
export class WorkerSlots {
  private active = 0;
  private waiting = new Set<() => void>();
  constructor(
    private limit: number,
    private queue: number,
  ) {}
  hasCapacity() {
    return this.active < this.limit;
  }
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

type IdleWorker = {
  worker: Worker;
  timer: NodeJS.Timeout;
  onError: () => void;
  onExit: () => void;
  cleanupAbort?: () => void;
};

function terminateQuietly(worker: Worker) {
  worker.on("error", noop);
  return worker.terminate().then(noop, noop);
}

/**
 * Lazily pools isolated workers per role so TypeScript and QuickJS module setup is not
 * paid on every call. Each check creates a fresh Program and each execution creates a
 * fresh QuickJS runtime and context. Aborted, timed-out or failed workers
 * are terminated immediately and never reused.
 */
class WorkerPool {
  private idle: IdleWorker[] = [];
  constructor(
    private mode: "check" | "exec",
    private maxIdle: number,
    private resourceLimits: { maxOldGenerationSizeMb: number; maxYoungGenerationSizeMb: number },
  ) {}

  private spawn() {
    return new Worker(WORKER_URL, {
      env: {},
      execArgv: [],
      workerData: { mode: this.mode },
      resourceLimits: this.resourceLimits,
    });
  }

  private removeIdle(entry: IdleWorker) {
    const idx = this.idle.indexOf(entry);
    if (idx === -1) return false;
    this.idle.splice(idx, 1);
    clearTimeout(entry.timer);
    entry.cleanupAbort?.();
    entry.worker.off("error", entry.onError);
    entry.worker.off("exit", entry.onExit);
    return true;
  }

  private park(worker: Worker) {
    if (this.idle.length >= this.maxIdle) {
      void terminateQuietly(worker).catch(noop);
      return undefined;
    }
    worker.unref();
    const entry: IdleWorker = {
      worker,
      timer: setTimeout(
        () => {
          if (this.removeIdle(entry)) void terminateQuietly(worker).catch(noop);
        },
        this.mode === "check" && !this.idle.length ? IDLE_COMPILER_TTL_MS : IDLE_WORKER_TTL_MS,
      ),
      onError: () => {
        if (this.removeIdle(entry)) void terminateQuietly(worker).catch(noop);
      },
      onExit: () => {
        this.removeIdle(entry);
      },
    };
    entry.timer.unref();
    worker.once("error", entry.onError);
    worker.once("exit", entry.onExit);
    this.idle.push(entry);
    return entry;
  }

  /** Overlaps booting one empty worker with an active program preflight check. */
  prepare(signal?: AbortSignal) {
    if (this.idle.length > 0 || signal?.aborted) return;
    const entry = this.park(this.spawn());
    if (!entry || !signal) return;
    const onAbort = () => {
      if (this.removeIdle(entry)) void terminateQuietly(entry.worker).catch(noop);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    entry.cleanupAbort = () => signal.removeEventListener("abort", onAbort);
  }

  checkout() {
    const entry = this.idle.at(-1);
    if (entry && this.removeIdle(entry)) {
      entry.worker.ref();
      return entry.worker;
    }
    return this.spawn();
  }

  release(worker: Worker, healthy: boolean) {
    if (!healthy) return terminateQuietly(worker);
    this.park(worker);
    return Promise.resolve();
  }
}

const slots = new WorkerSlots(4, 32);
const checkPool = new WorkerPool("check", 2, {
  maxOldGenerationSizeMb: 128,
  maxYoungGenerationSizeMb: 16,
});
const transformPool = new WorkerPool("exec", 4, {
  maxOldGenerationSizeMb: 64,
  maxYoungGenerationSizeMb: 16,
});
// Programs wait on MCP reads, so they hold their own slots and never starve transforms.
const programSlots = new WorkerSlots(2, 16);
const programPool = new WorkerPool("exec", 2, {
  maxOldGenerationSizeMb: 96,
  maxYoungGenerationSizeMb: 16,
});
let nextJobId = 1;

/** Normalizes an isolated result: a scalar, one object, or up to 10000 scalars or object rows. */
export function resultRows(json: string): Row[] {
  const result: unknown = JSON.parse(json);
  if (typeof result === "number" || typeof result === "string" || typeof result === "boolean")
    return [{ value: result }];
  if (result && typeof result === "object" && !Array.isArray(result)) return [result as Row];
  if (
    Array.isArray(result) &&
    result.length <= 10000 &&
    result.some((item) => item !== null) &&
    result.every((item) => item === null || typeof item !== "object" || Array.isArray(item))
  )
    return result.map((value) => ({ value }));
  if (
    !Array.isArray(result) ||
    result.length > 10000 ||
    !result.every((row) => row && typeof row === "object" && !Array.isArray(row))
  )
    throw new Error(
      "Transform must return a scalar, a JSON object, or up to 10000 scalars or object rows.",
    );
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

/** Fields the code uses as present although the schema allows null. The rows read decide. */
export type NullableFields = { fields: string[]; error: string };
const checked = new Map<string, NullableFields | undefined>();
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
export async function checkProgram(
  code: string,
  types: string,
  signal?: AbortSignal,
  allowImplicitAny?: boolean,
): Promise<NullableFields | undefined> {
  return await checkCode({ code, types, program: true, allowImplicitAny }, signal);
}

async function checkCode(data: CheckData, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        data.code,
        data.types,
        data.where,
        data.stateType,
        data.program,
        Boolean(data.allowImplicitAny),
      ]),
    )
    .digest("hex");
  if (checked.has(key)) return checked.get(key);
  if (data.program && programSlots.hasCapacity()) programPool.prepare(signal);
  const reply = await requestWorker(data, signal);
  const nullable = reply === "ok" ? undefined : (JSON.parse(reply) as NullableFields);
  if (checked.size >= 32) checked.delete(checked.keys().next().value!);
  checked.set(key, nullable);
  return nullable;
}

type ProgramWorkerMessage =
  | { id: number; error: string }
  | { id: number; json: string }
  | { id: number; call: { alias: string; json: string } };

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
  let transferred = false;
  try {
    signal.throwIfAborted();
    const jobId = nextJobId++;
    const worker = programPool.checkout();
    let timer: NodeJS.Timeout | undefined;
    let abort: () => void = () => {};
    let settled = false;
    let healthy = false;
    let failed: () => void = noop;
    let onMessage: (message: ProgramWorkerMessage) => void = noop;
    try {
      const json = await new Promise<string>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        let pending = false;
        failed = () => reject(new Error("Isolated TypeScript worker failed."));
        onMessage = (message) => {
          if (message.id !== jobId) return;
          if ("error" in message) return reject(new Error(message.error));
          if ("json" in message) {
            healthy = !signal.aborted;
            return resolve(message.json);
          }
          if (pending) return reject(new Error("Overlapping MCP program calls."));
          pending = true;
          call(message.call.alias, message.call.json).then((reply) => {
            pending = false;
            if (settled || signal.aborted) return;
            port1.postMessage({ json: reply });
            Atomics.store(flag, 0, 1);
            Atomics.notify(flag, 0);
          }, reject);
        };
        worker.once("error", failed);
        worker.once("exit", failed);
        worker.on("message", onMessage);
        timer = setTimeout(
          () => reject(new Error("MCP program deadline exceeded.")),
          Math.max(0, deadline - Date.now()) + 1000,
        );
        transferred = true;
        worker.postMessage(
          {
            id: jobId,
            data: { code, program: { aliases, shared, port: port2, deadline, inputJson } },
          },
          [port2],
        );
      });
      return resultRows(json);
    } finally {
      settled = true;
      signal.removeEventListener("abort", abort);
      clearTimeout(timer);
      worker.off("error", failed);
      worker.off("exit", failed);
      worker.off("message", onMessage);
      await programPool.release(worker, healthy && !signal.aborted);
    }
  } finally {
    port1.close();
    if (!transferred) port2.close();
    programSlots.release();
  }
}

type CheckData = {
  code: string | undefined;
  types: string;
  where?: string;
  stateType?: string;
  program?: boolean;
  allowImplicitAny?: boolean;
};

export class MissingRowFields extends Error {
  constructor(
    message: string,
    readonly fields: [string, string][],
  ) {
    super(message);
  }
}
type WorkerReplyMessage =
  | { id: number; error: string; missingFields?: [string, string][] }
  | { id: number; json: string };

async function requestWorker(
  workerData: { code: string; json: string; reduce?: boolean } | CheckData,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  await slots.acquire(signal);
  try {
    signal?.throwIfAborted();
    const isCheck = "types" in workerData;
    const pool = isCheck ? checkPool : transformPool;
    const jobId = nextJobId++;
    const worker = pool.checkout();
    let timer: NodeJS.Timeout | undefined;
    let abort: () => void = () => {};
    let healthy = false;
    let failed: () => void = noop;
    let onMessage: (message: WorkerReplyMessage) => void = noop;
    try {
      return await new Promise<string>((resolve, reject) => {
        abort = () => reject(signal?.reason);
        signal?.addEventListener("abort", abort, { once: true });
        failed = () => reject(new Error("Isolated TypeScript worker failed."));
        onMessage = (message) => {
          if (message.id !== jobId) return;
          if ("error" in message) {
            if (isCheck && message.error !== "Isolated TypeScript worker failed.") {
              healthy = !signal?.aborted;
            }
            reject(
              isCheck && message.missingFields?.length
                ? new MissingRowFields(message.error, message.missingFields)
                : new Error(message.error),
            );
          } else {
            healthy = !signal?.aborted;
            resolve(message.json);
          }
        };
        worker.once("error", failed);
        worker.once("exit", failed);
        worker.on("message", onMessage);
        timer = setTimeout(() => reject(new Error("TypeScript worker time limit exceeded.")), 3000);
        worker.postMessage({ id: jobId, data: workerData });
      });
    } finally {
      signal?.removeEventListener("abort", abort);
      clearTimeout(timer);
      worker.off("error", failed);
      worker.off("exit", failed);
      worker.off("message", onMessage);
      await pool.release(worker, healthy && !signal?.aborted);
    }
  } finally {
    slots.release();
  }
}
