import type { ProgramSchedule } from "../../model/socialProgram";
import { scheduledMs, type ContentDraft, type RepeatDraft } from "./contentDraft";

/** The Host refuses a longer gap between two posts of a program. */
export const REPEAT_MAX_MINUTES = 7 * 24 * 60;

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

const MINUTE = 60_000;

/**
 * When the first post of a repeating draft goes out. The Host plans on whole minutes and passes
 * over one that has begun, so "now" leaves it one full minute to save and turn the post on;
 * otherwise a weekly post would wait a week.
 */
export function repeatStart(draft: ContentDraft, now: number): number {
  return scheduledMs(draft) ?? (Math.floor(now / MINUTE) + 2) * MINUTE;
}

/**
 * The program schedule of a repeat choice. Daily, weekly and monthly keep the clock time of the
 * first post through daylight saving changes; a custom gap is random between its shortest and
 * longest value.
 */
export function repeatSchedule(
  base: ProgramSchedule,
  repeat: RepeatDraft,
  startsAt: number,
): ProgramSchedule {
  if (repeat.every === "custom" || repeat.every === "off")
    return {
      ...base,
      mode: "interval",
      startsAt,
      minIntervalMinutes: repeat.minMinutes,
      maxIntervalMinutes: repeat.maxMinutes,
    };
  const start = new Date(startsAt);
  const pad = (value: number) => String(value).padStart(2, "0");
  return {
    ...base,
    mode: "times",
    // The Host posts on whole minutes, so a start with seconds would skip the first one.
    startsAt: Math.floor(startsAt / 60_000) * 60_000,
    days: repeat.every === "week" ? [start.getDay() || 7] : EVERY_DAY,
    ...(repeat.every === "month" ? { monthDay: start.getDate() } : {}),
    times: [`${pad(start.getHours())}:${pad(start.getMinutes())}`],
  };
}

/** The date `index` repeats after `start`, at midnight. A shorter month uses its last day. */
function repeatDate(every: RepeatDraft["every"], start: Date, index: number): Date {
  const year = start.getFullYear();
  const month = start.getMonth();
  const day = start.getDate();
  if (every !== "month") return new Date(year, month, day + index * (every === "week" ? 7 : 1));
  const lastDay = new Date(year, month + index + 1, 0).getDate();
  return new Date(year, month + index, Math.min(day, lastDay));
}

/** The next dates of a repeat on fixed dates; a custom gap is random, so it has none. */
export function nextRepeatDates(
  repeat: RepeatDraft,
  startsAt: number,
  now: number,
  count = 3,
): number[] {
  if (repeat.every === "off" || repeat.every === "custom" || !Number.isFinite(startsAt)) return [];
  const start = new Date(startsAt);
  const dates: number[] = [];
  const wanted = Math.max(0, Math.min(count, repeat.totalPosts));
  for (let index = 0; dates.length < wanted; index += 1) {
    const at = repeatDate(repeat.every, start, index).setHours(
      start.getHours(),
      start.getMinutes(),
    );
    if (at >= now) dates.push(at);
  }
  return dates;
}
