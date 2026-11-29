import { z } from "zod";
import { SafeCounterSchema } from "./schemas";

/**
 * Full-text search over the transcripts the Host stores. An FTS5 index in host.db is filled
 * in the background and topped up by each search; `pending` counts conversations not indexed
 * yet (search again later finds more).
 */
export const SESSIONS_SEARCH_METHOD = "sessions.search";
export const SESSIONS_SEARCH_CONTENT_METHOD = "sessions.searchContent";
export const SESSIONS_SEARCH_CAPABILITY = "sessions.search.v1";

const QuerySchema = z.string().trim().min(1).max(500);
const CwdSchema = z.string().min(1).max(4096);

export const SessionsSearchParamsSchema = z.strictObject({
  query: QuerySchema,
  cwd: CwdSchema.optional(),
  includeArchived: z.boolean().optional(),
});
export const SessionsSearchContentParamsSchema = z.strictObject({
  query: QuerySchema,
  cwds: z.array(CwdSchema).max(200).optional(),
  harness: z.string().max(64).optional(),
  includeArchived: z.boolean().optional(),
  since: SafeCounterSchema.optional(),
  until: SafeCounterSchema.optional(),
  /** Retry an index failure the Host retained. */
  retryIndex: z.boolean().optional(),
});

export type SessionSearchHit = {
  kind: "conversation" | "message";
  sessionId: string;
  cwd: string;
  harness: string;
  title: string;
  updatedAt: number;
  blockId?: string;
  role?: string;
  preview: string;
};
export type SessionsSearchResult = { hits: SessionSearchHit[]; truncated: boolean };

export type SessionContentHit = {
  blockId: string;
  role: string;
  /** Message excerpt around the match. */
  snippet: string;
  /** UTF-16 `[start, end)` offsets of the matched words inside `snippet`. */
  ranges: [number, number][];
};
export type SessionContentSession = {
  sessionId: string;
  cwd: string;
  harness: string;
  title: string;
  titleRanges: [number, number][];
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  /** Messages that matched; `hits` carries the first few. */
  hitCount: number;
  hits: SessionContentHit[];
};
export type SessionsSearchContentResult = {
  sessions: SessionContentSession[];
  truncated: boolean;
  pending: number;
  indexError?: string;
};
