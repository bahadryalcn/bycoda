import { z } from "zod";
import { SafeCounterSchema } from "./schemas";

/**
 * Text of Assistant Room composers kept by this computer's Host when something replaced it:
 * another window's draft, a restored backup or the desktop app's old database. Only the owner
 * puts a backup back into a composer.
 */
export const ASSISTANT_DRAFT_BACKUPS_LIST_METHOD = "assistantDrafts.backups.list";
export const ASSISTANT_DRAFT_BACKUPS_READ_METHOD = "assistantDrafts.backups.read";
export const ASSISTANT_DRAFT_BACKUPS_SAVE_METHOD = "assistantDrafts.backups.save";

export const ASSISTANT_DRAFT_BACKUP_PAGE = 32;
/** Above anything the webview's own storage can hold, so a displaced draft always fits. */
export const ASSISTANT_DRAFT_BACKUP_MAX_CHARS = 8_000_000;

const id = z.string().min(1).max(512);
const thread = { environmentId: id, threadId: id };
const hash = z.string().regex(/^[0-9a-f]{64}$/);

export const AssistantDraftBackupsListParamsSchema = z.strictObject({
  ...thread,
  /** The `next` of the page before. */
  before: SafeCounterSchema.optional(),
});
export const AssistantDraftBackupsReadParamsSchema = z.strictObject({ ...thread, hash });
export const AssistantDraftBackupsSaveParamsSchema = z.strictObject({
  ...thread,
  text: z.string().min(1).max(ASSISTANT_DRAFT_BACKUP_MAX_CHARS),
  savedAt: SafeCounterSchema,
});

/** `savedAt` is null for a draft of the old database, which kept no time. */
export type AssistantDraftBackup = { hash: string; bytes: number; savedAt: number | null };
/** Newest first. */
export type AssistantDraftBackupsListResult = { backups: AssistantDraftBackup[]; next?: number };
export type AssistantDraftBackupsReadResult = { text: string; savedAt: number | null };
export type AssistantDraftBackupsSaveResult = { hash: string };
