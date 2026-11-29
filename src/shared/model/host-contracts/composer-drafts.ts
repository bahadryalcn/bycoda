import { z } from "zod";
import { IdentifierSchema, JsonObjectSchema, SafeCounterSchema } from "./schemas";

/**
 * Unsent composer text, one durable row per conversation, kept by the Host so every window
 * and client of this machine starts from the same draft. The row exists even before the
 * conversation has a transcript (a blank new chat). Distinct from `drafts.presence.report`,
 * which only tells other devices that a draft exists.
 */
export const COMPOSER_DRAFTS_LIST_METHOD = "composerDrafts.list";
export const COMPOSER_DRAFTS_SET_METHOD = "composerDrafts.set";
export const COMPOSER_DRAFTS_CLEAR_METHOD = "composerDrafts.clear";
export const COMPOSER_DRAFTS_CAPABILITY = "composerDrafts.v1";

/** A draft larger than this is refused; it carries pasted attachments as data. */
export const COMPOSER_DRAFT_MAX_BYTES = 8_000_000;

export const ComposerDraftsListParamsSchema = z.strictObject({});
export const ComposerDraftsSetParamsSchema = z.strictObject({
  sessionId: IdentifierSchema,
  /** The renderer's draft object, stored as given (opaque to the Host). */
  draft: JsonObjectSchema,
});
export const ComposerDraftsClearParamsSchema = z.strictObject({ sessionId: IdentifierSchema });

export type ComposerDraftEntry = { sessionId: string; draft: Record<string, unknown> };
export type ComposerDraftsListResult = {
  /** Newest first. A row that no longer parses is skipped, never fatal. */
  drafts: ComposerDraftEntry[];
  revision: number;
};
export const ComposerDraftsWriteResultSchema = z.strictObject({ revision: SafeCounterSchema });
export type ComposerDraftsWriteResult = z.infer<typeof ComposerDraftsWriteResultSchema>;
