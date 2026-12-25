import ICAL from "ical.js";
import { iso, wallText, wallTime, type Formats } from "../calendar/time.ts";
import {
  endOf,
  field,
  instances,
  instant,
  parseCalendar,
  removeHostileZones,
  time,
  type Component,
} from "./calendar-data.ts";
import { Refusal, type Progress } from "./refusal.ts";

export type EventChange = {
  title?: string;
  start?: string;
  end?: string;
  attendees?: string[];
  description?: string;
};
export type SeriesInput = {
  source: string;
  /** Absent for a deletion. */
  event?: EventChange;
  scope?: "occurrence" | "series" | "following";
  occurrenceId?: string;
  address: string;
  zone: string;
};
export type SeriesResult =
  | { question: string; code: string }
  | { deleting: boolean; data: string; exact: boolean };
type Property = InstanceType<typeof ICAL.Property>;

const utc = (ms: number) => ICAL.Time.fromJSDate(new Date(ms), true);
const mailbox = (p: Property) =>
  String(p.getFirstValue())
    .replace(/^mailto:/i, "")
    .toLowerCase();

/** Sets one time in the zone the event already uses, so a series keeps its wall time over DST. */
function assign(target: Component, key: string, value: string, like: Property, ctx: Context) {
  target.removeAllProperties(key);
  const prop = new ICAL.Property(key);
  const model = like.getFirstValue();
  const tz = like.getFirstParameter("tzid");
  if (value.length === 10) prop.setValue(ICAL.Time.fromDateString(value));
  else {
    const at = Date.parse(value);
    prop.setValue(utc(at));
    const zoned = model instanceof ICAL.Time && !model.isDate && model.zone.tzid !== "UTC";
    if (zoned && (tz || ctx.recurring)) {
      let text: string;
      let back: number;
      if (model.zone.tzid !== "floating") {
        const local = utc(at).convertToZone(model.zone);
        text = local.toString();
        back = local.toUnixTime() * 1000;
      } else {
        text = wallText(at, tz || ctx.zone);
        back = wallTime(text, tz || ctx.zone);
      }
      // The second pass of a repeated hour has no wall time of its own.
      if (back === Math.floor(at / 1000) * 1000) {
        prop.setValue(ICAL.Time.fromDateTimeString(text));
        if (tz) prop.setParameter("tzid", tz);
      } else if (ctx.recurring && !ctx.single)
        throw new Refusal("series_time_unsupported: This time is ambiguous at a clock change.");
    }
  }
  target.addProperty(prop);
}

type Context = { zone: string; recurring: boolean; single: boolean; address: string };

/** Changes only the supplied fields. Everything else on the event stays as it was. */
function apply(target: Component, event: EventChange, like: Property, ctx: Context) {
  if (event.title !== undefined) target.updatePropertyWithValue("summary", event.title);
  if (event.description !== undefined) {
    // The HTML twin would keep showing the old text.
    target.removeAllProperties("description");
    target.removeAllProperties("x-alt-desc");
    if (event.description) target.addPropertyWithValue("description", event.description);
  }
  if (event.start && event.end) {
    assign(target, "dtstart", event.start, like, ctx);
    assign(target, "dtend", event.end, like, ctx);
    target.removeAllProperties("duration");
  }
  if (event.attendees) {
    const wanted = new Map(event.attendees.map((v) => [v.toLowerCase(), v]));
    for (const prop of target.getAllProperties("attendee")) {
      const known = wanted.delete(mailbox(prop));
      const self = mailbox(prop) === ctx.address.toLowerCase() && event.attendees.length;
      if (!known && !self) target.removeProperty(prop);
    }
    for (const value of wanted.values()) target.addPropertyWithValue("attendee", "mailto:" + value);
    if (!event.attendees.length) target.removeAllProperties("organizer");
    else if (!target.hasProperty("organizer"))
      target.addPropertyWithValue("organizer", "mailto:" + ctx.address);
  }
}

function touch(target: Component, sequence: number) {
  const now = utc(Date.now());
  target.updatePropertyWithValue("sequence", sequence);
  target.updatePropertyWithValue("dtstamp", now);
  if (target.hasProperty("last-modified")) target.updatePropertyWithValue("last-modified", now);
}

function sequence(c: Component) {
  const next = Number(c.getFirstPropertyValue("sequence") ?? 0) + 1;
  if (!Number.isSafeInteger(next)) throw new Refusal("Invalid sequence.");
  return next;
}

/** The moved series must still have the same days, each at the new time. */
function sameDays(before: Component, after: Component, zone: string) {
  const [from, to] = [time(before, "dtstart"), time(after, "dtstart")].map((t) =>
    t.toString().slice(10),
  );
  const [a, b] = [before, after].map((c) => instances(c, zone));
  for (let count = 0; count < 5000; count++) {
    const x = a.next()?.toString();
    const y = b.next()?.toString();
    if (!x && !y) return true;
    if (x?.slice(0, 10) !== y?.slice(0, 10) || x?.slice(10) !== from || y?.slice(10) !== to)
      return false;
  }
  return !field(before, "rrule").includes("UNTIL");
}

function find(master: Component, id: string, zone: string, formats: Formats) {
  const iterator = instances(master, zone);
  for (let count = 0; count < 50_000; count++) {
    const next = iterator.next();
    if (!next) break;
    const at = iso(instant(next, master, "dtstart", zone, formats)).replace(".000Z", "Z");
    if (next.toString() === id || at === id) return { time: next, ids: [next.toString(), at] };
  }
  throw new Refusal("Occurrence unavailable. Refresh events.");
}

export function change(input: SeriesInput, progress: Progress): SeriesResult {
  progress(0);
  const { source, event, scope, address, zone } = input;
  const formats: Formats = new Map();
  // The review shortens an unchanged description. Whatever is still too long is refused there.
  if (source.length > 1_000_000) throw new Refusal("This event is too large to change.");
  const root = parseCalendar(source);
  // A changed event is written back whole, so its zone must not be left out here.
  if (removeHostileZones(root)) throw new Refusal("The time zone of this event is invalid.");
  const items = root.getAllSubcomponents("vevent");
  const masters = items.filter((item) => !item.hasProperty("recurrence-id"));
  if (masters.length !== 1) throw new Refusal("Expected one calendar series.");
  const master = masters[0];
  const uid = field(master, "uid");
  if (!uid || /[\r\n\0]/.test(uid) || items.some((item) => field(item, "uid") !== uid))
    throw new Refusal("Invalid calendar UID.");
  const recurring = master.hasProperty("rrule") || master.hasProperty("rdate") || items.length > 1;
  if (scope === "following")
    throw new Refusal("following_unsupported: Choose one occurrence or the whole series.");
  if (recurring && !scope)
    return { question: "Change just one occurrence or the entire series?", code: "scope_required" };
  if (!recurring && scope === "occurrence") throw new Refusal("Event does not recur.");
  const single = recurring && scope === "occurrence";
  if (!single && !event) return { deleting: true, data: "", exact: true };
  const organizer = field(master, "organizer");
  if (organizer && organizer.toLowerCase() !== "mailto:" + address.toLowerCase())
    throw new Refusal("Only the organizer can change this event.");
  const ctx: Context = { zone, recurring, single, address };
  const like = master.getFirstProperty("dtstart");
  if (!like) throw new Refusal("Invalid event time.");

  if (single) {
    if (!input.occurrenceId)
      return { question: "Which occurrence should change?", code: "occurrence_required" };
    if (items.some((c) => c.getFirstProperty("recurrence-id")?.getParameter("range")))
      throw new Refusal("following_unsupported");
    const found = find(master, input.occurrenceId, zone, formats);
    const tz = like.getFirstParameter("tzid");
    const place = (target: Component, key: string) => {
      target.removeAllProperties(key);
      const prop = target.addPropertyWithValue(key, found.time.clone());
      if (tz) prop.setParameter("tzid", tz);
    };
    const existing = items.filter((c) => found.ids.includes(field(c, "recurrence-id")));
    if (!event) {
      for (const item of existing) root.removeSubcomponent(item);
      const prop = master.addPropertyWithValue("exdate", found.time);
      if (tz) prop.setParameter("tzid", tz);
      touch(master, sequence(master));
    } else {
      let target = existing[0];
      if (!target) {
        const end = endOf(master, found.time, zone, formats);
        target = new ICAL.Component(structuredClone(master.toJSON()));
        for (const key of ["rrule", "rdate", "exdate", "exrule"]) target.removeAllProperties(key);
        root.addSubcomponent(target);
        place(target, "dtstart");
        if (master.hasProperty("dtend"))
          assign(target, "dtend", end.date ?? iso(end.ms), like, ctx);
      }
      place(target, "recurrence-id");
      apply(target, event, like, ctx);
      touch(target, Math.max(sequence(master), sequence(target)));
    }
  } else if (event) {
    let edit = event;
    if (recurring && event.start && event.end) {
      const start = time(master, "dtstart");
      const from = instant(start, master, "dtstart", zone, formats);
      const to = endOf(master, start, zone, formats);
      if (start.isDate !== (event.start.length === 10))
        throw new Refusal("Keep the series date type.");
      const same = start.isDate
        ? event.start === start.toString() && event.end === to.date
        : Date.parse(event.start) === from && Date.parse(event.end) === to.ms;
      if (same) edit = { ...event, start: undefined, end: undefined };
      else if (
        items.length > 1 ||
        ["exdate", "rdate", "exrule"].some((key) => master.hasProperty(key))
      )
        throw new Refusal(
          "series_time_unsupported: This series has moved, added or cancelled occurrences, which a new time would break. Change one occurrence, or only the title, description or attendees.",
        );
    }
    const before = parseCalendar(source)
      .getAllSubcomponents("vevent")
      .find((c) => !c.hasProperty("recurrence-id"))!;
    apply(master, edit, like, ctx);
    if (recurring && edit.start) {
      const [was, now] = [before, master].map((c) => time(c, "dtstart").toString().slice(0, 10));
      if (was !== now)
        throw new Refusal(
          "series_date_unsupported: Use the date of the first occurrence, " +
            was +
            ", to change the time of the whole series. Moving a series to another day is not supported.",
        );
      if (!sameDays(before, master, zone))
        throw new Refusal(
          "series_time_unsupported: The repeat rule of this series does not allow a safe time change.",
        );
    }
    touch(master, sequence(before));
  }
  const exact =
    recurring ||
    !event ||
    !!event.attendees?.length ||
    master.hasProperty("attendee") ||
    /\r?\nATTENDEE[;:]/i.test(source) ||
    root.hasProperty("method") ||
    master
      .getAllSubcomponents("valarm")
      .some((alarm) => field(alarm, "action").toUpperCase() === "EMAIL") ||
    root.getAllSubcomponents().some((c) => !["vevent", "vtimezone"].includes(c.name));
  return { data: root.toString() + "\r\n", deleting: false, exact };
}
