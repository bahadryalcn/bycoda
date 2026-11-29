import { z } from "zod";
import { IdentifierSchema, SafeCounterSchema } from "./schemas";

/**
 * Per-turn usage recorded in this Host's own transcripts (one row per finished user turn):
 * which conversation, folder, provider account and model, when it started, how long it ran and
 * the token counters the provider reported. Metadata only; no transcript text is read out.
 */
export const USAGE_TURNS_METHOD = "usage.turns.read";
export const USAGE_TURNS_CAPABILITY = "usage.turns.v1";

/** More turns than this in the window answers `truncated: true` with the newest ones. */
export const USAGE_TURNS_MAX = 50_000;

export const UsageTurnsParamsSchema = z.strictObject({
  /** Only this conversation's turns. */
  sessionId: IdentifierSchema.optional(),
  /** Window start, Unix milliseconds (default 0). A turn counts while it overlaps the window. */
  sinceMs: SafeCounterSchema.optional(),
  /** Window end, exclusive (default: now plus 15 minutes). */
  untilMs: SafeCounterSchema.optional(),
});
export type UsageTurnsParams = z.infer<typeof UsageTurnsParamsSchema>;

/** Structurally the renderer's `UsageTurn`. */
export type UsageTurnsRow = {
  sessionId: string;
  title: string;
  /** The conversation's working folder; empty when unknown. */
  project: string;
  provider: string;
  accountId: string | null;
  model: string;
  startedAt: number;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
};
export type UsageTurnsResult = { turns: UsageTurnsRow[]; truncated: boolean };
