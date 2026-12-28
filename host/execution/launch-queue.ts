import { tracingChannel } from "node:diagnostics_channel";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps.ts";

/** `urgent`: a turn or a kill waits for it. `background`: nobody waits for it. */
export type LaunchPriority = "urgent" | "normal" | "background";

/**
 * For every thread that creates processes. Two of them must not do it at the same moment: on
 * Windows each new child inherits the pipes that the other thread has open for its own, so a
 * long-lived agent held the output of a finished Git command until that command's deadline. A
 * lock in shared memory lets one thread at a time create one and passes to the thread that waits.
 */
export const launchWorkerData = { launchLock: new SharedArrayBuffer(8) };

/** The main thread serves every request, so it goes on without the lock after this long. */
const MAIN_THREAD_LOCK_LIMIT_MS = 1_000;

/**
 * Makes each `spawn` and `execFile` of the calling thread take the launch lock while the system
 * creates the process. For the main thread, whose callers start processes directly. Only Windows
 * hands open pipes to an unrelated child.
 */
export function guardMainThreadLaunches(): () => void {
  if (process.platform !== "win32") return () => undefined;
  const lock = new Int32Array(launchWorkerData.launchLock);
  let held = false;
  const take = () => {
    const startedAt = monotonicNow();
    let waiting = false;
    for (;;) {
      const state = Atomics.load(lock, 0);
      if (state !== 1) {
        if (Atomics.compareExchange(lock, 0, state, 1) !== state) continue;
        held = true;
        break;
      }
      const left = MAIN_THREAD_LOCK_LIMIT_MS - elapsedSince(startedAt);
      if (left <= 0) break;
      if (!waiting) Atomics.add(lock, 1, 1);
      waiting = true;
      Atomics.wait(lock, 0, 1, left);
    }
    if (waiting && Atomics.load(lock, 1) > 0) Atomics.sub(lock, 1, 1);
  };
  const give = () => {
    if (!held) return;
    held = false;
    Atomics.store(lock, 0, Atomics.load(lock, 1) > 0 ? 2 : 0);
    Atomics.notify(lock, 0);
  };
  // Node publishes `start` right before the system call, then either `end` or `error`.
  const spawns = tracingChannel("child_process.spawn");
  spawns.start.subscribe(take);
  spawns.end.subscribe(give);
  spawns.error.subscribe(give);
  return () => {
    spawns.start.unsubscribe(take);
    spawns.end.unsubscribe(give);
    spawns.error.unsubscribe(give);
    give();
  };
}

/** `launchLock.take()` and `.give()` for a worker that got `launchWorkerData`. Inline CommonJS. */
export const LAUNCH_LOCK_SOURCE = `
const launchLock = (() => {
  const LOCK_LIMIT_MS = 30000;
  const HANDOVER_LIMIT_MS = 100;
  // [0]: 0 free, 1 taken, 2 left for the thread that waits. [1]: how many threads wait.
  const lock = workerData?.launchLock && new Int32Array(workerData.launchLock);
  /** Blocks this thread while another creates a process. A worker that died with the lock costs
   * one wait of LOCK_LIMIT_MS, never the launch. */
  function take() {
    if (!lock || Atomics.compareExchange(lock, 0, 0, 1) === 0) return;
    // Nobody took the handover: the thread that waited is gone.
    if (Atomics.wait(lock, 0, 2, HANDOVER_LIMIT_MS) === "timed-out" && Atomics.load(lock, 0) === 2)
      Atomics.store(lock, 1, 0);
    Atomics.add(lock, 1, 1);
    const limit = performance.now() + LOCK_LIMIT_MS;
    for (;;) {
      const state = Atomics.load(lock, 0);
      if (state !== 1 && Atomics.compareExchange(lock, 0, state, 1) === state) break;
      const left = limit - performance.now();
      if (left <= 0) {
        Atomics.store(lock, 0, 1);
        break;
      }
      Atomics.wait(lock, 0, 1, left);
    }
    if (Atomics.load(lock, 1) > 0) Atomics.sub(lock, 1, 1);
  }
  function give() {
    if (!lock) return;
    Atomics.store(lock, 0, Atomics.load(lock, 1) > 0 ? 2 : 0);
    Atomics.notify(lock, 0);
  }
  return { take, give };
})();
`;

/**
 * Decides which process a worker creates next. Creating one blocks the worker's thread for as
 * long as the system takes, which reaches seconds on a busy Windows PC, so launches run one at a
 * time and a new urgent one waits for at most the launch in progress. The loop turns between two
 * launches, so messages and the pipes of running children are served in between.
 *
 * A running command that a turn waits for also needs this thread: its output and its exit are
 * read here. While one runs, the thread rests after every other launch for REST times as long as
 * that launch took, so the result is not stuck behind a row of launches.
 *
 * Lower priorities keep moving: after URGENT_RUN urgent launches in a row one other goes first,
 * and after NORMAL_RUN normal ones a background launch does.
 *
 * Inline CommonJS that reads `workerData`, as the worker sources that embed it.
 */
export const LAUNCH_QUEUE_SOURCE = `${LAUNCH_LOCK_SOURCE}
const launchQueue = (() => {
  const URGENT_RUN = 16;
  const NORMAL_RUN = 4;
  const REST = 2;
  const waiting = { urgent: [], normal: [], background: [] };
  let urgentRun = 0;
  let normalRun = 0;
  let urgentRunning = 0;
  let restUntil = 0;
  let cancelNext;
  function choose() {
    const { urgent, normal, background } = waiting;
    const others = normal.length + background.length > 0;
    if (urgent.length && !(others && urgentRun >= URGENT_RUN)) {
      urgentRun = others ? urgentRun + 1 : 0;
      return "urgent";
    }
    urgentRun = 0;
    if (normal.length && !(background.length && normalRun >= NORMAL_RUN)) {
      normalRun = background.length ? normalRun + 1 : 0;
      return "normal";
    }
    normalRun = 0;
    return "background";
  }
  function schedule() {
    cancelNext?.();
    cancelNext = undefined;
    if (!(waiting.urgent.length || waiting.normal.length || waiting.background.length)) return;
    const rest = waiting.urgent.length || !urgentRunning ? 0 : restUntil - performance.now();
    if (rest > 0) {
      const timer = setTimeout(next, rest);
      cancelNext = () => clearTimeout(timer);
    } else {
      const immediate = setImmediate(next);
      cancelNext = () => clearImmediate(immediate);
    }
  }
  function next() {
    cancelNext = undefined;
    // Everything that waited was cancelled: do not block this thread for another one's launch.
    if (!(waiting.urgent.length || waiting.normal.length || waiting.background.length)) return;
    const priority = choose();
    const launch = waiting[priority].shift();
    launchLock.take();
    const startedAt = performance.now();
    try {
      launch?.();
    } finally {
      launchLock.give();
      const now = performance.now();
      if (priority !== "urgent") restUntil = now + (now - startedAt) * REST;
      schedule();
    }
  }
  return {
    add(priority, launch) {
      waiting[priority].push(launch);
      schedule();
    },
    /** Brackets the run of an urgent command, from its launch to its exit. */
    urgentStarted() {
      urgentRunning++;
    },
    urgentEnded() {
      if (--urgentRunning === 0) schedule();
    },
    /** Runs a waiting launch out of turn: a cancelled one only reports that. */
    runNow(launch) {
      for (const launches of Object.values(waiting)) {
        const index = launches.indexOf(launch);
        if (index < 0) continue;
        launches.splice(index, 1);
        launch();
        return;
      }
    },
    /** Runs everything that waits. For closing, when each launch only reports that. */
    flush() {
      for (const launches of Object.values(waiting)) for (const launch of launches.splice(0)) launch();
    },
  };
})();
`;
