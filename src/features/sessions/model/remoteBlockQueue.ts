/** Above this size a block the Host sent in part waits for an explicit load. */
export const AUTO_LOAD_BLOCK_BYTES = 1024 * 1024;

/**
 * Runs whole-block loads a few at a time, the latest request first. A transcript
 * mounts its rows from the bottom up as the owner scrolls, so the newest request
 * is the row nearest to what is on screen. Returns a cancel function for a
 * request that has not started.
 */
export function createLoadQueue(limit: number) {
  const waiting: Array<() => Promise<void>> = [];
  let running = 0;
  const pump = () => {
    while (running < limit && waiting.length) {
      const run = waiting.pop()!;
      running += 1;
      void run()
        .catch(() => undefined)
        .then(() => {
          running -= 1;
          pump();
        });
    }
  };
  return (run: () => Promise<void>) => {
    waiting.push(run);
    pump();
    return () => {
      const index = waiting.indexOf(run);
      if (index >= 0) waiting.splice(index, 1);
    };
  };
}

/** Shared by every transcript in the window, so the Host gets a bounded number of reads. */
export const queueRemoteBlockLoad = createLoadQueue(2);
