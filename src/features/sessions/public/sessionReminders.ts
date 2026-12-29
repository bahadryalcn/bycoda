/** Public contract for notifications: a session's reminders on the Host that owns it. */
export {
  clearReminders,
  listReminders,
  listRemoteReminders,
  ReminderEditError,
  reminderHostId,
  reminderOwner,
  reminderSupport,
  remoteReminderId,
  setReminders,
  supportsReminders,
  useRemindersSupport,
  type ReminderOwnerOutcome,
  type ReminderSupport,
  type ReminderTarget,
  type SessionReminder,
} from "../model/sessionReminders";
