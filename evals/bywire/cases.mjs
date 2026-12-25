const table = (fields, items, size = items.length) => ({
  fields,
  pages: Array.from({ length: Math.ceil(items.length / size) }, (_, i) => ({
    items: items.slice(i * size, (i + 1) * size),
    ...((i + 1) * size < items.length ? { nextCursor: String(i + 1) } : {}),
  })),
});
const samples = [14, 32, 11, 49, 24, 18, 43, 21].map((ms, id) => ({ id, ms }));
let seed = 312;
const events = Array.from({ length: 1000 }, () => ({
  kind: (seed = (seed * 16807) % 2147483647) % 37 === 0 ? "bad" : "ok",
}));
const services = Array.from({ length: 12 }, (_, id) => ({ id, tier: id % 3 === 1 ? 1 : 2 }));
const incidents = Array.from({ length: 160 }, (_, i) => ({
  service: (i * 7 + 5) % 12,
  open: i % 5 !== 0,
  minutes: (i * 17 + 3) % 97,
}));
const selected = services
  .filter((s) => s.tier === 1)
  .flatMap((s) => incidents.filter((e) => e.service === s.id && e.open && e.minutes >= 50));
export const cases = [
  {
    id: "simple",
    tables: { samples: table({ id: "integer", ms: "integer" }, samples) },
    task: "Which sample has the highest ms? Return {id,ms}.",
    expected: { id: 3, ms: 49 },
  },
  {
    id: "medium",
    tables: { events: table({ kind: "string" }, events, 250) },
    task: "Count all events by kind across every page. Return {ok,bad}.",
    expected: {
      ok: events.filter((x) => x.kind === "ok").length,
      bad: events.filter((x) => x.kind === "bad").length,
    },
  },
  {
    id: "complex",
    tables: {
      incidents: table({ service: "integer", open: "boolean", minutes: "integer" }, incidents),
      services: table({ id: "integer", tier: "integer" }, services),
    },
    task: "Match incidents.service to services.id. Among open incidents lasting at least 50 minutes on tier 1 services, give incident count, sum of minutes and number of distinct affected services. Return {count,minutes,services}.",
    expected: {
      count: selected.length,
      minutes: selected.reduce((a, b) => a + b.minutes, 0),
      services: new Set(selected.map((x) => x.service)).size,
    },
  },
];
export const fingerprints = {
  simple: "252a3db9b5912cf85c69861c4f7d681367c14eb564711742c194c9bfcaf66903",
  medium: "29895c1c34f13e98b66367a86a5c5f546597fb8c2b7e62c7105618183dd90992",
  complex: "40dee460d7966c0f4ac272e37fec82325bf5bb6f8bd62b2099af2bf3dd347cce",
};
export function promptFor({ tables, task }) {
  return (
    "Use the bench MCP server. " +
    Object.entries(tables)
      .map(([name, t]) => name + ": " + describe(t))
      .join(" ") +
    " " +
    task +
    " Return only one JSON object with integer values."
  );
}
export function describe(t) {
  return (
    "Returns {items:[{" +
    Object.entries(t.fields)
      .map(([k, v]) => k + ":" + v)
      .join(",") +
    "}],nextCursor?:string}. Pass cursor for the next page."
  );
}
export function getPage(tables, name, args, reads) {
  if (!Object.hasOwn(tables, name) || Object.keys(args).some((k) => k !== "cursor"))
    throw Error("Invalid read");
  const page = args.cursor ?? "0";
  if (typeof page !== "string" || !/^(0|[1-9]\d*)$/.test(page) || !tables[name].pages[page])
    throw Error("Invalid cursor");
  if (tables[name].unavailable === page) {
    reads.push(name + ":" + page + ":unavailable");
    throw Error("Page unavailable for this snapshot");
  }
  reads.push(name + ":" + page);
  return tables[name].pages[page];
}
