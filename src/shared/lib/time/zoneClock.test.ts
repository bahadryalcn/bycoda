import { describe, expect, it } from "vitest";
import { zoneInstant, zoneTime } from "./zoneClock";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// Whole, half and quarter hour offsets, a 30 minute change, southern summers and changes at midnight.
const ZONES = [
  "UTC",
  "America/New_York",
  "America/St_Johns",
  "America/Santiago",
  "Europe/Berlin",
  "Africa/Cairo",
  "Africa/Casablanca",
  "Asia/Kathmandu",
  "Australia/Lord_Howe",
  "Pacific/Chatham",
  "Pacific/Kiritimati",
];

/** The slow way: ask Intl for every instant. */
function intlClock(timeZone: string) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (at: number) => {
    const part = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
    return {
      day: `${part.year}-${part.month}-${part.day}`,
      minute: Number(part.hour) * 60 + Number(part.minute),
    };
  };
}

describe("zone clock", () => {
  it.each(ZONES)("reads the same clock as Intl through a year in %s", (timeZone) => {
    const intl = intlClock(timeZone);
    const wrong: string[] = [];
    // 95 minutes visits every time of day and lands beside each clock change.
    for (let at = Date.UTC(2026, 0, 1); at < Date.UTC(2027, 0, 2); at += 95 * MINUTE) {
      const { day, minute } = intl(at);
      const read = zoneTime(timeZone, at);
      if (read.day !== day || read.minute !== minute) wrong.push(new Date(at).toISOString());
    }
    expect(wrong).toEqual([]);
  });

  it.each(ZONES)("finds the instants a minute by minute search finds in %s", (timeZone) => {
    const intl = intlClock(timeZone);
    const changed: string[] = [];
    for (let at = Date.UTC(2026, 0, 1); at < Date.UTC(2027, 0, 1); at += DAY)
      if ((intl(at).minute - intl(at + DAY).minute) % 1440)
        changed.push(intl(at).day, intl(at + DAY).day);
    const wrong: string[] = [];
    for (const day of new Set(["2026-06-15", ...changed])) {
      const base = Date.parse(`${day}T00:00:00Z`);
      const shown = new Map<number, number>();
      for (let at = base - 14 * HOUR; at <= base + 38 * HOUR; at += MINUTE) {
        const read = intl(at);
        if (read.day === day && !shown.has(read.minute)) shown.set(read.minute, at);
      }
      let expected: number | undefined;
      for (let minute = 1439; minute >= 0; minute--) {
        expected = shown.get(minute) ?? expected;
        if (zoneInstant(timeZone, day, minute) !== expected) wrong.push(`${day} ${minute}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("moves a skipped time forward and takes the first of a repeated one", () => {
    const at = (day: string, minute: number) =>
      new Date(zoneInstant("America/New_York", day, minute)!).toISOString();
    expect(at("2026-03-08", 150)).toBe("2026-03-08T07:00:00.000Z");
    expect(at("2026-11-01", 90)).toBe("2026-11-01T05:30:00.000Z");
  });

  it("refuses an unknown time zone", () => {
    expect(() => zoneTime("Mars/Base", 0)).toThrow(RangeError);
  });
});
