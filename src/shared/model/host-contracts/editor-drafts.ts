import { z } from "zod";
import { IdentifierSchema, SafeCounterSchema } from "./schemas";

/**
 * Crash recovery for unsaved editor text, one durable row per open document, kept by the Host.
 * The draft stays until the document is saved (`clear`) or the recovery offer is dismissed
 * (`hide`). There is one owner, so no owner epochs or window ownership exist here.
 */
export const EDITOR_DRAFTS_PUT_METHOD = "editorDrafts.put";
export const EDITOR_DRAFTS_READ_METHOD = "editorDrafts.read";
export const EDITOR_DRAFTS_CLEAR_METHOD = "editorDrafts.clear";
export const EDITOR_DRAFTS_INVENTORY_METHOD = "editorDrafts.inventory";
export const EDITOR_DRAFTS_HIDE_METHOD = "editorDrafts.hide";
export const EDITOR_DRAFTS_CAPABILITY = "editorDrafts.v1";

export const EDITOR_DRAFT_MAX_TEXT_BYTES = 2 * 1024 * 1024;
export const EDITOR_DRAFT_MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const EDITOR_DRAFT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const EDITOR_DRAFT_MAX_RECORDS = 1024;
/** Error text prefix of a refused stale `expectedRevision`. */
export const EDITOR_DRAFT_CONFLICT = "editor draft revision conflict";

const EolSchema = z.enum(["lf", "crlf", "cr"]);
const PathSchema = z.string().min(1).max(4096);
const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const EditorDraftPayloadSchema = z.strictObject({
  documentId: IdentifierSchema,
  path: PathSchema,
  text: z.string(),
  eol: EolSchema,
  serializedText: z.string().optional(),
  diskBaseline: z.string(),
  revision: SafeCounterSchema,
});
export type EditorDraftPayload = z.infer<typeof EditorDraftPayloadSchema>;

export const EditorDraftsPutParamsSchema = EditorDraftPayloadSchema.extend({
  /** The revision this write replaces; `null` for the first write of a document. */
  expectedRevision: SafeCounterSchema.nullable(),
});
export const EditorDraftsReadParamsSchema = z.strictObject({ documentId: IdentifierSchema });
export const EditorDraftsClearParamsSchema = z.strictObject({
  documentId: IdentifierSchema,
  revision: SafeCounterSchema,
  /** Clears only this exact draft: revisions start again after a save. */
  payloadDigest: DigestSchema,
});
export const EditorDraftsInventoryParamsSchema = z.strictObject({
  /** When true, lists hidden recovery copies instead of visible ones. */
  hidden: z.boolean().optional(),
});
export const EditorDraftsHideParamsSchema = z.strictObject({
  documentId: IdentifierSchema,
  revision: SafeCounterSchema,
  /** A document's revisions start again after a save, so the revision alone is not its identity. */
  payloadDigest: DigestSchema,
});

export type EditorDraftReceipt = {
  documentId: string;
  revision: number;
  payloadDigest: string;
  textDigest: string;
  serializedTextDigest: string;
  baselineDigest: string;
};
export type EditorDraftInventoryEntry = {
  documentId: string;
  path: string;
  revision: number;
  payloadDigest: string;
  /** Equal to `baselineDigest` when the draft matches the file it was edited from. */
  serializedTextDigest: string;
  baselineDigest: string;
  bytes: number;
  updatedAt: number;
};
export type EditorDraftsInventoryResult = { drafts: EditorDraftInventoryEntry[] };
export const EditorDraftDigestSchema = DigestSchema;
