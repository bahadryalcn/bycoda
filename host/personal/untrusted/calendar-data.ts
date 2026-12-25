import ICAL from "ical.js";
import { wallText, wallTime, type Formats } from "../calendar/time.ts";

export type Component = InstanceType<typeof ICAL.Component>;
export type Time = InstanceType<typeof ICAL.Time>;

export function parseCalendar(source: string) {
  const data = source.replace(/^\uFEFF/, "").trim();
  if (!/^BEGIN:VCALENDAR\s/i.test(data) || !/END:VCALENDAR$/i.test(data))
    throw new Error("Invalid iCalendar data.");
  return new ICAL.Component(ICAL.parse(data));
}
export const field = (c: Component, name: string) => String(c.getFirstPropertyValue(name) ?? "");

/** ical.js counts months one by one, so an absurd length or step would keep it busy forever. */
const maxDays = 36_600;
const unitDays: Record<string, number> = {
  SECONDLY: 1 / 86400,
  MINUTELY: 1 / 1440,
  HOURLY: 1 / 24,
  DAILY: 1,
  WEEKLY: 7,
  MONTHLY: 30,
  YEARLY: 365,
};

function checkRules(c: Component) {
  for (const property of c.getAllProperties("rrule")) {
    const rule = property.getFirstValue() as InstanceType<typeof ICAL.Recur>;
    const lists = Object.values(rule.parts) as unknown[][];
    if (!(rule.interval * unitDays[rule.freq] <= maxDays) || lists.some((x) => x.length > 1_000))
      throw new Error("Invalid repeat rule.");
  }
}

/**
 * Removes zone definitions that could keep every event of the zone from ever being computed. Real
 * ones change once a year. A well-known zone name still works without its definition.
 */
export function removeHostileZones(root: Component) {
  const hostile = root.getAllSubcomponents("vtimezone").filter((zone) => {
    try {
      return zone.getAllSubcomponents().some((part) => {
        checkRules(part);
        return part
          .getAllProperties("rrule")
          .some((p) => (p.getFirstValue() as { freq?: string }).freq !== "YEARLY");
      });
    } catch {
      return true;
    }
  });
  for (const zone of hostile) root.removeSubcomponent(zone);
  return hostile.length > 0;
}

/**
 * A later start of a daily or weekly series with the same instances from `before` on. It lies whole
 * periods after the real start, and at least one period before `before`, because the first period
 * may be incomplete. Other rules have few instances, or depend on every earlier one.
 */
function laterStart(c: Component, start: Time, before: number) {
  const rules = c.getAllProperties("rrule");
  const rule = rules[0]?.getFirstValue() as InstanceType<typeof ICAL.Recur> | undefined;
  const days = rule?.freq === "DAILY" ? 1 : rule?.freq === "WEEKLY" ? 7 : 0;
  if (!rule || !days || rules.length > 1 || rule.count) return start;
  if (c.hasProperty("rdate") || c.hasProperty("exrule")) return start;
  const period = days * rule.interval;
  const passed = (before - Date.parse(start.toString().slice(0, 10))) / 86400000;
  const periods = Math.floor(passed / period) - 1;
  if (!(periods > 0)) return start;
  const later = start.clone();
  later.adjust(periods * period, 0, 0, 0);
  return later;
}

/** Instances of a series, without its exceptions. Those before `before` may be left out. */
export function instances(c: Component, zone: string, before = -Infinity) {
  const start = time(c, "dtstart");
  checkRules(c);
  // Older dates are not Gregorian. Some address books use 1604 for a birthday without a year.
  if (start.year < 1583) throw new Error("Invalid event time.");
  const until = (c.getFirstPropertyValue("rrule") as { until?: Time | null } | null)?.until;
  if (!start.isDate && start.zone.tzid === "floating" && until?.zone.tzid === "UTC") {
    // Without a VTIMEZONE the start has no offset, so the UTC end of the rule must be a wall time too.
    const tz = c.getFirstProperty("dtstart")?.getFirstParameter("tzid") || zone;
    c = new ICAL.Component(structuredClone(c.toJSON()));
    const rule = c.getFirstPropertyValue("rrule") as InstanceType<typeof ICAL.Recur>;
    rule.until = ICAL.Time.fromDateTimeString(wallText(until.toUnixTime() * 1000, tz));
  }
  const event = new ICAL.Event(c, { exceptions: [] });
  return event.iterator(laterStart(c, event.startDate, before));
}

export function time(c: Component, key: string): Time {
  const value = c.getFirstPropertyValue(key);
  if (!(value instanceof ICAL.Time)) throw new Error("Invalid event time.");
  return value;
}

export function instant(
  t: Time,
  component: Component,
  key: string,
  fallback: string,
  formats: Formats,
) {
  if (!t.isDate && t.zone.tzid !== "floating") return t.toUnixTime() * 1000;
  const tz =
    component.getFirstProperty(key)?.getParameter("tzid") ||
    component.getFirstProperty("dtstart")?.getParameter("tzid") ||
    fallback;
  return wallTime(t.toString(), String(tz), formats);
}

/**
 * End of the instance that starts at `start`. RFC 5545 repeats a DTEND as an exact length, and
 * counts the days of a DURATION on the calendar. Adding a length to a wall time instead moves the
 * end by an hour when the event crosses a clock change.
 */
export function endOf(c: Component, start: Time, zone: string, formats: Formats) {
  const from = instant(start, c, "dtstart", zone, formats);
  const duration = c.getFirstPropertyValue("duration");
  const exact = c.hasProperty("dtend");
  if (!exact && duration instanceof ICAL.Duration) {
    const { weeks, days, hours, minutes, seconds } = duration;
    const length = weeks * 7 + days + hours / 24 + minutes / 1440 + seconds / 86400;
    if (duration.isNegative || !(length <= maxDays)) throw new Error("Invalid event time.");
  }
  if (start.isDate) {
    const day = (t: Time) => Date.parse(t.toString() + "T00:00:00Z") / 86400000;
    let days = 1;
    if (exact) days = day(time(c, "dtend")) - day(time(c, "dtstart"));
    else if (duration instanceof ICAL.Duration) days = duration.weeks * 7 + duration.days;
    if (!Number.isInteger(days) || days < 0 || days > maxDays)
      throw new Error("Invalid event time.");
    const end = start.clone();
    end.adjust(days || 1, 0, 0, 0);
    return { ms: instant(end, c, "dtstart", zone, formats), date: end.toString() };
  }
  if (exact)
    return {
      ms:
        from +
        instant(time(c, "dtend"), c, "dtend", zone, formats) -
        instant(time(c, "dtstart"), c, "dtstart", zone, formats),
    };
  if (!(duration instanceof ICAL.Duration)) return { ms: from };
  const end = start.clone();
  end.adjust(duration.weeks * 7 + duration.days, 0, 0, 0);
  return {
    ms:
      instant(end, c, "dtstart", zone, formats) +
      (duration.hours * 3600 + duration.minutes * 60 + duration.seconds) * 1000,
  };
}
