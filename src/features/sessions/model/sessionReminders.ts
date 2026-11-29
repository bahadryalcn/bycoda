import { formatDate } from "../../../shared/i18n";
import { localHostRequest, localHostSessionRow } from "../../connections/public/localHost";
import type { HarnessId } from "./session";

export type SessionReminder = {
  sessionId: string;
  dueAt: number;
  firedAt: number | null;
  title: string;
  harness: HarnessId;
  cwd: string;
};

export type ReminderTarget = Pick<SessionReminder, "sessionId" | "dueAt">;

export function reminderTime(preset: string, now = new Date()): number | null {
  if (preset === "reminder:1h") return now.getTime() + 60 * 60 * 1000;
  if (preset === "reminder:3h") return now.getTime() + 3 * 60 * 60 * 1000;
  const date = new Date(now);
  if (preset === "reminder:evening") {
    date.setHours(18, 0, 0, 0);
  } else if (preset === "reminder:tomorrow") {
    date.setDate(date.getDate() + 1);
    date.setHours(9, 0, 0, 0);
  } else if (preset === "reminder:next-week") {
    date.setDate(date.getDate() + ((8 - date.getDay()) % 7 || 7));
    date.setHours(9, 0, 0, 0);
  } else {
    return null;
  }
  return date.getTime() > now.getTime() ? date.getTime() : null;
}

export function formatReminderTime(dueAt: number): string {
  return formatReminderTimeWith(dueAt, formatDate);
}

export function formatReminderTimeWith(
  dueAt: number,
  formatDate: (value: number, options: Intl.DateTimeFormatOptions) => string,
): string {
  return formatDate(dueAt, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

type HostReminder = { sessionId: string; dueAt: number; firedAt?: number };

/** The Host's reminders, labelled from its session index; a reminder whose conversation is gone is dropped. */
export async function listReminders(): Promise<SessionReminder[]> {
  const { reminders } = await localHostRequest<{ reminders: HostReminder[] }>(
    "sessionReminders.list",
  );
  return reminders.flatMap((reminder) => {
    const row = localHostSessionRow(reminder.sessionId);
    if (!row) return [];
    return [
      {
        sessionId: reminder.sessionId,
        dueAt: reminder.dueAt,
        firedAt: reminder.firedAt ?? null,
        title: row.summary.title,
        harness: row.summary.harness as HarnessId,
        cwd: row.cwd,
      },
    ];
  });
}

export async function setReminders(sessionIds: readonly string[], dueAt: number): Promise<void> {
  await localHostRequest("sessionReminders.set", { sessionIds, dueAt }, true);
}

export async function clearReminders(
  sessionIds: readonly string[],
  expectedDueAt?: number,
): Promise<void> {
  await localHostRequest(
    "sessionReminders.clear",
    { sessionIds, ...(expectedDueAt === undefined ? {} : { expectedDueAt }) },
    true,
  );
}
