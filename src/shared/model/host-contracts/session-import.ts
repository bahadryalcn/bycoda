import { z } from "zod";
import { JsonObjectSchema, SafeCounterSchema } from "./schemas";

/**
 * Provider history import. The desktop reads a provider's own files (native readers) and builds
 * the conversation; the Host stores it as an ordinary conversation under its folder's project.
 * Idempotent: a conversation whose id or provider session (`harness:providerSessionId`) the Host
 * already holds, or whose id was deleted, answers `null` and writes nothing.
 */
export const SESSIONS_IMPORT_METHOD = "sessions.import";
export const SESSIONS_IMPORT_KEYS_METHOD = "sessions.importKeys";
export const SESSIONS_IMPORT_CAPABILITY = "sessions.import.v1";

/** A conversation larger than this (serialized) is refused. */
export const SESSION_IMPORT_MAX_BYTES = 12 * 1024 * 1024;

/**
 * Whether imported blocks hold conversation content. A tail truncated inside one long turn keeps
 * its answer and tool calls but not its prompt, so any of the three counts.
 */
export function hasImportableMessages(blocks: readonly { role?: unknown }[]): boolean {
  return blocks.some(
    (block) => block.role === "user" || block.role === "assistant" || block.role === "tool",
  );
}

export const SessionsImportParamsSchema = z.strictObject({
  /** The renderer's `Session`: id `imp-<provider>-<providerSessionId>`, cwd, blocks, harness... */
  session: JsonObjectSchema,
  /** Unix milliseconds of the provider conversation. */
  createdAt: SafeCounterSchema,
  updatedAt: SafeCounterSchema,
});
export type SessionsImportParams = z.infer<typeof SessionsImportParamsSchema>;
export const SessionsImportKeysParamsSchema = z.strictObject({});

/** Import answers the stored `HostSessionSummary` or `null`; keys answer `string[]`. */
