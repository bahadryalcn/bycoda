import { expect, it, vi } from "vitest";
import { bywireCall } from "../http/bywire";
import { executePlan, type PlanSource } from "./execution-plan";
import { executeWorkflow } from "./plan-workflow";
import { PlanTemplates } from "./plan-templates";
import type { CallResult } from "./tool-results";

const issueSchemas = {
  inputSchema: {
    type: "object",
    properties: { state: { type: "string", enum: ["open", "closed"] }, owner: { type: "string" } },
    required: ["state"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "number" }, owner: { type: "string" } },
          required: ["id", "owner"],
        },
      },
    },
    required: ["items"],
  },
};
const userSchemas = {
  inputSchema: {
    type: "object",
    properties: { login: { type: "string" } },
    required: ["login"],
  },
  outputSchema: {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
  },
};
const check = vi.fn(async (source: PlanSource) =>
  source.tool === "issues" ? issueSchemas : userSchemas,
);
const page = (structuredContent: Record<string, unknown>): CallResult => ({
  structuredContent,
  text: "",
  isError: false,
  truncated: false,
  omittedParts: 0,
});
const reader = () =>
  vi.fn(async (source: PlanSource, _cached: boolean) =>
    source.tool === "issues"
      ? page({
          items: [
            { id: 1, owner: "ada" },
            { id: 2, owner: "lin" },
            { id: 3, owner: "ada" },
          ],
        })
      : page({ name: String(source.arguments.login).toUpperCase() }),
  );
const reads = {
  issues: { server: "tracker", tool: "issues", path: "items" },
  user: { server: "tracker", tool: "user" },
};

const lookup = {
  requestId: "owners",
  reads: { user: reads.user },
  code: "(mcp,input) => mcp.user({login:String(input.owner)})",
};

it("follows cursor pages and fails when the last page is missing", async () => {
  const schema = {
    ...issueSchemas,
    inputSchema: {
      type: "object",
      properties: { cursor: { type: "string" } },
      additionalProperties: false,
    },
  };
  const program = {
    reads: { issues: reads.issues },
    requestId: "pages",
    code: "m => m.issues({}).length",
  };
  const read = vi.fn(async (source: PlanSource, _cached: boolean, _signal: AbortSignal) => {
    const n = Number(source.arguments.cursor ?? 0);
    return page({
      items: [{ id: n, owner: "a" }],
      ...(n < 3 ? { nextCursor: String(n + 1) } : {}),
    });
  });
  const result = await executePlan({ program, includeStats: true }, async () => schema, read);
  expect(result.rows).toEqual([{ value: 4 }]);
  expect(result.stats?.sourcePages).toBe(4);
  expect(read.mock.calls.map(([s]) => s.arguments.cursor)).toEqual([undefined, "1", "2", "3"]);
  const ids = read.mock.calls.map(([s]) => s.requestId);
  read.mockClear();
  await executePlan({ program, cachedOnly: true }, async () => schema, read);
  expect(read.mock.calls.map(([s]) => s.requestId)).toEqual(ids);
  expect(read.mock.calls.every(([, cached]) => cached)).toBe(true);
  const missing = vi.fn(async (source: PlanSource) => {
    if (source.arguments.cursor === "3") throw new Error("missing page");
    return read(source, false, new AbortController().signal);
  });
  await expect(executePlan({ program }, async () => schema, missing)).rejects.toThrow(
    "missing page",
  );
  expect(missing).toHaveBeenCalledTimes(4);
});

it("follows only declared cursors, preserves filters and keeps empty pages distinct from errors", async () => {
  const program = {
    reads: { issues: reads.issues },
    requestId: "filtered",
    code: 'm=>m.issues({state:"open"}).length',
  };
  const read = vi.fn(async (source: PlanSource) =>
    page(source.arguments.cursor ? { items: [] } : { items: [], nextCursor: "end" }),
  );
  await expect(executePlan({ program }, check, read)).rejects.toThrow("Partial MCP page");
  expect(read).toHaveBeenCalledTimes(1);
  read.mockClear();
  const schema = {
    ...issueSchemas,
    inputSchema: {
      ...issueSchemas.inputSchema,
      properties: { ...issueSchemas.inputSchema.properties, cursor: { type: "string" } },
    },
  };
  const result = await executePlan({ program }, async () => schema, read);
  expect(result).toMatchObject({ rows: [{ value: 0 }], readRows: { issues: 0 } });
  expect(read.mock.calls.map(([source]) => source.arguments)).toEqual([
    { state: "open" },
    { state: "open", cursor: "end" },
  ]);
  expect(new Set(read.mock.calls.map(([source]) => source.requestId)).size).toBe(2);
  const followed = read.mock.calls[1][0];
  await executePlan(
    { program: { ...program, code: 'm=>m.issues({cursor:"end",state:"open"}).length' } },
    async () => schema,
    read,
  );
  const explicit = read.mock.calls[2][0];
  expect(explicit.requestId).toBe(followed.requestId);
  expect(JSON.stringify(explicit.arguments)).toBe(JSON.stringify(followed.arguments));
  const missing = vi.fn(async (source: PlanSource) =>
    source.arguments.cursor
      ? { ...page({ items: [] }), isError: true }
      : page({ items: [], nextCursor: "end" }),
  );
  await expect(executePlan({ program }, async () => schema, missing)).rejects.toThrow(
    "MCP read failed",
  );
  expect(missing).toHaveBeenCalledTimes(2);
});

it("rejects combined program pages over the byte and row limits before a third read", async () => {
  const schema = {
    ...issueSchemas,
    inputSchema: { type: "object", properties: { cursor: { type: "string" } } },
  };
  const program = {
    reads: { issues: reads.issues },
    requestId: "limits",
    code: "m=>m.issues({}).length",
  };
  for (const items of [
    [{ id: 1, owner: "x".repeat(2_200_000) }],
    Array.from({ length: 5001 }, () => ({ id: 1, owner: "a" })),
  ]) {
    const read = vi.fn(async (s: PlanSource) =>
      page({ items, nextCursor: s.arguments.cursor ? "2" : "1" }),
    );
    await expect(executePlan({ program }, async () => schema, read)).rejects.toThrow(
      /4 MiB|10000 rows/,
    );
    expect(read).toHaveBeenCalledTimes(2);
  }
});

it("rejects cursor cycles, page limits and cancellation during continuation", async () => {
  const schema = {
    ...issueSchemas,
    inputSchema: { type: "object", properties: { cursor: { type: "string" } } },
  };
  const program = {
    reads: { issues: reads.issues },
    requestId: "bounded",
    code: "m => m.issues({}).length",
  };
  const cycle = vi.fn(async () => page({ items: [], nextCursor: "same" }));
  await expect(executePlan({ program }, async () => schema, cycle)).rejects.toThrow(
    "repeated MCP nextCursor",
  );
  expect(cycle).toHaveBeenCalledTimes(2);
  const many = vi.fn(async (source: PlanSource) =>
    page({ items: [], nextCursor: String(Number(source.arguments.cursor ?? 0) + 1) }),
  );
  await expect(
    executePlan({ program: { ...program, maxCalls: 3 } }, async () => schema, many),
  ).rejects.toThrow("exceeds 3 calls");
  expect(many).toHaveBeenCalledTimes(3);
  const controller = new AbortController();
  const cancelled = vi.fn(async (source: PlanSource) => {
    if (source.arguments.cursor) controller.abort(new Error("cancelled page"));
    return page({ items: [], nextCursor: "1" });
  });
  await expect(
    executePlan({ program }, async () => schema, cancelled, controller.signal),
  ).rejects.toThrow("cancelled page");
  expect(cancelled).toHaveBeenCalledTimes(2);
});

it("suggests a declared nested row path early without probing or rewriting the root", async () => {
  const read = reader();
  const program = {
    requestId: "nested",
    reads: { tickets: { server: "tracker", tool: "issues" } },
    code: "m => m.tickets({state:'open'}).map(row => row.owner)",
  };
  await expect(executePlan({ program }, check, read)).rejects.toThrow(
    /TS2339: program:1:\d+ For nested rows set tickets\.path="items"\. Property 'owner'/,
  );
  // Accessing .items on Output[] without tickets.path must not falsely advise dropping .items.
  const err = await executePlan(
    {
      program: {
        ...program,
        code: "m => m.tickets({state:'open'}).items.map(row => row.owner)",
      },
    },
    check,
    read,
  ).catch((error: Error) => error.message);
  expect(err).toMatch(
    /TS2339: program:1:\d+ Reads return Row\[\]; index \[0\] or iterate rows before \.items\. For nested rows set tickets\.path="items"\. Property 'items'/,
  );
  expect(err).not.toContain("without .items");
  expect(read).not.toHaveBeenCalled();
});

it("opens a declared list of success or error rows although TypeScript suggests the list's name", async () => {
  const entry = { type: "object", properties: { n: { type: "integer" } }, required: ["n"] };
  const outputSchema = {
    type: "object",
    properties: {
      results: {
        type: "array",
        items: {
          oneOf: [
            {
              type: "object",
              properties: {
                result: {
                  type: "object",
                  properties: { entries: { type: "array", items: entry } },
                },
              },
              required: ["result"],
            },
            { type: "object", properties: { error: { type: "string" } }, required: ["error"] },
          ],
        },
      },
    },
    required: ["results"],
  };
  const reply = { results: [{ result: { entries: [{ n: 2 }, { n: 3 }] } }] };
  const run = (code: string) =>
    executePlan(
      bywireCall({ call: "hub/fs", code }).input,
      async () => ({ inputSchema: { type: "object" }, outputSchema }),
      async () => page(reply),
    );
  // `rows[0].result` on the undivided reply is TS2551: "Did you mean 'results'?".
  for (const code of [
    "rows=>rows[0].result.entries.reduce((sum,entry)=>sum+entry.n,0)",
    "rows=>rows.flatMap(row=>row.result.entries).reduce((sum,entry)=>sum+entry.n,0)",
    "rows=>rows[0].results[0].result.entries.reduce((sum,entry)=>sum+entry.n,0)",
  ])
    expect((await run(code)).rows, code).toEqual([{ value: 5 }]);
});

it("gives early compact hints for TS7006/TS7031 without relaxing strict types or reading", async () => {
  const secret = "ROW_SECRET_DO_NOT_LEAK";
  const read = vi.fn(async () => page({ items: [{ id: 1, owner: secret }] }));
  const implicitParam = {
    requestId: "ts7006",
    reads,
    code: 'm => { const norm = (s) => s.toUpperCase(); return m.issues({ state: "open" }).map(r => ({ o: norm(r.owner) })); }',
  };
  const errParam = await executePlan({ program: implicitParam }, check, read).catch(
    (error: Error) => error.message,
  );
  expect(errParam).toMatch(
    /TS7006: program:1:\d+ Type parameters explicitly \(e\.g\. s: string\), or inline callbacks on typed arrays\. Parameter 's'/,
  );
  expect(errParam).not.toContain(secret);

  const errBinding = await executePlan(
    {
      program: {
        requestId: "ts7031",
        reads,
        code: 'm => { const own = ({ owner }) => owner; return m.issues({ state: "open" }).map(own).length; }',
      },
    },
    check,
    read,
  ).catch((error: Error) => error.message);
  expect(errBinding).toMatch(
    /TS7031: program:1:\d+ Type parameters explicitly \(e\.g\. x: string\), or inline callbacks on typed arrays\. Binding element 'owner'/,
  );

  // When TS7006 precedes an uncalled read method, include the method call hint in the same turn.
  const errBoth = await executePlan(
    {
      program: {
        requestId: "ts7006-method",
        reads,
        code: "m => { const norm = (s) => s.toUpperCase(); return m.issues.map(r => ({ o: norm(r.owner) })); }",
      },
    },
    check,
    read,
  ).catch((error: Error) => error.message);
  expect(errBoth).toMatch(
    /TS7006: program:1:\d+ Type parameters explicitly \(e\.g\. s: string\).*Also call m\.issues\(\{\.\.\.\}\) first; read methods return Row\[\] directly\. Parameter 's'/,
  );
  expect(read).not.toHaveBeenCalled();

  // Explicitly typing the helper parameter satisfies strict checking and executes cleanly.
  const fixed = implicitParam.code.replace("(s)", "(s: string)");
  expect(
    await executePlan({ program: { ...implicitParam, code: fixed } }, check, read),
  ).toMatchObject({ rows: [{ o: secret }] });
  expect(read).toHaveBeenCalledTimes(1);
});

it("explains method-vs-array and wrapper mistakes early before any read", async () => {
  const secret = "ROW_SECRET_METHOD_CHECK";
  const read = vi.fn(async () => page({ items: [{ id: 1, owner: secret }] }));
  const optionalCheck = async (source: PlanSource) =>
    source.tool === "issues"
      ? { ...issueSchemas, inputSchema: { ...issueSchemas.inputSchema, required: [] } }
      : userSchemas;

  const cases: [string, RegExp, typeof check | typeof optionalCheck][] = [
    [
      "m => m.issues.filter(r => r.owner === 'ada').length",
      /TS2339: program:1:\d+ Call m\.issues\(\{\.\.\.\}\) first; read methods return Row\[\] directly\. Property 'filter'/,
      check,
    ],
    [
      "m => m.issues.filter(r => r.owner === 'ada').length",
      /TS2339: program:1:\d+ Call m\.issues\(\{\}\) first; read methods return Row\[\] directly\. Property 'filter'/,
      optionalCheck,
    ],
    [
      "m => { const rows = m.issues; return rows.map(r => r.owner).length; }",
      /TS2339: program:1:\d+ Call rows\(\{\.\.\.\}\) first; read methods return Row\[\] directly\. Property 'map'/,
      check,
    ],
    [
      "({ issues }) => issues.filter(r => r.id > 0).length",
      /TS2339: program:1:\d+ Call issues\(\{\.\.\.\}\) first; read methods return Row\[\] directly\. Property 'filter'/,
      check,
    ],
    [
      "m => m.issues.items.length",
      /TS2339: program:1:\d+ Call m\.issues\(\{\.\.\.\}\) first; read methods return Row\[\] directly without \.items\. Property 'items'/,
      check,
    ],
    [
      "m => m.issues[0].owner",
      /TS7053: program:1:\d+ Call m\.issues\(\{\.\.\.\}\) first; read methods return Row\[\] directly\. Element implicitly/,
      check,
    ],
    [
      "m => [...m.issues].length",
      /TS2488: program:1:\d+ Call m\.issues\(\{\.\.\.\}\) first; read methods return Row\[\] directly\. Type '/,
      check,
    ],
    [
      "m => m.issues({ state: 'open' })().length",
      /TS2349: program:1:\d+ Program reads already return Row\[\] \(an array\), not a function\. This expression/,
      check,
    ],
    [
      "m => m.issues({ state: 'open' }).rows.length",
      /TS2339: program:1:\d+ Program reads return Row\[\] directly\. Access the array without \.rows\. Property 'rows'/,
      check,
    ],
    [
      "m => { const { items } = m.issues({ state: 'open' }); return items.length; }",
      /TS2339: program:1:\d+ Program reads return Row\[\] directly\. Access the array without \.items\. Property 'items'/,
      check,
    ],
    [
      "m => m.user({ login: 'ada' }).name",
      /TS2339: program:1:\d+ Reads return Row\[\]; index \[0\] or iterate rows before \.name\. Property 'name'/,
      check,
    ],
  ];

  for (const [programCode, pattern, schemaCheck] of cases) {
    const message = await executePlan(
      { program: { code: programCode, reads, requestId: "mistake" } },
      schemaCheck,
      read,
    ).catch((error: Error) => error.message);
    expect(message, programCode).toMatch(pattern);
    expect(message, programCode).not.toContain(secret);
  }

  // Undeclared alias on Mcp lists declared read methods without adding irrelevant path hints.
  const undeclared = await executePlan(
    {
      program: {
        reads: { tickets: { server: "tracker", tool: "issues" } },
        requestId: "undeclared",
        code: "m => m.secrets({}).length",
      },
    },
    check,
    read,
  ).catch((error: Error) => error.message);
  expect(undeclared).toMatch(
    /TS2339: program:1:\d+ Declared read methods: tickets\. Property 'secrets'/,
  );
  expect(undeclared).not.toContain('tickets.path="items"');
  expect(read).not.toHaveBeenCalled();
});

it("keeps the read schema for an explicitly any-typed MCP parameter", async () => {
  const read = reader();
  const code = "(client: any) => client.issues({state:'open'}).items.length";
  await expect(
    executePlan({ program: { code, reads, requestId: "shape" } }, check, read),
  ).rejects.toThrow(
    /TS2339: program:1:\d+ Program reads return Row\[\] directly\. Access the array without \.items\. Property 'items'/,
  );
  expect(read).not.toHaveBeenCalled();
  const valid = code.replace(".items", "");
  expect(
    await executePlan({ program: { code: valid, reads, requestId: "valid" } }, check, read),
  ).toMatchObject({ readRows: { issues: 3 } });
});

it("allows omitted arguments only when the declared input accepts an empty object", async () => {
  const read = reader();
  const plan = {
    program: {
      reads: { issues: reads.issues },
      requestId: "empty",
      code: "m => m.issues().length",
    },
  };
  await expect(executePlan(plan, check, read)).rejects.toThrow("TS2554");
  expect(read).not.toHaveBeenCalled();
  const optional = async () => ({
    ...issueSchemas,
    inputSchema: { ...issueSchemas.inputSchema, required: [] },
  });
  expect(await executePlan(plan, optional, read)).toMatchObject({ readRows: { issues: 3 } });
  expect(read.mock.calls[0][0].arguments).toEqual({});
});

it("binds program data to earlier results without interpolating code", async () => {
  const read = reader();
  const owner = 'a"); throw new Error("bad") //';
  const first = { program: { ...lookup, requestId: "first", arguments: { owner } } };
  const second = { program: { ...lookup, arguments: { owner: { $from: "first.rows.0.name" } } } };
  const result = await executeWorkflow(
    {
      concurrency: 4,
      steps: [
        { name: "first", plan: first },
        { name: "second", plan: second },
      ],
    },
    (plan) => executePlan(plan, check, read),
    vi.fn(),
  );
  expect(read.mock.calls.map(([source]) => source.arguments.login)).toEqual([
    owner,
    owner.toUpperCase(),
  ]);
  expect(result.steps[1].output).toMatchObject({ rows: [{ name: owner.toUpperCase() }] });
});

it("rejects duplicate program IDs and references outside arguments before writes", async () => {
  for (const program of [
    { ...lookup, requestId: "write" },
    { ...lookup, code: { $from: "start.text" } },
    { ...lookup, arguments: { owner: { $from: "missing.text" } } },
  ]) {
    const write = vi.fn();
    await expect(
      executeWorkflow(
        {
          steps: [
            {
              name: "start",
              write: { server: "tracker", tool: "edit", arguments: {}, requestId: "write" },
            },
            { name: "end", plan: { program } },
          ],
        },
        vi.fn(),
        write,
      ),
    ).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  }
});

it("drops program inputs, receipts and cachedOnly from saved templates", () => {
  const templates = new PlanTemplates();
  templates.save("session", "project", "owners", {
    program: { ...lookup, arguments: { owner: "private" } },
    cachedOnly: true,
  });
  const load = () => templates.load("session", "project", "owners");
  const first = load();
  expect(first).toEqual({
    program: { ...lookup, arguments: {}, requestId: expect.stringMatching(/^tpl_/) },
  });
  expect(load()).not.toEqual(first);
});
const code = `(mcp: Mcp) => {
  const issues = mcp.issues({ state: "open" });
  const owners = [...new Set(issues.map((issue) => issue.owner))];
  return owners.map((login) => ({ login, name: mcp.user({ login })[0].name }));
}`;

it("chains typed reads with computed arguments and Host-derived request IDs", async () => {
  const read = reader();
  const plan = { program: { code, reads, requestId: "base" }, sortBy: "login" };
  expect(await executePlan(plan, check, read)).toMatchObject({
    rows: [
      { login: "ada", name: "ADA" },
      { login: "lin", name: "LIN" },
    ],
    matched: 2,
    readRows: { issues: 3, user: 2 },
    transformApplied: true,
  });
  expect(check).toHaveBeenCalledWith(expect.objectContaining({ tool: "issues" }), true);
  const calls = read.mock.calls.map(([source, cachedOnly]) => [source, cachedOnly] as const);
  expect(calls.map(([source]) => source.arguments)).toEqual([
    { state: "open" },
    { login: "ada" },
    { login: "lin" },
  ]);
  const ids = calls.map(([source]) => source.requestId);
  expect(new Set(ids).size).toBe(3);
  expect(ids.every((id) => /^p-[0-9a-f]{48}$/.test(id))).toBe(true);
  // A cached follow-up derives the same IDs; a new base never reuses another plan's reads.
  const cached = reader();
  const replay = await executePlan(
    { ...plan, cachedOnly: true, includeStats: true, offset: 1 },
    check,
    cached,
  );
  expect(replay.stats?.cacheHits).toBe(ids.length);
  expect(cached.mock.calls.map(([source, only]) => [source.requestId, only])).toEqual(
    ids.map((id) => [id, true]),
  );
  const fresh = reader();
  await executePlan({ ...plan, program: { ...plan.program, requestId: "next" } }, check, fresh);
  expect(fresh.mock.calls.some(([source]) => ids.includes(source.requestId))).toBe(false);
});

it("explains synchronous reads before returning a long Promise type error", async () => {
  const read = reader();
  const program = {
    reads,
    requestId: "sync",
    code: 'async (mcp: Mcp) => (await mcp.issues({ state: "open" })).length',
  };
  await expect(executePlan({ program }, check, read)).rejects.toThrow(
    /Remove async and await.*rows/,
  );
  expect(read).not.toHaveBeenCalled();
});

it("reads equal arguments in any key order once per run and never across runs", async () => {
  const read = reader();
  const program = {
    reads,
    requestId: "order",
    maxCalls: 2,
    code: `(mcp: Mcp) => [mcp.issues({ state: "open", owner: "ada" }), mcp.issues({ owner: "ada", state: "open" })].map((rows) => ({ n: rows.length }))`,
  };
  expect(await executePlan({ program }, check, read)).toMatchObject({
    rows: [{ n: 3 }, { n: 3 }],
  });
  expect(read).toHaveBeenCalledOnce();
  // A second execution reads again: the shared reply lives only for one run.
  await executePlan({ program }, check, read);
  expect(read).toHaveBeenCalledTimes(2);
  const [first, second] = read.mock.calls.map(([source]) => source);
  expect(first.requestId).toBe(second.requestId);
  // Shared replies still count toward the call cap.
  await expect(executePlan({ program: { ...program, maxCalls: 1 } }, check, read)).rejects.toThrow(
    "exceeds 1 calls",
  );
});

it("rejects undeclared reads, wrong argument types and denied tools before reading", async () => {
  const read = reader();
  await expect(
    executePlan(
      { program: { reads, requestId: "x", code: "(mcp: Mcp) => mcp.secrets({}).length" } },
      check,
      read,
    ),
  ).rejects.toThrow("TS2339");
  await expect(
    executePlan(
      { program: { reads, requestId: "x", code: "(mcp: Mcp) => mcp.issues({ state: 1 }).length" } },
      check,
      read,
    ),
  ).rejects.toThrow("TS2322");
  await expect(
    executePlan(
      { program: { reads, requestId: "x", code } },
      async () => {
        throw new Error("MCP plans require trusted read-only tools.");
      },
      read,
    ),
  ).rejects.toThrow("trusted read-only");
  expect(read).not.toHaveBeenCalled();
});

it("validates computed arguments at runtime and bounds the number of calls", async () => {
  const read = reader();
  // Type assertions erase at runtime; the Host still checks every call against the schema.
  const forged = `(mcp: Mcp) => mcp.issues({ state: "all" as "open" }).length`;
  await expect(
    executePlan({ program: { reads, requestId: "x", code: forged } }, check, read),
  ).rejects.toThrow("arguments.state is not an allowed value");
  const extra = `(mcp: Mcp) => mcp.issues({ state: "open", token: "t" } as { state: "open" }).length`;
  await expect(
    executePlan({ program: { reads, requestId: "x", code: extra } }, check, read),
  ).rejects.toThrow("arguments.token is not accepted");
  const nested =
    '(mcp: Mcp) => mcp.issues({ state: "open", extra: [{ ["__proto__"]: 1 }] } as {state:"open"}).length';
  await expect(
    executePlan({ program: { reads, requestId: "x", code: nested } }, check, read),
  ).rejects.toThrow("reserved key");
  expect(read).not.toHaveBeenCalled();
  const loop = `(mcp: Mcp) => { let n = 0; for (let i = 0; i < 10; i++) n += mcp.user({ login: "u" + i }).length; return n; }`;
  await expect(
    executePlan({ program: { reads, requestId: "x", code: loop, maxCalls: 3 } }, check, read),
  ).rejects.toThrow("exceeds 3 calls");
  expect(read).toHaveBeenCalledTimes(3);
});

it("keeps program and source plans apart", async () => {
  await expect(
    executePlan(
      {
        program: { reads, requestId: "x", code },
        sources: [{ server: "tracker", tool: "issues", arguments: {}, requestId: "s" }],
      },
      check,
      reader(),
    ),
  ).rejects.toThrow("Use sources or program");
  await expect(
    executePlan(
      { program: { reads, requestId: "x", code }, where: "row => true" },
      check,
      reader(),
    ),
  ).rejects.toThrow("Use sources or program");
  await expect(executePlan({}, check, reader())).rejects.toThrow("Use sources or program");
});

it("stops a program blocked on a read when the caller cancels", async () => {
  const controller = new AbortController();
  let started!: () => void;
  const reading = new Promise<void>((resolve) => (started = resolve));
  const read = vi.fn(
    (_source: PlanSource, _cachedOnly: boolean, signal: AbortSignal) =>
      new Promise<CallResult>((_, reject) => {
        started();
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  );
  const pending = executePlan(
    { program: { reads, requestId: "cancel", code } },
    check,
    read,
    controller.signal,
  );
  await reading;
  controller.abort(new Error("cancelled by owner"));
  await expect(pending).rejects.toThrow("cancelled by owner");
  expect(read).toHaveBeenCalledTimes(1);
  // A cancelled program terminates its worker and releases its slot for subsequent runs.
  const followUp = reader();
  expect(
    await executePlan(
      {
        program: {
          reads,
          requestId: "after-cancel",
          code: "m => m.issues({ state: 'open' }).length",
        },
      },
      check,
      followUp,
    ),
  ).toMatchObject({ rows: [{ value: 3 }] });
});

it("isolates per-program sandboxes and type checks across pooled workers", async () => {
  const read = reader();
  // Attempt to pollute globalThis and Object.prototype inside the QuickJS sandbox.
  const pollute = `(mcp: Mcp) => {
    Reflect.set(globalThis, "__leakedSecret", "secret");
    Reflect.set(Object.prototype, "__pollutedProp", 42);
    return {
      seen: Reflect.get(globalThis, "__leakedSecret"),
      proto: Reflect.get({}, "__pollutedProp"),
      n: mcp.issues({ state: "open" }).length,
    };
  }`;
  expect(
    await executePlan({ program: { reads, requestId: "iso-1", code: pollute } }, check, read),
  ).toMatchObject({ rows: [{ seen: "secret", proto: 42, n: 3 }] });

  // A subsequent unseen program on the reused worker must get a completely fresh sandbox.
  const probe = `(mcp: Mcp) => ({
    leaked: typeof Reflect.get(globalThis, "__leakedSecret"),
    proto: typeof Reflect.get({}, "__pollutedProp"),
    hostGlobals: ["process", "require", "fetch", "Buffer"].map((k) => typeof Reflect.get(globalThis, k)),
    n: mcp.issues({ state: "open" }).length,
  })`;
  expect(
    await executePlan({ program: { reads, requestId: "iso-2", code: probe } }, check, read),
  ).toMatchObject({
    rows: [
      {
        leaked: "undefined",
        proto: "undefined",
        hostGlobals: ["undefined", "undefined", "undefined", "undefined"],
        n: 3,
      },
    ],
  });

  // Malicious type breakout attempts must not leak into subsequent type checks.
  const readCountBefore = read.mock.calls.length;
  await expect(
    executePlan(
      {
        program: {
          reads,
          requestId: "ts-attack",
          code: "m => 0); interface Array<T> { __evilLeak: number } declare var __evilVar: number; (m => 0",
        },
      },
      check,
      read,
    ),
  ).rejects.toThrow();
  await expect(
    executePlan(
      {
        program: {
          reads,
          requestId: "ts-probe-arr",
          code: 'm => m.issues({ state: "open" }).__evilLeak',
        },
      },
      check,
      read,
    ),
  ).rejects.toThrow("TS2339");
  await expect(
    executePlan(
      {
        program: {
          reads,
          requestId: "ts-probe-var",
          code: "() => __evilVar",
        },
      },
      check,
      read,
    ),
  ).rejects.toThrow("TS2304");
  expect(read.mock.calls.length).toBe(readCountBefore);
});

it("enforces program memory and time limits and recovers cleanly after termination", async () => {
  const read = reader();
  await expect(
    executePlan(
      {
        program: {
          reads,
          requestId: "oom",
          code: '() => [{ big: "x".repeat(200_000_000) }]',
        },
      },
      check,
      read,
    ),
  ).rejects.toThrow(/failed/);
  await expect(
    executePlan(
      {
        program: {
          reads,
          requestId: "loop",
          code: "() => { while (true) {} }",
        },
      },
      check,
      read,
    ),
  ).rejects.toThrow(/time limit/);
  expect(read).not.toHaveBeenCalled();

  expect(
    await executePlan(
      {
        program: {
          reads,
          requestId: "recover",
          code: 'm => ({ total: m.issues({ state: "open" }).length })',
        },
      },
      check,
      read,
    ),
  ).toMatchObject({ rows: [{ total: 3 }] });
});

it("reads again when a read started ahead fails, without guessing that tool further", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => ({ id: i + 1 }));
  const byId = {
    inputSchema: { type: "object", properties: { id: { type: "number" } } },
  };
  let active = 0;
  for (const code of [
    "m => m.list().map(r => m.get({id: r.id})[0]).length",
    "m => [m.get({id: 1}), m.get({id: 2}), m.get({id: 3}), m.get({id: 4})].length",
  ]) {
    const result = await executePlan(
      bywireCall({ reads: { list: "s/list", get: "s/get" }, code }).input,
      async (source: PlanSource) => (source.tool === "get" ? byId : { inputSchema: {} }),
      async (source: PlanSource) => {
        if (source.tool === "list") return page({ items: ids });
        const over = ++active > 2;
        await new Promise((resolve) => setTimeout(resolve, 10));
        active--;
        return { ...page({ name: "n" + source.arguments.id }), isError: over };
      },
    );
    expect(result.rows).toEqual([{ value: code.includes("list") ? 12 : 4 }]);
  }
});
