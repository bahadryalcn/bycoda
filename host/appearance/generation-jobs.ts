import type { z } from "zod";
import type {
  AppearanceJobResultSchema,
  AppearanceJobSchema,
  AppearanceJobStartParamsSchema,
} from "../../src/shared/model/host-contracts/appearance";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { createAppearanceDesign } from "./create-design";
import { generateThemeSuggestions } from "./theme-suggestions";

export type AppearanceJobStart = z.infer<typeof AppearanceJobStartParamsSchema>;
export type AppearanceJob = z.infer<typeof AppearanceJobSchema>;
export type AppearanceJobResult = z.infer<typeof AppearanceJobResultSchema>;
type Runner = (params: AppearanceJobStart, signal: AbortSignal) => Promise<AppearanceJobResult>;

/** An hour shorter than `background-image.ts` keeps a drawn file, so a result never outlives it. */
const FINISHED_RETENTION_MS = 24 * 60 * 60_000;
/** A read result stays protected this long, because its reply can get lost on the way. */
const READ_GRACE_MS = 60 * 60_000;
const CANCEL_FENCE_MS = 60_000;
const MAX_RUNNING = 8;
const MAX_RUNNING_PER_OWNER = 4;
/** Failed, cancelled and already read jobs. A protected result never counts here. */
const MAX_FINISHED_PER_OWNER = 12;
/** Protected results plus running jobs. At this limit a start is refused; no result is dropped.
 * With the finished jobs above, the list stays below its contract limit of 64. */
const MAX_PROTECTED_PER_OWNER = 48;

type Entry = {
  owner: string;
  job: AppearanceJob;
  controller: AbortController;
  /** The run has not settled; a cancelled one still counts against the limits until it does. */
  active: boolean;
  finishedAt?: number;
  result?: AppearanceJobResult;
  /** When the app last read the result. */
  readAt?: number;
};

async function runJob(
  { jobId: _jobId, name: _name, kind, ...params }: AppearanceJobStart,
  signal: AbortSignal,
): Promise<AppearanceJobResult> {
  if (kind === "themes") return generateThemeSuggestions(params, undefined, signal);
  return { design: await createAppearanceDesign({ ...params, kind }, undefined, signal) };
}

/**
 * Generations the Host owns, so no request, window or connection has to stay open for them.
 * They live in memory: a Host restart ends the provider work and the job with it.
 * Every call is scoped to the device credential that started the job.
 */
export class AppearanceJobs {
  private readonly entries = new Map<string, Entry>();
  /** Cancels that arrived before their start; the late start must not spend anything. */
  private readonly fences = new Map<string, number>();

  constructor(
    private readonly run: Runner = runJob,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Returns at once, and the same id never starts twice. `watch` ties the job to its authority:
   * it receives the abort callback and returns a cleanup that runs when the job settles.
   */
  start(
    params: AppearanceJobStart,
    owner: string,
    watch: (abort: () => void) => () => void,
  ): AppearanceJob {
    this.prune();
    const key = `${owner}:${params.jobId}`;
    const existing = this.entries.get(key);
    if (existing) return existing.job;
    const limit = params.kind === "themes" ? 500 : params.kind === "image" ? 600 : 2000;
    if (params.prompt.length > limit)
      throw new Error(`This prompt must be at most ${limit} characters.`);
    const fenced = this.fences.delete(key);
    const active = [...this.entries.values()].filter((entry) => entry.active);
    if (
      !fenced &&
      (active.length >= MAX_RUNNING ||
        active.filter((entry) => entry.owner === owner).length >= MAX_RUNNING_PER_OWNER)
    )
      throw new Error("Too many generations are running. Wait for one or cancel it first.");
    if (
      !fenced &&
      [...this.entries.values()].filter(
        (entry) => entry.owner === owner && (entry.active || this.isProtected(entry)),
      ).length >= MAX_PROTECTED_PER_OWNER
    )
      throw new Error("Too many finished results are waiting. Open or dismiss some first.");
    const startedAt = this.now();
    const entry: Entry = {
      owner,
      controller: new AbortController(),
      active: !fenced,
      finishedAt: fenced ? startedAt : undefined,
      job: {
        jobId: params.jobId,
        kind: params.kind,
        name: params.name,
        prompt: params.prompt,
        ...(params.kind === "image" ? { imageProvider: params.imageProvider ?? "codex" } : {}),
        status: fenced ? "cancelled" : "running",
        startedAt,
      },
    };
    this.entries.set(key, entry);
    if (!fenced) {
      const release = watch(() => this.stop(entry));
      void this.execute(entry, params).then(release, release);
    }
    return entry.job;
  }

  /** Newest first. */
  list(owner: string): { jobs: AppearanceJob[] } {
    this.prune();
    const jobs = [...this.entries.values()]
      .filter((entry) => entry.owner === owner)
      .map((entry) => entry.job);
    return { jobs: jobs.reverse() };
  }

  result(jobId: string, owner: string): AppearanceJobResult {
    const entry = this.entries.get(`${owner}:${jobId}`);
    if (!entry?.result) throw new Error("This result is no longer available. Generate it again.");
    entry.readAt = this.now();
    return entry.result;
  }

  cancel(jobId: string, owner: string): { status: AppearanceJob["status"] | null } {
    this.prune();
    const key = `${owner}:${jobId}`;
    const entry = this.entries.get(key);
    if (!entry) {
      if (this.fences.size >= 128) this.fences.delete(this.fences.keys().next().value!);
      this.fences.set(key, this.now() + CANCEL_FENCE_MS);
      return { status: null };
    }
    this.stop(entry);
    return { status: entry.job.status };
  }

  /** Forgets a settled job. A running one has to be cancelled first. */
  dismiss(jobId: string, owner: string): { dismissed: boolean } {
    const key = `${owner}:${jobId}`;
    const entry = this.entries.get(key);
    if (entry?.active) return { dismissed: false };
    this.entries.delete(key);
    return { dismissed: true };
  }

  private stop(entry: Entry) {
    if (entry.job.status !== "running") return;
    this.finish(entry, { status: "cancelled" });
    entry.controller.abort(new Error("Generation cancelled"));
  }

  private async execute(entry: Entry, params: AppearanceJobStart) {
    try {
      const result = await this.run(params, entry.controller.signal);
      // A cancel wins over a result that arrives after it.
      if (entry.job.status !== "running") return;
      entry.result = result;
      this.finish(entry, { status: "done" });
    } catch (error) {
      if (entry.job.status !== "running") return;
      const message = (error instanceof Error ? error.message : String(error)).trim();
      this.finish(entry, {
        status: "failed",
        error: truncateGraphemes(message || "The generation failed.", 400).slice(0, 1000),
      });
    } finally {
      entry.active = false;
    }
  }

  private finish(entry: Entry, state: Pick<AppearanceJob, "status" | "error">) {
    entry.job = { ...entry.job, ...state };
    entry.finishedAt = this.now();
  }

  /** A finished result the app has not read, or may not have received yet. */
  private isProtected(entry: Entry): boolean {
    return (
      !!entry.result && (entry.readAt === undefined || this.now() - entry.readAt < READ_GRACE_MS)
    );
  }

  private prune() {
    const now = this.now();
    for (const [key, expires] of this.fences) if (expires <= now) this.fences.delete(key);
    const kept = new Map<string, number>();
    for (const [key, entry] of [...this.entries].reverse()) {
      if (entry.active || entry.finishedAt === undefined) continue;
      if (now - entry.finishedAt >= FINISHED_RETENTION_MS) {
        this.entries.delete(key);
        continue;
      }
      if (this.isProtected(entry)) continue;
      const count = (kept.get(entry.owner) ?? 0) + 1;
      kept.set(entry.owner, count);
      if (count > MAX_FINISHED_PER_OWNER) this.entries.delete(key);
    }
  }
}
