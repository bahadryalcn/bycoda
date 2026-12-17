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
export const COMPOSER_DRAFTS_SCOPED_CAPABILITY = "composerDrafts.scoped.v1";

/** A draft larger than this is refused; it carries pasted attachments as data. */
export const COMPOSER_DRAFT_MAX_BYTES = 8_000_000;

export const ComposerDraftsListParamsSchema = z.union([
  z.strictObject({ scope: z.enum(["ids", "unsent"]).optional() }),
  // A chat inventory also needs unsent rows keyed by tab or Host session.
  z.strictObject({ scope: z.literal("attachments"), sessionId: IdentifierSchema.optional() }),
]);
export type ComposerDraftsListParams = z.infer<typeof ComposerDraftsListParamsSchema>;
export const ComposerDraftTextPatchSchema = z.strictObject({
  text: z.string(),
  baseToken: z.string().min(1).max(256),
});
export type ComposerDraftTextPatch = z.infer<typeof ComposerDraftTextPatchSchema>;

export const ComposerDraftsSetParamsSchema = z.union([
  z.strictObject({
    sessionId: IdentifierSchema,
    /** The renderer's draft object, stored as given (opaque to the Host). */
    draft: JsonObjectSchema,
  }),
  z.strictObject({
    sessionId: IdentifierSchema,
    /**
     * Compact text-only update guarded by a Host-issued baseline token for an
     * identical non-text payload. Older Hosts reject this shape at schema parse
     * time without touching `composer_drafts`.
     */
    textPatch: ComposerDraftTextPatchSchema,
  }),
]);
export const ComposerDraftsClearParamsSchema = z.strictObject({ sessionId: IdentifierSchema });

export type ComposerDraftEntry = { sessionId: string; draft: Record<string, unknown> };
export type ComposerDraftsListResult = {
  /** Full drafts newest first. Unordered presence and attachment projections omit draft bodies. */
  drafts: ComposerDraftEntry[];
  revision: number;
  /** Per-session baseline tokens for large drafts eligible for compact text-only updates. */
  compactTextTokens?: Record<string, string>;
};
export const ComposerDraftsWriteResultSchema = z.strictObject({
  revision: SafeCounterSchema,
  applied: z.boolean().optional(),
  compactTextToken: z.string().min(1).max(256).optional(),
});
export type ComposerDraftsWriteResult = z.infer<typeof ComposerDraftsWriteResultSchema>;
