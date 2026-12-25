import { randomUUID } from "node:crypto";
import type { Account } from "../accounts";
import { ConnectionFailure, PersonalError } from "../errors";
import type { Network } from "../mail/smtp";
import type { Args } from "../schema";
import { untrusted } from "../untrusted/run";
import { calendarChanged, child, collection, exchange, resource, resourceId } from "./dav";
import { prepareGraph } from "./graph";
import type { EventRefs } from "./refs";
import { outcome } from "./request";
import { shortCalendar } from "./review";
import { checkDates, serialize } from "./serialize";

export type Mutation = Extract<
  Args,
  { action: "calendar.create" | "calendar.update" | "calendar.delete" }
>;
export type WriteResult = { status: string; [key: string]: unknown };
export type Plan =
  | { question: string; code: string }
  | {
      exact: boolean;
      review: object;
      /** `effect` must run right before the request that changes the calendar. */
      run(signal: AbortSignal, effect: () => Promise<void>): Promise<WriteResult>;
    };

export async function prepare(
  a: Account,
  args: Mutation,
  signal: AbortSignal,
  network: Network,
  refs: EventRefs,
): Promise<Plan> {
  if (args.action !== "calendar.delete") checkDates(args.event);
  if (a.calendar?.kind === "graph") return prepareGraph(a, args, signal, network, refs);
  if (a.calendar?.kind !== "caldav") throw new PersonalError("Calendar is read-only.", "read_only");
  let data = "";
  let exact = true;
  let deleting = false;
  let url: URL;
  let previous: string | undefined;
  let etag: string | undefined;
  if (args.action === "calendar.create") {
    const uid: string = randomUUID();
    url = child(collection(a), uid + ".ics");
    data = serialize(args.event, a.address, uid, 0);
    exact = !!args.event.attendees?.length;
  } else {
    const row = await resource(a, args.eventId, signal, network, refs);
    if (!row.etag || row.etag !== args.etag) throw calendarChanged();
    const change = await untrusted(
      "series",
      {
        source: row.data,
        event: args.action === "calendar.update" ? args.event : undefined,
        scope: args.scope,
        occurrenceId: args.occurrenceId,
        address: a.address,
        zone: a.timeZone,
      },
      signal,
    );
    if ("question" in change) return change;
    ({ exact, data, deleting } = change);
    url = row.url;
    previous = row.data;
    etag = row.etag;
  }
  // Reviewing the entire old resource covers removed invitees and series exceptions.
  return {
    exact,
    review: {
      account: a.address,
      action: args.action,
      ...shortCalendar(
        previous,
        deleting ? undefined : data,
        args.action !== "calendar.delete" && args.event.description !== undefined,
      ),
      etag,
      eventId: resourceId(url),
      scope: "scope" in args ? args.scope : undefined,
      occurrenceId: "occurrenceId" in args ? args.occurrenceId : undefined,
      event: args.action === "calendar.delete" ? undefined : args.event,
    },
    async run(signal, effect) {
      // If-Match enforces the reviewed version. Servers may rewrite DTSTAMP on every read, so the
      // text itself is not comparable.
      const reply = await exchange(
        a,
        url,
        deleting ? "DELETE" : "PUT",
        signal,
        data,
        etag,
        network,
        effect,
      );
      const status = outcome(reply.status);
      if (reply.status === 401 && a.accessToken)
        throw new ConnectionFailure({ stage: "calendar", code: "sign_in_expired" });
      if (status !== "done") return { status, ...(status === "unknown" ? {} : { effect: "none" }) };
      const eventId = resourceId(url);
      if (!deleting) refs.set(a.id, eventId, { href: url.href });
      return {
        status,
        eventId,
        etag: reply.etag && /^"[^"\s]{1,200}"$/.test(reply.etag) ? reply.etag : undefined,
      };
    },
  };
}
