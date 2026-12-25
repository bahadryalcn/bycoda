import { describe, expect, it, vi } from "vitest";
import { byfuseCall } from "../http/byfuse";
import { compactByfuseResult } from "../http/byfuse-result";
import { codeUses, envelopePath } from "./plan-autopage";
import { executePlan, type PlanSource } from "./execution-plan";
import { prefetchCalls } from "./plan-prefetch";

const rows = (count: number, from = 0) =>
  Array.from({ length: count }, (_, i) => ({ id: `r${from + i}`, open: (from + i) % 2 === 0 }));
const input = (...names: string[]) => ({
  type: "object",
  properties: Object.fromEntries(
    names.map((name) => [
      name,
      { type: /cursor|after|token/i.test(name) ? "string" : "integer" } as Record<string, unknown>,
    ]),
  ),
});

/** Runs a ByFuse query against a server that declares no output schema. */
async function query(
  args: Record<string, unknown>,
  inputSchema: unknown,
  reply: (args: Record<string, unknown>, tool: string) => unknown,
) {
  const calls: Record<string, unknown>[] = [];
  const data = await executePlan(
    byfuseCall(args).input,
    async () => ({ inputSchema }),
    async (source: PlanSource) => {
      calls.push(source.arguments);
      const value = reply(source.arguments, source.tool);
      return {
        text: JSON.stringify(value),
        ...(Array.isArray(value) ? {} : { structuredContent: value as Record<string, unknown> }),
        isError: false,
        truncated: false,
        omittedParts: 0,
      };
    },
  );
  return { data: compactByfuseResult(data) as Record<string, unknown>, calls };
}
const count = { reads: { a: "s/list" }, code: "m=>({n:m.a().length})" };
const slice = (total: number, size: number) => (args: Record<string, unknown>) =>
  rows(total).slice(((Number(args.page) || 1) - 1) * size, (Number(args.page) || 1) * size);

describe("detected pagination", () => {
  it("follows a token inside a wrapper and gives one row per page of a keyed reply", async () => {
    const reply = (args: Record<string, unknown>) => {
      const page = Number(args.next_token ?? 0);
      return {
        content: {
          result: {
            products: { [`p${page}`]: { ok: true }, [`q${page}`]: { ok: page !== 1 } },
            next_token: page < 2 ? String(page + 1) : null,
            failed: null,
          },
        },
      };
    };
    const code =
      "rows=>({n:rows.flatMap(r=>Object.values(r.content.result.products)).filter(p=>p.ok).length})";
    const all = await query({ call: "s/list", code }, input("next_token"), reply);
    expect(all.data).toEqual({ rows: [{ n: 5 }], allRowsRead: { list: 3 } });
    // Looking at the first page only is allowed, but never without saying so.
    const first = await query(
      { call: "s/list", code: "rows=>Object.keys(rows[0].content.result.products).length" },
      input("next_token"),
      reply,
    );
    expect(first.data.notes).toEqual([expect.stringContaining("one row per page")]);
    // Code that passes the token itself gets exactly the page it asks for.
    const loop = await query(
      {
        reads: { a: "s/list" },
        code: "m=>Object.keys(m.a({next_token:'1'})[0].content.result.products)",
      },
      input("next_token"),
      reply,
    );
    expect(loop.calls).toEqual([{ next_token: "1" }]);
    const unread = await query({ call: "s/list", code }, input("region"), reply);
    expect(unread.data.notes).toEqual([expect.stringContaining("names a further page")]);
  });

  it("asks for the largest stated page and confirms that every row was read", async () => {
    const schema = (description: string) => ({
      type: "object",
      properties: { page: { type: "integer" }, per_page: { type: "integer", description } },
    });
    const reply = (args: Record<string, unknown>) =>
      slice(230, Math.min(Number(args.per_page ?? 30), 100))(args);
    const stated = await query(count, schema("Default 30, max 100."), reply);
    expect(stated.calls.map((args) => args.per_page)).toEqual([100, 100, 100]);
    expect(stated.data).toEqual({ rows: [{ n: 230 }], allRowsRead: { a: 230 } });
    const between = await query(count, schema("Between 1 and 50. Default 10."), reply);
    expect(between.calls[0]).toEqual({ per_page: 50 });
    // Nothing states a limit, or the caller chose a size: the arguments stay as they are.
    expect((await query(count, schema("Page size."), reply)).calls[0]).toEqual({});
    const own = await query({ ...count, arguments: { per_page: 20 } }, schema("Max 100."), reply);
    expect(own.calls[0]).toEqual({ per_page: 20 });
  });

  it("falls back to the default page size when the larger page fails", async () => {
    const inputSchema = {
      type: "object",
      properties: {
        page: { type: "integer" },
        per_page: { type: "integer", description: "Max 100." },
      },
    };
    const calls: Record<string, unknown>[] = [];
    const data = await executePlan(
      byfuseCall(count).input,
      async () => ({ inputSchema }),
      async (source: PlanSource) => {
        calls.push(source.arguments);
        return {
          text: JSON.stringify(slice(45, 20)(source.arguments)),
          isError: source.arguments.per_page !== undefined,
          truncated: false,
          omittedParts: 0,
        };
      },
    );
    expect(data.rows).toEqual([{ n: 45 }]);
    expect(calls).toEqual([{ per_page: 100 }, {}, { page: 2 }, { page: 3 }]);
    // A read the Host did not enlarge fails at once.
    let reads = 0;
    await expect(
      executePlan(
        byfuseCall(count).input,
        async () => ({}),
        async () => {
          reads++;
          return { text: "no", isError: true, truncated: false, omittedParts: 0 };
        },
      ),
    ).rejects.toThrow("MCP read failed");
    expect(reads).toBe(1);
  });

  it("does not confirm a read that may lack rows", async () => {
    const one = await query({ ...count, arguments: { page: 2 } }, input("page"), slice(75, 30));
    expect(one.data).not.toHaveProperty("allRowsRead");
    // The size argument alone cannot reach what the server cut off.
    const cut = await query(count, input("limit"), () => rows(50));
    expect(cut.data).not.toHaveProperty("allRowsRead");
    const unknown = await query(count, undefined, () => rows(50));
    expect(unknown.data).not.toHaveProperty("allRowsRead");
    const record = await query(count, input(), () => ({ id: "r1", open: true }));
    expect(record.data).not.toHaveProperty("allRowsRead");
  });

  it("reads every page of long issue texts and holds several large reads in one program", async () => {
    // About 2 MB in pages of 30, the size of a real issue list with bodies.
    const body = "é".repeat(10_000);
    const page = (args: Record<string, unknown>) =>
      slice(90, 30)(args).map((row) => Object.assign({ body }, row));
    const listed = await query(count, input("page", "perPage"), page);
    expect(listed.data.rows).toEqual([{ n: 90 }]);
    const ranked = await query(
      { reads: { a: "s/list" }, sortBy: "id", select: ["id"], limit: 1 },
      input("page", "perPage"),
      page,
    );
    expect(ranked.data.rows).toEqual([{ id: "r0" }]);
    const several = await query(
      {
        reads: { a: "s/list", b: "s/other", c: "s/third" },
        code: "m=>m.a().length+m.b().length+m.c().length",
      },
      input(),
      () => rows(180).map((row) => Object.assign({ body }, row)),
    );
    expect(several.data.rows).toEqual([{ value: 540 }]);
  });
  it("counts every page of a bare array instead of reporting the first page", async () => {
    const list = await query(count, input("page", "perPage"), slice(75, 30));
    expect(list.data.rows).toEqual([{ n: 75 }]);
    expect(list.calls).toEqual([{}, { page: 2 }, { page: 3 }]);
    // An exact multiple needs one empty page as proof.
    const exact = await query(count, input("page"), slice(60, 30));
    expect(exact.data.rows).toEqual([{ n: 60 }]);
    expect(exact.calls).toHaveLength(3);
    const grouped = await query(
      { reads: { a: "s/list" }, groupBy: "open" },
      input("page"),
      slice(75, 30),
    );
    expect(grouped.data.rows).toEqual([
      { key: true, count: 38 },
      { key: false, count: 37 },
    ]);
  });

  it.each([
    [
      "start_cursor",
      (a: Record<string, unknown>) =>
        a.start_cursor
          ? { results: rows(2, 3), has_more: false, next_cursor: null }
          : { results: rows(3), has_more: true, next_cursor: "c2" },
    ],
    [
      "starting_after",
      (a: Record<string, unknown>) =>
        a.starting_after === "r2"
          ? { data: rows(2, 3), has_more: false }
          : { data: rows(3), has_more: true },
    ],
    [
      "after",
      (a: Record<string, unknown>) =>
        a.after
          ? { issues: rows(2, 3), pageInfo: { hasNextPage: false, endCursor: "e2" } }
          : { issues: rows(3), pageInfo: { hasNextPage: true, endCursor: "e1" } },
    ],
    [
      "nextPageToken",
      (a: Record<string, unknown>) =>
        a.nextPageToken
          ? { issues: rows(2, 3), isLast: true }
          : { issues: rows(3), isLast: false, nextPageToken: "t" },
    ],
    [
      "cursor",
      (a: Record<string, unknown>) =>
        a.cursor
          ? { channels: rows(2, 3), response_metadata: { next_cursor: "" } }
          : { channels: rows(3), response_metadata: { next_cursor: "c" } },
    ],
    [
      "startAt",
      (a: Record<string, unknown>) =>
        a.startAt === 3
          ? { issues: rows(2, 3), startAt: 3, total: 5 }
          : { issues: rows(3), startAt: 0, total: 5 },
    ],
    [
      "page",
      (a: Record<string, unknown>) =>
        a.page === 2 ? { total_count: 5, items: rows(2, 3) } : { total_count: 5, items: rows(3) },
    ],
  ])("follows %s and unwraps its undeclared list", async (argument, reply) => {
    for (const args of [count, { reads: { a: "s/list" }, groupBy: "open" }]) {
      const { data, calls } = await query(args, input(argument), reply);
      expect(calls).toHaveLength(2);
      expect(Object.keys(calls[1])).toEqual([argument]);
      expect(data.rows).toEqual(
        args === count
          ? [{ n: 5 }]
          : [
              { key: true, count: 3 },
              { key: false, count: 2 },
            ],
      );
    }
  });

  it("never miscounts repeated, missing, unreachable or explicit pages", async () => {
    await expect(query(count, input("page"), () => rows(30))).rejects.toThrow("same page twice");
    await expect(
      query(count, input("page"), (a) => ({ total: 5, items: a.page ? [] : rows(3) })),
    ).rejects.toThrow("Partial MCP page");
    await expect(
      query(count, input("starting_after"), () => ({ has_more: true, data: [{ x: 1 }] })),
    ).rejects.toThrow("Partial MCP page");
    const huge = vi.fn(() => ({ total: 9000, items: rows(30) }));
    await expect(query(count, input("page"), huge)).rejects.toThrow("Narrow the filters");
    expect(huge).toHaveBeenCalledOnce();
    // A manual loop over explicit pages must not be followed as well.
    const manual = await query(
      { reads: { a: "s/list" }, code: "m=>({n:[1,2,3].flatMap(page=>m.a({page})).length})" },
      input("page"),
      slice(75, 30),
    );
    expect(manual.data.rows).toEqual([{ n: 75 }]);
    expect(manual.calls).toHaveLength(3);
  });

  it("marks a plain listing and an unprovable full page as possibly incomplete", async () => {
    // The server caps per_page:100 at 30 rows. The short page must not end the list.
    const capped = { call: "s/list", arguments: { per_page: 100 }, code: "rows=>rows.length" };
    const total = async (reply: (args: Record<string, unknown>) => unknown, description = "") => {
      const schema = input("page", "per_page");
      schema.properties.per_page.description = description;
      return await query(capped, schema, reply);
    };
    expect((await total(slice(75, 30))).data.rows).toEqual([{ value: 75 }]);
    const numbered = await total((args) => ({
      orders: slice(75, 30)(args),
      page: args.page ?? 1,
      total_pages: 3,
    }));
    expect(numbered.data.rows).toEqual([{ value: 75 }]);
    expect(numbered.calls).toHaveLength(3);
    // A stated limit proves that a short page is the last one, without another read.
    expect((await total(slice(20, 100), "Default 30, max 100.")).calls).toHaveLength(1);
    const single = await query(
      { call: "s/list", arguments: { page: 1 }, code: "rows=>rows.length" },
      input("page"),
      () => ({ orders: rows(30), page: 1, total_pages: 3 }),
    );
    expect(JSON.stringify(single.data)).toContain("one of 3 pages");
    const listing = await query({ call: "s/list", limit: 2 }, input("page"), slice(75, 30));
    expect(listing.calls).toHaveLength(1);
    expect(listing.data.rows).toHaveLength(2);
    expect(listing.data.notes).toEqual([expect.stringContaining("First page only")]);
    const full = await query({ ...count, arguments: { limit: 10 } }, input("limit"), () =>
      rows(10),
    );
    expect(full.data.notes).toEqual([expect.stringContaining("full page of 10 rows")]);
    const short = await query({ ...count, arguments: { limit: 10 } }, input("limit"), () =>
      rows(4),
    );
    expect(short.data).toEqual({ rows: [{ n: 4 }] });
  });
});

describe("row keys and list envelopes", () => {
  it("unwraps a list with its own counters and runs untyped JavaScript over it", async () => {
    // A guessed path finds the rows; a path that exists but holds no rows stays an error.
    for (const value of [rows(3), { data: rows(3) }])
      expect(
        (
          await query(
            { reads: { a: "s/list#rows" }, code: "m=>m.a().length" },
            input(),
            () => value,
          )
        ).data.rows,
      ).toEqual([{ value: 3 }]);
    await expect(
      query({ reads: { a: "s/list#total" }, code: "m=>m.a().length" }, input(), () => ({
        total: 3,
        items: rows(3),
      })),
    ).rejects.toThrow("Check the source path");
    await expect(
      query(
        { call: "s/list", code: "rows=>rows.flatMap(x=>x.items||[x]).length" },
        input("offset"),
        () => ({ total: 9, items: rows(3) }),
      ),
    ).rejects.toThrow("Remove .items");
    const reply = (args: Record<string, unknown>) => ({
      messages: args.page_token ? rows(5, 20) : rows(20),
      estimate: 25,
      ...(args.page_token ? {} : { nextPageToken: "t" }),
    });
    const { data } = await query(
      {
        call: "s/list",
        code: "rows=>{const t={};for(const r of rows)t[r.open]=(t[r.open]??0)+1;return Object.entries(t).sort((a,b)=>b[1]-a[1])[0][1]}",
      },
      input("page_token"),
      reply,
    );
    expect(data.rows).toEqual([{ value: 13 }]);
    const pushed = await query(
      {
        call: "s/list",
        code: "rows=>{const s={odd:[]};for(const r of rows)s.odd.push(r.id);return s.odd.length}",
      },
      input(),
      () => rows(3),
    );
    expect(pushed.data.rows).toEqual([{ value: 3 }]);
    // Without a paging marker the extra field may make the object a record.
    expect(envelopePath({ labels: [{ id: 1 }], estimate: 2 }, () => false)).toBeUndefined();
  });

  it("tells how far a failed read got and rejects shape checks with a usable hint", async () => {
    let asked = 0;
    let failures = Infinity;
    const failing = async (args: Record<string, unknown>) =>
      executePlan(
        byfuseCall(args).input,
        async () => ({ inputSchema: input("page") }),
        async (source: PlanSource) => {
          const failed = source.arguments.page === 3 && asked++ < failures;
          return {
            text: failed ? "SECRET" : JSON.stringify(slice(75, 30)(source.arguments)),
            isError: failed,
            truncated: false,
            omittedParts: 0,
          };
        },
      );
    for (const args of [count, { reads: { a: "s/list" }, max: "id" }]) {
      asked = 0;
      const message = await failing(args).catch((error: Error) => error.message);
      expect(message).toMatch(/s\/list returned an error after 60 rows, and again on a second try/);
      expect(message).toContain("data is incomplete");
      expect(message).not.toContain("SECRET");
      expect(asked).toBe(2);
    }
    // A page that fails once does not lose the rows before it.
    failures = 1;
    asked = 0;
    expect(JSON.stringify((await failing(count)) as object)).toContain("75");
    await expect(
      query(
        { call: "s/list", code: "r=>(Array.isArray(r)?r:r.items).length" },
        input("page"),
        slice(5, 30),
      ),
    ).rejects.toThrow(/already an array of every page/);
  });

  it("samples one row of a wrapped list and keeps the whole object without a limit", async () => {
    const reply = () => ({ results: rows(3), has_more: true, next_cursor: "c2" });
    const sample = await query({ call: "s/list", limit: 1 }, input("start_cursor"), reply);
    expect(sample.data.rows).toEqual(rows(1));
    expect(sample.data.notes).toEqual([expect.stringContaining("First page only")]);
    expect(sample.calls).toHaveLength(1);
    const record = await query({ call: "s/get", limit: 1 }, input(), () => ({
      id: 7,
      labels: [{ name: "bug" }],
    }));
    expect(record.data.rows).toEqual([{ id: 7, labels: [{ name: "bug" }] }]);
  });

  it("groups and ranks around nulls but rejects a field no row has", async () => {
    const people = [
      { owner: "a", ms: 3 },
      { owner: null, ms: null },
      { owner: "a", ms: 9 },
    ];
    const run = (args: Record<string, unknown>) =>
      query({ reads: { a: "s/list" }, ...args }, input(), () => people);
    expect((await run({ groupBy: "owner" })).data.rows).toEqual([
      { key: "a", count: 2 },
      { key: null, count: 1 },
    ]);
    expect((await run({ max: "ms" })).data.rows).toEqual([people[2]]);
    expect((await run({ min: "ms" })).data.rows).toEqual([people[0]]);
    expect((await run({ sortBy: "ms", descending: true })).data.rows).toEqual([
      people[2],
      people[0],
      people[1],
    ]);
    await expect(run({ groupBy: "ownr" })).rejects.toThrow(
      "No row has ownr. Available: owner, ms.",
    );
    await expect(run({ max: "mss" })).rejects.toThrow("No row has mss");
  });

  it("keeps records and code written for the root on the root", () => {
    const uses = (code: string) => codeUses(code);
    const page = { items: [{ id: 1, count: 2 }], count: 1, nextCursor: null };
    expect(envelopePath(page, uses("m=>m.items().filter(r=>r.count>1)"))).toBe("items");
    for (const code of [
      "m=>m.a()[0].items.length",
      "m=>m.a()[0]['items']",
      "m=>{const {items}=m.a()[0];return items.length}",
      "m=>m.a().map(({items})=>items.length)",
      "m=>m.a()[0].nextCursor",
    ])
      expect(envelopePath(page, uses(code)), code).toBeUndefined();
    const none = () => false;
    expect(envelopePath({ data: { issues: [{ id: 1 }] }, ok: true }, none)).toBe("data.issues");
    expect(envelopePath({ id: 7, title: "x", labels: [{ name: "bug" }] }, none)).toBeUndefined();
    expect(envelopePath({ open: [{ id: 1 }], closed: [{ id: 2 }] }, none)).toBeUndefined();
  });
});

describe("program speed and errors", () => {
  it("lists only reads that certainly run with literal arguments", () => {
    const calls = (code: string) =>
      prefetchCalls(code, ["a", "b", "c"]).map(({ alias, arguments: args }) => [alias, args]);
    expect(
      calls('m=>{const a=m.a(),b=m.b({state:"open",n:[1]});return a.length+b.length}'),
    ).toEqual([
      ["a", {}],
      ["b", { state: "open", n: [1] }],
    ]);
    expect(calls("m=>m.a().filter(r=>m.b({id:r.id}).length).length")).toEqual([["a", {}]]);
    expect(calls("m=>{const a=m.a();if(!a.length)return 0;return m.b().length}")).toEqual([
      ["a", {}],
    ]);
    expect(calls("m=>m.a().length?m.b().length:m.c().length")).toEqual([]);
    expect(calls("m=>{const id=1;return m.a({id}).length}")).toEqual([]);
  });

  it("overlaps independent reads without repeating them", async () => {
    let live = 0;
    let peak = 0;
    const read = vi.fn(async (source: PlanSource) => {
      peak = Math.max(peak, ++live);
      // Each read settles only after its peer had the chance to start.
      await vi.waitFor(() => expect(peak).toBe(2));
      live--;
      return {
        text: JSON.stringify(rows(source.tool === "x" ? 2 : 3)),
        isError: false,
        truncated: false,
        omittedParts: 0,
      };
    });
    const data = await executePlan(
      byfuseCall({ reads: { a: "s/x", b: "s/y" }, code: "m=>({n:m.a().length+m.b().length})" })
        .input,
      async () => ({}),
      read,
    );
    expect(data.rows).toEqual([{ n: 5 }]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("explains engine errors by line and never echoes text the program throws", async () => {
    const run = (code: string) =>
      query({ reads: { a: "s/list" }, code }, input(), () => [{ who: null, secret: "UPSTREAM" }]);
    await expect(run("m=>\nm.a().map(r=>r.who.length)")).rejects.toThrow(
      /cannot read property 'length' of null at line 2/,
    );
    for (const code of [
      "m=>{throw new Error(m.a()[0].secret)}",
      "m=>{throw new TypeError(m.a()[0].secret)}",
    ]) {
      const error = await run(code).catch((reason: Error) => reason.message);
      expect(error).toMatch(/program failed: The code threw an error/);
      expect(error).not.toContain("UPSTREAM");
    }
  });

  it("accepts a nullable field in arithmetic only when every row has it", async () => {
    const outputSchema = {
      type: "array",
      items: {
        type: "object",
        properties: {
          labels: { type: "array", items: { type: "string" } },
          ms: { type: "number" },
        },
      },
    };
    let rest: unknown[] = [];
    const run = (code: string) =>
      executePlan(
        byfuseCall({ reads: { a: "s/list" }, code }).input,
        async () => ({ outputSchema }),
        async () => ({
          text: JSON.stringify([{ labels: ["x"], ms: 1 }, ...rest]),
          isError: false,
          truncated: false,
          omittedParts: 0,
        }),
      );
    expect((await run("m=>m.a().filter(r=>r.labels.length).length")).rows).toEqual([{ value: 1 }]);
    const sum = "m=>m.a().reduce((t,r)=>t+r.ms,0)";
    expect((await run(sum)).rows).toEqual([{ value: 1 }]);
    expect((await run("m=>m.a().map(r=>Math.abs(r.ms))")).rows).toEqual([{ value: 1 }]);
    // A missing or null number would turn the sum into NaN or a silent 0.
    rest = [{ labels: [] }];
    await expect(run(sum)).rejects.toThrow(/TS18048.*Some rows have no ms/);
    rest = [{ labels: [], ms: null }];
    await expect(run(sum)).rejects.toThrow("Some rows have no ms");
  });

  it("names the arguments a tool takes when it refuses a read", async () => {
    const run = executePlan(
      byfuseCall({ call: "s/list", arguments: { per_page: 5 }, code: "r=>r.length" }).input,
      async () => ({
        inputSchema: {
          type: "object",
          properties: { topN: { type: "integer", description: "UPSTREAM" }, id: {} },
        },
      }),
      async () => ({ text: "UPSTREAM", isError: true, truncated: false, omittedParts: 0 }),
    );
    const error = String(await run.catch((reason: unknown) => reason));
    expect(error).toContain("Unknown arguments: per_page. The tool takes {topN?:integer, id?}.");
    expect(error).not.toContain("UPSTREAM");
  });

  it("tells code that expects the wrapper that it already gets its rows", async () => {
    const outputSchema = {
      type: "object",
      properties: {
        coins: {
          type: "array",
          items: { type: "object", properties: { id: { type: "string" } } },
        },
      },
    };
    const run = executePlan(
      byfuseCall({
        call: "s/list",
        code: "rows=>rows.map(r=>r.id+r.coins.length)",
      }).input,
      async () => ({ outputSchema }),
      async () => {
        throw new Error("not dispatched");
      },
    );
    await expect(run).rejects.toThrow("already gets the rows of .coins as one array");
  });

  it("runs code that handles both shapes of a reply or calls an overloaded method", async () => {
    const coin = { type: "object", properties: { id: { type: "string" }, n: { type: "number" } } };
    const outputSchema = {
      type: "object",
      required: ["coins"],
      properties: { coins: { type: "array", items: coin } },
    };
    const run = async (code: string) =>
      (
        await executePlan(
          byfuseCall({ call: "s/list", code }).input,
          async () => ({ outputSchema }),
          async () => ({
            text: "",
            structuredContent: { coins: [{ id: "a", n: 1 }] },
            isError: false,
            truncated: false,
            omittedParts: 0,
          }),
        )
      ).rows;
    expect(
      await run(
        "rows=>{const c=rows[0]&&rows[0].coins?rows.flatMap(r=>r.coins):rows;return c.map(x=>({id:x.id}))}",
      ),
    ).toEqual([{ id: "a" }]);
    expect(await run("rows=>rows.map(r=>r.coins?r.coins.length:r.id)")).toEqual([{ value: 1 }]);
    expect(await run("rows=>rows[0].coins.map(c=>({id:c.id})).concat([{n:2}])")).toEqual([
      { id: "a" },
      { n: 2 },
    ]);
    // A misspelled field is still an error, and so is a date made from a value that may be null.
    await expect(run("rows=>rows.map(r=>r.idd)")).rejects.toThrow("TS2339");
    await expect(
      run("rows=>rows.map(r=>[new Date(r.id===''?null:r.id).getTime()])"),
    ).rejects.toThrow("TS2769");
  });

  it("returns a list per row as given", async () => {
    const sorted = await query(
      {
        call: "s/list",
        code: "rows=>rows.map(r=>[r.id,r.id.length*r.id.length]).sort((a,b)=>b[1]-a[1]).slice(0,1)",
      },
      input(),
      () => [{ id: "a" }, { id: "abc" }],
    );
    expect(sorted.data.rows).toEqual([{ value: ["abc", 9] }]);

    const { data } = await query(
      { call: "s/list", code: "rows=>rows.map(r=>[r.id,r.open])" },
      input(),
      () => rows(2),
    );
    expect(data.rows).toEqual([{ value: ["r0", true] }, { value: ["r1", false] }]);
  });
});

describe("replies that are not a proven last page", () => {
  const lengthOf = { call: "s/list", code: "rows=>rows.length" };

  it.each([["next"], ["cursor"], ["next_url"], ["nextUrl"]])(
    "follows a token named %s for a declared cursor, ending at an echo or nothing",
    async (name) => {
      const echo = await query(lengthOf, input("cursor"), (args) => ({
        items: args.cursor ? rows(2, 3) : rows(3),
        [name]: "p2",
      }));
      expect(echo.data).toEqual({ rows: [{ value: 5 }], allRowsRead: { list: 5 } });
      expect(echo.calls).toEqual([{}, { cursor: "p2" }]);
      for (const end of [null, "", false]) {
        const last = await query(lengthOf, input("cursor"), () => ({
          items: rows(3),
          [name]: end,
        }));
        expect(last.data).toEqual({ rows: [{ value: 3 }], allRowsRead: { list: 3 } });
        expect(last.calls).toHaveLength(1);
      }
    },
  );

  it.each([
    ["links.next", { links: { next: "https://api.test/p2" } }],
    ["@odata.nextLink", { "@odata.nextLink": "https://api.test/p2" }],
    ["paging.next", { paging: { next: "https://api.test/p2" } }],
    ["next_url", { next_url: "/p2" }],
    ["next", { next: "p2" }],
  ])("does not claim every row when %s cannot be followed", async (_name, more) => {
    const { data } = await query(lengthOf, input(), () => ({ items: rows(3), ...more }));
    expect(data.rows).toEqual([{ value: 3 }]);
    expect(data).not.toHaveProperty("allRowsRead");
    expect(data.notes).toEqual([expect.stringContaining("names a further page")]);
  });

  it("fails a failed read without rows and qualifies one that has rows", async () => {
    const failure = { success: false, errors: [{ message: "quota " + "x".repeat(500) }] };
    for (const reply of [{ ...failure, items: [] }, failure, { ok: false, error: "quota" }]) {
      const error = await query(lengthOf, input(), () => reply).then(
        () => "",
        (caught: Error) => caught.message,
      );
      expect(error).toMatch(/MCP read failed: s\/list .*Untrusted.*quota/);
      expect(error.length).toBeLessThan(320);
    }
    await expect(
      query({ call: "s/list", sortBy: "id" }, input(), () => ({ ...failure, items: [] })),
    ).rejects.toThrow("quota");
    const partial = await query(lengthOf, input(), () => ({
      errors: ["one shard failed"],
      items: rows(3),
    }));
    expect(partial.data.rows).toEqual([{ value: 3 }]);
    expect(partial.data).not.toHaveProperty("allRowsRead");
    expect(partial.data.notes).toEqual([expect.stringContaining("reports an error")]);
    // A record with a field of that name is data.
    const record = await query(lengthOf, input(), () => ({ id: 1, error: "timed out" }));
    expect(record.data.rows).toEqual([{ value: 1 }]);
    expect(record.data).not.toHaveProperty("notes");
    const clean = await query(lengthOf, input(), () => ({ errors: [], items: rows(3) }));
    expect(clean.data).toEqual({ rows: [{ value: 3 }], allRowsRead: { list: 3 } });
  });

  it.each([
    ["a program", { call: "s/list", arguments: { page: 2 }, code: "rows=>rows.length" }],
    ["a listing", { call: "s/list", arguments: { page: 2 }, select: ["id"] }],
    ["groupBy", { call: "s/list", arguments: { page: 2 }, groupBy: "open" }],
    ["max", { call: "s/list", arguments: { page: 2 }, max: "id" }],
    ["a cursor", { call: "s/list", arguments: { cursor: "p2" }, code: "rows=>rows.length" }],
    ["a cursor groupBy", { call: "s/list", arguments: { cursor: "p2" }, groupBy: "open" }],
  ])("reads only the requested page for %s and says that more exist", async (_name, request) => {
    const { data, calls } = await query(request, input("page", "cursor"), () => ({
      items: rows(3),
      hasMore: true,
      nextCursor: "p3",
    }));
    expect(calls).toHaveLength(1);
    expect(data).not.toHaveProperty("allRowsRead");
    expect(data.notes).toEqual([expect.stringContaining("requested page only")]);
  });
});
