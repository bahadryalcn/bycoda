import { expect, it, vi } from "vitest";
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
  vi.fn(async (source: PlanSource) =>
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

it("derives one ID for equal arguments in any key order", async () => {
  const read = reader();
  const program = {
    reads,
    requestId: "order",
    code: `(mcp: Mcp) => [mcp.issues({ state: "open", owner: "ada" }), mcp.issues({ owner: "ada", state: "open" })].length`,
  };
  await executePlan({ program }, check, read);
  const [first, second] = read.mock.calls.map(([source]) => source);
  expect(first.requestId).toBe(second.requestId);
  expect(JSON.stringify(first.arguments)).toBe(JSON.stringify(second.arguments));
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
});
