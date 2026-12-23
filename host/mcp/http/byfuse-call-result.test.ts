import { expect, it } from "vitest";
import { compactByfuseCall } from "./byfuse-call-result";

const result = (text: string, structuredContent?: Record<string, unknown>, extra = {}) => ({
  server: "s",
  tool: "t",
  text,
  isError: false,
  truncated: false,
  omittedParts: 0,
  ...(structuredContent ? { structuredContent } : {}),
  ...extra,
});

it("sends a structured reply once and says what code gets", () => {
  const data = { coins: [{ id: "bitcoin" }, { id: "tether" }] };
  const expected = { note: "Code gets reply.coins as rows.", reply: data };
  expect(compactByfuseCall(result(JSON.stringify(data, null, 2), data))).toEqual(expected);
  expect(compactByfuseCall(result(JSON.stringify(data)))).toEqual(expected);
});

it("drops a text that only renders the data and keeps one that adds to it", () => {
  const models = Array.from({ length: 20 }, (_, i) => ({
    path: `owner/model${i}`,
    likes: 100 + i,
  }));
  const table = models.map((m) => `| ${m.path} | likes=${m.likes} |`).join("\n");
  expect(compactByfuseCall(result(table, { models }))).not.toHaveProperty("text");
  const prose = "Only these models are licensed for commercial work in the listed regions. ".repeat(
    9,
  );
  expect(compactByfuseCall(result(table + prose, { models }))).toHaveProperty("text");
  expect(compactByfuseCall(result("See the data.", { total: 3 }))).toEqual({
    reply: { total: 3 },
    text: "See the data.",
  });
  expect(compactByfuseCall(result("# Guide", { result: "# Guide" }))).toEqual({ text: "# Guide" });
});

it("cuts chart series inside rows of a long reply and nothing else", () => {
  const chart = Array.from({ length: 1200 }, (_, i) => i);
  const rows = ["a", "b"].map((id) => ({ id, chart }));
  expect(compactByfuseCall(result("", { rows }))).toEqual({
    note: "Code gets reply.rows as rows. Long number lists are cut. Read them with code or select.",
    reply: { rows: ["a", "b"].map((id) => ({ id, chart: [0, 1, 2, "+1197 more"] })) },
  });
  const series = { prices: Array.from({ length: 3000 }, (_, i) => i) };
  expect(compactByfuseCall(result("", series))).toEqual({ reply: series });
});

it("reports a further page and keeps errors, cut texts and long numbers as they are", () => {
  const page = { content: { result: { products: { a: 1 }, next_token: "x" } } };
  expect(compactByfuseCall(result(JSON.stringify(page)))).toMatchObject({
    note: "First page only. A query with code reads every page.",
  });
  expect(compactByfuseCall(result("denied", undefined, { isError: true }))).toEqual({
    isError: true,
    text: "denied",
  });
  expect(compactByfuseCall(result('{"a":[1', undefined, { truncated: true }))).toEqual({
    truncated: true,
    text: '{"a":[1',
  });
  const exact = '{"id":12345678901234567890}';
  expect(compactByfuseCall(result(exact))).toEqual({ text: exact });
});
