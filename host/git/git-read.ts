/** One physical read. Only the last departing caller can cancel its Git jobs. */
export class GitRead<T> {
  private readonly controller = new AbortController();
  private readers = 0;
  readonly promise: Promise<T>;

  constructor(start: (signal: AbortSignal) => Promise<T>) {
    this.promise = start(this.controller.signal).catch((error: unknown) => {
      // A required probe failed. Stop sibling jobs still queued by Promise.all.
      this.controller.abort(error);
      throw error;
    });
  }

  get cancelled() {
    return this.controller.signal.aborted;
  }

  join(signal?: AbortSignal): Promise<T> {
    this.readers++;
    // Keep promise identity for callers that cannot leave before settlement.
    if (!signal) return this.promise;
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        if (--this.readers === 0) this.controller.abort(signal.reason);
        reject(signal.reason);
      };
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
      this.promise.then(
        (value) => {
          signal.removeEventListener("abort", abort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", abort);
          reject(error);
        },
      );
    });
  }
}
