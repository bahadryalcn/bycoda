const MINUTE = 60_000;
const DAY = 86_400_000;
const MAX_ZONES = 64;
const MAX_DAYS = 1000;

/** From `from` on, the zone's clock is `offset` milliseconds ahead of UTC. */
type Span = { from: number; offset: number };
type Zone = { formatter: Intl.DateTimeFormat; days: Map<number, Span[]> };
const zones = new Map<string, Zone>();

/** Throws a RangeError for an unknown time zone. */
function zoneOf(timeZone: string): Zone {
  let zone = zones.get(timeZone);
  if (!zone) {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      hourCycle: "h23",
    });
    if (zones.size >= MAX_ZONES) zones.delete(zones.keys().next().value!);
    zones.set(timeZone, (zone = { formatter, days: new Map() }));
  }
  return zone;
}

/** Costly: one full Intl conversion. */
function readOffset({ formatter }: Zone, at: number): number {
  const part: Record<string, number> = {};
  for (const { type, value } of formatter.formatToParts(at)) part[type] = Number(value);
  return (
    Date.UTC(part.year!, part.month! - 1, part.day, part.hour, part.minute, part.second) -
    Math.floor(at / 1000) * 1000
  );
}

/**
 * The offsets of one UTC day. A zone changes its clock at most once in a UTC day, so two
 * conversions describe a normal day and a search finds the minute of a change.
 */
function spansOf(zone: Zone, dayStart: number): Span[] {
  const known = zone.days.get(dayStart);
  if (known) return known;
  const offset = readOffset(zone, dayStart);
  const next = readOffset(zone, dayStart + DAY);
  const spans: Span[] = [{ from: dayStart, offset }];
  if (next !== offset) {
    let low = 0;
    let high = DAY / MINUTE;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (readOffset(zone, dayStart + middle * MINUTE) === offset) low = middle;
      else high = middle;
    }
    if (high < DAY / MINUTE) spans.push({ from: dayStart + high * MINUTE, offset: next });
  }
  if (zone.days.size >= MAX_DAYS) zone.days.delete(zone.days.keys().next().value!);
  zone.days.set(dayStart, spans);
  return spans;
}

export type ZoneTime = {
  /** Local date as YYYY-MM-DD. */
  day: string;
  /** Minutes since local midnight on the clock. */
  minute: number;
  /** Monday is 1, Sunday is 7. */
  weekday: number;
};

/** The local date and clock at an instant. Throws a RangeError for an unknown zone or time. */
export function zoneTime(timeZone: string, at: number): ZoneTime {
  const spans = spansOf(zoneOf(timeZone), Math.floor(at / DAY) * DAY);
  const changed = spans[1] !== undefined && spans[1].from <= at;
  const local = at + spans[changed ? 1 : 0]!.offset;
  const dayStart = Math.floor(local / DAY) * DAY;
  const date = new Date(dayStart);
  return {
    day: date.toISOString().slice(0, 10),
    minute: Math.floor((local - dayStart) / MINUTE),
    weekday: date.getUTCDay() || 7,
  };
}

/**
 * The first whole UTC minute at which the clock shows `minute` on the local date. A time the clock
 * skips becomes the next one it shows that day; undefined when the day has none.
 */
export function zoneInstant(timeZone: string, day: string, minute: number): number | undefined {
  const zone = zoneOf(timeZone);
  const base = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(base)) return undefined;
  // Every zone is less than a day away from UTC.
  const spans = [base - DAY, base, base + DAY].flatMap((start) => spansOf(zone, start));
  for (let clock = minute; clock < DAY / MINUTE; clock++)
    for (const [index, { from, offset }] of spans.entries()) {
      const at = Math.ceil((base + clock * MINUTE - offset) / MINUTE) * MINUTE;
      if (at >= from && at < (spans[index + 1]?.from ?? base + 2 * DAY)) return at;
    }
  return undefined;
}
