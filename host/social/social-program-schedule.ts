import { addCivilDays } from "../../src/shared/lib/time/ownerDay";
import { zoneInstant, zoneTime } from "../../src/shared/lib/time/zoneClock";
import { createHash } from "node:crypto";
import type { ProgramSchedule } from "../../src/features/social/model/socialProgram";

const MINUTE = 60_000;
function clock(value: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error("Use HH:mm for publishing times.");
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}
export function parseProgramSchedule(raw: unknown): ProgramSchedule {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Choose a publishing schedule.");
  const s = raw as ProgramSchedule;
  const keys = [
    "mode",
    "timeZone",
    "startsAt",
    "endsAt",
    "days",
    "monthDay",
    "startTime",
    "endTime",
    "times",
    "minIntervalMinutes",
    "maxIntervalMinutes",
    "frequency",
    "period",
  ];
  if (Object.keys(s).some((k) => !keys.includes(k))) throw new Error("Unknown schedule field.");
  if (!["interval", "times", "frequency"].includes(s.mode) || !["day", "week"].includes(s.period))
    throw new Error("Invalid schedule mode.");
  if (typeof s.timeZone !== "string" || s.timeZone.length > 100)
    throw new Error("Choose an IANA timezone.");
  if (!s.timeZone) throw new Error("Invalid schedule date or timezone.");
  zoneTime(s.timeZone, 0);
  if (
    !Number.isSafeInteger(s.startsAt) ||
    s.startsAt < 0 ||
    (s.endsAt !== undefined && (!Number.isSafeInteger(s.endsAt) || s.endsAt <= s.startsAt))
  )
    throw new Error("Invalid repeating post dates.");
  if (
    !Array.isArray(s.days) ||
    !s.days.length ||
    s.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)
  )
    throw new Error("Select publishing days.");
  if (
    s.monthDay !== undefined &&
    (!Number.isInteger(s.monthDay) ||
      s.monthDay < 1 ||
      s.monthDay > 31 ||
      s.mode !== "times" ||
      new Set(s.days).size !== 7)
  )
    throw new Error("A monthly schedule needs a date from 1 to 31, fixed times and every weekday.");
  clock(s.startTime);
  clock(s.endTime);
  if (!Array.isArray(s.times) || !s.times.length || s.times.length > 48)
    throw new Error("Choose 1–48 publishing times.");
  s.times.forEach(clock);
  if (
    ![s.minIntervalMinutes, s.maxIntervalMinutes, s.frequency].every(Number.isSafeInteger) ||
    s.minIntervalMinutes < 1 ||
    s.maxIntervalMinutes < s.minIntervalMinutes ||
    s.maxIntervalMinutes > 10080 ||
    s.frequency < 1 ||
    s.frequency > 48
  )
    throw new Error("Invalid publishing interval or frequency.");
  const days = [...new Set(s.days)].sort();
  const span = (clock(s.endTime) - clock(s.startTime) + 1440) % 1440 || 1440;
  const maxPerDay = s.period === "day" ? s.frequency : Math.ceil(s.frequency / days.length);
  if (s.mode === "frequency" && maxPerDay > span)
    throw new Error(
      "Widen the publishing window or reduce the frequency: each post needs a distinct minute.",
    );
  return { ...s, days, times: [...new Set(s.times)].sort() };
}
export function programWindow(s: ProgramSchedule, at: number) {
  const p = zoneTime(s.timeZone, at),
    start = clock(s.startTime),
    end = clock(s.endTime);
  // An overnight window belongs to its starting weekday.
  const day = start > end && p.minute < end ? (p.weekday === 1 ? 7 : p.weekday - 1) : p.weekday;
  return (
    s.days.includes(day) &&
    (start === end ||
      (start < end ? p.minute >= start && p.minute < end : p.minute >= start || p.minute < end))
  );
}
export function programDay(s: ProgramSchedule, at: number) {
  return zoneTime(s.timeZone, at).day;
}

/** Local dates that can hold the next slot, starting with `base`. */
function candidateDates(s: ProgramSchedule, base: string): (string | undefined)[] {
  const { monthDay } = s;
  if (monthDay !== undefined) {
    const [year, month] = base.split("-").map(Number);
    return [month, month + 1].map((item) => {
      const lastDay = new Date(Date.UTC(year, item, 0)).getUTCDate();
      const date = new Date(Date.UTC(year, item - 1, Math.min(monthDay, lastDay)));
      return date.toISOString().slice(0, 10);
    });
  }
  // Overnight frequency slots retain the weekday of their window's start.
  const first = s.mode === "frequency" && clock(s.startTime) > clock(s.endTime) ? -1 : 0;
  return Array.from({ length: 9 - first }, (_, index) => addCivilDays(base, first + index));
}

/** The remaining slots of the first local date that has one. Gaps advance to the first valid
 * local minute; a fold chooses its first UTC occurrence. Only a bounded date window is scanned. */
function slots(s: ProgramSchedule, from: number): number[] {
  const result: number[] = [];
  for (const localDate of candidateDates(s, zoneTime(s.timeZone, from).day)) {
    // Every slot of a later date comes after these.
    if (result.length) break;
    if (!localDate) continue;
    const weekday = new Date(`${localDate}T12:00:00Z`).getUTCDay() || 7;
    if (!s.days.includes(weekday)) continue;
    const start = clock(s.startTime),
      end = clock(s.endTime),
      span = (end - start + 1440) % 1440 || 1440;
    let requested: number[];
    if (s.mode === "times") requested = s.times.map(clock);
    else {
      const days = [...s.days].sort((a, b) => a - b),
        dayIndex = days.indexOf(weekday);
      const count =
        s.period === "day"
          ? s.frequency
          : Math.floor(s.frequency / days.length) + (dayIndex < s.frequency % days.length ? 1 : 0);
      requested = Array.from({ length: count }, (_, i) => start + Math.floor((span * i) / count));
    }
    for (const minute of requested) {
      const dayOffset = Math.floor(minute / 1440),
        targetDay = addCivilDays(localDate, dayOffset),
        targetClock = minute % 1440;
      if (!targetDay) continue;
      const found = zoneInstant(s.timeZone, targetDay, targetClock);
      if (found !== undefined && found >= from) result.push(found);
    }
  }
  return [...new Set(result)].sort((a, b) => a - b);
}
export function nextProgramSlot(s: ProgramSchedule, earliest: number): number | undefined {
  earliest = Math.max(earliest, s.startsAt);
  let at: number | undefined;
  if (s.mode !== "interval") at = slots(s, earliest)[0];
  else {
    let candidate = Math.ceil(earliest / MINUTE) * MINUTE;
    for (let i = 0; i < 9 * 1440; i++, candidate += MINUTE)
      if (programWindow(s, candidate)) {
        at = candidate;
        break;
      }
  }
  return at !== undefined && (s.endsAt === undefined || at <= s.endsAt) ? at : undefined;
}
export function followingProgramSlot(
  s: ProgramSchedule,
  previous: number,
  id: string,
  sequence: number,
) {
  const seed = createHash("sha256")
    .update(JSON.stringify([id, s.minIntervalMinutes, s.maxIntervalMinutes, sequence]))
    .digest()
    .readUInt32BE(0);
  const delta =
    s.mode === "interval"
      ? s.minIntervalMinutes + (seed % (s.maxIntervalMinutes - s.minIntervalMinutes + 1))
      : 1;
  return nextProgramSlot(s, previous + delta * MINUTE);
}
export function previewProgramSchedule(s: ProgramSchedule, count = 10, id = "preview") {
  const dates: number[] = [];
  let at = nextProgramSlot(s, s.startsAt);
  for (let i = 0; i < Math.min(count, 50) && at !== undefined; i++) {
    dates.push(at);
    at = followingProgramSlot(s, at, id, i + 1);
  }
  return dates;
}
