import { randomUUID } from "node:crypto";
import { errorText } from "../../src/shared/lib/errors";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import type {
  ProviderOperation,
  ProviderOperationError,
  ProviderOperationPoll,
  ProviderOperationProgress,
} from "../../src/shared/model/host-contracts/provider-operation";

export type ProviderOperationContext = {
  /** Aborted by `cancel`, or when nobody polls the job any more. */
  signal: AbortSignal;
  progress(item: ProviderOperationProgress): void;
};
export type ProviderOperationRunner = (
  operation: ProviderOperation,
  context: ProviderOperationContext,
) => Promise<unknown>;

type Job = {
  controller: AbortController;
  /** Items not yet acknowledged; `base` is the position of the first one. */
  items: ProviderOperationProgress[];
  base: number;
  outcome?: { result: unknown } | { error: ProviderOperationError };
  wake: Set<() => void>;
  lease?: ReturnType<typeof setTimeout>;
  retire?: ReturnType<typeof setTimeout>;
};

const MESSAGE_MAX_CHARS = 4_000;
/** A window that stops polling (closed, crashed, disconnected) loses its operations after this. */
const LEASE_MS = 45_000;
/** A finished job stays readable, so a repeated final poll gets the same answer. */
const RETAIN_MS = 60_000;
const ABANDONED_GRACE_MS = 5 * 60_000;
const MAX_JOBS = 32;
const MAX_PROGRESS_ITEMS = 50_000;

/** The error fields the screens branch on (login error kind, JSON-RPC code, abort), nothing else. */
export function serializeProviderError(error: unknown): ProviderOperationError {
  if (!(error instanceof Error))
    return {
      name: "Error",
      message: truncateGraphemes(errorText(error), MESSAGE_MAX_CHARS),
    };
  const fields = error as Error & {
    code?: unknown;
    harness?: unknown;
    exitCode?: unknown;
    detail?: unknown;
  };
  return {
    name: error.name,
    message: truncateGraphemes(error.message, MESSAGE_MAX_CHARS),
    ...(typeof fields.code === "string" || typeof fields.code === "number"
      ? { code: fields.code }
      : {}),
    ...(typeof fields.harness === "string" ? { harness: fields.harness } : {}),
    ...(typeof fields.exitCode === "number" || fields.exitCode === null
      ? { exitCode: fields.exitCode }
      : {}),
    ...(typeof fields.detail === "string"
      ? { detail: truncateGraphemes(fields.detail, MESSAGE_MAX_CHARS) }
      : {}),
  };
}

/**
 * Provider operations the renderer started, one job each. The renderer polls; a job that is not
 * polled for `leaseMs` is cancelled, so a closed window leaves no provider child running.
 */
export class ProviderOperations {
  private readonly jobs = new Map<string, Job>();
  private closed = false;

  constructor(
    private readonly runner: ProviderOperationRunner,
    private readonly leaseMs = LEASE_MS,
  ) {}

  start(operation: ProviderOperation): { id: string } {
    if (this.closed) throw new DOMException("Host stopping", "AbortError");
    if (this.jobs.size >= MAX_JOBS) throw new Error("Too many provider operations are running.");
    const id = randomUUID();
    const job: Job = { controller: new AbortController(), items: [], base: 0, wake: new Set() };
    this.jobs.set(id, job);
    this.renewLease(id, job);
    const push = (item: ProviderOperationProgress) => {
      if (job.outcome) return;
      if (job.items.length >= MAX_PROGRESS_ITEMS) {
        job.controller.abort(new Error("The provider operation produced too much output."));
        return;
      }
      job.items.push(item);
      this.notify(job);
    };
    const settle = (outcome: NonNullable<Job["outcome"]>) => {
      if (job.outcome) return;
      job.outcome = outcome;
      if (job.lease) clearTimeout(job.lease);
      if (job.retire) clearTimeout(job.retire);
      job.retire = setTimeout(() => this.jobs.delete(id), RETAIN_MS);
      job.retire.unref?.();
      this.notify(job);
    };
    // A runner that throws synchronously is a failed job, not a failed start.
    void Promise.resolve()
      .then(() => this.runner(operation, { signal: job.controller.signal, progress: push }))
      .then(
        (result) => settle({ result: result ?? null }),
        (error: unknown) => settle({ error: serializeProviderError(error) }),
      );
    return { id };
  }

  async poll(id: string, after: number, waitMs: number): Promise<ProviderOperationPoll> {
    const job = this.jobs.get(id);
    if (!job) throw new Error("This provider operation is no longer running.");
    this.renewLease(id, job);
    const acknowledged = Math.min(Math.max(after, job.base), job.base + job.items.length);
    if (acknowledged > job.base) {
      job.items.splice(0, acknowledged - job.base);
      job.base = acknowledged;
    }
    if (waitMs > 0 && job.items.length === 0 && !job.outcome) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          job.wake.delete(done);
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        job.wake.add(done);
      });
      if (this.jobs.get(id) === job) this.renewLease(id, job);
    }
    const progress = [...job.items];
    const next = job.base + progress.length;
    if (!job.outcome) return { state: "running", progress, next };
    return "error" in job.outcome
      ? { state: "failed", error: job.outcome.error, progress, next }
      : { state: "done", result: job.outcome.result, progress, next };
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.outcome) return false;
    job.controller.abort(new DOMException("Cancelled", "AbortError"));
    return true;
  }

  /** Host shutdown: stops every running operation and settles held polls without leaking stale ids. */
  close(): void {
    this.closed = true;
    const stopping = new DOMException("Host stopping", "AbortError");
    const stoppingError = serializeProviderError(stopping);
    for (const [id, job] of this.jobs) {
      if (!job.outcome) {
        job.outcome = { error: stoppingError };
        job.controller.abort(stopping);
      }
      if (job.lease) clearTimeout(job.lease);
      if (job.retire) clearTimeout(job.retire);
      this.notify(job);
      this.jobs.delete(id);
    }
  }

  private notify(job: Job) {
    for (const wake of job.wake) wake();
  }

  private renewLease(id: string, job: Job) {
    if (job.outcome) return;
    if (job.lease) clearTimeout(job.lease);
    job.lease = setTimeout(() => {
      job.controller.abort(new Error("The window that started this operation stopped waiting."));
      // The runner settles the job once the provider child is gone, which schedules its removal;
      // a runner that ignores the signal is dropped after its grace period.
      job.retire ??= setTimeout(() => this.jobs.delete(id), ABANDONED_GRACE_MS);
      job.retire.unref?.();
    }, this.leaseMs);
    job.lease.unref?.();
  }
}
