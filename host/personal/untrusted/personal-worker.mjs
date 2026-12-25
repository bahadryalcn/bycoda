import { parentPort, workerData } from "node:worker_threads";
import { Refusal } from "./refusal.ts";
import { tasks } from "./tasks.ts";

// Mail and calendar data is written by strangers. It is evaluated here, where the Host can stop it.
const { task, input, progress } = workerData;
const step = new Int32Array(progress);
// Everything is loaded. A worker that ends before this message is missing or broken.
parentPort.postMessage({ ready: true });
try {
  parentPort.postMessage({
    value: await tasks[task](input, (item) => Atomics.store(step, 0, item)),
  });
} catch (error) {
  parentPort.postMessage({ refused: error instanceof Refusal ? error.message : undefined });
}
