import { z } from "zod";
import { IdentifierSchema, SafeCounterSchema } from "./schemas";

/**
 * One "come back to this conversation" time per conversation, kept by the Host. The Host
 * stores and marks them fired; showing the notification stays with each client window.
 */
export const SESSION_REMINDERS_LIST_METHOD = "sessionReminders.list";
export const SESSION_REMINDERS_SET_METHOD = "sessionReminders.set";
export const SESSION_REMINDERS_CLEAR_METHOD = "sessionReminders.clear";
export const SESSION_REMINDERS_TAKE_DUE_METHOD = "sessionReminders.takeDue";
export const SESSION_REMINDERS_CAPABILITY = "sessionReminders.v1";
/** This Host turned saved `snoozedUntil` times into reminders and keeps doing so for old phones. */
export const SESSION_REMINDERS_SNOOZE_CAPABILITY = "sessionReminders.snoozeCopied.v1";

export const SessionRemindersListParamsSchema = z.strictObject({});
export const SessionRemindersSetParamsSchema = z.strictObject({
  sessionIds: z.array(IdentifierSchema).min(1).max(200),
  /** Unix milliseconds. */
  dueAt: SafeCounterSchema.min(1),
});
export const SessionRemindersClearParamsSchema = z.strictObject({
  sessionIds: z.array(IdentifierSchema).min(1).max(200),
  /** Clear only a reminder still due at this time; a changed one is left alone. */
  expectedDueAt: SafeCounterSchema.optional(),
});
/** Marks every reminder due at or before now as fired and returns it, once. */
export const SessionRemindersTakeDueParamsSchema = z.strictObject({});

export type SessionReminder = { sessionId: string; dueAt: number; firedAt?: number };
export type SessionRemindersListResult = { reminders: SessionReminder[]; revision: number };
export type SessionRemindersTakeDueResult = { due: SessionReminder[]; revision: number };
export const SessionRemindersWriteResultSchema = z.strictObject({ revision: SafeCounterSchema });
export type SessionRemindersWriteResult = z.infer<typeof SessionRemindersWriteResultSchema>;
