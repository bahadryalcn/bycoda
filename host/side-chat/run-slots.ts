/** Provider runs one Host starts for side questions at once, from phones and desktops together. */
export const SIDE_QUESTION_HOST_CONCURRENCY = 2;
const SIDE_QUESTION_HOST_QUEUE_LIMIT = 2;

let hostRunning = 0;
const hostQueue: Array<() => void> = [];

export function releaseHostSlot(): void {
  const next = hostQueue.shift();
  if (next) next();
  else hostRunning -= 1;
}

export function acquireHostSlot(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error("The side question was cancelled."));
  if (hostRunning < SIDE_QUESTION_HOST_CONCURRENCY) {
    hostRunning += 1;
    return Promise.resolve();
  }
  if (hostQueue.length >= SIDE_QUESTION_HOST_QUEUE_LIMIT)
    return Promise.reject(new Error("The Host side question queue is full. Try again shortly."));
  return new Promise<void>((resolve, reject) => {
    const granted = () => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onAbort = () => {
      const index = hostQueue.indexOf(granted);
      if (index !== -1) hostQueue.splice(index, 1);
      reject(new Error("The side question was cancelled."));
    };
    hostQueue.push(granted);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
