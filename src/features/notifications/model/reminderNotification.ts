/** What a banner needs of a conversation reminder. */
export type DueReminder = {
  sessionId: string;
  dueAt: number;
  firedAt: number | null;
  title: string;
  cwd: string;
};

/** A reminder fired longer ago than this (the app was closed) keeps its in-app notice only. */
const FRESH_MS = 60_000;

export const reminderKey = ({ sessionId, dueAt }: Pick<DueReminder, "sessionId" | "dueAt">) =>
  `reminder:${sessionId}:${dueAt}`;

/** The reminder behind a clicked banner, or null when the banner was about something else. */
export function reminderFromClick(target: string): { sessionId: string; dueAt: number } | null {
  const match = /^reminder:(.+):(\d+)$/.exec(target);
  return match ? { sessionId: match[1]!, dueAt: Number(match[2]) } : null;
}

/** Whether the Host fired this reminder just now, so its banner is still owed. */
export function reminderJustFired(reminder: DueReminder, now: number): boolean {
  return reminder.firedAt !== null && Math.abs(now - reminder.firedAt) < FRESH_MS;
}
