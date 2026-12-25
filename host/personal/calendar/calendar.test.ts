import { createServer as https } from "node:https";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { account, context, day, directory, discovery, fixture, listen, tls } from "../test-support";
import { PersonalError } from "../errors";
import type { SeriesInput } from "../untrusted/series";
import { untrusted } from "../untrusted/run";
import { occurrences } from "./occurrences";

const calendar = (...parts: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...parts, "END:VCALENDAR"].join("\r\n");
const event = (...lines: string[]) =>
  ["BEGIN:VEVENT", "UID:u", "SUMMARY:Old", ...lines, "END:VEVENT"].join("\r\n");
const row = (data: string, eventId = "e") => ({
  data,
  eventId,
  url: new URL("https://mail.test/" + eventId),
});
const list = (data: string | string[], start: string, end: string) =>
  occurrences(
    [data].flat().map((x) => row(x)),
    "Europe/Istanbul",
    Date.parse(start),
    Date.parse(end),
    AbortSignal.timeout(20000),
  );
const january = async (data: string) => (await list(data, "2027-01-01", "2027-03-01")).items;
async function edit(source: string, input: Partial<SeriesInput>) {
  const result = await untrusted(
    "series",
    { source, address: "me@example.com", zone: "Europe/Istanbul", ...input },
    context().signal,
  );
  if (!("data" in result)) throw new Error("No change.");
  return result;
}
const single = event("DTSTART:20270101T100000Z", "DTEND:20270101T110000Z");
const berlin = [
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Berlin",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "DTSTART:19700329T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "DTSTART:19701025T030000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
].join("\r\n");

it("stops a repeat rule that never ends without stalling the Host or hiding other events", async () => {
  const hostile = event(
    "DTSTART:20270101T100000Z",
    "DTEND:20270101T110000Z",
    "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30",
  ).replace("Old", "Trap");
  let ticks = 0;
  const timer = setInterval(() => ticks++, 100);
  try {
    // The first instance is a normal date, so the loop only starts behind it.
    const result = await list([calendar(single), calendar(hostile)], "2027-01-01", "2027-01-03");
    expect(result.items.map((x) => x.title)).toEqual(["Old"]);
    expect(result.unreadable).toEqual(["Trap"]);
    expect(ticks).toBeGreaterThan(10);
  } finally {
    clearInterval(timer);
  }
  await expect(
    edit(calendar(hostile), { scope: "occurrence", occurrenceId: "none", event: { title: "x" } }),
  ).rejects.toThrow("cannot be evaluated");
});
it("keeps single events readable when many repeat rules never end", async () => {
  const trap = event("DTSTART:20270101T100000Z", "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30");
  const rows = Array.from({ length: 4 }, () => calendar(trap.replace("Old", "Trap")));
  const result = await list([...rows, calendar(single)], "2027-01-01", "2027-01-03");
  expect(result.items.map((x) => x.title)).toEqual(["Old"]);
  expect(result.unreadable).toEqual(["Trap", "Trap", "Trap", "Trap"]);
}, 20_000);
it("reads many old daily series, and single events beside rules that use up every step", async () => {
  const daily = calendar(event("DTSTART:20160101T080000Z", "DURATION:PT30M", "RRULE:FREQ=DAILY"));
  const old = await list(Array<string>(150).fill(daily), "2027-01-01", "2027-01-03");
  expect(old.unreadable).toEqual([]);
  expect(old.items).toHaveLength(300);
  const dense = calendar(event("DTSTART:20200101T100000Z", "RRULE:FREQ=SECONDLY"));
  const busy = await list(
    [...Array<string>(9).fill(dense), calendar(single)],
    "2027-01-01",
    "2027-01-03",
  );
  expect(busy.items).toHaveLength(1);
  expect(busy.unreadable).toHaveLength(9);
});
it("refuses event values that would take forever to compute, and only those events", async () => {
  const huge = "99999999999999";
  const at = "DTSTART:20270101T100000Z";
  const zone = (rule: string) =>
    berlin.replace("RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "RRULE:" + rule);
  const zoned = event("DTSTART;TZID=Europe/Berlin:20270101T100000", "DURATION:PT1H");
  const bad = [
    event(at, "DURATION:P" + huge + "D"),
    event(at, "DURATION:P" + huge + "W"),
    event("DTSTART;VALUE=DATE:20270101", "DURATION:P" + huge + "D"),
    event(at, "DURATION:P" + "9".repeat(400) + "D"),
    ...["MINUTELY", "HOURLY", "DAILY", "WEEKLY"].map((freq) =>
      event(at, "RRULE:FREQ=" + freq + ";INTERVAL=" + huge),
    ),
    event("DTSTART:00010101T000000Z", "RRULE:FREQ=DAILY"),
  ].map((x) => calendar(x.replace("Old", "Bad")));
  const started = performance.now();
  const result = await list(
    [
      ...bad,
      // A hostile zone definition is ignored, and the well-known zone of that name is used.
      calendar(zone("FREQ=SECONDLY"), zoned),
      calendar(zone("FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30"), zoned),
      calendar(single),
      calendar(event("DTSTART:16040101T100000Z", "DURATION:PT1H", "RRULE:FREQ=DAILY")),
    ],
    "2027-01-01",
    "2027-01-02",
  );
  expect(result.items.map((x) => x.start.slice(11, 13))).toEqual(["09", "09", "10", "10"]);
  expect(result.unreadable).toEqual(bad.map(() => "Bad"));
  // Nothing may depend on the limit that ends a stuck evaluation.
  expect(performance.now() - started).toBeLessThan(3_000);
  await expect(
    edit(calendar(zone("FREQ=SECONDLY"), zoned), {
      event: { start: "2027-01-02T10:00:00Z", end: "2027-01-02T11:00:00Z" },
    }),
  ).rejects.toThrow("time zone");
}, 30_000);
it.each([
  "FREQ=DAILY;INTERVAL=3",
  "FREQ=DAILY;INTERVAL=2;BYDAY=MO,WE,FR",
  "FREQ=DAILY;BYMONTH=1,7;BYMONTHDAY=2,20",
  "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=SU",
  "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=MO",
  "FREQ=WEEKLY;BYDAY=MO,WE,FR;BYSETPOS=1",
  "FREQ=WEEKLY;UNTIL=20270115T080000Z",
  "FREQ=DAILY;UNTIL=20200101T080000Z",
])("expands %s near the range exactly as from its start", async (rule) => {
  const series = (...extra: string[]) =>
    calendar(
      berlin,
      event(
        "DTSTART;TZID=Europe/Berlin:20190306T220000",
        "DTEND;TZID=Europe/Berlin:20190307T060000",
        "RRULE:" + rule,
        "EXDATE;TZID=Europe/Berlin:20190312T220000,20270105T220000",
        ...extra,
      ),
    );
  for (const [from, to] of [
    ["2027-01-01T02:00:00Z", "2027-02-20T00:00:00Z"],
    ["2027-03-27T00:00:00Z", "2027-04-20T00:00:00Z"],
  ]) {
    const near = await list(series(), from, to);
    // An extra date makes every instance count from the start. This one is outside the range.
    const full = await list(series("RDATE;TZID=Europe/Berlin:20190307T120000"), from, to);
    expect(near).toEqual(full);
  }
});
it("ends a running evaluation when the request is aborted", async () => {
  const abort = new AbortController();
  const pending = untrusted(
    "body",
    { source: new Uint8Array(Buffer.from("\r\nhi")), partial: false },
    abort.signal,
  );
  abort.abort(new Error("stopped"));
  await expect(pending).rejects.toThrow("stopped");
});
it.each([
  ["an end before its start", ["DTSTART:20270101T100000Z", "DTEND:20270101T090000Z"]],
  [
    "a range exception",
    [
      "RECURRENCE-ID;RANGE=THISANDFUTURE:20270101T100000Z",
      "DTSTART:20270101T100000Z",
      "DTEND:20270101T110000Z",
    ],
  ],
  ["a dense rule", ["DTSTART:20200101T100000Z", "RRULE:FREQ=SECONDLY"]],
  ["an unknown zone", ["DTSTART;TZID=Custom Zone:20270101T100000"]],
])("keeps other events readable beside one with %s", async (_name, lines) => {
  const bad = calendar(event(...lines).replace("Old", "Bad"));
  const result = await list([calendar(single), bad], "2027-01-01", "2027-01-02");
  expect(result.items.map((x) => x.title)).toEqual(["Old"]);
  expect(result.unreadable).toEqual(["Bad"]);
});
it("reads a calendar with a byte order mark and refuses one that is not a calendar", async () => {
  expect(await january("\uFEFF" + calendar(single))).toHaveLength(1);
  await expect(january("<html>Sign in</html>")).rejects.toThrow("could not be read");
});
it("keeps the end of an event across a clock change", async () => {
  const at = async (lines: string[], from: string, to: string) =>
    (await list(calendar(berlin, event(...lines)), from, to)).items.map((x) => x.end);
  const autumn = "DTSTART;TZID=Europe/Berlin:20261024T220000";
  expect(
    await at([autumn, "DTEND;TZID=Europe/Berlin:20261025T060000"], "2026-10-24", "2026-10-27"),
  ).toEqual(["2026-10-25T05:00:00.000Z"]);
  expect(
    await at(
      ["DTSTART;TZID=Europe/Berlin:20260328T220000", "DTEND;TZID=Europe/Berlin:20260329T060000"],
      "2026-03-28",
      "2026-03-30",
    ),
  ).toEqual(["2026-03-29T04:00:00.000Z"]);
  // A repeated DTEND is an exact length. A DURATION in days follows the calendar.
  expect(
    await at(
      [
        "DTSTART;TZID=Europe/Berlin:20261023T220000",
        "DTEND;TZID=Europe/Berlin:20261024T060000",
        "RRULE:FREQ=DAILY;COUNT=2",
      ],
      "2026-10-23",
      "2026-10-27",
    ),
  ).toEqual(["2026-10-24T04:00:00.000Z", "2026-10-25T04:00:00.000Z"]);
  expect(await at([autumn, "DURATION:P1D"], "2026-10-24", "2026-10-27")).toEqual([
    "2026-10-25T21:00:00.000Z",
  ]);
});

const rich = [
  "LOCATION:Room 5",
  "DESCRIPTION:agenda",
  "STATUS:TENTATIVE",
  "TRANSP:TRANSPARENT",
  "X-CONF:https://meet.example",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "TRIGGER:-PT15M",
  "END:VALARM",
];
it("changes only the supplied fields of an event", async () => {
  const zoned = ["DTSTART;TZID=Europe/Berlin:20270101T100000", "DURATION:PT1H"];
  const source = calendar(berlin, event(...zoned, ...rich));
  const renamed = await edit(source, { event: { title: "New" } });
  expect(renamed.exact).toBe(false);
  for (const line of [...zoned, ...rich]) expect(renamed.data).toContain(line);
  expect(renamed.data).toContain("SUMMARY:New");
  expect(renamed.data).not.toContain("CLASS:PRIVATE");
  const moved = await edit(source, {
    event: { start: "2027-01-02T10:00:00Z", end: "2027-01-02T12:00:00Z", description: "" },
  });
  expect(moved.data).toContain("DTSTART;TZID=Europe/Berlin:20270102T110000");
  expect(moved.data).toContain("DTEND;TZID=Europe/Berlin:20270102T130000");
  expect(moved.data).not.toMatch(/DURATION|DESCRIPTION/);
  expect(moved.data).toContain("LOCATION:Room 5");
});
it("keeps the replies of attendees who stay invited", async () => {
  const source = calendar(
    event(
      "DTSTART:20270101T100000Z",
      "DTEND:20270101T110000Z",
      "ORGANIZER:mailto:me@example.com",
      "ATTENDEE;PARTSTAT=ACCEPTED:mailto:stay@example.com",
      "ATTENDEE:mailto:leave@example.com",
    ),
  );
  const { data, exact } = await edit(source, {
    event: { attendees: ["stay@example.com", "new@example.com"] },
  });
  expect(exact).toBe(true);
  expect(data).toContain("ATTENDEE;PARTSTAT=ACCEPTED:mailto:stay@example.com");
  expect(data).toContain("ATTENDEE:mailto:new@example.com");
  expect(data).not.toContain("leave@example.com");
  expect((await edit(source, { event: { title: "x" } })).exact).toBe(true);
});

const istanbul = (start: string, end: string) => [
  "DTSTART;TZID=Europe/Istanbul:" + start,
  "DTEND;TZID=Europe/Istanbul:" + end,
];
const weekly = event(
  ...istanbul("20270104T100000", "20270104T110000"),
  "LOCATION:Oda",
  "RRULE:FREQ=WEEKLY;COUNT=4",
);
const movedOnce = event(
  "RECURRENCE-ID;TZID=Europe/Istanbul:20270118T100000",
  ...istanbul("20270118T150000", "20270118T160000"),
).replace("Old", "Moved");
const starts = (items: { start: string }[]) => items.map((x) => x.start.slice(5, 13));

it("renames a series without touching its cancelled and moved occurrences", async () => {
  const source = calendar(
    weekly.replace("RRULE", "EXDATE;TZID=Europe/Istanbul:20270111T100000\r\nRRULE"),
    movedOnce,
  );
  const before = starts(await january(source));
  expect(before).toEqual(["01-04T07", "01-18T12", "01-25T07"]);
  const renamed = await edit(source, { scope: "series", event: { title: "New" } });
  expect(starts(await january(renamed.data))).toEqual(before);
  // Repeating the current dates of the master is not a time change.
  const same = { title: "New", start: "2027-01-04T07:00:00Z", end: "2027-01-04T08:00:00Z" };
  expect(
    starts(await january((await edit(source, { scope: "series", event: same })).data)),
  ).toEqual(before);
  await expect(
    edit(source, {
      scope: "series",
      event: { start: "2027-01-04T08:00:00Z", end: "2027-01-04T09:00:00Z" },
    }),
  ).rejects.toThrow("series_time_unsupported");
});
it("moves a plain series in time and refuses another day or an unsafe rule", async () => {
  const change = (start: string, source = calendar(weekly)) =>
    edit(source, { scope: "series", event: { start, end: start.replace("T08", "T09") } });
  expect(starts(await january((await change("2027-01-04T08:00:00Z")).data))).toEqual([
    "01-04T08",
    "01-11T08",
    "01-18T08",
    "01-25T08",
  ]);
  await expect(change("2027-01-25T08:00:00Z")).rejects.toThrow("first occurrence, 2027-01-04");
  const until = calendar(weekly.replace("COUNT=4", "UNTIL=20270125T070000Z"));
  expect(starts(await january(until))).toHaveLength(4);
  await expect(change("2027-01-04T08:00:00Z", until)).rejects.toThrow("series_time_unsupported");
});
it("edits one occurrence from a copy of the series, whatever form its ID has", async () => {
  const source = calendar(weekly, movedOnce);
  const event = { title: "One" };
  const { data } = await edit(source, {
    scope: "occurrence",
    occurrenceId: "2027-01-25T10:00:00",
    event,
  });
  expect(data.match(/LOCATION:Oda/g)).toHaveLength(2);
  expect(data.match(/RRULE/g)).toHaveLength(1);
  const items = await january(data);
  expect(starts(items)).toEqual(["01-04T07", "01-11T07", "01-18T12", "01-25T07"]);
  expect(items.map((x) => x.title)).toEqual(["Old", "Old", "Moved", "One"]);

  const utc = calendar(
    weekly,
    movedOnce.replace(
      "RECURRENCE-ID;TZID=Europe/Istanbul:20270118T100000",
      "RECURRENCE-ID:20270118T070000Z",
    ),
  );
  const moved = (await january(utc)).find((x) => x.title === "Moved")!;
  const again = await edit(utc, {
    scope: "occurrence",
    occurrenceId: moved.occurrenceId,
    event,
  });
  const after = await january(again.data);
  expect(after.map((x) => x.title)).toEqual(["Old", "Old", "One", "Old"]);
  expect(starts(after)).toEqual(["01-04T07", "01-11T07", "01-18T12", "01-25T07"]);
  const removed = await edit(utc, { scope: "occurrence", occurrenceId: moved.occurrenceId });
  expect(starts(await january(removed.data))).toEqual(["01-04T07", "01-11T07", "01-25T07"]);
});
it("copies an all-day occurrence with dates and an exclusive end", async () => {
  const source = calendar(
    event("DTSTART;VALUE=DATE:20270104", "DTEND;VALUE=DATE:20270106", "RRULE:FREQ=WEEKLY;COUNT=2"),
  );
  const { data } = await edit(source, {
    scope: "occurrence",
    occurrenceId: "2027-01-11",
    event: { title: "One" },
  });
  expect(data).toContain("RECURRENCE-ID;VALUE=DATE:20270111");
  expect((await january(data)).map((x) => [x.start, x.end, x.title])).toEqual([
    ["2027-01-04", "2027-01-06", "Old"],
    ["2027-01-11", "2027-01-13", "One"],
  ]);
});

async function server(options: { count: number; bad?: boolean; description?: string }) {
  let reads = 0;
  let etag = "v1";
  const reports: string[] = [];
  const writes: string[] = [];
  const item = (i: number, data: boolean) =>
    "<d:response><d:href>/cal/" +
    i +
    ".ics</d:href><d:propstat><d:prop><d:getetag>&quot;" +
    etag +
    "&quot;</d:getetag>" +
    (data
      ? "<c:calendar-data>" +
        calendar(
          event(
            "DTSTART:20270101T100000Z",
            "DTEND:20270101T" + (options.bad && i ? "09" : "11") + "0000Z",
            // Some servers write the time of the download here.
            "DTSTAMP:20270101T0000" + String(reads % 60).padStart(2, "0") + "Z",
            ...(options.description ? ["DESCRIPTION:" + options.description] : []),
          ),
        ) +
        "</c:calendar-data>"
      : "") +
    "</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>";
  const port = await listen(
    https(tls, (req, res) => {
      if (discovery(req, res)) return;
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        if (req.method !== "REPORT") {
          const current = req.headers["if-match"] === '"' + etag + '"';
          if (current) writes.push(req.method + " " + req.url);
          res.writeHead(current ? 204 : 412).end();
          return;
        }
        reads++;
        reports.push(body);
        const wanted = body.match(/\/cal\/(\d+)\.ics/)?.[1];
        const data = body.includes("calendar-data");
        const count = body.includes("time-range") ? 2 : options.count;
        const rows = wanted
          ? item(Number(wanted), data)
          : Array.from({ length: count }, (_, i) => item(i, data)).join("");
        res.writeHead(207);
        res.end('<d:multistatus xmlns:d="DAV:" xmlns:c="x">' + rows + "</d:multistatus>");
      });
    }),
  );
  const f = await fixture(
    { ...account(port), address: "user@mail.test", calendar: { kind: "caldav" } },
    join(directory, "calendar-" + port + ".sqlite"),
  );
  return { ...f, reports, writes, change: () => (etag = "v2") };
}
it("edits one event of a very large calendar without downloading it, also after a restart", async () => {
  const f = await server({ count: 6000 });
  const listed = (await f.tools.call("calendar.events", { accountId: f.id, ...day }, f.ctx)) as {
    events: { eventId: string; etag: string }[];
  };
  const { eventId, etag } = listed.events[0];
  const update = (requestId: string, tools = f.tools, ctx = f.ctx) =>
    tools.call(
      "calendar.update",
      { accountId: f.id, requestId, eventId, etag, event: { title: "New" } },
      ctx,
    );
  expect(await update("a")).toMatchObject({ status: "done", eventId });
  expect(f.reports.slice(1).every((body) => body.includes("calendar-multiget"))).toBe(true);
  expect(await update("b", f.open())).toMatchObject({ status: "done" });
  expect(f.writes).toEqual(["PUT /cal/0.ics", "PUT /cal/0.ics"]);
  const approve = async () => {
    f.change();
    return true;
  };
  expect(await update("c", f.tools, { ...f.ctx, approve })).toEqual({
    status: "conflict",
    effect: "none",
  });
  await expect(update("d")).rejects.toMatchObject({ code: "conflict", preEffect: true });
});
it("does not call time free when an event could not be read", async () => {
  const f = await server({ count: 2, bad: true });
  const range = { accountId: f.id, ...day };
  expect(await f.tools.call("calendar.free", range, f.ctx)).toMatchObject({
    free: [],
    possiblyFree: [expect.anything(), expect.anything()],
    incomplete: true,
  });
  expect(await f.tools.call("calendar.events", range, f.ctx)).toMatchObject({
    events: [{ title: "Old" }],
    incomplete: true,
    unreadable: ["Old"],
  });
});
it("refuses a review the owner could not see completely", async () => {
  const described = await server({ count: 1, description: "y".repeat(40_000) });
  const [entry] = (
    (await described.tools.call(
      "calendar.events",
      { accountId: described.id, ...day },
      described.ctx,
    )) as { events: { eventId: string; etag: string }[] }
  ).events;
  const target = { accountId: described.id, eventId: entry.eventId, etag: entry.etag };
  const review = () => JSON.parse(vi.mocked(described.ctx.approve).mock.lastCall![0]);
  for (const [action, extra] of [
    ["calendar.update", { event: { title: "New" } }],
    ["calendar.delete", {}],
  ] as const) {
    expect(
      await described.tools.call(action, { ...target, requestId: action, ...extra }, described.ctx),
    ).toMatchObject({ status: "done" });
    expect(review().previous).toMatch(/DESCRIPTION:y{100,500}…\r\n/);
    expect(review().shortened).toEqual([
      { property: "DESCRIPTION", length: 40_012, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ]);
  }
  expect(review().proposed).toBeNull();
  const f = await server({ count: 1 });
  const approve = vi.fn(async () => true);
  const error = await f.tools
    .call(
      "calendar.create",
      {
        accountId: f.id,
        requestId: "long",
        event: { title: "x", ...day, description: "ş".repeat(18000) },
      },
      { ...f.ctx, approve },
    )
    .catch((e) => e);
  expect(error).toBeInstanceOf(PersonalError);
  expect(error).toMatchObject({ code: "review_too_large", preEffect: true });
  expect(approve).not.toHaveBeenCalled();
});
