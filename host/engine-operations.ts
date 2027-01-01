import { AsyncLocalStorage } from "node:async_hooks";
import { HostDomainRefusalError } from "./domains/context";

/** How long work that already owns the writer waits for a busy conversation. */
const OWNED_WRITER_WAIT_MS = 10_000;

/** Orders events and command persistence without holding unrelated sessions. */
export class EngineOperations {
  private readonly owners = new AsyncLocalStorage<{ key: string; active: boolean }>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly admissions = new Map<
    string,
    { state: { entered: boolean }; done: Promise<void> }
  >();

  /** `ownsWriter` tells whether the caller is already inside a writer scope of its own. */
  constructor(
    private readonly ownsWriter: () => boolean = () => false,
    private readonly ownedWaitMs = OWNED_WRITER_WAIT_MS,
  ) {}

  /**
   * A caller that owns the writer cannot give it back here. The work it waits for may need that
   * writer to end, so the wait is bounded: a refusal instead of a Host that stands still.
   */
  private async wait(work: Promise<void> | undefined): Promise<void> {
    if (!work || !this.ownsWriter()) return work;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new HostDomainRefusalError(
              "COMMAND_BUSY",
              "conflict",
              true,
              "Other work of this conversation has not finished. Try again.",
            ),
          ),
        this.ownedWaitMs,
      );
    });
    try {
      await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  run<T>(key: string, work: () => T | Promise<T>): Promise<T> {
    const owner = this.owners.getStore();
    if (owner?.active && owner.key === key) {
      try {
        return Promise.resolve(work());
      } catch (error) {
        return Promise.reject(error);
      }
    }
    return this.enqueue(key, work);
  }

  /** Whether `run(key, ...)` would start synchronously: nothing queued, or the caller owns it. */
  idle(key: string): boolean {
    const owner = this.owners.getStore();
    return (owner?.active === true && owner.key === key) || !this.tails.has(key);
  }

  enqueue<T>(key: string, work: () => T | Promise<T>): Promise<T> {
    const owner = { key, active: true };
    const previous = this.tails.get(key);
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (error: unknown) => void;
    const result = new Promise<T>((done, failed) => {
      resolve = done;
      reject = failed;
    });
    const tail = result.then(
      () => {},
      () => {},
    );
    this.tails.set(key, tail);
    const execute = () => {
      this.owners
        .run(owner, async () => {
          try {
            return await work();
          } finally {
            owner.active = false;
          }
        })
        .then(resolve, reject);
    };
    if (previous) void previous.then(execute);
    else execute();
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }

  /**
   * Takes the writer `scope`, then `key`, in the engine's writer-then-session order, but never
   * keeps the writer while `key` is busy: it releases the untouched scope, waits for the key and
   * admits again. Waiting for one busy session while owning the writer stalls every session.
   * `queued` admissions of one key keep their call order, like `enqueue`; a reentrant owner
   * does not count as idle for them, so they always run after it.
   */
  admit<T>(
    key: string,
    scope: <R>(work: () => R | Promise<R>) => Promise<R>,
    work: () => T | Promise<T>,
    queued = false,
  ): Promise<T> {
    const previous = queued ? this.admissions.get(key) : undefined;
    const state = { entered: false };
    const admitOnce = async (): Promise<T> => {
      for (;;) {
        const admitted = await scope(() => {
          if (previous && !previous.state.entered) return undefined;
          if (queued ? this.tails.has(key) : !this.idle(key)) return undefined;
          state.entered = true;
          const result = queued ? this.enqueue(key, work) : this.run(key, work);
          return result.then((value) => ({ value }));
        });
        if (admitted) return admitted.value;
        // Wait for predecessors only outside the writer. `drain` also sees this admission.
        if (previous && !previous.state.entered) await this.wait(previous.done);
        await this.wait(this.tails.get(key));
      }
    };
    // Register with the writer now so a subsequent read sees the writes when the key is free.
    const result = admitOnce();
    if (!queued) return result;
    const finish = async () => {
      // A rejected scope may fail before it reaches the writer. Keep its predecessors visible.
      if (!state.entered) await previous?.done;
      state.entered = true;
      if (this.admissions.get(key)?.state === state) this.admissions.delete(key);
    };
    this.admissions.set(key, { state, done: result.then(finish, finish) });
    return result;
  }

  async drain(key?: string): Promise<void> {
    if (key !== undefined) {
      await Promise.all([this.tails.get(key), this.admissions.get(key)?.done]);
    } else {
      await Promise.all([
        ...this.tails.values(),
        ...Array.from(this.admissions.values(), ({ done }) => done),
      ]);
    }
  }
}
