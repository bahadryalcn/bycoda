import type { ProviderChild } from "./providers/provider-child";

/** A healthy CLI can take many seconds to start reading stdin; only a stuck pipe is a failure. */
const PROVIDER_WRITE_TIMEOUT_MS = 90_000;
/** How long the output of an exited process may still arrive before a stopping Host lets go. */
const HELD_PIPE_GRACE_MS = 1_000;
/** How long a stopping Host waits for a disposable process (a model or account probe). */
export const DISPOSABLE_SHUTDOWN_MS = 8_000;

type OwnedProcess = {
  sessionId: string;
  child: ProviderChild;
  exited: boolean;
  closed: Promise<void>;
  didClose: boolean;
  callbacks: Set<Promise<void>>;
  retiring: boolean;
  retirement?: Promise<void>;
  retirementSettled: boolean;
  proof?: Promise<void>;
  proofState: "pending" | "verified" | "unknown";
  disposable: boolean;
  /** Settles only when a stopping Host gave up on a disposable process. */
  abandoned: Promise<void>;
  abandon: () => void;
};

/** Physical process completion is observed from close and actual stdin callbacks.
 * Timers and exit/error notifications cannot discharge either obligation. */
export class ProviderProcessLifecycle {
  private readonly processes = new Set<OwnedProcess>();
  private readonly byChild = new WeakMap<ProviderChild, OwnedProcess>();
  private stopping = false;

  /**
   * `disposable` marks a process that runs no conversation and owns no work, such as a model
   * probe. Only for those may a stopping Host give up waiting for proof of their end.
   */
  register(
    sessionId: string,
    child: ProviderChild,
    proof?: Promise<void>,
    options: { disposable?: boolean } = {},
  ): void {
    if (this.byChild.has(child)) throw new Error("Provider process is already owned.");
    let closed!: () => void;
    let abandon!: () => void;
    const record: OwnedProcess = {
      sessionId,
      child,
      exited: false,
      closed: new Promise<void>((resolve) => {
        closed = resolve;
      }),
      didClose: false,
      callbacks: new Set(),
      retiring: false,
      retirementSettled: false,
      proof,
      proofState: proof ? "pending" : "verified",
      disposable: options.disposable === true,
      abandoned: new Promise<void>((resolve) => {
        abandon = resolve;
      }),
      abandon: () => abandon(),
    };
    this.byChild.set(child, record);
    this.processes.add(record);
    if (this.stopping) this.abandonLater(record);
    void proof?.then(
      () => {
        record.proofState = "verified";
        this.release(record);
      },
      () => {
        record.proofState = "unknown";
      },
    );
    // Install this at actual construction, before the caller awaits spawn or
    // preparation. A later drain must also observe a close that already happened.
    child.once("close", () => {
      record.didClose = true;
      closed();
      this.release(record);
    });
    child.once("exit", () => {
      record.exited = true;
      if (this.stopping) this.releaseHeldPipes(record);
    });
    child.on("error", () => {
      // Spawn/write owners report errors. An error is not evidence of close.
    });
  }

  /**
   * The Host is stopping. A program the provider left behind (a dev server it started) inherits
   * its output pipes, so `close` never comes although the provider exited, and the stop runs into
   * its deadline. From here on the Host closes its own end once the process itself has exited.
   */
  prepareShutdown(): void {
    if (this.stopping) return;
    this.stopping = true;
    for (const record of this.processes) {
      if (record.exited) this.releaseHeldPipes(record);
      this.abandonLater(record);
    }
  }

  /** A probe that never confirmed its end held Host updates until the forced exit. */
  private abandonLater(record: OwnedProcess): void {
    if (!record.disposable) return;
    const timer = setTimeout(() => {
      if (!this.processes.delete(record)) return;
      console.warn(
        `Host shutdown stopped waiting for provider ${record.sessionId} (closed=${record.didClose}, proof=${record.proofState}).`,
      );
      // Not SIGKILL: on macOS and Linux this is the guard, which must still end the provider's
      // own process group.
      record.child.kill();
      record.child.stdin.destroy();
      record.child.stdout.destroy();
      record.child.stderr.destroy();
      record.abandon();
    }, DISPOSABLE_SHUTDOWN_MS);
    timer.unref();
  }

  /** Sessions with a process whose end is still unproven, for the shutdown log. */
  pendingSessions(): string[] {
    return [...new Set([...this.processes].map((record) => record.sessionId))];
  }

  private releaseHeldPipes(record: OwnedProcess): void {
    setTimeout(() => {
      if (record.didClose) return;
      record.child.stdin.destroy();
      record.child.stdout.destroy();
      record.child.stderr.destroy();
    }, HELD_PIPE_GRACE_MS);
  }

  write(
    child: ProviderChild,
    frame: string,
    timeoutError: Error,
    onTimeout: () => Promise<void>,
  ): Promise<void> {
    const record = this.require(child);
    if (record.retiring || record.didClose)
      return Promise.reject(new Error("Provider process is retiring."));
    let finished!: () => void;
    const terminal = new Promise<void>((resolve) => {
      finished = resolve;
    });
    // This promise records that the real callback (or synchronous throw) happened;
    // its outcome is preserved separately and returned to the actual write caller.
    record.callbacks.add(terminal);
    let didFinish = false;
    let failure: unknown;
    let timedOut = false;
    let retirement: Promise<void> | undefined;
    const timer = setTimeout(() => {
      if (didFinish) return;
      timedOut = true;
      try {
        retirement = onTimeout();
      } catch (error) {
        retirement = Promise.reject(error);
      }
      // Observe now, but keep the original result for the drain below. This never
      // declares completion or replaces the callback/close evidence with a catch.
      void retirement.catch(() => {});
    }, PROVIDER_WRITE_TIMEOUT_MS);
    const done = (error?: Error | null) => {
      if (didFinish) return;
      didFinish = true;
      failure = error;
      clearTimeout(timer);
      record.callbacks.delete(terminal);
      finished();
      this.release(record);
    };
    try {
      child.stdin.write(frame, done);
    } catch (error) {
      // No callback was accepted when write throws synchronously. Retain that
      // failure while completing only this attempted callback obligation.
      done(error instanceof Error ? error : new Error(String(error)));
    }
    return (async () => {
      await terminal;
      if (timedOut) {
        let retirementFailure: unknown;
        try {
          await retirement;
        } catch (error) {
          retirementFailure = error;
        }
        await record.closed;
        const failures: unknown[] = [timeoutError];
        if (failure) failures.push(failure);
        if (retirementFailure !== undefined) failures.push(retirementFailure);
        if (failures.length > 1) throw new AggregateError(failures, timeoutError.message);
        throw timeoutError;
      }
      if (failure) throw failure;
    })();
  }

  retire(child: ProviderChild, stop: () => Promise<void>): Promise<void> {
    const record = this.require(child);
    if (record.retirement) return record.retirement;
    record.retiring = true;
    record.retirement = (async () => {
      let failure: unknown;
      try {
        if (!record.didClose) await Promise.race([stop(), record.abandoned]);
      } catch (error) {
        failure = error;
      }
      // Even a failed OS request cannot make an unclosed child disappear from
      // ownership. The caller sees the failure only after physical work drains.
      await Promise.race([
        record.abandoned,
        (async () => {
          await record.closed;
          await this.callbacks(record);
          await record.proof;
        })(),
      ]);
      if (failure !== undefined) throw failure;
    })();
    void record.retirement
      .finally(() => {
        record.retirementSettled = true;
        this.release(record);
      })
      .catch(() => {});
    return record.retirement;
  }

  drainSession(sessionId: string): Promise<void> {
    return this.drain((record) => record.sessionId === sessionId);
  }

  completion(child: ProviderChild): Promise<void> {
    const record = this.require(child);
    return this.ended(record);
  }

  private async ended(record: OwnedProcess): Promise<void> {
    await Promise.race([
      record.abandoned,
      (async () => {
        await record.closed;
        await this.callbacks(record);
        await record.retirement;
        await record.proof;
      })(),
    ]);
  }

  drainAll(): Promise<void> {
    return this.drain(() => true);
  }

  private require(child: ProviderChild): OwnedProcess {
    const record = this.byChild.get(child);
    if (!record) throw new Error("Provider process has no physical lifecycle owner.");
    return record;
  }

  private async callbacks(record: OwnedProcess): Promise<void> {
    while (record.callbacks.size) await Promise.all(record.callbacks);
  }

  private async drain(include: (record: OwnedProcess) => boolean): Promise<void> {
    const failures: unknown[] = [];
    while (true) {
      const records = [...this.processes].filter(include);
      if (!records.length) break;
      const outcomes = await Promise.allSettled(records.map((record) => this.ended(record)));
      for (const outcome of outcomes)
        if (outcome.status === "rejected") failures.push(outcome.reason);
      // All selected records now have terminal physical facts, including failures.
      for (const record of records) this.release(record);
      if (failures.length) break;
    }
    if (failures.length)
      throw new AggregateError(failures, "Provider process work did not complete successfully.");
  }

  private release(record: OwnedProcess): void {
    if (
      record.didClose &&
      !record.callbacks.size &&
      record.proofState === "verified" &&
      (!record.retiring || record.retirementSettled)
    )
      this.processes.delete(record);
  }
}
