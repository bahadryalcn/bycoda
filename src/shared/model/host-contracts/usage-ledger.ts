import { z } from "zod";

/**
 * Persistent Host SQLite usage ledger and pre-aggregated 15-minute rollups.
 *
 * One Host owns the usage ledger for its machine across all providers, accounts,
 * account kinds (personal/work/shared), and agent roles (main vs subagent/delegated/crew/task).
 * Retention is capped at 1 year (365 days) so storage and queries remain bounded and fast.
 */
export const HOST_USAGE_LEDGER_QUERY_METHOD = "usage.ledger.query";
export const HOST_USAGE_LEDGER_CAPABILITY = "usage.ledger.v1";

/** Maximum retention window for ledger events and rollups (1 year). */
export const USAGE_LEDGER_RETENTION_DAYS = 365;
export const USAGE_LEDGER_SLOT_SECONDS = 15 * 60;
export const USAGE_LEDGER_MAX_ROLLUPS = 100_000;
export const USAGE_LEDGER_MAX_SESSIONS = 5_000;

export const USAGE_ACCOUNT_KINDS = ["personal", "work", "shared"] as const;
export type UsageAccountKind = (typeof USAGE_ACCOUNT_KINDS)[number];

export const USAGE_ACTOR_KINDS = [
  "main",
  "provider_subagent",
  "delegated",
  "crew",
  "task",
  "automation",
] as const;
export type UsageActorKind = (typeof USAGE_ACTOR_KINDS)[number];

export const UsageLedgerQueryParamsSchema = z.strictObject({
  /** Explicit request by this computer's desktop only. */
  bykitAudit: z.literal(true).optional(),
  /** Inclusive window start, Unix milliseconds. Clamped to retention window. */
  sinceMs: z.number().int().nonnegative(),
  /** Exclusive window end, Unix milliseconds. Defaults to now + slack on the Host. */
  untilMs: z.number().int().positive().optional(),
  /** Optional single-session filter (also includes its child subagent sessions). */
  sessionId: z.string().min(1).max(200).optional(),
  /** Whether to include per-session summaries (default true). */
  includeSessions: z.boolean().optional(),
});
export type UsageLedgerQueryParams = z.infer<typeof UsageLedgerQueryParamsSchema>;

/** One pre-aggregated 15-minute rollup row. */
export type UsageLedgerRollupRow = {
  /** Start of the 15-minute bucket, Unix seconds (UTC). */
  slot: number;
  /** Canonical provider/harness id (claude, codex, grok, antigravity, opencode, pi, omp, fx, cursor, hermes, acp, etc.). */
  provider: string;
  /** Local account profile id (`default` or named profile id). */
  accountId: string;
  /** Human-readable account label (styled when available). */
  accountLabel: string;
  /** Account classification (`personal`, `work`, or `shared`). */
  accountKind: UsageAccountKind;
  /** Model id. */
  model: string;
  /** Working directory path on this Host; empty when unknown. */
  project: string;
  /** Execution actor role (`main`, `provider_subagent`, `delegated`, `crew`, `task`, `automation`). */
  actorKind: UsageActorKind;
  /** Uncached input tokens. */
  input: number;
  /** Output tokens. */
  output: number;
  /** Cache read tokens. */
  cacheRead: number;
  /** 5-minute cache write tokens (or undifferentiated cache write tokens). */
  cacheWrite5m: number;
  /** 1-hour cache write tokens. */
  cacheWrite1h: number;
  /** Measured elapsed agent duration in milliseconds. */
  durationMs: number;
  /** Total turns/requests contributing to this bucket. */
  turns: number;
  /** Turns/requests with valid token counts. */
  meteredTurns: number;
};

/** One recorded session or subagent session summary in the queried window. */
export type UsageLedgerSessionRow = {
  sessionId: string;
  /** Parent session id when this session is a subagent, delegated child, or provider subagent. */
  parentSessionId: string | null;
  title: string;
  project: string;
  provider: string;
  accountId: string;
  accountLabel: string;
  accountKind: UsageAccountKind;
  actorKind: UsageActorKind;
  /** Subagent role/label (e.g. "Review: L1 + L2 diffs" or "agent-abc123") when applicable. */
  subagentLabel: string | null;
  /** Primary model used in this session during the window. */
  model: string;
  turns: number;
  timedTurns: number;
  meteredTurns: number;
  durationMs: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** Earliest turn/request timestamp in window (Unix ms). */
  startedAt: number;
  /** Latest turn/request timestamp in window (Unix ms). */
  lastActivityAt: number;
};

/** Only user turns with a visible Bykit call. No command lines, tool inputs or outputs. */
export type BykitSessionUsage = {
  sessionId: string;
  provider: string;
  model: string;
  calls: Record<string, number>;
  failed: number;
  /** Identical recorded CLI commands within a turn. MCP tool names alone never establish a repeat. */
  repeated: number;
  repeatedAfterFailure: number;
  turns: number;
  /** Entire recorded turns, including cached input. Null if any turn is unmetered. */
  tokens: number | null;
};

export type BykitUsageAudit = {
  activity?: { rows: BykitSessionUsage[]; partial: boolean };
  transcriptFull?: number;
  transcriptPartial?: number;
  mcp?: {
    calls: number;
    matched: number;
    transcriptFull: number;
    transcriptPartial: number;
  };
  version: string;
  sampledAt: number;
  partial: boolean;
  batches: number;
  matched: number;
  turns: number;
  measured: number;
  raw: number;
  printed: number;
};

export type UsageLedgerQueryResult = {
  bykit?: { enabled: true; report?: BykitUsageAudit; unavailable?: true };
  environmentId: string;
  sampledAt: number;
  /** Effective start after retention clamping (Unix ms). */
  sinceMs: number;
  /** Effective end (Unix ms). */
  untilMs: number;
  rollups: UsageLedgerRollupRow[];
  sessions: UsageLedgerSessionRow[];
  coverage: {
    retentionDays: number;
    lastIndexedAt: number | null;
    /** Persisted summary returned while the Host refreshes its CLI index. */
    refreshing?: boolean;
    truncatedRollups: boolean;
    truncatedSessions: boolean;
  };
};
