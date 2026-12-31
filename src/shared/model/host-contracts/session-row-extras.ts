import { z } from "zod";

/**
 * What a list shows beside its rows. Installed clients refuse a row with a key they do not
 * know, so these facts have their own query instead of new row fields.
 */
export const SESSION_ROW_EXTRAS_METHOD = "sessions.rowExtras";
export const SESSION_ROW_EXTRAS_CAPABILITY = "sessions.rowExtras.v1";

export const SessionRowExtrasParamsSchema = z.strictObject({
  /** The etag of the answer the caller already holds. */
  known: z.string().max(200).optional(),
});

export const SessionRowExtraSchema = z.strictObject({
  /** The unfinished crew run that owns the session; the Host refuses to archive or delete it. */
  crewManaged: z
    .strictObject({ runId: z.string(), role: z.enum(["coordinator", "member"]) })
    .optional(),
  /** Delegated sessions below this one that wait for the owner; `sessionId` waits longest. */
  childInput: z
    .strictObject({
      sessionId: z.string(),
      kind: z.enum(["approval", "question"]),
      count: z.number().int().positive(),
    })
    .optional(),
  /** Unix milliseconds. */
  settledAt: z.number().optional(),
});
export type SessionRowExtra = z.infer<typeof SessionRowExtraSchema>;

/** `extras` is left out while the caller's copy is current. */
export const SessionRowExtrasResultSchema = z.strictObject({
  etag: z.string(),
  extras: z.record(z.string(), SessionRowExtraSchema).optional(),
});
export type SessionRowExtrasResult = z.infer<typeof SessionRowExtrasResultSchema>;
