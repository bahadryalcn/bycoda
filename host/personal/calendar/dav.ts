import { createHash } from "node:crypto";
import { ConnectionFailure, PersonalError } from "../errors";
import type { Account } from "../accounts";
import type { Network } from "../mail/smtp";
import type { EventRefs } from "./refs";
import { pinnedRequest } from "./request";
import { iso } from "./time";
import { parseXml } from "./xml";

export type Resource = { url: URL; eventId: string; etag?: string; data: string };
export const stamp = (value: string) => iso(Date.parse(value)).replace(/[-:]|\.\d{3}/g, "");
export const resourceId = (url: URL) => createHash("sha256").update(url.href).digest("hex");
export const calendarChanged = () =>
  new PersonalError("Calendar changed. Refresh events.", "conflict");
export function collection(a: Account) {
  const url = new URL(a.calendar?.kind === "ics" ? a.calendar.url : a.collectionUrl!);
  if (a.calendar!.kind === "caldav") {
    if (url.search) throw new PersonalError("Use a CalDAV calendar collection URL.");
    if (!url.pathname.endsWith("/")) url.pathname += "/";
  }
  return url;
}
export function child(base: URL, href: string) {
  const url = new URL(href, base);
  const basePath = base.pathname.replace(/%40/gi, "@");
  const resourcePath = url.pathname.replace(/%40/gi, "@");
  const path = resourcePath.slice(basePath.length);
  if (
    url.origin !== base.origin ||
    !resourcePath.startsWith(basePath) ||
    !path ||
    /[/\\%?#\0]/.test(decodeURIComponent(path)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new PersonalError("Invalid calendar resource.");
  return url;
}

export async function exchange(
  a: Account,
  url: URL,
  method: "LIST" | "GET" | "PROPFIND" | "REPORT" | "PUT" | "DELETE",
  signal: AbortSignal,
  payload = "",
  etag?: string,
  network: Network = {},
  check?: () => Promise<void>,
  depth = "0",
) {
  const headers: Record<string, string> = {};
  const write = method === "PUT" || method === "DELETE";
  if (method !== "GET") {
    if (a.accessToken) {
      if (
        a.provider !== "gmail" ||
        !["https://apidata.googleusercontent.com", "https://www.googleapis.com"].includes(
          url.origin,
        )
      )
        throw new PersonalError("Invalid Google calendar endpoint.");
      headers.Authorization = "Bearer " + a.accessToken;
    } else
      headers.Authorization =
        "Basic " + Buffer.from(a.address + ":" + a.appPassword).toString("base64");
    if (method === "REPORT" || method === "PROPFIND") {
      headers.Depth = method === "REPORT" ? "1" : depth;
      headers["Content-Type"] = "application/xml; charset=utf-8";
    } else if (write) {
      headers["Content-Type"] = "text/calendar; charset=utf-8";
      if (etag) headers["If-Match"] = etag;
      else if (method === "PUT") headers["If-None-Match"] = "*";
      else throw new PersonalError("Missing ETag.");
      if (!check) throw new PersonalError("Write not authorized.");
    }
  }
  return pinnedRequest(url, {
    method: method === "LIST" ? "GET" : method,
    headers,
    payload,
    signal,
    network,
    before: write ? check : undefined,
  });
}

const strong = (etag?: string) =>
  etag && /^"[^"\s]{1,200}"$/.test(etag.trim()) ? etag.trim() : undefined;

/** One CalDAV REPORT. Without calendar data it lists addresses only, which stays small. */
async function report(
  a: Account,
  signal: AbortSignal,
  network: Network | undefined,
  query: { filter?: string; href?: string; data: boolean },
) {
  const base = collection(a);
  const props = "<d:prop><d:getetag/>" + (query.data ? "<c:calendar-data/>" : "") + "</d:prop>";
  const namespaces = ' xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">';
  const payload =
    '<?xml version="1.0" encoding="utf-8"?>' +
    (query.href
      ? "<c:calendar-multiget" +
        namespaces +
        props +
        "<d:href>" +
        query.href.replace(/&/g, "&amp;").replace(/</g, "&lt;") +
        "</d:href></c:calendar-multiget>"
      : "<c:calendar-query" +
        namespaces +
        props +
        '<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">' +
        (query.filter ?? "") +
        "</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>");
  const result = await exchange(a, base, "REPORT", signal, payload, undefined, network);
  if ([401, 403].includes(result.status))
    throw new ConnectionFailure({
      stage: "calendar",
      code: a.accessToken
        ? result.status === 403
          ? "consent_missing"
          : "sign_in_expired"
        : "wrong_credentials",
    });
  if (result.status !== 207)
    throw new PersonalError(
      "CalDAV query failed. Check collection URL and credentials.",
      "unavailable",
    );
  const rows: Resource[] = [];
  let row: Record<string, string> | undefined;
  const stack: string[] = [];
  let complete = false;
  await parseXml(result.data, {
    onopentag(tag) {
      const name = tag.split(":").pop()!;
      stack.push(name);
      if (name === "response") row = Object.create(null);
    },
    ontext(value) {
      const key = stack.at(-1)!;
      if (row && ["href", "getetag", "calendar-data", "status"].includes(key))
        row[key] = (row[key] ?? "") + value;
    },
    onclosetag() {
      const name = stack.pop();
      if (name === "multistatus") complete = true;
      if (name !== "response" || !row) return;
      const missing = !!query.href && / 404\b/.test(row.status ?? "") && !row["calendar-data"];
      if (missing) {
        row = undefined;
        return;
      }
      if (
        !row.href ||
        (query.data && !row["calendar-data"]) ||
        (row.status && !/ 200\b/.test(row.status)) ||
        rows.length >= (query.data ? 5_000 : 20_000)
      )
        throw new PersonalError("Incomplete calendar query.", "unreadable");
      const url = child(base, row.href.trim());
      rows.push({
        url,
        eventId: resourceId(url),
        data: row["calendar-data"] ?? "",
        etag: strong(row.getetag),
      });
      row = undefined;
    },
  });
  if (!complete || !/<\/(?:[\w.-]+:)?multistatus>\s*$/i.test(result.data))
    throw new PersonalError("Invalid CalDAV response.", "unreadable");
  return rows;
}

export async function resources(
  a: Account,
  signal: AbortSignal,
  range: { start: string; end: string },
  network?: Network,
  refs?: EventRefs,
): Promise<Resource[]> {
  if (a.calendar!.kind === "ics") {
    const base = collection(a);
    const result = await exchange(a, base, "GET", signal, "", undefined, network);
    if (result.status !== 200)
      throw new PersonalError("Calendar unavailable. Redirects are refused.", "unavailable");
    return [{ url: base, eventId: resourceId(base), data: result.data }];
  }
  const rows = await report(a, signal, network, {
    data: true,
    filter: '<c:time-range start="' + stamp(range.start) + '" end="' + stamp(range.end) + '"/>',
  });
  for (const row of rows) refs?.set(a.id, row.eventId, { href: row.url.href });
  return rows;
}

/** One event by its ID, without downloading the rest of the calendar. */
export async function resource(
  a: Account,
  eventId: string,
  signal: AbortSignal,
  network: Network,
  refs: EventRefs,
): Promise<Resource> {
  let href = refs.get(a.id, eventId)?.href;
  if (!href)
    href = (await report(a, signal, network, { data: false })).find((r) => r.eventId === eventId)
      ?.url.href;
  if (!href) throw calendarChanged();
  const url = child(collection(a), href);
  const rows = await report(a, signal, network, { data: true, href: url.pathname });
  const row = rows.find((r) => r.eventId === eventId);
  if (!row) throw calendarChanged();
  refs.set(a.id, eventId, { href });
  return row;
}
