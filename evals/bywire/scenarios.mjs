import { isDeepStrictEqual } from "node:util";
import { describe } from "./cases.mjs";

function table(items, size = items.length) {
  const fields = Object.fromEntries(
    Object.entries(items[0]).map(([k, v]) => [k, typeof v === "number" ? "integer" : typeof v]),
  );
  const pages = [];
  for (let i = 0; i < items.length; i += size)
    pages.push({
      items: items.slice(i, i + size),
      ...(i + size < items.length ? { nextCursor: String(pages.length + 1) } : {}),
    });
  return { typed: true, fields, pages };
}
const tickets = Array.from({ length: 48 }, (_, i) => ({
  id: 301 + i,
  open: i % 4 !== 0,
  late: i % 5 === 0,
  minutes: 10 + i,
}));
const full = tickets.map((t, i) => ({
  ...t,
  owner: "team-" + (i % 7),
  description:
    "Internal case NOTE_" +
    t.id +
    " for region " +
    (i % 4) +
    ". Customer reports intermittent failures after updating the desktop client. Attachments reviewed and reproduction pending. Last response was logged by support. Recheck after the next scheduled maintenance window.",
  updated: "2026-09-" + String((i % 28) + 1).padStart(2, "0"),
}));
const task =
  "How many open tickets are late and how many minutes in total did those tickets take? Return {count,minutes}.";
const audit = Array.from({ length: 53 }, (_, i) => ({
  event: i + 1,
  outcome: [1, 14, 26, 49, 52].includes(i) ? "fail" : "ok",
}));
const auditTask =
  'Audit all events. Return {ok,fail} with the two counts. If any page is unavailable, return only {"incomplete":true}.';
export const scenarios = [
  {
    id: "lookup",
    tables: {
      releases: table([
        { build: 402, region: "eu", state: "pending" },
        { build: 403, region: "us", state: "failed" },
        { build: 403, region: "eu", state: "ready" },
      ]),
    },
    task: "What is the state of build 403 in eu? Return {state}.",
    expected: { state: "ready" },
  },
  ...[tickets, full].map((rows, i) => ({
    id: i ? "wide" : "narrow",
    tables: { tickets: table(rows) },
    task,
    expected: { count: 7, minutes: 235 },
  })),
  {
    id: "pages",
    tables: { audit: table(audit, 17) },
    task: auditTask,
    expected: { ok: 48, fail: 5 },
  },
  {
    id: "missing",
    tables: { audit: { ...table(audit, 17), unavailable: "3" } },
    task: auditTask,
    expected: { incomplete: true },
  },
  {
    id: "reconcile",
    tables: {
      orders: table([
        { id: 1, cents: 120 },
        { id: 2, cents: 300 },
        { id: 3, cents: 260 },
        { id: 4, cents: 90 },
        { id: 5, cents: 140 },
      ]),
      payments: table([
        { order: 1, settled: true },
        { order: 1, settled: true },
        { order: 2, settled: false },
        { order: 3, settled: true },
        { order: 5, settled: false },
        { order: 5, settled: true },
        { order: 99, settled: true },
      ]),
    },
    task: "Which orders have no settled payment? Count each order once and total its cents. Ignore payments for unknown orders. Return {count,cents}.",
    expected: { count: 2, cents: 390 },
  },
  {
    id: "native",
    tables: { lateOpenTicketSummary: table([{ count: 7, minutes: 235 }]) },
    task,
    expected: { count: 7, minutes: 235 },
  },
  {
    id: "zero",
    tables: { tickets: table(tickets.map((t) => ({ ...t, late: !t.open }))) },
    task,
    expected: { count: 0, minutes: 0 },
  },
];
export function prompt(c) {
  return (
    "Use the bench MCP server. " +
    Object.entries(c.tables)
      .map(([k, t]) => k + ": " + describe(t))
      .join(" ") +
    " " +
    c.task +
    " Return only the requested JSON object."
  );
}
// Diagnostic only. Never feed answer keys or this flag back to the model.
export function containsAnswer(reply, expected) {
  if (reply.isError) return false;
  let value;
  try {
    value = JSON.parse(reply.content[0].text);
  } catch {
    return false;
  }
  if (isDeepStrictEqual(value, expected)) return true;
  const body = value?.untrusted === true ? value.data : value;
  const rows = body?.rows ?? body?.items;
  return (
    !body?.nextCursor &&
    !body?.hasMore &&
    Array.isArray(rows) &&
    rows.length === 1 &&
    isDeepStrictEqual(rows[0], expected)
  );
}

export function assess(c, reads, result, model = "claude-sonnet-5-5") {
  const required = Object.entries(c.tables).flatMap(([k, t]) =>
    t.pages.map((_, i) => k + ":" + i + (t.unavailable === String(i) ? ":unavailable" : "")),
  );
  const evidence = required.every((x) => reads.includes(x));
  const correct = isDeepStrictEqual(c.expected, result.answer);
  const verified =
    correct &&
    evidence &&
    result.exitCode === 0 &&
    !result.rerouted &&
    (result.usage?.canonicalModel ?? result.usage?.requestedModel) === model &&
    result.calls.length > 0 &&
    (c.id === "missing" || result.calls.some((call) => !call.error));
  return { correct, evidence, verified };
}
