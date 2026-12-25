import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { Account } from "../accounts";
import { ConnectionFailure, PersonalError } from "../errors";
import type { Network } from "../mail/smtp";
import { shorten } from "../text";
import { calendarChanged, resourceId } from "./dav";
import type { EventRefs } from "./refs";
import { outcome, pinnedRequest } from "./request";
import { shortText } from "./review";
import { iso, localTime, wallText, wallTime, type Agenda } from "./time";
import type { Mutation, Plan } from "./write";
import { eventZone, ownerZone, type GraphZone } from "./zones";

/** Microsoft Graph v1.0, https://learn.microsoft.com/graph/api/resources/event */
const root = "https://graph.microsoft.com/v1.0/me/calendars";
const maxPages = 20;
const maxRetries = 2;
/** Two waits of this length still leave time within the 30 seconds of one operation. */
const maxRetryWaitMs = 10_000;

const moment = z.object({ dateTime: z.string().max(40), timeZone: z.string().max(80) });
const graphEvent = z.object({
  id: z.string().min(1).max(1024),
  "@odata.etag": z.string().optional(),
  subject: z.string().nullish(),
  start: moment.nullish(),
  end: moment.nullish(),
  originalStartTimeZone: z.string().max(200).nullish(),
  originalEndTimeZone: z.string().max(200).nullish(),
  isAllDay: z.boolean().nullish(),
  isCancelled: z.boolean().nullish(),
  isOrganizer: z.boolean().nullish(),
  isOnlineMeeting: z.boolean().nullish(),
  showAs: z.string().nullish(),
  type: z.string().nullish(),
  seriesMasterId: z.string().max(1024).nullish(),
  location: z.object({ displayName: z.string().nullish() }).nullish(),
  body: z.object({ content: z.string().nullish() }).nullish(),
  attendees: z
    .array(
      z.object({
        type: z.string().nullish(),
        emailAddress: z.object({ address: z.string().nullish(), name: z.string().nullish() }),
      }),
    )
    .nullish(),
});
type GraphEvent = z.infer<typeof graphEvent>;
const listed =
  "id,subject,start,end,isAllDay,isCancelled,showAs,type,seriesMasterId,originalStartTimeZone";
const reviewed =
  listed + ",originalEndTimeZone,isOrganizer,isOnlineMeeting,location,body,attendees";

/**
 * Only the calendars of the signed-in user. Graph writes the same address in several ways, such as
 * `calendars/{id}` and `calendars('{id}')`, and does not always escape the ID.
 */
const inside = (url: URL) =>
  url.origin === new URL(root).origin &&
  !url.username &&
  !url.password &&
  /^\/v1\.0\/me\/calendars(?:$|[/(])/i.test(url.pathname);

async function graph(
  a: Account,
  url: URL,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  signal: AbortSignal,
  network: Network,
  options: { body?: object; etag?: string; effect?: () => Promise<void> } = {},
) {
  // The bearer token must never go to another place.
  if (!inside(url)) throw new PersonalError("Invalid Microsoft calendar endpoint.");
  if (!a.graphToken) throw new ConnectionFailure({ stage: "calendar", code: "sign_in_expired" });
  if (method !== "GET" && !options.effect) throw new PersonalError("Write not authorized.");
  return pinnedRequest(url, {
    method,
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + a.graphToken,
      Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"',
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.etag ? { "If-Match": options.etag } : {}),
    },
    payload: options.body ? JSON.stringify(options.body) : "",
    signal,
    network,
    before: options.effect,
  });
}

/** `Retry-After` is a number of seconds or a date. */
function retryDelay(value: string | undefined) {
  if (!value) return Infinity;
  const wait = /^\d{1,6}$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isNaN(wait) ? Infinity : Math.max(0, wait);
}

async function read(a: Account, url: URL, signal: AbortSignal, network: Network) {
  let reply = await graph(a, url, "GET", signal, network);
  for (let count = 0; reply.status === 429 && count < maxRetries; count++) {
    const wait = retryDelay(reply.retryAfter);
    if (wait > maxRetryWaitMs) break;
    try {
      await delay(wait, undefined, { signal });
    } catch {
      break;
    }
    reply = await graph(a, url, "GET", signal, network);
  }
  if (reply.status === 401)
    throw new ConnectionFailure({ stage: "calendar", code: "sign_in_expired" });
  if (reply.status === 403)
    throw new ConnectionFailure({ stage: "calendar", code: "consent_missing" });
  if (reply.status === 404) throw calendarChanged();
  if (reply.status === 429)
    throw new PersonalError("Microsoft Calendar is busy. Retry later.", "busy");
  if (reply.status !== 200)
    throw new PersonalError("Microsoft Calendar is unavailable.", "unavailable");
  return JSON.parse(reply.data) as unknown;
}

const page = z.object({ value: z.array(z.unknown()), "@odata.nextLink": z.string().optional() });

async function pages(
  a: Account,
  first: URL,
  signal: AbortSignal,
  network: Network,
): Promise<unknown[]> {
  const rows: unknown[] = [];
  let url = first;
  for (let count = 0; count < maxPages; count++) {
    const result = page.parse(await read(a, url, signal, network));
    rows.push(...result.value);
    const next = result["@odata.nextLink"];
    if (!next) return rows;
    url = new URL(next);
  }
  throw new PersonalError("Calendar too complex. Narrow the range.");
}

export async function graphCalendars(a: Account, signal: AbortSignal, network: Network) {
  const url = new URL(root);
  url.searchParams.set("$top", "100");
  url.searchParams.set("$select", "id,name,canEdit");
  const rows = z
    .array(
      z.object({
        id: z.string().min(1).max(1024),
        name: z.string().nullish(),
        canEdit: z.boolean().nullish(),
      }),
    )
    .parse(await pages(a, url, signal, network));
  return rows.map((row) => {
    const url = new URL(root + "/" + encodeURIComponent(row.id));
    return {
      id: resourceId(url),
      name: shorten(row.name || "Calendar", 120),
      url,
      readOnly: row.canEdit !== true,
    };
  });
}

const eventUrl = (a: Account, id: string) => {
  const url = new URL(a.collectionUrl + "/events/" + encodeURIComponent(id));
  url.searchParams.set("$select", reviewed);
  return url;
};
const weak = (etag?: string) => (etag && /^(?:W\/)?"[^"\s]{1,200}"$/.test(etag) ? etag : undefined);

/** Times come back in UTC because no other zone is requested. */
function times(event: GraphEvent, zone: string) {
  const { start, end } = event;
  if (!start || !end || start.timeZone !== "UTC" || end.timeZone !== "UTC")
    throw new Error("Invalid event time.");
  if (event.isAllDay) {
    // An all-day event is a date, not an instant. Both ends must be midnight, either as they are
    // or in the zone the event was made in.
    const own = eventZone(event.originalStartTimeZone)?.iana ?? zone;
    const [from, to] = [start, end].map(({ dateTime }) => {
      const midnight = /^(\d{4}-\d\d-\d\d)T00:00:00(?:\.0+)?$/;
      const date =
        midnight.exec(dateTime) ??
        midnight.exec(wallText(Date.parse(dateTime.slice(0, 19) + "Z"), own));
      if (!date) throw new Error("Invalid event time.");
      return date[1];
    });
    return { start: from, end: to, startMs: wallTime(from, zone), endMs: wallTime(to, zone) };
  }
  const [startMs, endMs] = [start, end].map(({ dateTime }) =>
    Date.parse(dateTime.slice(0, 19) + "Z"),
  );
  return { start: iso(startMs), end: iso(endMs), startMs, endMs };
}

/** What a list and a single read both tell about an event. */
const digest = (event: GraphEvent) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        event.subject,
        event.isAllDay,
        event.start?.dateTime,
        event.end?.dateTime,
        event.showAs,
      ]),
    )
    .digest("hex");

export async function graphAgenda(
  a: Account,
  signal: AbortSignal,
  start: number,
  end: number,
  network: Network,
  refs: EventRefs,
): Promise<Agenda> {
  const url = new URL(a.collectionUrl + "/calendarView");
  // All-day events are dates, so their UTC day can be up to 14 hours away from the owner's day.
  url.searchParams.set("startDateTime", iso(start - 14 * 3600000));
  url.searchParams.set("endDateTime", iso(end + 14 * 3600000));
  url.searchParams.set("$top", "250");
  url.searchParams.set("$select", listed);
  const agenda: Agenda = { items: [], unreadable: [] };
  for (const row of await pages(a, url, signal, network)) {
    const parsed = graphEvent.safeParse(row);
    const title = shorten(parsed.data?.subject ?? "", 200);
    try {
      const event = parsed.data;
      if (!event) throw new Error("Invalid event.");
      if (event.isCancelled) continue;
      const time = times(event, a.timeZone);
      if (time.endMs < time.startMs) throw new Error("Invalid event time.");
      if (time.startMs >= end || time.endMs <= start) continue;
      const recurring = event.type !== "singleInstance";
      const link = eventUrl(a, event.id);
      const eventId = resourceId(link);
      const occurrenceId = recurring ? time.start : undefined;
      const etag = weak(event["@odata.etag"]);
      refs.set(a.id, eventId, {
        href: link.href,
        master: event.seriesMasterId ? eventUrl(a, event.seriesMasterId).href : undefined,
        occurrenceId,
        listed: { etag, digest: digest(event) },
      });
      agenda.items.push({
        ...time,
        eventId,
        occurrenceId,
        title,
        recurring,
        etag,
        allDay: !!event.isAllDay,
        busy: event.showAs !== "free",
        localTime: event.isAllDay ? time.start : localTime(time.startMs, a.timeZone),
      });
    } catch {
      agenda.unreadable.push(title);
    }
  }
  agenda.items.sort((x, y) => x.startMs - y.startMs);
  return agenda;
}

type Fields = {
  title?: string;
  start?: string;
  end?: string;
  attendees?: string[];
  description?: string;
};
const utc: GraphZone = { name: "UTC", iana: "UTC" };

function schedule(value: { start: string; end: string }, zone: string, previous?: GraphEvent) {
  const at = Date.parse(value.start);
  if (value.start.length === 10) {
    // Graph requires midnight in one zone for both ends.
    const own = previous?.isAllDay ? eventZone(previous.originalStartTimeZone) : undefined;
    const { name } = own ?? ownerZone(zone, at);
    const day = (date: string) => ({ dateTime: date + "T00:00:00", timeZone: name });
    return { start: day(value.start), end: day(value.end), isAllDay: true };
  }
  const place = (text: string, target: GraphZone) => {
    const ms = Date.parse(text);
    const wall = wallText(ms, target.iana);
    // The second pass of a repeated hour has no wall time of its own, so it stays an instant.
    return wallTime(wall, target.iana) === Math.floor(ms / 1000) * 1000
      ? { dateTime: wall, timeZone: target.name }
      : { dateTime: iso(ms).slice(0, 19), timeZone: "UTC" };
  };
  // A changed event keeps its own zone, which other people see and a series repeats in.
  const from = previous ? (eventZone(previous.originalStartTimeZone) ?? ownerZone(zone, at)) : utc;
  const to = eventZone(previous?.originalEndTimeZone) ?? from;
  return { start: place(value.start, from), end: place(value.end, to), isAllDay: false };
}

function fields(event: Fields, zone: string, previous?: GraphEvent) {
  const { start, end } = event;
  return {
    ...(event.title === undefined ? {} : { subject: event.title }),
    ...(event.description === undefined
      ? {}
      : { body: { contentType: "text", content: event.description } }),
    ...(start && end ? schedule({ start, end }, zone, previous) : {}),
    ...(event.attendees === undefined
      ? {}
      : {
          attendees: event.attendees.map((address) => {
            const known = previous?.attendees?.find(
              (x) => x.emailAddress.address?.toLowerCase() === address.toLowerCase(),
            );
            return {
              type: known?.type ?? "required",
              emailAddress: {
                address,
                ...(known?.emailAddress.name ? { name: known.emailAddress.name } : {}),
              },
            };
          }),
        }),
  };
}

export async function prepareGraph(
  a: Account,
  args: Mutation,
  signal: AbortSignal,
  network: Network,
  refs: EventRefs,
): Promise<Plan> {
  const load = async (url: URL, signal: AbortSignal) => {
    const event = graphEvent.parse(await read(a, url, signal, network));
    const etag = weak(event["@odata.etag"]);
    if (!etag) throw calendarChanged();
    return { event, etag };
  };
  const finish = (reply: { status: number; data: string }, url?: URL) => {
    if (reply.status === 401)
      throw new ConnectionFailure({ stage: "calendar", code: "sign_in_expired" });
    // A create that conflicts repeats a transaction Graph already knows, so an event may exist.
    const status =
      args.action === "calendar.create" && reply.status === 409 ? "unknown" : outcome(reply.status);
    if (status !== "done") return { status, ...(status === "unknown" ? {} : { effect: "none" }) };
    if (args.action === "calendar.delete") return { status };
    let saved: GraphEvent | undefined;
    try {
      saved = graphEvent.safeParse(JSON.parse(reply.data)).data;
    } catch {
      // The change is applied. Only the new handle is missing, so events must be listed again.
    }
    const link = url ?? (saved && eventUrl(a, saved.id));
    if (!link) return { status };
    const eventId = resourceId(link);
    if (!refs.get(a.id, eventId)) refs.set(a.id, eventId, { href: link.href });
    return { status, eventId, etag: weak(saved?.["@odata.etag"]) };
  };

  if (args.action === "calendar.create") {
    const body = {
      ...fields(args.event, a.timeZone),
      // Graph drops a repeated create with the same value.
      transactionId: createHash("sha256")
        .update(a.id + "\0" + args.requestId)
        .digest("hex")
        .slice(0, 32),
    };
    return {
      exact: !!args.event.attendees?.length,
      review: { previous: null, proposed: body, event: args.event },
      async run(signal, effect) {
        const url = new URL(a.collectionUrl + "/events");
        return finish(await graph(a, url, "POST", signal, network, { body, effect }));
      },
    };
  }

  const ref = refs.get(a.id, args.eventId);
  if (!ref || !ref.href.startsWith(a.collectionUrl + "/events/")) throw calendarChanged();
  if (args.scope === "following")
    throw new PersonalError(
      "following_unsupported: Choose one occurrence or the whole series.",
      "not_supported",
    );
  let url = new URL(ref.href);
  let current = await load(url, signal);
  const recurring = current.event.type !== "singleInstance";
  // An occurrence is computed for a list, where its version can have another name. The direct read
  // is what the owner reviews and what the write is bound to, so an unchanged occurrence passes.
  const same =
    recurring && ref.listed?.etag === args.etag && ref.listed.digest === digest(current.event);
  if (current.etag !== args.etag && !same) throw calendarChanged();
  if (recurring && !args.scope)
    return { question: "Change just one occurrence or the entire series?", code: "scope_required" };
  if (!recurring && args.scope === "occurrence")
    throw new PersonalError("Event does not recur.", "invalid_arguments");
  if (recurring && args.scope === "occurrence") {
    if (!args.occurrenceId)
      return { question: "Which occurrence should change?", code: "occurrence_required" };
    if (args.occurrenceId !== ref.occurrenceId || current.event.type === "seriesMaster")
      throw new PersonalError("Occurrence unavailable. Refresh events.", "conflict");
  } else if (recurring && current.event.type !== "seriesMaster") {
    if (!ref.master) throw calendarChanged();
    url = new URL(ref.master);
    current = await load(url, signal);
  }
  const { event: previous, etag } = current;
  const change = args.action === "calendar.update" ? args.event : undefined;
  if (change) {
    if (previous.isOrganizer !== true)
      throw new PersonalError("Only the organizer can change this event.", "read_only");
    if (change.start && previous.type === "seriesMaster")
      throw new PersonalError(
        "series_time_unsupported: Moving an Outlook series can discard its changed occurrences. Change one occurrence, or only the title, description or attendees.",
        "not_supported",
      );
    if (change.description !== undefined && previous.isOnlineMeeting)
      throw new PersonalError(
        "description_unsupported: Replacing the description would remove the online meeting link.",
        "not_supported",
      );
  }
  const body = change && fields(change, a.timeZone, previous);
  const text = previous.body?.content ?? "";
  return {
    exact:
      !change ||
      previous.type !== "singleInstance" ||
      !!previous.isOnlineMeeting ||
      change.attendees !== undefined ||
      !!previous.attendees?.length,
    review: {
      previous:
        previous.body && change?.description === undefined
          ? { ...previous, body: shortText(text) }
          : previous,
      proposed: body ?? null,
      etag,
      eventId: args.eventId,
      scope: args.scope,
      occurrenceId: args.occurrenceId,
      event: change,
    },
    async run(signal, effect) {
      // Graph does not document If-Match for events, so the version is also read again just before.
      const latest = await load(url, signal);
      if (latest.etag !== etag) return { status: "conflict", effect: "none" };
      const target = new URL(url.origin + url.pathname);
      return finish(
        await graph(a, target, body ? "PATCH" : "DELETE", signal, network, {
          body,
          etag,
          effect,
        }),
        url,
      );
    },
  };
}
