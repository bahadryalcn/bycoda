import { createServer as https } from "node:https";
import { expect, it, vi } from "vitest";
import { account, fixture, listen, tls } from "../test-support";
import { ownerZone } from "./zones";

type Item = Record<string, unknown> & { id: string };
const at = (dateTime: string) => ({ dateTime: dateTime + ".0000000", timeZone: "UTC" });
const item = (id: string, start: string, end: string, extra: object = {}): Item => ({
  id,
  "@odata.etag": 'W/"' + id + '-1"',
  subject: id,
  start: at(start),
  end: at(end),
  isAllDay: false,
  isCancelled: false,
  isOrganizer: true,
  isOnlineMeeting: false,
  showAs: "busy",
  type: "singleInstance",
  attendees: [],
  ...extra,
});
const range = { start: "2027-01-01T00:00:00Z", end: "2027-01-03T00:00:00Z" };

async function graph(events: Item[]) {
  const calls: { method: string; path: string; body: any; headers: Record<string, unknown> }[] = [];
  const state = { token: "token-1", status: 0, next: "", canEdit: true, limited: 0, wait: "0" };
  let issued = 0;
  const port = await listen(
    https(tls, (req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        const url = new URL(req.url!, "https://graph.microsoft.com");
        const path = decodeURIComponent(url.pathname).replace("/v1.0/me/calendars", "");
        const send = (status: number, data?: unknown) =>
          res.writeHead(status).end(data ? JSON.stringify(data) : undefined);
        if (req.headers.authorization !== "Bearer " + state.token) return send(401, {});
        calls.push({
          method: req.method!,
          path,
          body: raw ? JSON.parse(raw) : undefined,
          headers: req.headers,
        });
        if (!path)
          return send(200, { value: [{ id: "cal/1=", name: "Takvim", canEdit: state.canEdit }] });
        if (req.method === "GET" && state.limited > 0) {
          state.limited--;
          return res.writeHead(429, { "Retry-After": state.wait }).end();
        }
        if (req.method !== "GET" && state.status) return send(state.status, {});
        if (path.endsWith("/calendarView")) {
          const second = url.searchParams.get("page") === "2";
          return send(200, {
            value: events
              .filter((e) => e.type !== "seriesMaster")
              .map((e) => ({ ...e, "@odata.etag": e.listEtag ?? e["@odata.etag"] }))
              .slice(second ? 1 : 0, state.next && !second ? 1 : undefined),
            "@odata.nextLink":
              state.next && !second ? state.next.replace("SAME", url.href) : undefined,
          });
        }
        if (req.method === "POST")
          return send(201, { ...item("made", "2027-01-01T10:00:00", "2027-01-01T11:00:00") });
        const event = events.find((e) => path.endsWith("/events/" + e.id));
        if (!event) return send(404, {});
        if (req.method === "DELETE") return send(204);
        return send(200, event);
      });
    }),
  );
  const f = await fixture(account(993), undefined, {
    saved: {
      oauth: {
        provider: "microsoft",
        clientId: "client",
        subject: "owner",
        address: "owner@outlook.com",
        services: ["calendar"],
        timeZone: "Europe/Istanbul",
        refresh: { calendar: "refresh" },
      },
    },
    network: { calendarPort: port },
    oauth: {
      env: { BYCODA_MICROSOFT_CLIENT_ID: "client" },
      fetcher: async () => {
        state.token = "token-" + ++issued;
        return Response.json({ access_token: state.token, expires_in: 3600 });
      },
    },
  });
  const call = (action: string, input: object = {}, ctx = f.ctx) =>
    f.tools.call(action, { accountId: f.id, ...input }, ctx) as Promise<any>;
  const list = async () => (await call("calendar.events", range)).events;
  const writes = () => calls.filter((c) => c.method !== "GET");
  return { ...f, call, list, calls, writes, state, issued: () => issued };
}

it("lists calendars and events, with all-day dates in the owner's zone", async () => {
  const f = await graph([
    item("a", "2027-01-01T10:00:00", "2027-01-01T11:00:00"),
    item("day", "2027-01-02T00:00:00", "2027-01-03T00:00:00", { isAllDay: true, showAs: "free" }),
    item("gone", "2027-01-01T12:00:00", "2027-01-01T13:00:00", { isCancelled: true }),
    item("odd", "2027-01-01T15:00:00", "2027-01-01T14:00:00"),
  ]);
  expect(await f.tools.call("calendar.list", {}, f.ctx)).toMatchObject({
    calendars: [{ name: "Takvim", readOnly: false, address: "owner@outlook.com" }],
  });
  const result = await f.call("calendar.events", range);
  expect(result).toMatchObject({
    events: [
      { title: "a", etag: 'W/"a-1"', localTime: "2027-01-01 13:00", recurring: false },
      { title: "day", allDay: true, start: "2027-01-02", end: "2027-01-03", busy: false },
    ],
    incomplete: true,
    unreadable: ["odd"],
  });
  expect(JSON.stringify(result)).not.toContain("token-");
  expect(f.calls.at(-1)!.headers.prefer).toContain('IdType="ImmutableId"');
  expect(f.saved.accounts).toMatchObject([{ provider: "outlook", calendar: "caldav" }]);
});
it("follows pages of the same request only", async () => {
  const f = await graph([
    item("a", "2027-01-01T10:00:00", "2027-01-01T11:00:00"),
    item("b", "2027-01-01T12:00:00", "2027-01-01T13:00:00"),
  ]);
  f.state.next = "SAME&page=2";
  expect((await f.list()).map((e: { title: string }) => e.title)).toEqual(["a", "b"]);
  expect(await f.call("calendar.free", range)).toMatchObject({
    free: [
      { start: "2027-01-01T00:00:00.000Z", end: "2027-01-01T10:00:00.000Z" },
      { start: "2027-01-01T11:00:00.000Z", end: "2027-01-01T12:00:00.000Z" },
      { start: "2027-01-01T13:00:00.000Z", end: "2027-01-03T00:00:00.000Z" },
    ],
  });
  const graphHost = "https://graph.microsoft.com/v1.0/me/";
  for (const path of ["calendars('cal%2F1%3D')", "calendars/cal%2F1=", "calendars/cal%2f1%3d"]) {
    f.state.next = graphHost + path + "/calendarView?page=2";
    expect(await f.list()).toHaveLength(2);
  }
  for (const next of [
    "https://mail.test/v1.0/me/calendars",
    "https://user@graph.microsoft.com/v1.0/me/calendars",
    graphHost + "calendars/../messages",
    graphHost + "calendarsettings",
  ]) {
    f.state.next = next;
    await expect(f.list()).rejects.toThrow("Invalid Microsoft calendar endpoint");
  }
});
it("keeps the zone of an event when its time changes", async () => {
  const pacific = {
    originalStartTimeZone: "Pacific Standard Time",
    originalEndTimeZone: "Pacific Standard Time",
  };
  const custom = { originalStartTimeZone: "tzone://Microsoft/Custom" };
  const f = await graph([
    item("a", "2027-01-01T10:00:00", "2027-01-01T11:00:00", pacific),
    item("b", "2027-01-01T12:00:00", "2027-01-01T13:00:00", custom),
  ]);
  const [a, b] = await f.list();
  const move = async (e: any, requestId: string, start: string, end: string) => {
    const event = { start, end };
    await f.call("calendar.update", { requestId, eventId: e.eventId, etag: e.etag, event });
    return f.writes().at(-1)!.body;
  };
  expect(await move(a, "1", "2027-07-01T17:00:00Z", "2027-07-01T18:00:00Z")).toEqual({
    start: { dateTime: "2027-07-01T10:00:00", timeZone: "Pacific Standard Time" },
    end: { dateTime: "2027-07-01T11:00:00", timeZone: "Pacific Standard Time" },
    isAllDay: false,
  });
  // 01:30 happens twice on this day. The second one has no wall time of its own.
  expect(await move(a, "2", "2027-11-07T08:30:00Z", "2027-11-07T09:30:00Z")).toMatchObject({
    start: { dateTime: "2027-11-07T01:30:00", timeZone: "Pacific Standard Time" },
    end: { dateTime: "2027-11-07T09:30:00", timeZone: "UTC" },
  });
  expect(await move(b, "3", "2027-07-01T17:00:00Z", "2027-07-01T18:00:00Z")).toMatchObject({
    start: { dateTime: "2027-07-01T20:00:00", timeZone: "Turkey Standard Time" },
  });
  const at = Date.parse("2027-07-01");
  expect(ownerZone("Europe/Amsterdam", at).name).toBe("W. Europe Standard Time");
  expect(ownerZone("Asia/Kolkata", at).name).toBe("India Standard Time");
  expect(ownerZone("UTC", at).name).toBe("UTC");
});
it("reads an all-day event that is midnight in its own zone only", async () => {
  const f = await graph([
    item("day", "2027-01-01T21:00:00", "2027-01-02T21:00:00", {
      isAllDay: true,
      originalStartTimeZone: "Turkey Standard Time",
    }),
  ]);
  expect(await f.list()).toMatchObject([{ start: "2027-01-02", end: "2027-01-03" }]);
});
it("shortens an unchanged long description so the event can still be deleted", async () => {
  const content = "y".repeat(40_000);
  const f = await graph([
    item("a", "2027-01-01T10:00:00", "2027-01-01T11:00:00", { body: { content } }),
  ]);
  const [a] = await f.list();
  const target = { requestId: "x", eventId: a.eventId, etag: a.etag };
  expect(await f.call("calendar.delete", target)).toEqual({ status: "done" });
  const { body } = JSON.parse(vi.mocked(f.ctx.approve).mock.lastCall![0]).previous;
  expect(body.content.length).toBeLessThan(1_000);
  expect(body.shortened).toEqual({ length: 40_000, sha256: expect.stringMatching(/^\w{64}$/) });
});
it("changes an occurrence whose listed version has another name than its own", async () => {
  const one = item("one", "2027-01-01T10:00:00", "2027-01-01T11:00:00", {
    type: "occurrence",
    seriesMasterId: "master",
    listEtag: 'W/"list-1"',
  });
  const f = await graph([one]);
  const [listed] = await f.list();
  expect(listed.etag).toBe('W/"list-1"');
  const update = (requestId: string, etag = listed.etag) =>
    f.call("calendar.update", {
      requestId,
      eventId: listed.eventId,
      occurrenceId: listed.occurrenceId,
      etag,
      scope: "occurrence",
      event: { title: "x" },
    });
  expect(await update("1")).toMatchObject({ status: "done" });
  expect(f.writes()[0].headers["if-match"]).toBe('W/"one-1"');
  expect(f.ctx.approve).toHaveBeenLastCalledWith(expect.any(String), { exact: true });
  await expect(update("2", 'W/"other"')).rejects.toMatchObject({ code: "conflict" });
  one.subject = "changed";
  await expect(update("3")).rejects.toMatchObject({ code: "conflict" });
  expect(f.writes()).toHaveLength(1);
});
it("waits as Graph asks before it reads again, but not longer than the request allows", async () => {
  const f = await graph([item("a", "2027-01-01T10:00:00", "2027-01-01T11:00:00")]);
  f.state.limited = 2;
  expect(await f.list()).toHaveLength(1);
  f.state.limited = 3;
  await expect(f.list()).rejects.toMatchObject({ code: "busy" });
  f.state.limited = 1;
  f.state.wait = "120";
  await expect(f.list()).rejects.toMatchObject({ code: "busy" });
});
it("lists the calendars and mail accounts that work beside those that do not", async () => {
  const f = await graph([]);
  const add = (id: string, value: unknown) => {
    f.secrets.set("personal." + id, JSON.stringify(value));
    f.tools.accounts.db.prepare("INSERT INTO personal_accounts VALUES (?)").run(id);
  };
  const [down, lost] = ["1", "2"].map((n) => n.repeat(8) + "-1111-4111-8111-111111111111");
  add(down, { ...account(1), calendar: { kind: "caldav" } });
  add(lost, "unreadable");
  const calendars = await f.tools.call("calendar.list", {}, f.ctx);
  // How an account signs in is for the owner's settings only.
  expect(JSON.stringify(calendars)).not.toContain("browserSignIn");
  expect(calendars).toMatchObject({
    calendars: [{ accountId: f.id, name: "Takvim" }],
    unavailable: [
      { accountId: lost, reason: "sign_in_needed" },
      { accountId: down, address: "owner@example.com", reason: "discovery_failed" },
    ],
  });
  expect(await f.tools.call("mail.accounts", {}, f.ctx)).toEqual({
    accounts: [{ id: down, address: "owner@example.com" }],
    unavailable: [{ id: lost, reason: "sign_in_needed" }],
  });
});
it("creates once with a stable transaction ID and exact review for attendees", async () => {
  const f = await graph([]);
  const event = {
    title: "Toplantı",
    start: "2027-01-01T13:00:00+03:00",
    end: "2027-01-01T14:00:00+03:00",
  };
  const created = await f.call("calendar.create", { requestId: "c", event });
  expect(created).toMatchObject({ status: "done", etag: 'W/"made-1"' });
  await f.call("calendar.create", { requestId: "c", event });
  expect(f.writes()).toHaveLength(1);
  expect(f.writes()[0].body).toEqual({
    subject: "Toplantı",
    start: { dateTime: "2027-01-01T10:00:00", timeZone: "UTC" },
    end: { dateTime: "2027-01-01T11:00:00", timeZone: "UTC" },
    isAllDay: false,
    transactionId: expect.stringMatching(/^[a-f0-9]{32}$/),
  });
  expect(f.ctx.approve).toHaveBeenLastCalledWith(expect.any(String), { exact: false });
  await f.call("calendar.create", {
    requestId: "d",
    event: { title: "x", start: "2027-01-02", end: "2027-01-03", attendees: ["b@example.com"] },
  });
  expect(f.writes()[1].body).toMatchObject({
    isAllDay: true,
    start: { dateTime: "2027-01-02T00:00:00", timeZone: "Turkey Standard Time" },
    end: { dateTime: "2027-01-03T00:00:00", timeZone: "Turkey Standard Time" },
    attendees: [{ emailAddress: { address: "b@example.com" } }],
  });
  const [summary, options] = vi.mocked(f.ctx.approve).mock.lastCall!;
  expect(options.exact).toBe(true);
  expect(JSON.parse(summary).proposed).toEqual(f.writes()[1].body);
});
it("sends only changed fields, checks the version, and treats attendees as exact", async () => {
  const guest = { type: "optional", emailAddress: { address: "Guest@example.com", name: "Guest" } };
  const events = [
    item("a", "2027-01-01T10:00:00", "2027-01-01T11:00:00"),
    item("meet", "2027-01-01T12:00:00", "2027-01-01T13:00:00", {
      attendees: [guest],
      isOnlineMeeting: true,
    }),
    item("theirs", "2027-01-01T14:00:00", "2027-01-01T15:00:00", { isOrganizer: false }),
  ];
  const f = await graph(events);
  const [a, meet, theirs] = await f.list();
  const update = (e: any, requestId: string, event: object, ctx = f.ctx) =>
    f.call("calendar.update", { requestId, eventId: e.eventId, etag: e.etag, event }, ctx);
  expect(await update(a, "1", { title: "New" })).toMatchObject({ status: "done" });
  expect(f.writes()[0]).toMatchObject({ method: "PATCH", path: "/cal/1=/events/a" });
  expect(f.writes()[0].body).toEqual({ subject: "New" });
  expect(f.writes()[0].headers["if-match"]).toBe('W/"a-1"');
  expect(f.ctx.approve).toHaveBeenLastCalledWith(expect.any(String), { exact: false });
  await update(meet, "2", { attendees: ["guest@example.com", "new@example.com"] });
  expect(f.writes()[1].body.attendees).toMatchObject([
    { type: "optional", emailAddress: { name: "Guest" } },
    { type: "required" },
  ]);
  expect(f.ctx.approve).toHaveBeenLastCalledWith(expect.stringContaining("Guest@example.com"), {
    exact: true,
  });
  await expect(update(meet, "3", { description: "x" })).rejects.toThrow("online meeting");
  await expect(update(theirs, "4", { title: "x" })).rejects.toThrow("organizer");
  const approve = async () => {
    events[0]["@odata.etag"] = 'W/"a-2"';
    return true;
  };
  expect(await update(a, "5", { title: "x" }, { ...f.ctx, approve })).toEqual({
    status: "conflict",
    effect: "none",
  });
  await expect(update(a, "6", { title: "x" })).rejects.toMatchObject({ code: "conflict" });
  expect(f.writes()).toHaveLength(2);
});
it("separates one occurrence from its series", async () => {
  const time = ["2027-01-01T10:00:00", "2027-01-01T11:00:00"] as const;
  const f = await graph([
    item("one", ...time, { type: "occurrence", seriesMasterId: "master" }),
    item("master", ...time, { type: "seriesMaster" }),
  ]);
  const [one] = await f.list();
  const target = { eventId: one.eventId, etag: one.etag };
  expect(await f.call("calendar.delete", { ...target, requestId: "1" })).toMatchObject({
    code: "scope_required",
  });
  const update = (requestId: string, extra: object) =>
    f.call("calendar.update", { ...target, requestId, ...extra });
  const occurrence = { scope: "occurrence", occurrenceId: one.occurrenceId };
  await update("2", { ...occurrence, event: { title: "x" } });
  await update("3", { scope: "series", event: { title: "y" } });
  await expect(
    update("4", {
      scope: "series",
      event: { start: "2027-01-01T11:00:00Z", end: "2027-01-01T12:00:00Z" },
    }),
  ).rejects.toThrow("series_time_unsupported");
  await expect(
    update("5", { scope: "occurrence", occurrenceId: "other", event: { title: "x" } }),
  ).rejects.toThrow("Occurrence unavailable");
  expect(await f.call("calendar.delete", { ...target, ...occurrence, requestId: "6" })).toEqual({
    status: "done",
  });
  expect(f.writes().map((c) => c.method + " " + c.path)).toEqual([
    "PATCH /cal/1=/events/one",
    "PATCH /cal/1=/events/master",
    "DELETE /cal/1=/events/one",
  ]);
  expect(vi.mocked(f.ctx.approve).mock.calls.every(([, options]) => options.exact)).toBe(true);
});
it("renews a refused token once and reports refused and uncertain writes apart", async () => {
  const f = await graph([]);
  await f.list();
  expect(f.issued()).toBe(1);
  f.state.token = "revoked-elsewhere";
  await f.list();
  expect(f.issued()).toBe(2);
  const create = (requestId: string) =>
    f.call("calendar.create", { requestId, event: { title: "x", ...range } });
  f.state.status = 429;
  expect(await create("busy")).toEqual({ status: "failed", effect: "none" });
  expect(f.writes()).toHaveLength(1);
  // Graph already knows this transaction, so the event may exist.
  f.state.status = 409;
  expect(await create("repeated")).toEqual({ status: "unknown" });
  f.state.status = 503;
  expect(await create("unknown")).toEqual({ status: "unknown" });
  const count = f.writes().length;
  expect(await create("unknown")).toEqual({ status: "unknown" });
  expect(f.writes()).toHaveLength(count);
  f.state.status = 0;
  f.state.canEdit = false;
  await expect(create("read-only")).rejects.toMatchObject({ code: "read_only", preEffect: true });
});
