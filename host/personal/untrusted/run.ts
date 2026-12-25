import { Worker } from "node:worker_threads";
import { PersonalError } from "../accounts";
import type { Tasks } from "./tasks";

const runLimitMs = 15_000;
const stallLimitMs = 3_000;
const maxRunning = 3;
const maxWaiting = 16;
/** Events that may hang before every repeating event is left out. */
const maxStalls = 3;
/** Single events that may hang after that. A single event takes no time, so it gets less of it. */
const maxSingleStalls = 4;
const singleStallLimitMs = 1_500;

class Stalled extends PersonalError {
  constructor(readonly item: number) {
    super("This calendar rule cannot be evaluated.");
  }
}
class TooSlow extends PersonalError {}
type Reply = { ready?: true; value?: unknown; refused?: string };
type Result<K extends keyof Tasks> = Awaited<ReturnType<Tasks[K]>>;

let running = 0;
const waiting: (() => void)[] = [];
async function slot(signal: AbortSignal) {
  signal.throwIfAborted();
  if (running < maxRunning) {
    running++;
    return;
  }
  if (waiting.length >= maxWaiting) throw new PersonalError("Too many requests. Retry shortly.");
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const abort = () => {
      waiting.splice(waiting.indexOf(start), 1);
      reject(signal.reason);
    };
    waiting.push(start);
    signal.addEventListener("abort", abort, { once: true });
  });
}
function release() {
  // A waiting task takes over this slot, so the count only falls when nobody waits.
  const next = waiting.shift();
  if (next) next();
  else running--;
}

/**
 * Evaluates mail or calendar data from strangers in its own thread. A recurrence rule can loop
 * forever inside the parser, where neither a timer nor an abort signal runs, so only terminating
 * the thread stops it.
 */
export async function untrusted<K extends keyof Tasks>(
  task: K,
  input: Parameters<Tasks[K]>[0],
  signal: AbortSignal,
  stallMs = stallLimitMs,
): Promise<Result<K>> {
  await slot(signal);
  let worker: Worker | undefined;
  let timer: NodeJS.Timeout | undefined;
  let abort: (() => void) | undefined;
  try {
    // The request may have ended while this task waited for its slot.
    signal.throwIfAborted();
    const progress = new SharedArrayBuffer(4);
    const step = new Int32Array(progress).fill(-1);
    const active = new Worker(new URL("./personal-worker.mjs", import.meta.url), {
      workerData: { task, input, progress },
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    worker = active;
    return await new Promise<Result<K>>((resolve, reject) => {
      let ready = false;
      const unreadable = "This content could not be read.";
      const failed = (error?: unknown) => {
        const memory = (error as { code?: string })?.code === "ERR_WORKER_OUT_OF_MEMORY";
        reject(
          ready || memory
            ? new PersonalError(unreadable)
            : new PersonalError(
                "The Host cannot start its mail and calendar reader. Reinstall or update the Host.",
                "unavailable",
              ),
        );
      };
      let last = -1;
      let still = 0;
      let total = 0;
      timer = setInterval(() => {
        const item = Atomics.load(step, 0);
        still = item >= 0 && item === last ? still + 250 : 0;
        last = item;
        if (still >= stallMs) reject(new Stalled(item));
        else if ((total += 250) >= runLimitMs) reject(new TooSlow(unreadable));
      }, 250);
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      active.on("message", (reply: Reply) => {
        if (reply.ready) ready = true;
        else if (reply.value !== undefined) resolve(reply.value as Result<K>);
        else if (reply.refused) reject(new PersonalError(reply.refused));
        else failed();
      });
      active.on("error", failed);
      active.once("exit", () => failed());
    });
  } finally {
    clearInterval(timer);
    if (abort) signal.removeEventListener("abort", abort);
    try {
      await worker?.terminate();
    } finally {
      release();
    }
  }
}

/**
 * Leaves out events that hang the evaluation and reports them as unreadable. When too many do, it
 * leaves out every repeating event, then more single ones, and at last everything behind the next
 * one that hangs. What was readable so far is always kept, within the time of one request.
 */
export async function untrustedOccurrences(
  input: Omit<Parameters<Tasks["occurrences"]>[0], "skip" | "repeating" | "limit">,
  signal: AbortSignal,
) {
  const skip: number[] = [];
  let repeating = true;
  let limit = Infinity;
  for (;;) {
    try {
      return await untrusted(
        "occurrences",
        { ...input, skip, repeating, limit },
        signal,
        repeating ? stallLimitMs : singleStallLimitMs,
      );
    } catch (error) {
      if (error instanceof TooSlow && repeating) repeating = false;
      else if (!(error instanceof Stalled) || limit !== Infinity) throw error;
      else if (skip.length >= maxStalls + maxSingleStalls) limit = error.item;
      else {
        skip.push(error.item);
        if (skip.length >= maxStalls) repeating = false;
      }
    }
  }
}
