import { z } from "zod";

/**
 * Hosts advertising this answer the two halves of a project's session list apart: `rows` on
 * `machine.changes` and on the project stream target, and `sessions.lifecycle.states`.
 */
export const SESSION_ROWS_CAPABILITY = "sessions.settledRows.v1";

/**
 * `settled` rows are settled or archived and need nothing from the owner; `active` is every
 * other row. Together they are the whole list, so a client can load the settled ones later.
 */
export const SessionRowsSchema = z.enum(["active", "settled"]);
export type SessionRows = z.infer<typeof SessionRowsSchema>;
