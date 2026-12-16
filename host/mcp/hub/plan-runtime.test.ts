import { expect, it, vi } from "vitest";
import { executePlan, type PlanSource, type PlanProgress } from "./execution-plan";
import { callResult } from "./tool-results";

it("infers missing types only after permission checks, validates code and reuses the sample", async () => {
  const input = {
    sources: [{ ...source, stream: false, countBy: undefined, inferTypes: true }],
    transform: "rows=>rows.map(r=>({id:r.id+1}))",
  };
  const read = vi.fn(async () => page());
  await expect(
    executePlan(
      input,
      async () => {
        throw new Error("denied");
      },
      read,
    ),
  ).rejects.toThrow("denied");
  expect(read).not.toHaveBeenCalled();
  expect(await executePlan(input, check, read)).toMatchObject({
    rows: [{ id: 2 }],
    inferredSources: [0],
  });
  expect(read).toHaveBeenCalledTimes(1);
  await expect(
    executePlan({ ...input, transform: "rows=>rows[0].missing" }, check, read),
  ).rejects.toThrow("TS2339");
});

it("delivers large pages before evicting concurrent receipts", async () => {
  const pending = Array.from({ length: 20 }, (_, id) =>
    executePlan(
      { sources: [{ ...source, stream: false, countBy: undefined }], select: ["id"] },
      check,
      async () =>
        callResult(
          { structuredContent: { items: [{ id, data: "x".repeat(140000) }] } },
          [],
          undefined,
          true,
        ),
    ),
  );
  expect((await Promise.all(pending)).map((result) => result.rows[0].id)).toEqual(
    Array.from({ length: 20 }, (_, i) => i),
  );
});

const source = {
  server: "sample",
  tool: "list",
  arguments: {},
  requestId: "one",
  stream: true,
  countBy: "id",
  path: "items",
};
const plan = { sources: [source], includeStats: true };
const check = async () => {};
const page = (nextCursor?: string) => ({
  structuredContent: { items: [{ id: 1 }], nextCursor },
  text: "",
  isError: false,
  truncated: false,
  omittedParts: 0,
});

it("reuses the transport UTF-8 measurement for progress without reserializing pages", async () => {
  const items = [{ id: "İzmir" }];
  const toJSON = vi.fn(() => ({ items }));
  const receipt = callResult({ structuredContent: { items, toJSON } }, [], undefined, true);
  const result = await executePlan(
    plan,
    check,
    async () => receipt,
    undefined,
    () => {},
  );
  expect(result.stats?.inputBytes).toBe(Buffer.byteLength(JSON.stringify({ items })));
  expect(toJSON).toHaveBeenCalledTimes(1);
});

it("reports actual rows before requesting the next page and never exposes content", async () => {
  const events: PlanProgress[] = [];
  const first = page("secret-cursor");
  const read = vi.fn(async (s: PlanSource) => {
    if (!("cursor" in s.arguments)) return first;
    expect(events.at(-1)).toMatchObject({
      stage: "reading",
      completed: 1,
      stats: { processedRows: 1, sourcePages: 1 },
    });
    expect(events.at(-1)).not.toHaveProperty("total");
    return page();
  });
  const output = await executePlan({ sources: [source] }, check, read, undefined, (event) =>
    events.push(event),
  );
  expect(output).not.toHaveProperty("stats");
  expect(events.at(-1)).toMatchObject({
    stage: "completed",
    completed: 2,
    total: 2,
    stats: { processedRows: 2 },
  });
  expect(events[1].stats.processedRows).toBe(1);
  expect(events[1].stats.inputBytes).toBeGreaterThan(0);
  expect(JSON.stringify(events)).not.toContain("secret-cursor");
  events.length = 0;
  await executePlan(plan, check, read, undefined, (event) => events.push(event));
  expect(events.at(-1)).toMatchObject({
    stage: "completed",
    stats: { processedRows: 0, sourcePages: 0, cacheHits: 1 },
  });
});

it("stops emitting page events on cancellation and isolates observer failures", async () => {
  const controller = new AbortController();
  const events: PlanProgress[] = [];
  const read = vi.fn(async () => page("next"));
  await expect(
    executePlan(plan, check, read, controller.signal, (event) => {
      events.push(event);
      if (event.completed === 1) controller.abort();
    }),
  ).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
  expect(events.map((e) => e.stage)).toEqual(["reading", "reading"]);
  const output = await executePlan(
    plan,
    check,
    async () => page(),
    undefined,
    () => {
      throw new Error("observer closed");
    },
  );
  expect(output.stats?.processedRows).toBe(1);
});

it("enforces changed limits even on a cached aggregation", async () => {
  const first = page("two");
  const read = vi.fn(async (s: PlanSource) => ("cursor" in s.arguments ? page() : first));
  const output = await executePlan(plan, check, read);
  expect(output.stats).toMatchObject({ processedRows: 2, sourcePages: 2, cacheHits: 0 });
  expect((await executePlan(plan, check, read)).stats?.cacheHits).toBe(1);
  await expect(executePlan({ ...plan, streamMaxRows: 1 }, check, read)).rejects.toThrow(/exceeds/);
  await expect(executePlan({ ...plan, streamMaxPages: 1 }, check, read)).rejects.toThrow(/exceeds/);
  await expect(executePlan({ ...plan, streamMaxRows: 1000001 }, check, read)).rejects.toThrow(
    /streamMaxRows/,
  );
});

it("settles an unresponsive read at the overall deadline and signals it", async () => {
  vi.useFakeTimers();
  try {
    let active: AbortSignal | undefined;
    const promise = executePlan({ ...plan, deadlineSeconds: 1 }, check, async (_, __, signal) => {
      active = signal;
      return new Promise<never>(() => {});
    });
    const done = expect(promise).rejects.toThrow(/deadline/);
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(active?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("cancels sibling reads on failure", async () => {
  let sibling: AbortSignal | undefined;
  await expect(
    executePlan(
      { sources: [source, { ...source, requestId: "two" }], join: { left: "key", right: "key" } },
      check,
      async (s, _, signal) => {
        if (s.requestId === "two") throw new Error("unavailable");
        sibling = signal;
        return new Promise<never>(() => {});
      },
    ),
  ).rejects.toThrow("unavailable");
  expect(sibling?.aborted).toBe(true);
});

it("stops before reads when cancelled during preflight", async () => {
  const parent = new AbortController();
  const read = vi.fn(async () => page());
  await expect(
    executePlan(plan, async () => parent.abort(), read, parent.signal),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});
