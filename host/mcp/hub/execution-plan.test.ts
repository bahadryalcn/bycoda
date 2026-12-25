import { expect, it, vi } from "vitest";
import { executePlan } from "./execution-plan";
import { callResult } from "./tool-results";

const left = { server: "github", tool: "list", arguments: {}, path: "items", requestId: "prs" };
const right = { ...left, server: "jira", requestId: "issues" };
const check = async () => ({
  outputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          required: ["score", "x"],
          properties: {
            score: { type: "number" },
            x: { type: "number" },
            late: { type: "boolean" },
            draft: { type: "boolean" },
          },
        },
      },
    },
  },
});

it("resolves one declared row array for ranked reads and paged counts without changing the request", async () => {
  const source = { ...left, path: undefined };
  const ranked = await executePlan(
    { sources: [source], sortBy: "score", descending: true, limit: 1 },
    check,
    async () => result([{ score: 1 }, { score: 9 }]),
  );
  expect(ranked.rows).toEqual([{ score: 9 }]);
  expect(source.path).toBeUndefined();
  const plan = { sources: [{ ...source, stream: true, countBy: "x" }] };
  const counted = await executePlan(plan, check, async (s) => ({
    ...result([]),
    structuredContent: s.arguments.cursor
      ? { items: [{ x: 2 }] }
      : { items: [{ x: 2 }], nextCursor: "more" },
  }));
  expect(counted.rows).toEqual([{ key: 2, count: 2 }]);
  const { outputSchema } = await check();
  const ambiguous = async () => ({
    outputSchema: {
      ...outputSchema,
      properties: { ...outputSchema.properties, others: outputSchema.properties.items },
    },
  });
  await expect(
    executePlan(plan, ambiguous, async () => ({
      ...result([]),
      structuredContent: { items: [{ x: 2 }], others: [{ x: 3 }] },
    })),
  ).rejects.toThrow("Stream path");
  const root = async () => ({
    outputSchema: {
      ...outputSchema,
      properties: { ...outputSchema.properties, score: { type: "number" } },
    },
  });
  const outer = await executePlan({ sources: [source], sortBy: "score" }, root, async () => ({
    ...result([]),
    structuredContent: { score: 7, items: [{ score: 2 }] },
  }));
  expect(outer.rows[0]).toMatchObject({ score: 7 });
});

it("keeps extremum output separate from ordinary cached ranking and rejects conflicting paging", async () => {
  const page = result([{ score: 2 }, { score: 4 }, { score: 4 }]);
  const read = vi.fn(async () => page);
  const ranked = { sources: [left], sortBy: "score", descending: true };
  for (const conflict of [{ offset: 1 }, { limit: 2 }, { sortBy: undefined }]) {
    await expect(
      executePlan({ ...ranked, ...conflict, extremum: true }, check, read),
    ).rejects.toThrow("extremum");
  }
  expect(read).not.toHaveBeenCalled();
  const maximum = await executePlan({ ...ranked, extremum: true }, check, read);
  expect(maximum).toMatchObject({
    uniqueTop: false,
    max: "score",
    matched: 3,
    total: 1,
    hasMore: false,
    rows: [{ score: 4 }],
  });
  const reused = await executePlan({ ...ranked, cachedOnly: true, limit: 1 }, check, read);
  expect(reused).toMatchObject({ reused: true, total: 3, hasMore: true, nextOffset: 1 });
  expect(reused).not.toHaveProperty("uniqueTop");
  const empty = await executePlan({ ...ranked, extremum: true }, check, async () => result([]));
  expect(empty).toMatchObject({ total: 0, rows: [], hasMore: false });
  expect(empty).not.toHaveProperty("uniqueTop");
});

it("runs typed transforms on filtered rows before grouping and without Host globals", async () => {
  const output = await executePlan(
    {
      sources: [left],
      where: "row => row.score > 1",
      transform:
        "(rows: Row[]) => rows.map(({score}) => ({ score: score ** 2, globals:['require','process','fetch','WebSocket','Buffer'].map(k=>typeof Reflect.get(globalThis,k))}))",
    },
    check,
    async () => result([{ score: 1 }, { score: 4 }]),
  );
  expect(output.rows).toEqual([{ score: 16, globals: Array(5).fill("undefined") }]);
});

it("returns a scalar reduction as one value row", async () => {
  const output = await executePlan(
    { sources: [left], transform: "(rows: Row[]) => rows.reduce((sum,r)=>sum+r.x**2,0)" },
    check,
    async () => result([{ x: 1 }, { x: 2 }]),
  );
  expect(output.rows).toEqual([{ value: 5 }]);
});

it.each([
  ["rows => {while(true) {}}", /time limit/],
  ["rows => [[42], { a: 1 }]", /scalars or object rows/],
  ["rows => [{big:'x'.repeat(600000)}]", /512 KiB/],
  ["rows => [{big:'x'.repeat(30000000)}]", /failed/],
  ["rows => [{value: process.env}]", /TypeScript TS/],
  ["(rows: ) => rows", /TypeScript TS/],
  ["rows => Array(10001).fill({})", /10000/],
] as const)("bounds transform %s", async (transform, reason) => {
  await expect(
    executePlan({ sources: [left], transform }, check, async () => result([{ x: 1 }])),
  ).rejects.toThrow(reason);
});
const result = (items: unknown[]) => ({
  text: "",
  structuredContent: { items },
  truncated: false,
  isError: false,
  omittedParts: 0,
});

it("locates dynamic key errors relative to the transform after a predicate", async () => {
  const read = vi.fn(async () => result([]));
  await expect(
    executePlan(
      {
        sources: [left],
        where: "row => row.x > 0",
        transform:
          "rows => {\r\nconst counts = {};\r\ncounts[String(rows.length)] = 1;\r\nreturn counts;\r\n}",
      },
      check,
      read,
    ),
  ).rejects.toThrow(/TS7053: transform:3:1 .*Record<string, number>/);
  expect(read).not.toHaveBeenCalled();
});

it("rejects unknown fields and wrong method types before either read", async () => {
  const read = vi.fn(async () => result([]));
  await expect(
    executePlan({ sources: [left], where: "row => row.missing > 1" }, check, read),
  ).rejects.toThrow("TS2339: where:1:12");
  for (const transform of [
    "rows => rows.map(r => ({bad:r.right.absent}))",
    "rows => rows.map(r => ({bad:r.left.score.toUpperCase()}))",
  ]) {
    await expect(
      executePlan(
        { sources: [left, right], join: { left: "x", right: "x" }, transform },
        check,
        read,
      ),
    ).rejects.toThrow("TS2339");
  }
  expect(read).not.toHaveBeenCalled();
});

it("keeps absent schemas unknown and rejects suppressed diagnostics without reading", async () => {
  const read = vi.fn(async () => result([]));
  await expect(
    executePlan(
      {
        sources: [{ ...left, path: undefined }],
        transform: "rows=>rows.map(r=>({value:r.score}))",
      },
      check,
      read,
    ),
  ).rejects.toThrow('sources[0].path to "items"');
  await expect(
    executePlan(
      { sources: [left], transform: "rows => rows.map(r=>({v:r.value}))" },
      async () => {},
      read,
    ),
  ).rejects.toThrow("unknown");
  await expect(
    executePlan(
      { sources: [left], transform: "rows => {\n// @ts-ignore\nreturn rows.bad;}" },
      check,
      read,
    ),
  ).rejects.toThrow("suppression");
  expect(read).not.toHaveBeenCalled();
});
it("starts both reads before either resolves, joins then filters and projects locally", async () => {
  const both = Promise.withResolvers<void>();
  let started = 0;
  const output = await executePlan(
    {
      sources: [left, right],
      join: { left: "issue", right: "key" },
      where: "(row: Row) => row.right.late && !row.left.draft",
      select: ["left.title", "right.owner"],
      sortBy: "left.title",
      limit: 1,
    },
    check,
    async (source) => {
      if (++started === 2) both.resolve();
      await both.promise;
      return source.server === "github"
        ? result([
            { issue: 1, title: "C" },
            { issue: 1, title: "B" },
            { issue: 2, title: "A" },
            { issue: 3 },
          ])
        : result([
            { key: 1, late: true, owner: "Ada" },
            { key: 2, late: false },
          ]);
    },
  );
  expect(output).toEqual({
    matched: 2,
    total: 2,
    rows: [{ "left.title": "B", "right.owner": "Ada" }],
    hasMore: true,
    nextOffset: 1,
  });
});

it("summarizes 5000 JSON rows without returning intermediate records", async () => {
  const items = Array.from({ length: 5000 }, (_, i) => ({ team: i % 5, score: i }));
  const output = await executePlan(
    {
      sources: [left],
      where: "row => row.score >= 4991",
      groupBy: "team",
      sortBy: "count",
      descending: true,
      limit: 1,
    },
    check,
    async () => result(items),
  );
  expect(output).toEqual({
    matched: 9,
    total: 5,
    rows: [{ key: 1, count: 2 }],
    hasMore: true,
    nextOffset: 1,
    requestId: left.requestId,
  });
  expect(Buffer.byteLength(JSON.stringify(items))).toBeLessThan(128 * 1024);
});

it.each([
  "row => process.env",
  "row => row.fn()",
  "row => row['x']",
  "row => { while(true) {} }",
  "row => row.x = 1",
  "row => true || fetch('url')",
])("rejects %s before discovery", async (where) => {
  const inspect = vi.fn(check);
  await expect(executePlan({ sources: [left], where }, inspect, vi.fn())).rejects.toThrow(
    "Invalid where",
  );
  expect(inspect).not.toHaveBeenCalled();
});

it("processes complete structured rows even when the redundant text exceeds the preview", async () => {
  const data = { items: Array.from({ length: 1200 }, (_, x) => ({ x, score: 1234567890 })) };
  const reply = callResult(
    { structuredContent: data },
    [{ type: "text", text: JSON.stringify(data) }],
    undefined,
  );
  expect(reply.truncated).toBe(true);
  const summary = await executePlan(
    {
      sources: [left],
      transform: "rows => ({total:rows.length, matched:rows.filter(r=>r.x>=1000).length})",
    },
    check,
    async () => reply,
  );
  expect(summary.rows).toEqual([{ total: 1200, matched: 200 }]);
});

it("preflights all sources before any read and rejects partial data", async () => {
  const read = vi.fn(async () => ({
    ...result([]),
    structuredContent: undefined,
    truncated: true,
  }));
  await expect(
    executePlan(
      { sources: [left, right], join: { left: "id", right: "id" } },
      async (source) => {
        if (source.server === "jira") throw new Error("denied");
      },
      read,
    ),
  ).rejects.toThrow("denied");
  expect(read).not.toHaveBeenCalled();
  await expect(executePlan({ sources: [left] }, check, read)).rejects.toThrow("truncated");
});

it("pages sorted results at UTF-8 boundaries and rejects invalid offsets before reads", async () => {
  const items = [3, 1, 2].map((id) => ({ id, label: "ğ".repeat(6000) }));
  const read = vi.fn(async () => result(items));
  const input = { sources: [left], sortBy: "id" };
  for (const offset of [-1, 0.5, 10001]) {
    await expect(executePlan({ ...input, offset }, check, read)).rejects.toThrow("offset");
  }
  expect(read).not.toHaveBeenCalled();
  const first = await executePlan(input, check, read);
  expect(first.nextOffset).toBe(1);
  const second = await executePlan(
    { ...input, offset: first.nextOffset, cachedOnly: true },
    check,
    read,
  );
  expect(read).toHaveBeenLastCalledWith(left, true, expect.any(AbortSignal));
  const last = await executePlan(
    { ...input, offset: second.nextOffset, cachedOnly: true },
    check,
    read,
  );
  expect([...first.rows, ...second.rows, ...last.rows].map((r) => r.id)).toEqual([1, 2, 3]);
  expect(last.hasMore).toBe(false);
  expect(last.nextOffset).toBeUndefined();
  expect((await executePlan({ ...input, limit: 0 }, check, read)).nextOffset).toBeUndefined();
});

it("processes 10000 private rows and reuses a checked computation only on the same receipt", async () => {
  const data = { items: Array.from({ length: 10000 }, (_, x) => ({ x, score: x % 3 })) };
  const reply = callResult({ structuredContent: data }, [], undefined, true);
  expect(JSON.stringify(reply)).not.toContain("score");
  const input = { sources: [left], transform: "rows => rows.map(r=>({x:r.x*2}))", limit: 1 };
  const first = await executePlan(input, check, async () => reply);
  expect(first.total).toBe(10000);
  const next = await executePlan(
    { ...input, offset: 9999, cachedOnly: true },
    check,
    async () => reply,
  );
  expect(next).toMatchObject({ reused: true, rows: [{ x: 19998 }], hasMore: false });
  const fresh = await executePlan(input, check, async () => result([{ x: 5 }]));
  expect(fresh.rows).toEqual([{ x: 10 }]);
  expect(fresh.reused).toBeUndefined();
  await expect(
    executePlan(input, check, async () => {
      throw new Error("revoked");
    }),
  ).rejects.toThrow("revoked");
  await expect(
    executePlan({ sources: [left] }, check, async () =>
      callResult({ structuredContent: data }, [], undefined),
    ),
  ).rejects.toThrow("truncated");
  await expect(
    executePlan({ sources: [left] }, check, async () => result([...data.items, { x: 1 }])),
  ).rejects.toThrow("10000");
});

it("counts before a many-to-many join and invalidates on either source or query change", async () => {
  const a = result(Array(10000).fill({ x: 1 }));
  let b = result(Array(25).fill({ x: 1 }));
  const input = {
    sources: [
      { ...left, countBy: "x" },
      { ...right, countBy: "x" },
    ],
    join: { left: "key", right: "key" },
    transform: "rows => rows.map(r=>({a:r.left.count,b:r.right.count}))",
  };
  const read = async (s: { server: string }) => (s.server === left.server ? a : b);
  expect((await executePlan(input, check, read)).rows).toEqual([{ a: 10000, b: 25 }]);
  expect((await executePlan(input, check, read)).reused).toBe(true);
  b = result([{ x: 1 }]);
  expect((await executePlan(input, check, read)).rows).toEqual([{ a: 10000, b: 1 }]);
  expect(
    (await executePlan({ ...input, where: "row=>row.right.count>1" }, check, read)).rows,
  ).toEqual([]);
});

it("reports only emitted UTF-8 bytes when the next row exceeds the page budget", async () => {
  const rows = [{ text: "ö".repeat(6000) }, { text: "a".repeat(12000) }];
  const read = async () => result(rows);
  const input = { sources: [left], includeStats: true };
  const page = await executePlan(input, check, read);
  expect(page.rows).toEqual([rows[0]]);
  expect(page.stats?.outputBytes).toBe(Buffer.byteLength(JSON.stringify(page.rows)));
  const next = await executePlan({ ...input, offset: page.nextOffset }, check, read);
  expect(next.rows).toEqual([rows[1]]);
});

it("bounds duplicate joins and does not return oversized data", async () => {
  await expect(
    executePlan({ sources: [left, right], join: { left: "id", right: "id" } }, check, async () =>
      result(Array(71).fill({ id: 1 })),
    ),
  ).rejects.toThrow("5000");
  await expect(
    executePlan({ sources: [left] }, check, async () => result([{ text: "a".repeat(25000) }])),
  ).rejects.toThrow("too large");
});

const stream = { ...left, stream: true, countBy: "day", countTrue: "ts" };
const third = { ...right, tool: "third", requestId: "third", countBy: "day" };
const streamedPlan = {
  sources: [stream, { ...right, countBy: "day" }, third],
  join: { left: "key", right: "key", third: "key" },
  transform:
    "rows=>rows.map(r=>({day:r.left.key,n:r.left.count,ts:r.left.trueCount,pr:r.right.count,jira:r.third.count}))",
};
function page(items: unknown[], nextCursor?: unknown) {
  return callResult({ structuredContent: { items, nextCursor } }, [], undefined, true);
}

it("streams 100000 rows, joins three counts once and reuses the completed aggregate", async () => {
  const receipts = [page(Array(3).fill({ day: "A" })), page([{ day: "A" }, { day: "B" }])];
  const pages = Array.from({ length: 10 }, (_, i) =>
    page(Array(10000).fill({ day: "A", ts: i % 2 === 0 }), i === 9 ? undefined : String(i + 1)),
  );
  const ids = new Set<string>();
  const read = vi.fn(async (s: { requestId: string; arguments: Record<string, unknown> }) => {
    ids.add(s.requestId);
    if (s.requestId === right.requestId) return receipts[0];
    if (s.requestId === third.requestId) return receipts[1];
    return pages[Number(s.arguments.cursor ?? 0)];
  });
  const output = await executePlan(streamedPlan, check, read);
  expect(output.rows).toEqual([{ day: "A", n: 100000, ts: 50000, pr: 3, jira: 1 }]);
  expect(ids.size).toBe(12);
  read.mockClear();
  const again = await executePlan({ ...streamedPlan, cachedOnly: true }, check, read);
  expect(again.reused).toBe(true);
  expect(again.rows).toEqual(output.rows);
  expect(read).toHaveBeenCalledTimes(3);
});

it("rejects invalid third-source joins and type errors before dispatch", async () => {
  const read = vi.fn(async () => result([]));
  for (const input of [
    { ...streamedPlan, join: { left: "key", right: "key" } },
    { ...streamedPlan, sources: [stream, right, right] },
    { sources: [{ ...stream, countBy: undefined }] },
    { ...streamedPlan, transform: "rows=>rows.map(r=>({bad:r.third.trueCount}))" },
  ])
    await expect(executePlan(input, check, read)).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});

it("never reports a partial count on a missing, invalid or cyclic cursor page", async () => {
  const first = page([{ day: "A", ts: true }], "again");
  await expect(
    executePlan({ sources: [stream] }, check, async () =>
      callResult({ structuredContent: { items: { day: "A", ts: true } } }, [], undefined),
    ),
  ).rejects.toThrow("array on every page");
  await expect(executePlan({ sources: [left] }, check, async () => first)).rejects.toThrow(
    "Partial MCP page",
  );
  for (const bad of ["again", 12, ""]) {
    await expect(
      executePlan({ sources: [stream] }, check, async (s) =>
        s.arguments.cursor ? page([], bad) : first,
      ),
    ).rejects.toThrow("nextCursor");
  }
  await expect(
    executePlan({ sources: [stream], cachedOnly: true }, check, async (s, cached) => {
      expect(cached).toBe(true);
      if (s.arguments.cursor) throw Error("expired");
      return first;
    }),
  ).rejects.toThrow("expired");
  await expect(
    executePlan({ sources: [stream] }, check, async (s) =>
      s.arguments.cursor ? page([{ day: "A", ts: false }]) : first,
    ),
  ).resolves.toMatchObject({ rows: [{ key: "A", count: 2, trueCount: 1 }] });
});

it("sorts a three-way frequency join by its shared key without a second model call", async () => {
  const reply = page([
    { day: "B", ts: false },
    { day: "A", ts: true },
  ]);
  const output = await executePlan(
    { ...streamedPlan, transform: undefined, sortBy: "key", select: ["left.key", "third.count"] },
    check,
    async () => reply,
  );
  expect(output.rows).toEqual([
    { "left.key": "A", "third.count": 1 },
    { "left.key": "B", "third.count": 1 },
  ]);
});

it("preserves grouped date keys for string sorting and rejects it on numeric keys", async () => {
  const transform = "rows => [...rows].sort((a,b)=>a.key.localeCompare(b.key))";
  const read = vi.fn(async () => result([{ date: "2026-12-07" }, { date: "2026-12-06" }]));
  const schema = async () => ({
    outputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: { type: "object", properties: { date: { type: "string" } } },
        },
      },
    },
  });
  const out = await executePlan(
    { sources: [{ ...left, countBy: "date" }], transform },
    schema,
    read,
  );
  expect(out.rows.map((r) => r.key)).toEqual(["2026-12-06", "2026-12-07"]);
  await expect(
    executePlan({ sources: [{ ...left, countBy: "score" }], transform }, check, read),
  ).rejects.toThrow("TS2339");
  expect(read).toHaveBeenCalledTimes(1);
});

it("stops a stream with an unbounded sequence of empty pages", async () => {
  let calls = 0;
  await expect(
    executePlan({ sources: [stream] }, check, async () => page([], String(++calls))),
  ).rejects.toThrow("100 pages");
  expect(calls).toBe(100);
});

const reducing = {
  ...left,
  stream: true,
  reduce: {
    initial: { sum: 0 },
    code: "(state,rows)=>({sum:state.sum+rows.reduce((n,r)=>n+r.score,0)})",
  },
};

it("carries typed reducer state over nested cursors without exposing page data", async () => {
  const source = {
    ...reducing,
    pagination: {
      mode: "cursor",
      nextPath: "pageInfo.endCursor",
      morePath: "pageInfo.hasNextPage",
      argument: "after",
    },
  };
  const first = result([{ score: 3 }]);
  const reply = {
    ...first,
    structuredContent: {
      ...first.structuredContent,
      pageInfo: { endCursor: "opaque", hasNextPage: true },
    },
  };
  const read = vi.fn(async (s: { arguments: Record<string, unknown> }) =>
    s.arguments.after === "opaque"
      ? {
          ...first,
          structuredContent: {
            items: [{ score: 4 }],
            pageInfo: { endCursor: "final", hasNextPage: false },
          },
        }
      : reply,
  );
  const out = await executePlan(
    { sources: [source], transform: "rows=>rows[0].sum**2" },
    check,
    read,
  );
  expect(out.rows).toEqual([{ value: 49 }]);
  expect(read).toHaveBeenCalledTimes(2);
  await expect(
    executePlan({ sources: [source], cachedOnly: true }, check, read),
  ).resolves.toMatchObject({ rows: [{ sum: 7 }] });
  expect(read).toHaveBeenCalledTimes(3);
});

it("preflights reducer types and rejects altered state shapes at runtime", async () => {
  const read = vi.fn(async () => result([{ score: 2 }]));
  for (const code of ["(s,rows)=>({sum:rows[0].missing})", "s=>({sum:'bad'})"]) {
    await expect(
      executePlan(
        { sources: [{ ...reducing, reduce: { initial: { sum: 0 }, code } }] },
        check,
        read,
      ),
    ).rejects.toThrow("TypeScript TS");
  }
  expect(read).not.toHaveBeenCalled();
  await expect(
    executePlan(
      {
        sources: [{ ...reducing, reduce: { initial: { sum: 0 }, code: "s=>({...s,extra:true})" } }],
      },
      check,
      read,
    ),
  ).rejects.toThrow("preserve");
});

it("pages by returned row count with explicit offsets and refuses drifting totals", async () => {
  const source = {
    ...left,
    stream: true,
    countBy: "x",
    arguments: { startAt: 0 },
    pagination: { mode: "offset", argument: "startAt", totalPath: "meta.total" },
  };
  const read = async (s: { arguments: Record<string, unknown> }) => ({
    ...result([]),
    structuredContent: {
      items: Array(s.arguments.startAt === 0 ? 2 : 1).fill({ x: 2 }),
      meta: { total: 3 },
    },
  });
  expect((await executePlan({ sources: [source] }, check, read)).rows).toEqual([
    { key: 2, count: 3 },
  ]);
  await expect(
    executePlan({ sources: [source] }, check, async (s) => {
      const r = await read(s);
      if (s.arguments.startAt) r.structuredContent.meta.total = 4;
      return r;
    }),
  ).rejects.toThrow("total");
});

it("supports root arrays of primitive JSON values and plain text while rejecting incomplete output", async () => {
  const source = {
    ...left,
    path: undefined,
    format: "values",
    stream: true,
    countBy: "value",
    arguments: { page: 1 },
    pagination: { mode: "page", pageSize: 2 },
  };
  const text = (text: string) => callResult({}, [{ type: "text", text }], undefined, true);
  const out = await executePlan({ sources: [source] }, check, async (s) =>
    text(s.arguments.page === 1 ? '["a","b"]' : '["a"]'),
  );
  expect(out.rows).toEqual([
    { key: "a", count: 2 },
    { key: "b", count: 1 },
  ]);
  const plain = {
    sources: [{ ...left, path: undefined, format: "text" }],
    transform: "rows=>rows[0].text.length",
  };
  expect((await executePlan(plain, check, async () => text("hello"))).rows).toEqual([{ value: 5 }]);
  await expect(executePlan(plain, check, async () => text("a".repeat(40000)))).rejects.toThrow(
    "complete",
  );
  await expect(
    executePlan({ sources: [stream] }, check, async () =>
      text('{"items":[],"nextPageToken":"abc"}'),
    ),
  ).rejects.toThrow("cursor");
});

it("does not silently accept the first page when the server reports more rows", async () => {
  const read = async () =>
    callResult({ structuredContent: { items: [{ x: 1 }], total: 3 } }, [], undefined, true);
  await expect(
    executePlan({ sources: [{ ...left, stream: true, countBy: "x" }] }, check, read),
  ).rejects.toThrow("Partial MCP page");
  const numeric = {
    ...left,
    arguments: { page: 1 },
    stream: true,
    countBy: "x",
    pagination: { mode: "page", pageSize: 1, totalPath: "total" },
  };
  await expect(executePlan({ sources: [numeric] }, check, read)).resolves.toMatchObject({
    rows: [{ key: 1, count: 3 }],
  });
});

it("reduces a single oversized plan response in bounded isolated chunks", async () => {
  const data = { items: Array.from({ length: 100000 }, (_, i) => ({ score: i })) };
  const reply = callResult({ structuredContent: data }, [], undefined, true);
  expect(reply.structuredContent).toBeUndefined();
  const out = await executePlan({ sources: [reducing] }, check, async () => reply);
  expect(out.rows).toEqual([{ sum: 4999950000 }]);
}, 15000);

it("cuts long lists in a small sample, but not in a wider or selected read", async () => {
  const regions = Object.fromEntries(
    Array.from({ length: 200 }, (_, i) => [`region-${i}`, { name: `Name ${i}`, zones: 3 }]),
  );
  const read = async () => result([{ x: 1, regions }]);
  const run = (extra: object) => executePlan({ sources: [left], ...extra }, check, read);
  const sample = await run({ limit: 1 });
  const [row] = sample.rows as { x: number; regions: Record<string, unknown> }[];
  expect(row.x).toBe(1);
  expect(Object.keys(row.regions)).toEqual(["region-0", "region-1", "region-2", "..."]);
  expect(sample.notes?.join()).toContain("Sample:");
  expect((await run({})).rows).toEqual([{ x: 1, regions }]);
  expect((await run({ limit: 1, select: ["regions"] })).rows).toEqual([{ regions }]);
});

it("cuts chart points when code returns whole rows, but not when it names the field", async () => {
  const chart = Array.from({ length: 900 }, (_, i) => i);
  const items = [1, 2, 3].map((x) => ({ x, score: x, chart }));
  const run = (code: string) =>
    executePlan(
      {
        program: {
          reads: { read: { server: "github", tool: "list", path: "items" } },
          code,
          requestId: "dump",
          allowImplicitAny: true,
        },
      },
      async () => ({}),
      async () => result(items),
    );
  for (const code of ["m => m.read()", "m => (\nrows=>rows\n)(m.read())"]) {
    const out = await run(code);
    expect(out.rows[2]).toEqual({ x: 3, score: 3, chart: [0, 1, 2, "+897 more"] });
    expect(out.notes?.join()).toContain("Long number lists are cut");
  }
  const named = await run("m => m.read().map(r => ({ chart: r.chart }))");
  expect(named.rows[0]).toEqual({ chart });
});

it("runs a program with a needless shape guard", async () => {
  const program = {
    reads: { list: { server: "github", tool: "list", path: "items" } },
    code: "m => { const rows = m.list(); return (rows.map ? rows : []).map(r => r.x); }",
    requestId: "guard",
    allowImplicitAny: true,
  };
  const out = await executePlan({ program }, check, async () => result([{ x: 4, score: 1 }]));
  expect(out.rows).toEqual([{ value: 4 }]);
});

it("stops when a server advertises a last page before its declared total", async () => {
  const source = {
    ...left,
    stream: true,
    countBy: "x",
    arguments: { offset: 0 },
    pagination: { mode: "offset", totalPath: "total", lastPath: "isLast" },
  };
  const read = vi.fn(async () =>
    callResult({ structuredContent: { items: [{ x: 1 }], total: 2, isLast: true } }, [], undefined),
  );
  await expect(executePlan({ sources: [source] }, check, read)).rejects.toThrow("conflicts");
  expect(read).toHaveBeenCalledTimes(1);
});

it("rejects a select field that no row has, as sortBy does", async () => {
  const run = (items: unknown[], extra: Record<string, unknown>) =>
    executePlan(
      { sources: [{ ...left, arguments: {}, path: "items" }], ...extra },
      check,
      async () => callResult({ structuredContent: { items } }, [], undefined, true),
    );
  const items = [{ id: 1 }, { id: 2, note: "x" }];
  await expect(run(items, { select: ["nmae"] })).rejects.toThrow(/No row has nmae.*Available: id/);
  expect((await run(items, { select: ["note"] })).rows).toEqual([{ note: null }, { note: "x" }]);
  expect((await run([], { select: ["nmae"] })).rows).toEqual([]);
});

it("orders plain decimal strings as numbers and leaves other text alone", async () => {
  const run = (values: unknown[], extra: Record<string, unknown> = {}) =>
    executePlan(
      { sources: [{ ...left, arguments: {}, path: "items" }], sortBy: "v", ...extra },
      check,
      async () =>
        callResult(
          { structuredContent: { items: values.map((v) => ({ v })) } },
          [],
          undefined,
          true,
        ),
    ).then((result) => ({ ...result, values: result.rows.map((row) => row.v) }));
  expect((await run(["10.50", "9.99", null, "-2", "+0.5", "-10"])).values).toEqual([
    "-10",
    "-2",
    "+0.5",
    "9.99",
    "10.50",
    null,
  ]);
  const long = ["90071992547409931", "90071992547409930", "900719925474099300"];
  expect((await run(long)).values).toEqual([long[1], long[0], long[2]]);
  expect((await run(["10", "9", "007"])).values).toEqual(["007", "10", "9"]);
  expect((await run(["10", "9", "a"])).values).toEqual(["10", "9", "a"]);
  const top = await run(["9.99", "10.50"], { descending: true, extremum: true });
  expect(top).toMatchObject({ values: ["10.50"], uniqueTop: true });
  const tied = await run(["10.5", "10.50"], { descending: true, extremum: true });
  expect(tied).toMatchObject({ uniqueTop: false });
});
