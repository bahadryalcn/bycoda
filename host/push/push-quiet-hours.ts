/** The phone owner's daily quiet window, as wall-clock times in the owner's own time zone. */
export type PushQuietHours = { start: string; end: string; timeZone: string };

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** `Intl.DateTimeFormat` is slow to build and quiet hours are read for every phone on every tick. */
const clocks = new Map<string, Intl.DateTimeFormat>();
const MAX_CLOCKS = 32;

/** Throws a RangeError for a time zone this runtime does not know. */
function clockOf(timeZone: string): Intl.DateTimeFormat {
  const known = clocks.get(timeZone);
  if (known) return known;
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  if (clocks.size >= MAX_CLOCKS) clocks.clear();
  clocks.set(timeZone, clock);
  return clock;
}

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));

/** `null` is "no quiet hours"; anything malformed is refused, never read as "no quiet hours". */
export function parsePushQuietHours(value: unknown): PushQuietHours | null {
  if (value === null) return null;
  const { start, end, timeZone } = (typeof value === "object" ? value : {}) as Record<
    string,
    unknown
  >;
  if (
    typeof start !== "string" ||
    typeof end !== "string" ||
    typeof timeZone !== "string" ||
    !CLOCK.test(start) ||
    !CLOCK.test(end) ||
    start === end ||
    timeZone.length > 64
  )
    throw new Error("Invalid push quiet hours");
  try {
    clockOf(timeZone);
  } catch {
    throw new Error("Invalid push quiet hours");
  }
  return { start, end, timeZone };
}

/**
 * Whether `at` (epoch milliseconds) falls in the window. The start minute is quiet, the end minute is
 * not. Comparing the zone's wall clock keeps "22:00 to 07:00" true to the owner's clock across
 * midnight and through daylight saving changes.
 */
export function inQuietHours(quiet: PushQuietHours | null | undefined, at: number): boolean {
  if (!quiet) return false;
  const parts = clockOf(quiet.timeZone).formatToParts(at);
  const part = (type: "hour" | "minute") =>
    Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  const now = part("hour") * 60 + part("minute");
  const start = minutes(quiet.start);
  const end = minutes(quiet.end);
  return start < end ? now >= start && now < end : now >= start || now < end;
}
