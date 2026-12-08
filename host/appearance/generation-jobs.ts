import { createHash } from "node:crypto";
import type { z } from "zod";
import type {
  AppearanceJobResultSchema,
  AppearanceJobSchema,
  AppearanceJobStartParamsSchema,
} from "../../src/shared/model/host-contracts/appearance";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { createAppearanceDesign } from "./create-design";
import { imagesInUse } from "./images-in-use";
import type { AppearanceJobKey, AppearanceJobStore } from "./job-store";
import { generateThemeSuggestions } from "./theme-suggestions";

export type AppearanceJobStart = z.infer<typeof AppearanceJobStartParamsSchema>;
export type AppearanceJob = z.infer<typeof AppearanceJobSchema>;
export type AppearanceJobResult = z.infer<typeof AppearanceJobResultSchema>;
type Runner = (params: AppearanceJobStart, signal: AbortSignal) => Promise<AppearanceJobResult>;
/** Why a job's authority ended: its device lost access, or the Host is stopping. */
export type AppearanceJobEnd = "revoked" | "closing";
/**
 * Who calls. A list is one device with the credentials it has replaced: it can use the jobs of all
 * of them, and the first name gets its new jobs.
 */
export type AppearanceJobOwner = string | readonly string[];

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
/** The same for the whole Host, including the jobs of removed devices. */
const MAX_PROTECTED = 192;
const MAX_LISTED = 64;
/** How long the jobs of a removed device stay, from when the Host first notices. */
const UNREACHABLE_RETENTION_MS = 30 * 24 * 60 * 60_000;
const UNREACHABLE_CHECK_MS = 60 * 60_000;
/** When saving a result is tried again. After the last one, only opening the result tries again. */
const SAVE_RETRIES_MS = [
  5_000,
  30_000,
  2 * 60_000,
  10 * 60_000,
  30 * 60_000,
  60 * 60_000,
  2 * 60 * 60_000,
  4 * 60 * 60_000,
  8 * 60 * 60_000,
];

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
  /** Only while it is not saved. Other results are read from disk. */
  result?: AppearanceJobResult;
  /** The next try to save `result`, and the try that runs now. */
  retry?: ReturnType<typeof setTimeout>;
  attempt?: Promise<boolean>;
  /** The Host is stopping, so nothing is tried any more. */
  closing?: boolean;
  /** Ends the watch of its authority. */
  release?: () => void;
  /** Its record is damaged or could not be checked, so it is never overwritten. */
  keepRecord?: boolean;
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
/** The keys a caller can use; its new jobs get the first. */
const ownerKeys = (owner: AppearanceJobOwner) =>
  (typeof owner === "string" ? [owner] : owner).map(ownerKey);
const report = (error: unknown) => console.error("Could not save an appearance job:", error);

/**
 * Generations the Host owns, so no request, window or connection has to stay open for them.
 * A job is saved before its provider work starts, and its result before it shows as done. After a
 * Host restart, finished results are still there, and a job that was running is interrupted: its
 * id never starts again. Every call is scoped to its owner.
 */
export class AppearanceJobs {
  private readonly entries = new Map<string, Entry>();
  /** Cancels that arrived before their start; the late start must not spend anything. */
  private readonly fences = new Map<string, number>();
  /** Pruned jobs whose files are being deleted. Their ids cannot start until that is done. */
  private readonly removals = new Map<string, Promise<void>>();
  private loading?: Promise<void>;
  private checkedOwnersAt = -Infinity;

  constructor(
    private readonly store: AppearanceJobStore,
    private readonly run: Runner = runJob,
    private readonly now: () => number = Date.now,
    /** Every owner that can still reach its jobs. Without it, no job counts as out of reach. */
    private readonly reachableOwners?: () => Promise<readonly string[]>,
  ) {}

  /**
   * Returns once the job is saved, and the same id never starts twice. `watch` ties the job to its
   * authority: it receives a callback that ends the job, and returns a cleanup that runs when the
   * job settles.
   */
  async start(
    params: AppearanceJobStart,
    owner: AppearanceJobOwner,
    watch: (end: (reason: AppearanceJobEnd) => void) => () => void,
  ): Promise<AppearanceJob> {
    await this.ready();
    this.prune();
    const keys = ownerKeys(owner);
    const id = `${keys[0]}:${params.jobId}`;
    await this.removals.get(id);
    const existing = this.find(params.jobId, owner);
    if (existing) {
      await existing.created;
      return existing.job;
    }
    const limit = params.kind === "themes" ? 500 : params.kind === "image" ? 600 : 2000;
    if (params.prompt.length > limit)
      throw new Error(`This prompt must be at most ${limit} characters.`);
    if (params.review && params.kind !== "themes")
      throw new Error("Only themes can be reviewed as a conversation sample.");
    const key = { owner: keys[0], jobId: params.jobId, kind: params.kind };
    const fenced = this.fences.delete(id);
    if (!fenced) this.checkLimits(keys);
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
        ...(params.review ? { revision: true } : {}),
        ...(params.review?.auto ? { autoRefine: true } : {}),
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
      entry.release = watch((reason) => {
        if (reason === "closing") {
          entry.closing = true;
          this.settle(entry);
          this.stop(entry, { status: "failed", error: INTERRUPTED, interrupted: true });
        } else this.stop(entry, { status: "cancelled" });
      });
      void this.execute(entry, params).catch(report);
    } else entry.active = false;
    return entry.job;
  }

  /** Newest first. */
  async list(owner: AppearanceJobOwner): Promise<{ jobs: AppearanceJob[] }> {
    await this.ready();
    this.prune();
    void this.removeUnreachable().catch(report);
    const jobs = this.ownedBy(ownerKeys(owner)).map((entry) => entry.job);
    return { jobs: jobs.reverse().slice(0, MAX_LISTED) };
  }

  async result(jobId: string, owner: AppearanceJobOwner): Promise<AppearanceJobResult> {
    await this.ready();
    const entry = this.find(jobId, owner);
    if (entry?.job.status !== "done")
      throw new Error("This result is no longer available. Generate it again.");
    const unsaved = entry.result;
    if (unsaved && (await this.store.isUsable(unsaved))) {
      // The owner opened it. The waits may be over, so try to save it now.
      void this.saveUnsaved(entry).catch(report);
      return unsaved;
    }
    // While its image was checked, it may have been saved.
    const result = entry.result ? undefined : await this.store.readResult(entry.key);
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

  async cancel(
    jobId: string,
    owner: AppearanceJobOwner,
  ): Promise<{ status: AppearanceJob["status"] | null }> {
    await this.ready();
    this.prune();
    const entry = this.find(jobId, owner);
    if (!entry) {
      if (this.fences.size >= 128) this.fences.delete(this.fences.keys().next().value!);
      this.fences.set(`${ownerKeys(owner)[0]}:${jobId}`, this.now() + CANCEL_FENCE_MS);
      return { status: null };
    }
    this.stop(entry, { status: "cancelled" });
    return { status: entry.job.status };
  }

  /** Removes a settled job with its files. A running one has to be cancelled first. */
  async dismiss(jobId: string, owner: AppearanceJobOwner): Promise<{ dismissed: boolean }> {
    await this.ready();
    const entry = this.find(jobId, owner);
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
        this.markDamaged(this.add({ key, job: { ...job, status: "failed" }, keepRecord: true }));
        continue;
      }
      const { job, finishedAt = this.now(), readAt } = record;
      if (job.status !== "running") {
        const entry = this.add({ key, job, finishedAt, readAt });
        // Older Hosts rejected the chat group in valid theme results and marked them damaged.
        if (job.status === "failed" && job.damaged && key.kind === "themes") {
          const result = await this.store.readResult(key).catch((error: unknown) => {
            report(error);
            return undefined;
          });
          if (result?.suggestions?.length && !result.design) {
            entry.job = { ...job, status: "done", damaged: undefined, error: undefined };
            void this.save(entry).catch(report);
          }
        }
        // An image is small enough to check here, so a damaged one never shows as done. A read
        // error proves nothing; opening the result reads it again.
        if (job.status === "done" && key.kind === "image")
          await this.store.readResult(key).then((image) => {
            if (!image) this.markDamaged(entry);
          }, report);
        continue;
      }
      let result: AppearanceJobResult | undefined;
      try {
        result = await this.store.readResult(key);
      } catch (error) {
        // Its result may be readable after the next start, so the record stays as it is.
        console.error("Could not read an appearance job result:", error);
        this.markDamaged(this.add({ key, job, keepRecord: true }));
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

  private entryId({ key }: Entry) {
    return `${key.owner}:${key.jobId}`;
  }

  private isCurrent(entry: Entry) {
    return this.entries.get(this.entryId(entry)) === entry;
  }

  private find(jobId: string, owner: AppearanceJobOwner): Entry | undefined {
    for (const key of ownerKeys(owner)) {
      const entry = this.entries.get(`${key}:${jobId}`);
      if (entry) return entry;
    }
    return undefined;
  }

  private ownedBy(keys: readonly string[]): Entry[] {
    return [...this.entries.values()].filter((entry) => keys.includes(entry.key.owner));
  }

  private checkLimits(keys: readonly string[]) {
    const all = [...this.entries.values()];
    const own = this.ownedBy(keys);
    const running = (entries: Entry[]) => entries.filter((entry) => entry.active).length;
    const kept = (entries: Entry[]) =>
      entries.filter((entry) => entry.active || this.isProtected(entry)).length;
    if (running(all) >= MAX_RUNNING || running(own) >= MAX_RUNNING_PER_OWNER)
      throw new Error("Too many generations are running. Wait for one or cancel it first.");
    if (kept(own) >= MAX_PROTECTED_PER_OWNER)
      throw new Error(
        "Too many finished generations are waiting. Dismiss some in Generate with AI first.",
      );
    if (kept(all) >= MAX_PROTECTED)
      throw new Error(
        "Generations from all devices fill bycoda Host. Dismiss some in Generate with AI on any device. Those of a removed device are deleted after 30 days.",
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
      const image = result.design?.path;
      if (image) imagesInUse.add(image);
      try {
        await this.store.saveResult(entry.key, result);
        if (image) imagesInUse.delete(image);
        this.finish(entry, { status: "done" });
      } catch (error) {
        // The work is paid. Until a later try saves the result, the app can read it from here.
        report(error);
        entry.result = result;
        this.finish(entry, { status: "done", error: UNSAVED });
        this.retryLater(entry, 0);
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
      if (!entry.result) this.settle(entry);
    }
  }

  /** Ends the retries and, once no work runs, the watch of its authority. */
  private settle(entry: Entry) {
    clearTimeout(entry.retry);
    if (entry.active) return;
    entry.release?.();
    entry.release = undefined;
  }

  /** The result is saved, removed or damaged, so nothing needs its copy in memory any more. */
  private dropUnsaved(entry: Entry) {
    if (entry.result?.design?.path) imagesInUse.delete(entry.result.design.path);
    entry.result = undefined;
    this.settle(entry);
  }

  private retryLater(entry: Entry, attempt: number) {
    if (entry.closing || !entry.result || attempt >= SAVE_RETRIES_MS.length) return;
    entry.retry = setTimeout(() => {
      void this.saveUnsaved(entry).then((settled) => {
        if (!settled) this.retryLater(entry, attempt + 1);
      }, report);
    }, SAVE_RETRIES_MS[attempt]);
    entry.retry.unref();
  }

  /** One try at a time, after the entry's other writes. `true` once there is nothing to save. */
  private saveUnsaved(entry: Entry): Promise<boolean> {
    if (entry.attempt) return entry.attempt;
    entry.attempt = entry.writes
      .then(async () => {
        // It may have been dismissed or saved while this waited.
        if (entry.closing || !entry.result || !this.isCurrent(entry)) return true;
        await this.store.saveResult(entry.key, entry.result, { keepSource: true });
        this.dropUnsaved(entry);
        const { error: _error, ...job } = entry.job;
        entry.job = job;
        // If this fails, the next Host start finds the result and updates the record.
        await this.write(entry).catch(report);
        return true;
      })
      .catch((error: unknown) => {
        report(error);
        return false;
      })
      .finally(() => {
        entry.attempt = undefined;
      });
    entry.writes = entry.attempt.then(() => undefined);
    return entry.attempt;
  }

  private finish(entry: Entry, state: Pick<AppearanceJob, "status" | "error" | "interrupted">) {
    entry.job = { ...entry.job, ...state };
    entry.finishedAt = this.now();
    void this.save(entry).catch(report);
  }

  /** A saved failure, so it never shows as done again. Its other files stay until dismissed. */
  private markDamaged(entry: Entry) {
    entry.job = { ...entry.job, status: "failed", error: DAMAGED, damaged: true };
    this.dropUnsaved(entry);
    void this.save(entry).catch(report);
  }

  private save(entry: Entry): Promise<void> {
    const write = entry.writes.then(() => this.write(entry));
    entry.writes = write.catch(() => undefined);
    return write;
  }

  /** Only as a step of `writes`. */
  private async write(entry: Entry): Promise<void> {
    // An unsaved result keeps its running record, so after a restart it shows as interrupted.
    if (entry.keepRecord || entry.result || !this.isCurrent(entry)) return;
    const { key, job, finishedAt, readAt } = entry;
    await this.store.saveRecord(key, { owner: key.owner, job, finishedAt, readAt });
  }

  /** Forgets the job once its record is gone. If that fails, the job stays. */
  private forget(entry: Entry): Promise<void> {
    const removal = entry.writes.then(async () => {
      await this.store.remove(entry.key);
      if (this.isCurrent(entry)) this.entries.delete(this.entryId(entry));
      this.dropUnsaved(entry);
    });
    entry.writes = removal.catch(() => undefined);
    return removal;
  }

  /**
   * A result stays until it is dismissed. Reading it is not enough, because the app may hold the
   * only copy in an unsaved draft. An interrupted or damaged job also stays until it is
   * dismissed, so the owner always learns about it.
   */
  private isProtected({ job }: Entry): boolean {
    return job.status === "done" || !!job.interrupted || !!job.damaged;
  }

  /**
   * Deletes the jobs of owners that have been out of reach for the whole period, because their
   * device was removed. The period is saved first. Any error ends the check without deleting.
   */
  private async removeUnreachable() {
    const now = this.now();
    if (!this.reachableOwners || now - this.checkedOwnersAt < UNREACHABLE_CHECK_MS) return;
    this.checkedOwnersAt = now;
    const reachable = new Set((await this.reachableOwners()).map(ownerKey));
    const before = await this.store.readUnreachable();
    const since: Record<string, number> = {};
    for (const { key } of this.entries.values())
      if (!reachable.has(key.owner)) since[key.owner] = Math.min(before[key.owner] ?? now, now);
    if (JSON.stringify(since) !== JSON.stringify(before)) await this.store.saveUnreachable(since);
    for (const entry of Array.from(this.entries.values()))
      if (!entry.active && now - (since[entry.key.owner] ?? now) >= UNREACHABLE_RETENTION_MS)
        await this.forget(entry);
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
      const id = this.entryId(entry);
      this.entries.delete(id);
      const removal = this.forget(entry)
        .catch(report)
        .finally(() => this.removals.delete(id));
      this.removals.set(id, removal);
    }
  }
}
