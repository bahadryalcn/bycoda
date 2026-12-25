import { resolveSrv, resolveTxt } from "node:dns/promises";
import { shorten } from "../text";
import type { Account } from "../accounts";
import { ConnectionFailure, PersonalError } from "../errors";
import type { Network } from "../mail/smtp";
import { exchange, resourceId } from "./dav";
import { graphCalendars } from "./graph";
import { parseXml } from "./xml";

type Calendar = { id: string; name: string; url: URL; readOnly: boolean };
const fixed: Record<string, string> = {
  "icloud.com": "caldav.icloud.com",
  "me.com": "caldav.icloud.com",
  "mac.com": "caldav.icloud.com",
  "ymail.com": "caldav.calendar.yahoo.com",
  "yahoo.com": "caldav.calendar.yahoo.com",
  "aol.com": "caldav.calendar.yahoo.com",
  "fastmail.com": "caldav.fastmail.com",
  "fastmail.fm": "caldav.fastmail.com",
  "messagingengine.com": "caldav.fastmail.com",
  "gmx.de": "caldav.gmx.net",
  "gmx.net": "caldav.gmx.net",
  "gmx.com": "caldav.gmx.com",
  "web.de": "caldav.web.de",
};
const failed = () => new ConnectionFailure({ stage: "calendar", code: "discovery_failed" });
function allowed(url: URL, initial: URL) {
  if (
    url.username ||
    url.password ||
    url.protocol !== "https:" ||
    url.hash ||
    url.search ||
    (url.origin !== initial.origin &&
      !(
        initial.hostname === "caldav.icloud.com" &&
        /^p\d+-caldav\.icloud\.com$/.test(url.hostname) &&
        !url.port
      ))
  )
    throw failed();
  return url;
}

async function endpoint(a: Account, network: Network, signal: AbortSignal) {
  const domain = a.address.split("@")[1].toLowerCase();
  const host =
    a.provider === "icloud"
      ? "caldav.icloud.com"
      : a.provider === "yahoo"
        ? "caldav.calendar.yahoo.com"
        : fixed[domain];
  if (host) return new URL("https://" + host + "/");
  const name = "_caldavs._tcp." + domain;
  const resolver = new (await import("node:dns/promises")).Resolver({ timeout: 2500, tries: 1 });
  const abort = () => resolver.cancel();
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const srv: typeof resolveSrv = network.srv ?? resolver.resolveSrv.bind(resolver);
    const txt: typeof resolveTxt = network.txt ?? resolver.resolveTxt.bind(resolver);
    const records = await srv(name).catch(() => []);
    signal.throwIfAborted();
    const record = records.sort((a, b) => a.priority - b.priority || b.weight - a.weight)[0];
    const base = new URL("https://" + domain + "/.well-known/caldav");
    if (!record) return base;
    const target = record.name.toLowerCase().replace(/\.$/, "");
    // Never grant a third party Basic credentials on the strength of DNS alone.
    if (!/^[a-z0-9.-]+$/.test(target) || !(target === domain || target.endsWith("." + domain)))
      throw failed();
    base.hostname = target;
    base.port = String(record.port);
    const paths = await txt(name).catch(() => []);
    const path = paths.map((parts) => parts.join("")).find((v) => v.startsWith("path=/"));
    if (path) base.pathname = path.slice(5);
    return base;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

type DavRow = {
  href: string;
  name: string;
  principal: string;
  home: string;
  calendar: boolean;
  privileges: boolean;
  write: boolean;
  events: boolean;
  components: boolean;
};
async function props(
  a: Account,
  url: URL,
  initial: URL,
  body: string,
  depth: string,
  signal: AbortSignal,
  network: Network,
) {
  const xml =
    '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>' +
    body +
    "</d:prop></d:propfind>";
  for (let i = 0; i < 4; i++) {
    allowed(url, initial);
    const r = await exchange(a, url, "PROPFIND", signal, xml, undefined, network, undefined, depth);
    if ([301, 302, 307, 308].includes(r.status) && r.location) {
      url = allowed(new URL(r.location, url), initial);
      continue;
    }
    if ([401, 403].includes(r.status))
      throw new ConnectionFailure({ stage: "calendar", code: "wrong_credentials" });
    if (r.status !== 207 || !/<\/(?:[\w.-]+:)?multistatus>\s*$/i.test(r.data)) throw failed();
    const rows: DavRow[] = [];
    const stack: string[] = [];
    let row: DavRow | undefined;
    await parseXml(r.data, {
      onopentag(tag, attrs) {
        const key = tag.split(":").pop()!;
        stack.push(key);
        if (key === "response")
          row = {
            href: "",
            name: "",
            principal: "",
            home: "",
            calendar: false,
            privileges: false,
            write: false,
            events: false,
            components: false,
          };
        if (!row) return;
        if (key === "calendar" && stack.includes("resourcetype")) row.calendar = true;
        if (key === "current-user-privilege-set") row.privileges = true;
        if (key === "supported-calendar-component-set") row.components = true;
        if (key === "comp" && attrs.name === "VEVENT") row.events = true;
        if (["write", "write-content", "all"].includes(key) && stack.includes("privilege"))
          row.write = true;
      },
      ontext(text) {
        if (!row) return;
        if (stack.at(-1) === "displayname") row.name += text;
        if (stack.at(-1) !== "href") return;
        if (stack.at(-2) === "response") row.href += text;
        if (stack.at(-2) === "current-user-principal") row.principal += text;
        if (stack.at(-2) === "calendar-home-set") row.home += text;
      },
      onclosetag() {
        if (stack.pop() === "response" && row) {
          rows.push(row);
          row = undefined;
          if (rows.length > 512) throw failed();
        }
      },
    });
    return { rows, url };
  }
  throw failed();
}
export async function discover(
  a: Account,
  signal: AbortSignal,
  network: Network,
): Promise<Calendar[]> {
  if (a.calendar?.kind === "ics") {
    const url = new URL(a.calendar.url);
    return [{ id: resourceId(url), name: a.address, url, readOnly: true }];
  }
  if (a.calendar?.kind === "graph") return graphCalendars(a, signal, network);
  if (a.accessToken && a.provider === "gmail") {
    const url = new URL("https://www.googleapis.com/calendar/v3/users/me/calendarList");
    url.searchParams.set("maxResults", "100");
    url.searchParams.set("fields", "nextPageToken,items(id,summary,accessRole)");
    const result = await exchange(a, url, "LIST", signal, "", undefined, network);
    if (result.status === 401)
      throw new ConnectionFailure({ stage: "calendar", code: "sign_in_expired" });
    // Calendar API may be disabled independently from CalDAV. The primary calendar
    // always uses the signed-in address as its collection ID.
    const rows =
      result.status === 403
        ? [{ id: a.address, summary: a.address, accessRole: "owner" }]
        : JSON.parse(result.data).items;
    if (!Array.isArray(rows) || !rows.length || rows.length > 100) throw failed();
    return rows
      .filter((row) => row.accessRole !== "freeBusyReader")
      .map((row) => {
        if (typeof row.id !== "string" || !row.id || row.id === "." || row.id === "..")
          throw failed();
        const url = new URL(
          "https://apidata.googleusercontent.com/caldav/v2/" +
            encodeURIComponent(row.id) +
            "/events/",
        );
        return {
          url,
          id: resourceId(url),
          name: shorten(String(row.summary || row.id), 120),
          readOnly: !["owner", "writer"].includes(row.accessRole),
        };
      });
  }
  const initial = await endpoint(a, network, signal);
  const root = await props(
    a,
    initial,
    initial,
    "<d:current-user-principal/>",
    "0",
    signal,
    network,
  );
  const principal = root.rows[0]?.principal.trim();
  if (!principal) throw failed();
  const user = await props(
    a,
    new URL(principal, root.url),
    initial,
    "<c:calendar-home-set/>",
    "0",
    signal,
    network,
  );
  const home = user.rows[0]?.home.trim();
  if (!home) throw failed();
  const listing = await props(
    a,
    new URL(home, user.url),
    initial,
    "<d:displayname/><d:resourcetype/><d:current-user-privilege-set/><c:supported-calendar-component-set/>",
    "1",
    signal,
    network,
  );
  const result = listing.rows
    .filter((r) => r.calendar && r.href && (!r.components || r.events))
    .map((r) => {
      const url = allowed(new URL(r.href.trim(), listing.url), initial);
      if (!url.pathname.endsWith("/")) url.pathname += "/";
      return {
        id: resourceId(url),
        name: shorten(r.name.trim() || "Calendar", 120),
        url,
        readOnly: r.privileges && !r.write,
      };
    });
  if (!result.length || result.length > 100) throw failed();
  return result;
}
export async function selectCalendar(
  a: Account,
  id: string | undefined,
  signal: AbortSignal,
  network: Network,
  write: boolean,
) {
  const all = await discover(a, signal, network);
  const matches = id ? all.filter((c) => c.id === id || c.name === id) : all;
  if (matches.length !== 1)
    throw new PersonalError("Choose one calendar by ID from calendar.list.", "invalid_arguments");
  if (write && matches[0].readOnly) throw new PersonalError("Calendar is read-only.", "read_only");
  a.collectionUrl = matches[0].url.href;
  return matches[0];
}
