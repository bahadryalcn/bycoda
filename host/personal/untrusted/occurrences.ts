import { iso, localTime, type Agenda, type Formats, type Occurrence } from "../calendar/time.ts";
import {
  endOf,
  field,
  instances,
  instant,
  parseCalendar,
  removeHostileZones,
  time,
  type Component,
  type Time,
} from "./calendar-data.ts";
import type { Progress } from "./refusal.ts";
import { shorten } from "../text.ts";

export type OccurrencesInput = {
  rows: { data: string; eventId: string; etag?: string }[];
  zone: string;
  start: number;
  end: number;
  /** Items that hung an earlier attempt. */
  skip: number[];
  /** False reports every repeating event as unreadable instead of evaluating its rule. */
  repeating: boolean;
  /** Items from here on are reported as unreadable without looking at their times. */
  limit: number;
};
export type OccurrencesResult = Agenda & { unparsed: number };

const itemSteps = 50_000;
const itemResults = 500;
const totalResults = 5_000;

const repeats = (item: Component) =>
  !item.hasProperty("recurrence-id") && (item.hasProperty("rrule") || item.hasProperty("rdate"));

export function expand(input: OccurrencesInput, progress: Progress): OccurrencesResult {
  const { zone, start, end } = input;
  const skip = new Set(input.skip);
  const formats: Formats = new Map();
  const items: Occurrence[] = [];
  const unreadable: string[] = [];
  let unparsed = 0;
  let steps = 400_000;

  const one = (
    item: Component,
    row: OccurrencesInput["rows"][number],
    related: Component[],
  ): Occurrence[] => {
    const found: Occurrence[] = [];
    const moved = item.hasProperty("recurrence-id");
    const recurring = moved || repeats(item);
    // Detached exceptions may move into the query from outside the master range.
    const replaced = new Set(related.map((c) => field(c, "recurrence-id")));
    const first = time(item, "dtstart");
    // An instance that starts before the range can still reach into it. Two days cover any zone.
    const length = () =>
      endOf(item, first, zone, formats).ms - instant(first, item, "dtstart", zone, formats);
    const iterator = repeats(item)
      ? instances(item, zone, start - length() - 2 * 86400000)
      : undefined;
    let next: Time | null = iterator ? iterator.next() : first;
    for (let count = 0; next; count++) {
      if (iterator && (count >= itemSteps || --steps < 0 || found.length >= itemResults))
        throw new Error("Recurrence too dense.");
      const startMs = instant(next, item, "dtstart", zone, formats);
      if (startMs >= end) break;
      if (!replaced.has(next.toString()) && !replaced.has(iso(startMs).replace(".000Z", "Z"))) {
        const to = endOf(item, next, zone, formats);
        if (!Number.isFinite(to.ms) || to.ms < startMs) throw new Error("Invalid event time.");
        if (to.ms > start)
          found.push({
            occurrenceId: moved
              ? field(item, "recurrence-id")
              : recurring
                ? next.toString()
                : undefined,
            localTime: next.isDate ? next.toString() : localTime(startMs, zone),
            eventId: row.eventId,
            etag: row.etag,
            title: shorten(field(item, "summary"), 200),
            recurring,
            busy: field(item, "transp").toUpperCase() !== "TRANSPARENT",
            startMs,
            endMs: to.ms,
            allDay: next.isDate,
            start: next.isDate ? next.toString() : iso(startMs),
            end: to.date ?? iso(to.ms),
          });
      }
      next = iterator ? iterator.next() : null;
    }
    return found;
  };

  const entries: {
    item: Component;
    row: OccurrencesInput["rows"][number];
    related?: Component[];
  }[] = [];
  for (const row of input.rows) {
    let events: Component[];
    try {
      const root = parseCalendar(row.data);
      removeHostileZones(root);
      events = root.getAllSubcomponents("vevent");
    } catch {
      unparsed++;
      unreadable.push("");
      continue;
    }
    const exceptions = new Map<string, Component[]>();
    const ranged = new Set<string>();
    for (const item of events) {
      const property = item.getFirstProperty("recurrence-id");
      if (!property) continue;
      const uid = field(item, "uid");
      exceptions.set(uid, [...(exceptions.get(uid) ?? []), item]);
      // A THISANDFUTURE exception also changes the master, so the whole series is unknown.
      if (property.getParameter("range")) ranged.add(uid);
    }
    for (const item of events) {
      const uid = field(item, "uid");
      const related = item.hasProperty("recurrence-id") ? [] : (exceptions.get(uid) ?? []);
      entries.push({ item, row, related: ranged.has(uid) ? undefined : related });
    }
  }
  // Single events come first, so no repeat rule can use up the results or steps they need.
  const order = entries.map((entry, at) => ({ ...entry, at, repeated: repeats(entry.item) }));
  order.sort((a, b) => Number(a.repeated) - Number(b.repeated));
  for (const { item, row, related, at, repeated } of order) {
    progress(at);
    try {
      if (field(item, "status").toUpperCase() === "CANCELLED") continue;
      if (skip.has(at) || at >= input.limit || !related || (repeated && !input.repeating))
        throw new Error("Unreadable recurrence.");
      const found = one(item, row, related);
      if (items.length + found.length > totalResults) throw new Error("Too many occurrences.");
      items.push(...found);
    } catch {
      // One hostile or broken invitation must not hide every other event.
      unreadable.push(shorten(field(item, "summary"), 200));
    }
  }
  items.sort((a, b) => a.startMs - b.startMs);
  return { items, unreadable, unparsed };
}
