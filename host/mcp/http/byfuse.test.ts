import { expect, it } from "vitest";
import { executePlan, type PlanSource } from "../hub/execution-plan";
import { byfuseReference } from "../../../src/shared/model/bycoda-tool-guidance";
import { byfuseCall, byfuseInput, byfuseTool, byfuseToolFor } from "./byfuse";

it("accepts scoped Hub IDs and rejects malformed references", () => {
  const cases = [
    ["external:cloudflare:whoami", { server: "cloudflare", tool: "whoami" }],
    [
      "external:bycoda%3Agithub:list#items",
      { server: "bycoda:github", tool: "list", path: "items" },
    ],
    ["external:srv:~bGlzdC90b29s", { server: "srv", tool: "list/tool" }],
  ] as const;
  for (const [value, expected] of cases) {
    expect(byfuseReference(value)).toEqual(expected);
    expect(byfuseCall({ reads: { a: value } }).input).toMatchObject({ sources: [expected] });
  }
  for (const value of [
    "external:onlyone",
    "external::tool",
    "external:srv:~!",
    "github",
    "external:%2F:tool",
    "external:srv:~_w",
    "external:srv:~a",
  ]) {
    expect(byfuseReference(value)).toBeUndefined();
    expect(() => byfuseCall({ reads: { a: value } })).toThrow();
  }
  expect(() => byfuseCall({ reads: { a: "external:onlyone" } })).toThrow("Invalid reads.a");
});

it("lists bounded canonical available reads and hints only for invalid read values", () => {
  expect(byfuseToolFor()).toBe(byfuseTool);
  expect(byfuseToolFor([])).toBe(byfuseTool);
  const reads = ["bench/github", "bench/jira", "bench/github#items"];
  expect(byfuseToolFor(reads).description).toBe(
    `${byfuseTool.description} Reads: bench/github, bench/jira.`,
  );
  const many = Array.from({ length: 20 }, (_, i) => `bench/tool${i}`);
  expect(byfuseToolFor(many).description).toContain("bench/tool15 (+4 more).");
  expect(byfuseToolFor([`bench/${"x".repeat(241)}`])).toBe(byfuseTool);
  expect(() => byfuseCall({ reads: { a: "github" } }, reads)).toThrow(
    /reads\.a has no server\..*Available: bench\/github, bench\/jira\./,
  );
  expect(() => byfuseCall({ reads: { a: "external:onlyone" } }, reads)).toThrow(
    /Invalid reads\.a\..*Available: bench\/github, bench\/jira\./,
  );
  expect(() => byfuseCall({ reads: { a: "bench/github" }, extra: true }, reads)).toThrow(
    /^Unknown field/,
  );
});

const pages: Record<string, { items: { kind: string; ms: number }[]; nextCursor?: string }> = {
  "0": {
    items: [
      { kind: "ok", ms: 14 },
      { kind: "bad", ms: 49 },
    ],
    nextCursor: "1",
  },
  "1": { items: [{ kind: "ok", ms: 11 }] },
  all: {
    items: [
      { kind: "ok", ms: 14 },
      { kind: "bad", ms: 49 },
      { kind: "ok", ms: 11 },
    ],
  },
};
const check = async () => ({
  outputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          required: ["kind", "ms"],
          properties: { kind: { type: "string" }, ms: { type: "number" } },
        },
      },
    },
  },
});
async function run(args: unknown, first = "all") {
  const seen: string[] = [];
  const data = await executePlan(byfuseCall(args).input, check, async (source: PlanSource) => {
    const cursor = String(source.arguments.cursor ?? first);
    seen.push(source.server + "/" + source.tool + ":" + cursor);
    return {
      text: "",
      structuredContent: pages[cursor],
      truncated: false,
      isError: false,
      omittedParts: 0,
    };
  });
  return { data, seen };
}

it("resolves a missing row path before dispatch while preserving valid root programs", async () => {
  const reads = { s: "bench/samples" };
  const inferred = await run({ reads, code: "m=>m.s().map(r=>({value:r.ms}))" });
  expect(inferred.seen).toEqual(["bench/samples:all"]);
  expect(inferred.data.rows).toEqual([{ value: 14 }, { value: 49 }, { value: 11 }]);
  const root = await run({ reads, code: "m=>({n:m.s()[0]?.items?.length})" });
  expect(root.data.rows).toEqual([{ n: 3 }]);
});

it("infers each read independently and leaves an adjacent root read intact", async () => {
  const reads = { a: "bench/a", b: "bench/b", c: "bench/c" };
  const { data, seen } = await run({
    reads,
    code: "m=>({a:m.a().filter(r=>r.ms>20).length,b:m.b().filter(r=>r.kind==='ok').length,c:m.c().length})",
  });
  expect(data.rows).toEqual([{ a: 1, b: 2, c: 1 }]);
  expect(seen).toEqual(["bench/a:all", "bench/b:all", "bench/c:all"]);
});

it("refuses ambiguous or invalid program paths before fetching", async () => {
  let calls = 0;
  const fetch = async () => {
    calls++;
    throw new Error("Unexpected read");
  };
  const { outputSchema } = await check();
  const reads = { s: "bench/samples" };
  const input = byfuseCall({ reads, code: "m=>m.s().map(r=>({value:r.ms}))" }).input;
  await expect(
    executePlan(
      input,
      async () => ({
        outputSchema: {
          ...outputSchema,
          properties: { ...outputSchema.properties, other: outputSchema.properties.items },
        },
      }),
      fetch,
    ),
  ).rejects.toThrow(/TS2339/);
  const invalid = byfuseCall({ reads, code: "m=>m.s().map(r=>({value:r.ms + r.unknown}))" }).input;
  await expect(executePlan(invalid, check, fetch)).rejects.toThrow(/TS2339/);
  expect(calls).toBe(0);
});

it("answers max and min from the compact read form without code", async () => {
  const max = await run({ reads: { s: "bench/samples#items" }, max: "ms" });
  expect(max.data.rows).toEqual([{ kind: "bad", ms: 49 }]);
  expect(max.seen).toEqual(["bench/samples:all"]);
  // A partial page cannot silently answer a maximum.
  await expect(run({ reads: { s: "bench/samples#items" }, max: "ms" }, "0")).rejects.toThrow();
  const min = await run({ reads: { s: "bench/samples#items" }, min: "ms", select: ["ms"] });
  expect(min.data.rows).toEqual([{ ms: 11 }]);
});

it("returns a complete extremum while preserving explicit page semantics", async () => {
  const args = { reads: { p: "store/products#items" }, min: "ms" };
  const { data } = await run(args);
  expect(data).toMatchObject({
    min: "ms",
    matched: 3,
    uniqueTop: true,
    total: 1,
    hasMore: false,
    rows: [{ ms: 11 }],
  });
  expect(data).not.toHaveProperty("requestId");
  const ranked = await run({ ...args, limit: 1 });
  expect(ranked.data).toMatchObject({ total: 3, hasMore: true, nextOffset: 1 });
  expect(ranked.data).not.toHaveProperty("uniqueTop");
  const tied = await run({ ...args, min: "kind", select: ["ms"] });
  expect(tied.data).toMatchObject({ uniqueTop: true });
  const duplicate = await run({ reads: args.reads, max: "kind", select: ["ms"] });
  expect(duplicate.data).toMatchObject({ uniqueTop: false });
});

it("keeps the first tied row and rejects an incomplete or ambiguous ranking", async () => {
  const args = { reads: { products: "catalog/list" }, min: "price", select: ["sku"] };
  const products = [
    { sku: "A", price: 5 },
    { sku: "B", price: 5 },
    { sku: "C", price: 6 },
  ];
  const rows = {
    type: "array",
    items: { type: "object", properties: { sku: { type: "string" }, price: { type: "number" } } },
  };
  const run = (properties: Record<string, unknown>, payload: Record<string, unknown>) =>
    executePlan(
      byfuseCall(args).input,
      async () => ({ outputSchema: { type: "object", properties } }),
      async () => ({
        text: "",
        structuredContent: payload,
        truncated: false,
        isError: false,
        omittedParts: 0,
      }),
    );
  await expect(run({}, { products })).rejects.toThrow("scalar");
  expect(await run({ products: rows }, { products })).toMatchObject({
    uniqueTop: false,
    rows: [{ sku: "A" }],
  });
  await expect(run({ products: rows, archived: rows }, { products, archived: [] })).rejects.toThrow(
    "scalar",
  );
  await expect(run({ products: rows }, { products, nextCursor: "next" })).rejects.toThrow(
    "Partial",
  );
});

it("counts every page with groupBy and keeps the object read form", async () => {
  const { data, seen } = await run(
    { reads: { e: { server: "bench", tool: "events", path: "items" } }, groupBy: "kind" },
    "0",
  );
  expect(seen).toEqual(["bench/events:0", "bench/events:1"]);
  expect(data.rows).toEqual(
    expect.arrayContaining([
      { key: "ok", count: 2 },
      { key: "bad", count: 1 },
    ]),
  );
});

it("parses managed and nested read strings for programs", () => {
  const { input } = byfuseCall({
    reads: { issues: "bycoda:jira/list", rows: "srv/ns/tool.v2#data.items" },
    code: "m => m.issues().length + m.rows().length",
  });
  expect(input).toMatchObject({
    program: {
      reads: {
        issues: { server: "bycoda:jira", tool: "list" },
        rows: { server: "srv", tool: "ns/tool.v2", path: "data.items" },
      },
    },
  });
  expect(
    (input as unknown as { program: { reads: { issues: object } } }).program.reads.issues,
  ).not.toHaveProperty("path");
});

it.each([
  [{ reads: { s: "samples" } }, /reads/],
  [{ reads: { s: "srv/tool#" } }, /reads/],
  [{ reads: { s: "srv/tool#a b" } }, /reads/],
  [{ reads: { s: "/tool" } }, /reads/],
  [{ reads: { s: "srv/tool" }, max: "ms", min: "ms" }, /max or min/],
  [{ reads: { s: "srv/tool" }, max: "ms", sortBy: "ms" }, /replace sortBy/],
  [{ reads: { a: "srv/a", b: "srv/b" } }, /Several reads need code/],
  [{ reads: { s: "srv/tool" }, offset: 20 }, /requestId/],
  [{ reads: { s: "srv/tool" }, action: "delete" }, /Unknown field action/],
  // A bare tool name never falls back to another server.
  [{ reads: { s: "issues" } }, /reads\.s has no server/],
  [{ reads: { "1x": "srv/tool" } }, /aliases/],
  [{ reads: { s: "srv/tool" }, requestId: "r", offset: 20, cachedOnly: false }, /cachedOnly/],
  [
    { reads: { a: "srv/a", b: "srv/b" }, arguments: { state: "open" }, code: "m=>m.a({})" },
    /m\.a\(\{state/,
  ],
  [{ reads: { a: "srv/a" }, code: "async m=>(await m.a({})).length" }, /synchronous/],
])("rejects invalid input %j", (args, reason) => {
  expect(() => byfuseCall(args)).toThrow(reason);
});

it("binds single-read filters without changing inline calls or trusting invalid defaults", async () => {
  const args = { reads: { a: "srv/a#items" }, arguments: { cursor: "all" } };
  const result = await run(
    { ...args, code: 'm=>({n:m.a().length+m.a({}).length+m.a({cursor:"all"}).length})' },
    "0",
  );
  expect(result.seen).toEqual(["srv/a:all"]);
  expect(result.data.rows).toEqual([{ n: 9 }]);
  await expect(run({ ...args, code: 'm=>m.a({cursor:"0"})' })).rejects.toThrow(/Conflicting/);
  await expect(
    run({ ...args, arguments: { cursor: "x".repeat(17000) }, code: "m=>m.a()" }),
  ).rejects.toThrow(/16 KiB/);
  await expect(
    run({ ...args, arguments: { nested: { constructor: 1 } }, code: "m=>m.a()" }),
  ).rejects.toThrow(/reserved/);
});

it("accepts per-read arguments across declarative, single-read, and multi-read programs while rejecting conflicts", async () => {
  const declarative = await run(
    {
      reads: { e: { server: "bench", tool: "events", path: "items", arguments: { cursor: "1" } } },
      groupBy: "kind",
    },
    "0",
  );
  expect(declarative.seen).toEqual(["bench/events:1"]);
  expect(declarative.data.rows).toEqual([{ key: "ok", count: 1 }]);

  const singleCode = await run(
    {
      reads: { a: { server: "srv", tool: "a", arguments: { cursor: "1" } } },
      code: "m=>({n:m.a().filter(r=>r.kind==='ok').length})",
    },
    "0",
  );
  expect(singleCode.seen).toEqual(["srv/a:1"]);
  expect(singleCode.data.rows).toEqual([{ n: 1 }]);

  const multiCode = await run(
    {
      reads: {
        a: { server: "srv", tool: "a", arguments: { cursor: "all" } },
        b: { server: "srv", tool: "b", arguments: { cursor: "1" } },
      },
      code: "m=>({a:m.a().filter(r=>r.ms>0).length,b:m.b().filter(({ms})=>ms>0).length})",
    },
    "0",
  );
  expect(multiCode.seen).toEqual(["srv/a:all", "srv/b:1"]);
  expect(multiCode.data.rows).toEqual([{ a: 3, b: 1 }]);

  const emptyReadArgs = await run(
    {
      reads: { a: { server: "srv", tool: "a", arguments: {} } },
      code: 'm=>({n:m.a({cursor:"1"}).length})',
    },
    "0",
  );
  expect(emptyReadArgs.seen).toEqual(["srv/a:1"]);
  expect(emptyReadArgs.data.rows).toEqual([{ n: 1 }]);

  const matchingTopAndRead = await run(
    {
      reads: { a: { server: "srv", tool: "a", path: "items", arguments: { cursor: "1" } } },
      arguments: { cursor: "1" },
    },
    "0",
  );
  expect(matchingTopAndRead.data.rows).toEqual([{ kind: "ok", ms: 11 }]);

  expect(() =>
    byfuseCall({
      reads: { a: { server: "srv", tool: "a", arguments: { cursor: "0" } } },
      arguments: { cursor: "1" },
    }),
  ).toThrow(/Conflicting read arguments/);
  expect(() =>
    byfuseCall({
      reads: { a: { server: "srv", tool: "a", arguments: { cursor: "0" } } },
      arguments: { cursor: "1" },
      code: "m=>m.a()",
    }),
  ).toThrow(/Conflicting read arguments/);
  await expect(
    run({
      reads: { a: { server: "srv", tool: "a", arguments: { cursor: "all" } } },
      code: 'm=>m.a({cursor:"0"})',
    }),
  ).rejects.toThrow(/Conflicting read arguments/);
});

it("accepts untyped JS helpers and local accumulators in ByFuse while keeping MCP schema checks strict", async () => {
  const reads = { s: "bench/samples" };
  const helpers = await run({
    reads,
    code: "m=>{const twice=n=>n*2;const pick=({ms})=>twice(ms);return {sum:m.s().reduce((t,r)=>t+pick(r),0)}}",
  });
  expect(helpers.data.rows).toEqual([{ sum: 148 }]);

  const loopCounts = await run({
    reads,
    code: "m=>{const c={};for(const r of m.s())c[r.kind]=(c[r.kind]||0)+1;return c}",
  });
  expect(loopCounts.data.rows).toEqual([{ ok: 2, bad: 1 }]);

  const reduceCounts = await run({
    reads,
    code: "m=>m.s().reduce((acc,r)=>((acc[r.kind]=(acc[r.kind]||0)+1),acc),{})",
  });
  expect(reduceCounts.data.rows).toEqual([{ ok: 2, bad: 1 }]);

  const arrayAcc = await run({
    reads,
    code: "m=>{const out=[];for(const r of m.s())if(r.ms>20)out.push({ms:r.ms});return out}",
  });
  expect(arrayAcc.data.rows).toEqual([{ ms: 49 }]);

  let calls = 0;
  const neverFetch = async () => {
    calls++;
    throw new Error("Unexpected read");
  };
  for (const [badCode, expected] of [
    ["m=>m['other']()", /TS7053|Declared read methods/],
    ["m=>m.s[0]", /Call m\.s/],
    ["m=>m.s()['items']", /TS7015/],
    ["m=>m.s().map(r=>({v:r['unknown']}))", /TS7053/],
    ["m=>{const id=x=>x;return m.s().map(r=>({v:id(r.unknown)}))}", /TS2339/],
  ] as const) {
    await expect(
      executePlan(byfuseCall({ reads, code: badCode }).input, check, neverFetch),
    ).rejects.toThrow(expected);
  }
  expect(calls).toBe(0);
});

it("explains invalid reads without echoing validator internals", () => {
  expect(() =>
    byfuseCall({ reads: { a: "srv/items" }, code: "const rows=m.a({}); return rows.length" }),
  ).toThrow(/sync arrow/);
  expect(() => byfuseCall({ reads: { a: "srv/items" }, ["bad\nfield"]: true })).toThrow(
    /^Unknown field\. Allowed/,
  );
  expect(() => byfuseCall({ reads: { s: "srv/tool#a b" } })).toThrow(
    /^Invalid reads\.s\. Use "<server>\/<tool>"/,
  );
});

it("continues an earlier result from its cache without dropping any option", () => {
  const { input } = byfuseCall({
    reads: { s: "srv/tool" },
    arguments: { state: "open" },
    requestId: "r1",
    offset: 20,
    limit: 10,
  });
  expect(input).toEqual({
    cachedOnly: true,
    offset: 20,
    limit: 10,
    sources: [
      {
        server: "srv",
        tool: "tool",
        arguments: { state: "open" },
        requestId: "r1",
        collectCursor: true,
      },
    ],
  });
  // Code may mention await inside data without being rejected.
  expect(() =>
    byfuseCall({ reads: { a: "srv/a" }, code: 'm=>m.a({}).filter(r=>r.t=="await review").length' }),
  ).not.toThrow();
});

it("collects declared cursor reads without code and refuses missing or cyclic pages", async () => {
  const schema = async () => ({
    ...(await check()),
    inputSchema: { type: "object", properties: { cursor: { type: "string" } } },
  });
  const fetch = async (source: PlanSource) => {
    const page = Number(source.arguments.cursor ?? 0);
    return {
      text: "",
      truncated: false,
      omittedParts: 0,
      isError: false,
      structuredContent: {
        items: Array.from({ length: 10 }, (_, i) => ({ kind: "ok", ms: 10 * page + i })),
        ...(page < 3 ? { nextCursor: String(page + 1) } : {}),
      },
    };
  };
  const args = { reads: { s: "bench/samples" }, requestId: "cursor-test" };
  const { input } = byfuseCall(args);
  const all = await executePlan(input, schema, fetch);
  expect(all.rows).toHaveLength(40);
  expect(all.rows[39]).toEqual({ kind: "ok", ms: 39 });
  const slice = await executePlan(byfuseCall({ ...args, limit: 5 }).input, schema, fetch);
  expect(slice).toMatchObject({ total: 40, hasMore: true, nextOffset: 5 });
  await expect(
    executePlan(input, schema, async (source) => {
      if (source.arguments.cursor === "3") throw new Error("missing final page");
      return fetch(source);
    }),
  ).rejects.toThrow("missing final page");
  await expect(
    executePlan(input, schema, async (source) => fetch({ ...source, arguments: {} })),
  ).rejects.toThrow(/cursor/i);
  await expect(executePlan(input, check, fetch)).rejects.toThrow(/Partial MCP page/);
});

it("advertises every validated field and both read forms in a compact schema", () => {
  const { properties, required, additionalProperties } = byfuseTool.inputSchema;
  // A field the validator accepts but the schema omits is invisible to the model.
  expect(Object.keys(properties).sort()).toEqual(Object.keys(byfuseInput.shape).sort());
  expect(required).toEqual(["reads"]);
  expect(additionalProperties).toBe(false);
  expect(properties.reads).toEqual({ type: "object" });
  expect(byfuseTool.description).toContain("{reads:{a:{server,tool,path?}}}");
  expect(() => byfuseCall({ reads: { server: "s", tool: "t" } })).toThrow(/Name the read/);
  expect(byfuseCall({ reads: { a: "s/t#items" }, requestId: "test" })).toEqual(
    byfuseCall({ reads: { a: { server: "s", tool: "t", path: "items" } }, requestId: "test" }),
  );
  expect(byfuseTool.description).toContain("{reads:{a:'server/tool#items'}}");
  expect(byfuseTool.description).toContain("Sync code:");
  expect(byfuseTool.description).toContain("Code/groupBy follow nextCursor");
  expect(byfuseTool.description).not.toContain("partial pages rejected");
  expect(() => byfuseCall({ reads: { a: { server: "s" } } })).toThrow();
  expect(() => byfuseCall({ reads: { a: { server: "s", tool: "t", extra: true } } })).toThrow();
  expect(() => byfuseCall({ reads: { a: 42 } })).toThrow();
  expect(() => byfuseCall({ reads: { a: ["s/t"] } })).toThrow();
  expect(properties.limit).toMatchObject({ minimum: 0, maximum: 100 });
  // Input tokens are paid on every turn that offers the tool.
  expect(Buffer.byteLength(JSON.stringify([byfuseTool]))).toBeLessThan(780);
});
