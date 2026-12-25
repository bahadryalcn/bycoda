import { isoTimestamp, utcDay } from "../../../src/shared/lib/time/timestamps.ts";

export function iso(ms: number) {
  const text = isoTimestamp(ms);
  if (!text) throw new RangeError("Invalid event time.");
  return text;
}

const wallClock = (zone: string) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

export type Formats = Map<string, Intl.DateTimeFormat>;

/** The wall time an instant shows in a zone, as `YYYY-MM-DDTHH:MM:SS`. */
export const wallText = (ms: number, zone: string) => wallClock(zone).format(ms).replace(" ", "T");

// RFC 5545 uses the earlier offset for a repeated wall time and the pre-gap
// offset for a nonexistent one. IANA zones also work without a VTIMEZONE.
export function wallTime(value: string, zone: string, formats: Formats = new Map()) {
  if (value.endsWith("Z")) return Date.parse(value);
  const wall = Date.parse(value + (value.length === 10 ? "T00:00:00Z" : "Z"));
  const fmt = formats.get(zone) ?? wallClock(zone);
  if (formats.size < 128) formats.set(zone, fmt);
  const offset = (at: number) => Date.parse(fmt.format(at).replace(" ", "T") + "Z") - at;
  const first = wall - offset(wall - 86400000);
  if (first + offset(first) === wall) return first;
  const second = wall - offset(wall + 86400000);
  return second + offset(second) === wall ? second : first;
}

export const localTime = (ms: number, zone: string) =>
  wallText(ms, zone).slice(0, 16).replace("T", " ");

export function today(zone: string, now = Date.now()) {
  const date = localTime(now, zone).slice(0, 10);
  const tomorrow = utcDay(Date.parse(date) + 86400000);
  return { start: iso(wallTime(date, zone)), end: iso(wallTime(tomorrow, zone)) };
}

export type Occurrence = {
  occurrenceId?: string;
  localTime: string;
  start: string;
  end: string;
  title: string;
  allDay: boolean;
  busy: boolean;
  eventId: string;
  etag?: string;
  startMs: number;
  endMs: number;
  recurring: boolean;
};
/** `unreadable` names events whose times are unknown, so the range is not fully known. */
export type Agenda = { items: Occurrence[]; unreadable: string[] };

export function intervals(
  items: Pick<Occurrence, "busy" | "startMs" | "endMs">[],
  start: number,
  end: number,
) {
  let cursor = start;
  const free: { start: string; end: string }[] = [];
  const gap = (to: number) => {
    if (to > cursor) free.push({ start: iso(cursor), end: iso(to) });
  };
  for (const entry of items) {
    if (!entry.busy) continue;
    gap(entry.startMs);
    cursor = Math.max(cursor, entry.endMs);
  }
  gap(end);
  return free;
}
