import { createHash } from "node:crypto";
import type { z } from "zod";
import type {
  AppearanceJobResultSchema,
  AppearanceJobSchema,
  AppearanceJobStartParamsSchema,
} from "../../src/shared/model/host-contracts/appearance";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { createAppearanceDesign } from "./create-design";
import type { AppearanceJobKey, AppearanceJobStore } from "./job-store";
import { generateThemeSuggestions } from "./theme-suggestions";

export type AppearanceJobStart = z.infer<typeof AppearanceJobStartParamsSchema>;
export type AppearanceJob = z.infer<typeof AppearanceJobSchema>;
export type AppearanceJobResult = z.infer<typeof AppearanceJobResultSchema>;
type Runner = (params: AppearanceJobStart, signal: AbortSignal) => Promise<AppearanceJobResult>;
/** Why a job's authority ended: its device lost access, or the Host is stopping. */
export type AppearanceJobEnd = "revoked" | "closing";

/** Failed and cancelled jobs only. Anything protected stays until the owner removes it. */
const FINISHED_RETENTION_MS = 24 * 60 * 60_000;
const CANCEL_FENCE_MS = 60_000;
const MAX_RUNNING = 8;
const MAX_RUNNING_PER_OWNER = 4;
/** Failed and cancelled jobs. A protected one never counts here. */
const MAX_FINISHED_PER_OWNER = 12;
/** Protected plus running jobs. At this limit a start is refused; nothing is dropped.
 * With the finished jobs above, the list stays below its contract limit of 64. */
const MAX_PROTECTED_PER_OWNER = 48;
const MAX_LISTED = 64;

const INTERRUPTED =
  "bycoda Host stopped before this finished. It does not start again by itself. A new try is a separate run and can cost money again.";
const DAMAGED =
  "This generation's saved files are damaged. Other generations are not affected. Generating it again can cost money again.";
const UNSAVED =
  "bycoda Host could not save this result. Save it before the Host restarts, or it will be lost.";

type Entry = {
  key: AppearanceJobKey;
  job: AppearanceJob;
  controller: AbortController;
  /** The run has not settled; a cancelled one still counts against the limits until it does. */
  active: boolean;
  /** The work is paid and its result is being saved, so nothing may stop it any more. */
  saving: boolean;
  finishedAt?: number;
  readAt?: number;
  /** Only when saving it failed. Other results are read from disk. */
  result?: AppearanceJobResult;
  /** Its files cannot be used. They are never overwritten, only removed by the owner. */
  damaged?: boolean;
  /** Settles once the first record is on disk. */
  created: Promise<void>;
  /** One write at a time, so an older record never replaces a newer one. */
  writes: Promise<void>;
};

async function runJob(
  { jobId: _jobId, name: _name, kind, ...params }: AppearanceJobStart,
  signal: AbortSignal,
): Promise<AppearanceJobResult> {
  if (kind === "themes") return generateThemeSuggestions(params, undefined, signal);
  return { design: await createAppearanceDesign({ ...params, kind }, undefined, signal) };
}

const ownerKey = (owner: string) => createHash("sha256").update(owner).digest("hex");
const report = (error: unknown) => console.error("Could not save an appearance job:", error);

/**
 * Generations the Host owns, so no request, window or connection has to stay open for them.
 * A job is saved before its provider work starts, and its result before it shows as done. After a
 * Host restart, finished results are still there, and a job that was running is interrupted: its
 * id never starts again. Every call is scoped to the device credential that started the job.
 */
export class AppearanceJobs {
  private readonly entries = new Map<string, Entry>();
  /** Cancels that arrived before their start; the late start must not spend anything. */
  private readonly fences = new Map<string, number>();
  private loading?: Promise<void>;

  constructor(
    private readonly store: AppearanceJobStore,
    private readonly run: Runner = runJob,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Returns once the job is saved, and the same id never starts twice. `watch` ties the job to its
   * authority: it receives a callback that ends the job, and returns a cleanup that runs when the
   * job settles.
   */
  async start(
    params: AppearanceJobStart,
    owner: string,
    watch: (end: (reason: AppearanceJobEnd) => void) => () => void,
  ): Promise<AppearanceJob> {
    await this.ready();
    this.prune();
    const id = this.id(params.jobId, owner);
    const existing = this.entries.get(id);
    if (existing) {
      await existing.created;
      return existing.job;
    }
    const limit = params.kind === "themes" ? 500 : params.kind === "image" ? 600 : 2000;
    if (params.prompt.length > limit)
      throw new Error(`This prompt must be at most ${limit} characters.`);
    const key = { owner: ownerKey(owner), jobId: params.jobId, kind: params.kind };
    const fenced = this.fences.delete(id);
    if (!fenced) this.checkLimits(key.owner);
    const startedAt = this.now();
    const entry = this.add({
      key,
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
    });
    // Nothing is paid for until a restart can find this id.
    entry.created = this.save(entry);
    try {
      await entry.created;
    } catch (error) {
      await this.forget(entry).catch(report);
      this.entries.delete(id);
      throw new Error("bycoda Host could not save this generation, so it was not started.", {
        cause: error,
      });
    }
    // It may have been cancelled while it was being saved.
    if (entry.job.status === "running") {
      const release = watch((reason) =>
        this.stop(
          entry,
          reason === "closing"
            ? { status: "failed", error: INTERRUPTED, interrupted: true }
            : { status: "cancelled" },
        ),
      );
      void this.execute(entry, params).then(release, release);
    } else entry.active = false;
    return entry.job;
  }

  /** Newest first. */
  async list(owner: string): Promise<{ jobs: AppearanceJob[] }> {
    await this.ready();
    this.prune();
    const jobs = this.ownedBy(ownerKey(owner)).map((entry) => entry.job);
    return { jobs: jobs.reverse().slice(0, MAX_LISTED) };
  }

  async result(jobId: string, owner: string): Promise<AppearanceJobResult> {
    await this.ready();
    const entry = this.entries.get(this.id(jobId, owner));
    if (entry?.job.status !== "done")
      throw new Error("This result is no longer available. Generate it again.");
    if (entry.result) return entry.result;
    const result = await this.store.readResult(entry.key);
    if (!result) {
      this.markDamaged(entry);
      throw new Error(DAMAGED);
    }
    if (entry.readAt === undefined) {
      entry.readAt = this.now();
      void this.save(entry).catch(report);
    }
    return result;
  }

  async cancel(jobId: string, owner: string): Promise<{ status: AppearanceJob["status"] | null }> {
    await this.ready();
    this.prune();
    const id = this.id(jobId, owner);
    const entry = this.entries.get(id);
    if (!entry) {
      if (this.fences.size >= 128) this.fences.delete(this.fences.keys().next().value!);
      this.fences.set(id, this.now() + CANCEL_FENCE_MS);
      return { status: null };
    }
    this.stop(entry, { status: "cancelled" });
    return { status: entry.job.status };
  }

  /** Removes a settled job with its files. A running one has to be cancelled first. */
  async dismiss(jobId: string, owner: string): Promise<{ dismissed: boolean }> {
    await this.ready();
    const entry = this.entries.get(this.id(jobId, owner));
    if (entry?.active) return { dismissed: false };
    if (entry) await this.forget(entry);
    return { dismissed: true };
  }

  /** A failed load is tried again: without it, a known id could start a second time. */
  private ready(): Promise<void> {
    this.loading ??= this.load().catch((error: unknown) => {
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  private async load() {
    for (const { key, record } of await this.store.load()) {
      if (!record) {
        const { jobId, kind } = key;
        const job = { jobId, kind, name: "Generation", prompt: "", startedAt: 0 };
        this.markDamaged(this.add({ key, job: { ...job, status: "failed" } }));
        continue;
      }
      const { job, finishedAt = this.now(), readAt } = record;
      if (job.status !== "running") {
        this.add({ key, job, finishedAt, readAt });
        continue;
      }
      let result: AppearanceJobResult | undefined;
      try {
        result = await this.store.readResult(key);
      } catch (error) {
        // Its result may be readable after the next start, so the record stays as it is.
        console.error("Could not read an appearance job result:", error);
        this.markDamaged(this.add({ key, job }));
        continue;
      }
      // The Host stopped between saving the result and updating the record.
      const entry = this.add({ key, job });
      this.finish(
        entry,
        result ? { status: "done" } : { status: "failed", error: INTERRUPTED, interrupted: true },
      );
    }
  }

  private add(entry: Pick<Entry, "key" | "job"> & Partial<Entry>): Entry {
    const added: Entry = {
      controller: new AbortController(),
      active: false,
      saving: false,
      created: Promise.resolve(),
      writes: Promise.resolve(),
      ...entry,
    };
    this.entries.set(this.entryId(added), added);
    return added;
  }

  private id(jobId: string, owner: string) {
    return `${ownerKey(owner)}:${jobId}`;
  }

  private entryId({ key }: Entry) {
    return `${key.owner}:${key.jobId}`;
  }

  private ownedBy(owner: string): Entry[] {
    return [...this.entries.values()].filter((entry) => entry.key.owner === owner);
  }

  private checkLimits(owner: string) {
    const active = [...this.entries.values()].filter((entry) => entry.active);
    if (
      active.length >= MAX_RUNNING ||
      active.filter((entry) => entry.key.owner === owner).length >= MAX_RUNNING_PER_OWNER
    )
      throw new Error("Too many generations are running. Wait for one or cancel it first.");
    if (
      this.ownedBy(owner).filter((entry) => entry.active || this.isProtected(entry)).length >=
      MAX_PROTECTED_PER_OWNER
    )
      throw new Error(
        "Too many finished generations are waiting. Save or dismiss some in Generate with AI first.",
      );
  }

  private stop(entry: Entry, state: Pick<AppearanceJob, "status" | "error" | "interrupted">) {
    if (entry.job.status !== "running" || entry.saving) return;
    this.finish(entry, state);
    entry.controller.abort(new Error("Generation cancelled"));
  }

  private async execute(entry: Entry, params: AppearanceJobStart) {
    try {
      const result = await this.run(params, entry.controller.signal);
      // A cancel wins over a result that arrives after it.
      if (entry.job.status !== "running") return;
      entry.saving = true;
      try {
        await this.store.saveResult(entry.key, result);
        this.finish(entry, { status: "done" });
      } catch (error) {
        // The work is paid, so the app can still read the result until the Host stops.
        report(error);
        entry.result = result;
        this.finish(entry, { status: "done", error: UNSAVED });
      }
    } catch (error) {
      if (entry.job.status !== "running") return;
      const message = (error instanceof Error ? error.message : String(error)).trim();
      this.finish(entry, {
        status: "failed",
        error: truncateGraphemes(message || "The generation failed.", 400).slice(0, 1000),
      });
    } finally {
      entry.active = false;
      entry.saving = false;
    }
  }

  private finish(entry: Entry, state: Pick<AppearanceJob, "status" | "error" | "interrupted">) {
    entry.job = { ...entry.job, ...state };
    entry.finishedAt = this.now();
    void this.save(entry).catch(report);
  }

  private markDamaged(entry: Entry) {
    entry.damaged = true;
    entry.job = { ...entry.job, status: "failed", error: DAMAGED };
  }

  private save(entry: Entry): Promise<void> {
    const write = entry.writes.then(async () => {
      // An unsaved result keeps its running record, so after a restart it shows as interrupted.
      if (entry.damaged || entry.result || this.entries.get(this.entryId(entry)) !== entry) return;
      const { key, job, finishedAt, readAt } = entry;
      await this.store.saveRecord(key, { owner: key.owner, job, finishedAt, readAt });
    });
    entry.writes = write.catch(() => undefined);
    return write;
  }

  /** Forgets the job once its record is gone. If that fails, the job stays. */
  private forget(entry: Entry): Promise<void> {
    const removal = entry.writes.then(async () => {
      await this.store.remove(entry.key);
      const id = this.entryId(entry);
      if (this.entries.get(id) === entry) this.entries.delete(id);
    });
    entry.writes = removal.catch(() => undefined);
    return removal;
  }

  /**
   * A result stays until the owner saves or dismisses it. Reading it is not enough, because the
   * app may hold the only copy in an unsaved draft. An interrupted or damaged job stays until it
   * is dismissed, so the owner always learns about it.
   */
  private isProtected({ job, damaged }: Entry): boolean {
    return job.status === "done" || !!job.interrupted || !!damaged;
  }

  private prune() {
    const now = this.now();
    for (const [key, expires] of this.fences) if (expires <= now) this.fences.delete(key);
    const kept = new Map<string, number>();
    for (const entry of [...this.entries.values()].reverse()) {
      if (entry.active || entry.finishedAt === undefined || this.isProtected(entry)) continue;
      const count = (kept.get(entry.key.owner) ?? 0) + 1;
      kept.set(entry.key.owner, count);
      if (count <= MAX_FINISHED_PER_OWNER && now - entry.finishedAt < FINISHED_RETENTION_MS)
        continue;
      // Its files follow. If that fails, the next Host start finds and removes them.
      this.entries.delete(this.entryId(entry));
      void this.forget(entry).catch(report);
    }
  }
}
