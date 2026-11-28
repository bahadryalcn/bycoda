import { z } from "zod";

/**
 * Provider quota history kept by the Host that reads the quotas. Every successful account
 * reading the Host makes (`usage.quota.read`, the phone limits report, the model pool, live
 * Codex observations) is recorded there, so the desktop no longer keeps a copy in its
 * localStorage. `usage.planShare.read` uses this history when the caller sends no observations.
 */
export const HOST_USAGE_QUOTA_HISTORY_METHOD = "usage.quotaHistory.read";
export const HOST_USAGE_QUOTA_HISTORY_IMPORT_METHOD = "usage.quotaHistory.import";
export const HOST_USAGE_QUOTA_HISTORY = "usage.quotaHistory.v1";

/** Readings older than this are dropped. */
export const QUOTA_HISTORY_RETENTION_MS = 90 * 86_400_000;
/** Samples one read or import may carry. */
export const QUOTA_HISTORY_MAX_SAMPLES = 20_000;

export const QuotaHistoryKindSchema = z.enum(["session", "weekly", "monthly"]);

/** One account window reading; `account` is `provider:accountId`. */
export const QuotaHistorySampleSchema = z.strictObject({
  account: z.string().min(1).max(256),
  at: z.number().int().nonnegative(),
  kind: QuotaHistoryKindSchema,
  used: z.number().min(0).max(100),
  minutes: z
    .number()
    .positive()
    .max(60 * 24 * 31),
  resetsAt: z.number().int().nonnegative().nullable(),
});
export type QuotaHistorySample = z.infer<typeof QuotaHistorySampleSchema>;

export const QuotaHistoryReadParamsSchema = z.strictObject({
  /** Unix milliseconds; only newer readings are returned. */
  sinceMs: z.number().int().nonnegative().optional(),
  kinds: z.array(QuotaHistoryKindSchema).max(3).optional(),
  accounts: z.array(z.string().min(1).max(256)).max(64).optional(),
});
export type QuotaHistoryReadParams = z.infer<typeof QuotaHistoryReadParamsSchema>;

export const QuotaHistoryReadResultSchema = z.strictObject({
  environmentId: z.string(),
  /** Oldest first; the newest `QUOTA_HISTORY_MAX_SAMPLES` when more match. */
  samples: z.array(QuotaHistorySampleSchema).max(QUOTA_HISTORY_MAX_SAMPLES),
  truncated: z.boolean(),
});
export type QuotaHistoryReadResult = z.infer<typeof QuotaHistoryReadResultSchema>;

/** One-time hand-over of the history an older desktop kept; merging is idempotent. */
export const QuotaHistoryImportParamsSchema = z.strictObject({
  samples: z.array(QuotaHistorySampleSchema).max(QUOTA_HISTORY_MAX_SAMPLES),
});
export type QuotaHistoryImportParams = z.infer<typeof QuotaHistoryImportParamsSchema>;
export type QuotaHistoryImportResult = { imported: number };
