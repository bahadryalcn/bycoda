import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";
import {
  guardMainThreadLaunches,
  LAUNCH_QUEUE_SOURCE,
  launchWorkerData,
  type LaunchPriority,
} from "./launch-queue";

type LaunchQueue = {
  add(priority: LaunchPriority, launch: () => void): void;
  runNow(launch: () => void): void;
  flush(): void;
  urgentStarted(): void;
  urgentEnded(): void;
};
// The worker sources embed this text; run the same text here.
const createQueue = new Function(
  "workerData",
  `${LAUNCH_QUEUE_SOURCE}; return launchQueue;`,
) as () => LaunchQueue;
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

it("starts an urgent launch right after the one in progress", async () => {
  const queue = createQueue();
  const order: string[] = [];
  for (let index = 0; index < 6; index++) {
    queue.add("background", () => order.push(`background ${index}`));
    queue.add("normal", () => {
      order.push(`normal ${index}`);
      // Arrives while this launch blocks the thread.
      if (index === 0) queue.add("urgent", () => order.push("urgent"));
    });
  }
  await expect.poll(() => order.length).toBe(13);
  expect(order.slice(0, 3)).toEqual(["normal 0", "urgent", "normal 1"]);
});

it("keeps normal and background launches moving while urgent ones never stop", async () => {
  const queue = createQueue();
  const order: LaunchPriority[] = [];
  const again = (priority: LaunchPriority) => () => {
    order.push(priority);
    if (order.length < 400) queue.add(priority, again(priority));
  };
  for (const priority of ["urgent", "urgent", "normal", "normal", "background"] as const)
    queue.add(priority, again(priority));
  await expect.poll(() => order.length).toBeGreaterThanOrEqual(400);
  const count = (priority: LaunchPriority) => order.filter((entry) => entry === priority).length;
  expect(count("urgent")).toBeGreaterThan(360);
  expect(count("normal")).toBeGreaterThan(10);
  expect(count("background")).toBeGreaterThanOrEqual(3);
});

it("rests between other launches while a command that a turn waits for runs", async () => {
  const queue = createQueue();
  const starts: number[] = [];
  const slow = () => {
    starts.push(performance.now());
    while (performance.now() - starts.at(-1)! < 20);
  };
  queue.urgentStarted();
  for (let index = 0; index < 12; index++) queue.add("normal", slow);
  await expect.poll(() => starts.length).toBeGreaterThanOrEqual(2);
  expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(55);
  // An urgent launch does not wait for the rest to end, and nothing rests after the command.
  const urgent = new Promise<number>((resolve) =>
    queue.add("urgent", () => resolve(performance.now())),
  );
  queue.urgentEnded();
  await urgent;
  const resumed = starts.length;
  await expect.poll(() => starts.length).toBe(12);
  const gaps = starts.slice(resumed + 1).map((start, index) => start - starts[resumed + index]!);
  expect(Math.min(...gaps)).toBeLessThan(55);
});

it("runs one launch per loop turn and settles waiting ones on request", async () => {
  const queue = createQueue();
  const order: number[] = [];
  const launches = [0, 1, 2, 3].map((index) => () => void order.push(index));
  for (const launch of launches) queue.add("normal", launch);
  expect(order).toEqual([]);
  await turn();
  expect(order).toEqual([0]);
  queue.runNow(launches[2]!);
  expect(order).toEqual([0, 2]);
  queue.runNow(launches[2]!);
  queue.flush();
  expect(order).toEqual([0, 2, 1, 3]);
  await turn();
  expect(order).toEqual([0, 2, 1, 3]);
});

/** Runs launches of 20 ms each on a worker of their own and reports when each one ran. */
function launchesOnWorker(count: number, source = LAUNCH_QUEUE_SOURCE) {
  const worker = new Worker(
    `const { parentPort, workerData } = require("node:worker_threads");
    ${source}
    parentPort.once("message", () => {
      const runs = [];
      for (let index = 0; index < ${count}; index++) launchQueue.add("normal", () => {
        const start = performance.timeOrigin + performance.now();
        while (performance.timeOrigin + performance.now() - start < 20);
        runs.push([start, performance.timeOrigin + performance.now()]);
        // After the queue gave the lock back: the receiver reads it and ends this worker.
        if (runs.length === ${count}) setImmediate(() => parentPort.postMessage(runs));
      });
    });
    parentPort.postMessage("ready");`,
    { eval: true, execArgv: [], workerData: launchWorkerData },
  );
  const message = () =>
    new Promise<any>((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
    });
  return {
    ready: message(),
    async run(): Promise<Array<[start: number, end: number]>> {
      const runs = message();
      worker.postMessage("go");
      return runs.finally(() => worker.terminate());
    },
  };
}

// Windows hands the pipes of a command that another thread is creating to every child created at
// that moment. A long-lived agent then kept `git status` open until its deadline.
it("never lets two workers create a process at the same time, and takes turns", async () => {
  const busy = launchesOnWorker(12);
  const other = launchesOnWorker(3);
  await Promise.all([busy.ready, other.ready]);
  const [busyRuns, otherRuns] = await Promise.all([busy.run(), other.run()]);
  const runs = [...busyRuns, ...otherRuns].sort((a, b) => a[0] - b[0]);
  for (let index = 1; index < runs.length; index++)
    expect(runs[index]![0]).toBeGreaterThanOrEqual(runs[index - 1]![1] - 0.5);
  const last = otherRuns.at(-1)![0];
  // One launch between each pair is ideal, and a thread that wakes late misses a turn. Without
  // turns the short queue waits for the whole long one.
  const between = busyRuns.filter(([start]) => start > otherRuns[0]![0] && start < last);
  expect(between.length).toBeLessThanOrEqual(6);
});

it("goes on without the lock of a worker that never gave it back", async () => {
  const lock = new Int32Array(launchWorkerData.launchLock);
  Atomics.store(lock, 0, 1);
  const source = LAUNCH_QUEUE_SOURCE.replace("LOCK_LIMIT_MS = 30000", "LOCK_LIMIT_MS = 50");
  const worker = launchesOnWorker(2, source);
  await worker.ready;
  expect(await worker.run()).toHaveLength(2);
  expect(Atomics.load(lock, 0)).toBe(0);
});

it.runIf(process.platform === "win32")(
  "takes the lock for launches of the main thread, gives it back and never waits long",
  async () => {
    const lock = new Int32Array(launchWorkerData.launchLock);
    Atomics.store(lock, 0, 0);
    Atomics.store(lock, 1, 0);
    const release = guardMainThreadLaunches();
    const start = (file: string) => {
      const child = spawn(file, ["--version"], { stdio: "ignore", windowsHide: true });
      return new Promise<void>((resolve) => {
        child.once("error", () => resolve());
        child.once("exit", () => resolve());
      });
    };
    try {
      await start(process.execPath);
      expect([...lock]).toEqual([0, 0]);
      await start("bycoda-no-such-program");
      expect([...lock]).toEqual([0, 0]);
      // A worker that is still creating a process: the launch goes on after the limit and leaves
      // the lock to its owner.
      Atomics.store(lock, 0, 1);
      const startedAt = performance.now();
      const late = start(process.execPath);
      const waited = performance.now() - startedAt;
      expect(waited).toBeGreaterThanOrEqual(950);
      expect(waited).toBeLessThan(5_000);
      expect([...lock]).toEqual([1, 0]);
      await late;
    } finally {
      release();
      Atomics.store(lock, 0, 0);
    }
  },
);
