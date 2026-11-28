import { z } from "zod";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import {
  QUOTA_HISTORY_MAX_SAMPLES,
  QUOTA_HISTORY_RETENTION_MS,
  QuotaHistorySampleSchema,
  type QuotaHistoryReadParams,
  type QuotaHistorySample,
} from "../../src/shared/model/host-contracts/usage-quota-history";
import type { ProviderRateLimits } from "../../src/shared/model/provider-quota";

const VERSION = 1;
/** Samples kept on disk (about 2 MB); equal to one read, so a full read is never truncated. */
export const QUOTA_HISTORY_STORED_SAMPLES = QUOTA_HISTORY_MAX_SAMPLES;
/** An unchanged reading closer than this to the previous one adds nothing. */
const UNCHANGED_MS = 300_000;
const WRITE_DELAY_MS = 10_000;
const KINDS = ["session", "weekly", "monthly"] as const;

const FileSchema = z.strictObject({
  version: z.literal(VERSION),
  samples: z.array(QuotaHistorySampleSchema),
});

const identity = (sample: Pick<QuotaHistorySample, "account" | "kind" | "at">) =>
  `${sample.account}\u0000${sample.kind}\u0000${sample.at}`;
const seriesKey = (sample: Pick<QuotaHistorySample, "account" | "kind">) =>
  `${sample.account}\u0000${sample.kind}`;

/**
 * Account quota readings of this Host, oldest first, in one atomically written file. Nothing is
 * written before the file was read, so an early reading can never replace a longer history.
 * Writes are coalesced and serialized; a failed write keeps the readings in memory for the next.
 */
export class QuotaHistoryStore {
  private samples: QuotaHistorySample[] | null = null;
  private readonly known = new Set<string>();
  private readonly latest = new Map<string, QuotaHistorySample>();
  private loading: Promise<QuotaHistorySample[]> | null = null;
  private writes: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dirty = false;

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
    private readonly writeDelayMs = WRITE_DELAY_MS,
  ) {}

  private load(): Promise<QuotaHistorySample[]> {
    if (this.samples) return Promise.resolve(this.samples);
    this.loading ??= readStateFile(this.file, (text) => FileSchema.parse(JSON.parse(text)))
      .then((result) => {
        // A corrupt file stays as an evidence copy; the history restarts empty.
        this.samples = [];
        if (result.status === "ok") this.insert(result.value.samples);
        return this.samples;
      })
      .finally(() => {
        // An unreadable file (not corrupt, not missing) is read again next time.
        this.loading = null;
      });
    return this.loading;
  }

  /** Adds samples not yet known, keeps order, retention and the cap; returns how many were added. */
  private insert(incoming: readonly QuotaHistorySample[]): number {
    const samples = this.samples!;
    const cutoff = this.now() - QUOTA_HISTORY_RETENTION_MS;
    let added = 0;
    let ordered = true;
    for (const sample of incoming) {
      if (sample.at <= cutoff || this.known.has(identity(sample))) continue;
      if (samples.length && samples[samples.length - 1].at > sample.at) ordered = false;
      samples.push(sample);
      this.known.add(identity(sample));
      const previous = this.latest.get(seriesKey(sample));
      if (!previous || previous.at <= sample.at) this.latest.set(seriesKey(sample), sample);
      added++;
    }
    if (!ordered) samples.sort((a, b) => a.at - b.at);
    let drop = 0;
    while (drop < samples.length && samples[drop].at <= cutoff) drop++;
    drop = Math.max(drop, samples.length - QUOTA_HISTORY_STORED_SAMPLES);
    if (drop > 0) {
      for (const removed of samples.splice(0, drop)) {
        this.known.delete(identity(removed));
        if (this.latest.get(seriesKey(removed)) === removed)
          this.latest.delete(seriesKey(removed));
      }
    }
    return added;
  }

  /** Records the overall windows of one successful reading. */
  async record(account: string, limits: ProviderRateLimits, at: number): Promise<void> {
    await this.load();
    const fresh: QuotaHistorySample[] = [];
    for (const kind of KINDS) {
      const window = limits[kind];
      if (
        !window ||
        !Number.isFinite(window.usedPercent) ||
        window.usedPercent < 0 ||
        window.usedPercent > 100 ||
        !(window.windowMinutes > 0)
      )
        continue;
      const previous = this.latest.get(seriesKey({ account, kind }));
      if (
        previous &&
        (at <= previous.at ||
          (at - previous.at < UNCHANGED_MS &&
            previous.used === window.usedPercent &&
            previous.resetsAt === window.resetsAt))
      )
        continue;
      const sample = QuotaHistorySampleSchema.safeParse({
        account,
        at: Math.round(at),
        kind,
        used: window.usedPercent,
        minutes: window.windowMinutes,
        resetsAt: window.resetsAt === null ? null : Math.round(window.resetsAt),
      });
      if (sample.success) fresh.push(sample.data);
    }
    if (this.insert(fresh)) this.scheduleWrite();
  }

  /** Idempotent merge of readings kept elsewhere (an older desktop's history). */
  async merge(samples: readonly QuotaHistorySample[]): Promise<number> {
    await this.load();
    const added = this.insert(samples);
    if (added) {
      this.scheduleWrite();
      await this.flush();
    }
    return added;
  }

  async read(
    params: QuotaHistoryReadParams = {},
  ): Promise<{ samples: QuotaHistorySample[]; truncated: boolean }> {
    const samples = await this.load();
    const matching = samples.filter(
      (sample) =>
        (params.sinceMs === undefined || sample.at > params.sinceMs) &&
        (!params.kinds || params.kinds.includes(sample.kind)) &&
        (!params.accounts || params.accounts.includes(sample.account)),
    );
    return {
      samples: matching.slice(-QUOTA_HISTORY_MAX_SAMPLES),
      truncated: matching.length > QUOTA_HISTORY_MAX_SAMPLES,
    };
  }

  private scheduleWrite(): void {
    this.dirty = true;
    if (this.timer) return;
    // shortcut: up to `writeDelayMs` of readings are lost if the Host dies; add a shutdown flush if that matters.
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush().catch((error) => console.warn("Quota history write failed:", error));
    }, this.writeDelayMs);
    this.timer.unref?.();
  }

  /** Writes pending readings now; resolves once they are on disk. */
  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.writes = this.writes
      .catch(() => {})
      .then(async () => {
        if (!this.dirty || !this.samples) return;
        this.dirty = false;
        try {
          await writeFileAtomic(
            this.file,
            JSON.stringify({ version: VERSION, samples: this.samples }),
          );
        } catch (error) {
          this.dirty = true;
          throw error;
        }
      });
    return this.writes;
  }
}

let active: QuotaHistoryStore | undefined;

/** Composition sets the Host's store once; tests and the phone-only CLI leave it unset. */
export function setHostQuotaHistory(store: QuotaHistoryStore | undefined): void {
  active = store;
}
export function hostQuotaHistory(): QuotaHistoryStore | undefined {
  return active;
}

/** Records a successful reading without ever failing or delaying the quota read. */
export function recordHostQuotaReading(
  provider: string,
  accountId: string,
  limits: ProviderRateLimits,
  at: number,
): void {
  // Pi sessions borrow another account's quota; the desktop never kept their history either.
  if (!active || provider.startsWith("pi-")) return;
  void active
    .record(`${provider}:${accountId}`, limits, at)
    .catch((error) => console.warn("Quota history update failed:", error));
}
