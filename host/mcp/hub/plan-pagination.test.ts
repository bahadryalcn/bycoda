import { describe, expect, it, vi } from "vitest";
import type { PlanSource } from "./execution-plan";
import { paginator, validatePagination } from "./plan-pagination";
import { sourceRows } from "./plan-stream";
import { callResult, type CallResult } from "./tool-results";

const baseSource: PlanSource = {
  server: "tracker",
  tool: "list_items",
  arguments: {},
  path: "items",
  requestId: "req-1",
  stream: true,
  countBy: "group",
};

function makeItems(count: number, group = "A") {
  return Array.from({ length: count }, () => ({ group }));
}

function makePage(body: Record<string, unknown>): CallResult {
  return callResult({ structuredContent: body }, [], undefined, true);
}

describe("plan-pagination and sourceRows", () => {
  it("rejects partial cursor pages when total exceeds returned rows even with explicit mode:'cursor'", async () => {
    const source: PlanSource = {
      ...baseSource,
      pagination: { mode: "cursor" },
    };
    const read = vi.fn(async () => makePage({ items: makeItems(50), total: 200 }));

    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(50), total: 200 }),
        read,
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("Partial MCP page");
    expect(read).not.toHaveBeenCalled();

    for (const envelope of [
      { items: makeItems(50), totalCount: 200 },
      { items: makeItems(50), meta: { total: 200 } },
    ]) {
      await expect(
        sourceRows(source, makePage(envelope), read, AbortSignal.timeout(5000)),
      ).rejects.toThrow("Partial MCP page");
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("follows cursor pages with declared total until complete and rejects premature stop or drift", async () => {
    const source: PlanSource = {
      ...baseSource,
      pagination: { mode: "cursor" },
    };
    const pages: Record<string, CallResult> = {
      c2: makePage({ items: makeItems(50), total: 200, nextCursor: "c3" }),
      c3: makePage({ items: makeItems(50), total: 200, nextCursor: "c4" }),
      c4: makePage({ items: makeItems(50), total: 200 }),
    };
    const read = vi.fn(async (next: PlanSource) => pages[String(next.arguments.cursor)]);

    const rows = await sourceRows(
      source,
      makePage({ items: makeItems(50), total: 200, nextCursor: "c2" }),
      read,
      AbortSignal.timeout(5000),
    );
    expect(rows).toEqual([{ key: "A", count: 200 }]);
    expect(read).toHaveBeenCalledTimes(3);

    // Stops early at 100/200 without nextCursor -> must reject partial.
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(50), total: 200, nextCursor: "c2" }),
        async () => makePage({ items: makeItems(50), total: 200 }),
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("Partial MCP page");

    // Drifting total mid-stream -> must reject.
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(50), total: 200, nextCursor: "c2" }),
        async () => makePage({ items: makeItems(50), total: 220, nextCursor: "c3" }),
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("total");

    // Disappearing total mid-stream -> must reject.
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(50), total: 200, nextCursor: "c2" }),
        async () => makePage({ items: makeItems(50) }),
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("total");

    // More rows than declared total -> must reject.
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(50), total: 80, nextCursor: "c2" }),
        async () => makePage({ items: makeItems(50), total: 80 }),
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("total");
  });

  it("safely continues offset pagination when server caps page below pageSize and declares total:200", async () => {
    const source: PlanSource = {
      ...baseSource,
      arguments: { offset: 0 },
      pagination: { mode: "offset", pageSize: 100 },
    };
    const seenOffsets: number[] = [];
    const read = vi.fn(async (next: PlanSource) => {
      const offset = Number(next.arguments.offset);
      seenOffsets.push(offset);
      return makePage({ items: makeItems(50), total: 200 });
    });

    const rows = await sourceRows(
      source,
      makePage({ items: makeItems(50), total: 200 }),
      read,
      AbortSignal.timeout(5000),
    );
    expect(rows).toEqual([{ key: "A", count: 200 }]);
    expect(seenOffsets).toEqual([50, 100, 150]);
  });

  it("supports starting at a nonzero offset without false partial errors", async () => {
    const source: PlanSource = {
      ...baseSource,
      arguments: { offset: 150 },
      pagination: { mode: "offset", pageSize: 100 },
    };
    const read = vi.fn(async () => makePage({ items: [], total: 200 }));

    const rows = await sourceRows(
      source,
      makePage({ items: makeItems(50), total: 200 }),
      read,
      AbortSignal.timeout(5000),
    );
    expect(rows).toEqual([{ key: "A", count: 50 }]);
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects offset inconsistencies, empty intermediate pages, conflicting flags and unconfigured continuation", async () => {
    const source: PlanSource = {
      ...baseSource,
      arguments: { offset: 0 },
      pagination: { mode: "offset", pageSize: 100 },
    };

    // Empty page before reaching declared total.
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(50), total: 200 }),
        async () => makePage({ items: [], total: 200 }),
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("Incomplete intermediate page");

    // Drifting total mid-stream.
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(50), total: 200 }),
        async () => makePage({ items: makeItems(50), total: 180 }),
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("total");

    // Implicit flag conflicts with declared total.
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(50), total: 200, isLast: true }),
        vi.fn(),
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("conflicts");

    // Unconfigured hasMore:true when size < pageSize without total.
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(50), hasMore: true }),
        vi.fn(),
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("Partial MCP page");

    // Unconfigured nextCursor when size < pageSize without total.
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(50), nextCursor: "c2" }),
        vi.fn(),
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("Partial MCP page");

    // Exceeds pageSize.
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(101), total: 200 }),
        vi.fn(),
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("pageSize");
  });

  it("rejects mismatched pageSize in page mode when total shows more rows, and completes exact pageSize cleanly", async () => {
    const mismatched: PlanSource = {
      ...baseSource,
      arguments: { page: 1 },
      pagination: { mode: "page", pageSize: 100 },
    };
    const readMismatched = vi.fn();
    await expect(
      sourceRows(
        mismatched,
        makePage({ items: makeItems(50), total: 200 }),
        readMismatched,
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("Incomplete intermediate page");
    expect(readMismatched).not.toHaveBeenCalled();

    const exact: PlanSource = {
      ...baseSource,
      arguments: { page: 1 },
      pagination: { mode: "page", pageSize: 50 },
    };
    const seenPages: number[] = [];
    const readExact = vi.fn(async (next: PlanSource) => {
      seenPages.push(Number(next.arguments.page));
      return makePage({ items: makeItems(50), total: 200 });
    });
    const rows = await sourceRows(
      exact,
      makePage({ items: makeItems(50), total: 200 }),
      readExact,
      AbortSignal.timeout(5000),
    );
    expect(rows).toEqual([{ key: "A", count: 200 }]);
    expect(seenPages).toEqual([2, 3, 4]);

    // 0-based page mode with implicit total.
    const zeroBased: PlanSource = {
      ...baseSource,
      arguments: { page: 0 },
      pagination: { mode: "page", pageSize: 50 },
    };
    const zeroPages: number[] = [];
    const zeroRows = await sourceRows(
      zeroBased,
      makePage({ items: makeItems(50), total: 100 }),
      async (next) => {
        zeroPages.push(Number(next.arguments.page));
        return makePage({ items: makeItems(50), total: 100 });
      },
      AbortSignal.timeout(5000),
    );
    expect(zeroRows).toEqual([{ key: "A", count: 100 }]);
    expect(zeroPages).toEqual([1]);
  });

  it("detects cursor cycles, invalid cursors, conflicting flags and unsafe numeric ranges", () => {
    // Self-cycle on initial cursor.
    const selfCycle = paginator({
      ...baseSource,
      arguments: { cursor: "c1" },
      pagination: { mode: "cursor" },
    });
    expect(() => selfCycle({ nextCursor: "c1" }, 10)).toThrow("nextCursor");

    // Multi-step cycle c1 -> c2 -> c1.
    const cycle = paginator({ ...baseSource, pagination: { mode: "cursor" } });
    expect(cycle({ nextCursor: "c1" }, 10)?.arguments.cursor).toBe("c1");
    expect(cycle({ nextCursor: "c2" }, 10)?.arguments.cursor).toBe("c2");
    expect(() => cycle({ nextCursor: "c1" }, 10)).toThrow("nextCursor");

    // Oversized cursor.
    const huge = paginator({ ...baseSource, pagination: { mode: "cursor" } });
    expect(() => huge({ nextCursor: "x".repeat(4097) }, 1)).toThrow("nextCursor");

    // Conflicting implicit flags.
    const conflictingFlags = paginator({ ...baseSource, pagination: { mode: "cursor" } });
    expect(() => conflictingFlags({ hasMore: true, isLast: true }, 1)).toThrow(
      "Conflicting pagination flags",
    );

    // Conflicting implicit totals.
    const conflictingTotals = paginator({
      ...baseSource,
      arguments: { offset: 0 },
      pagination: { mode: "offset", pageSize: 10 },
    });
    expect(() => conflictingTotals({ total: 20, meta: { total: 30 } }, 10)).toThrow("total");

    // Cursor present while implicit hasMore is false without morePath.
    const cursorConflict = paginator({ ...baseSource, pagination: { mode: "cursor" } });
    expect(() => cursorConflict({ nextCursor: "c2", hasMore: false }, 10)).toThrow("conflicts");

    // Unconfigured snake_case cursor or flag.
    const snake = paginator({ ...baseSource, pagination: { mode: "cursor" } });
    expect(() => snake({ next_cursor: "c2" }, 10)).toThrow("cursor");
    expect(() => snake({ has_more: true }, 10)).toThrow("cursor");

    // Numeric overflow.
    const overflow = paginator({
      ...baseSource,
      arguments: { offset: Number.MAX_SAFE_INTEGER },
      pagination: { mode: "offset", pageSize: 10 },
    });
    expect(() => overflow({}, 10)).toThrow("range");

    // Prototype-polluting argument rejected by validatePagination.
    expect(() =>
      validatePagination({
        ...baseSource,
        pagination: { mode: "cursor", argument: "__proto__" },
      }),
    ).toThrow("Invalid pagination argument");
  });

  it("rejects partial non-stream responses without breaking single non-array objects", async () => {
    const singleSource: PlanSource = {
      server: "tracker",
      tool: "list_items",
      arguments: {},
      path: "items",
      requestId: "single-1",
    };

    for (const partial of [
      { items: makeItems(10), total: 20 },
      { items: makeItems(10), totalCount: 20 },
      { items: makeItems(10), has_more: true },
      { items: makeItems(10), next_cursor: "c2" },
      { items: makeItems(10), nextPage: 2 },
    ]) {
      await expect(
        sourceRows(singleSource, makePage(partial), vi.fn(), AbortSignal.timeout(5000)),
      ).rejects.toThrow("Partial MCP page");
    }

    // Complete single page passes.
    await expect(
      sourceRows(
        singleSource,
        makePage({ items: makeItems(2), total: 2, hasMore: false, isLast: true }),
        vi.fn(),
        AbortSignal.timeout(5000),
      ),
    ).resolves.toHaveLength(2);

    // Single non-array object with a domain field named total is NOT treated as a partial list.
    const invoiceSource: PlanSource = {
      server: "billing",
      tool: "get_invoice",
      arguments: {},
      requestId: "inv-1",
    };
    await expect(
      sourceRows(
        invoiceSource,
        makePage({ id: "inv-1", total: 200 }),
        vi.fn(),
        AbortSignal.timeout(5000),
      ),
    ).resolves.toEqual([{ id: "inv-1", total: 200 }]);
  });

  it("rejects oversized declared totals on page 1 without unbounded follow-up reads", async () => {
    const read = vi.fn();
    await expect(
      sourceRows(
        {
          ...baseSource,
          arguments: { offset: 0 },
          pagination: { mode: "offset", pageSize: 50, totalPath: "total" },
        },
        makePage({ items: makeItems(50), total: 100001 }),
        read,
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("100000 rows");
    expect(read).not.toHaveBeenCalled();

    await expect(
      sourceRows(
        {
          ...baseSource,
          arguments: { page: 1 },
          pagination: { mode: "page", pageSize: 10, totalPath: "total" },
        },
        makePage({ items: makeItems(10), total: 1001 }),
        read,
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow("100 pages");
    expect(read).not.toHaveBeenCalled();

    // Respects custom streamMaxPages.
    let calls = 0;
    await expect(
      sourceRows(
        { ...baseSource, pagination: { mode: "cursor" } },
        makePage({ items: makeItems(1), nextCursor: "c1" }),
        async () => makePage({ items: makeItems(1), nextCursor: `c${++calls + 1}` }),
        AbortSignal.timeout(5000),
        { streamMaxPages: 3, streamMaxRows: 100 },
      ),
    ).rejects.toThrow("3 pages");
    expect(calls).toBe(2);
  });

  it("honors AbortSignal before start, across cached entries, and while awaiting read(next)", async () => {
    const source: PlanSource = {
      ...baseSource,
      pagination: { mode: "cursor" },
    };
    const firstComplete = makePage({ items: makeItems(2) });

    // Populate summary cache first.
    await expect(
      sourceRows(source, firstComplete, vi.fn(), AbortSignal.timeout(5000)),
    ).resolves.toEqual([{ key: "A", count: 2 }]);

    // Pre-aborted signal must still reject even when cached.
    const preAborted = new AbortController();
    preAborted.abort(new Error("cancelled-early"));
    const neverRead = vi.fn();
    await expect(sourceRows(source, firstComplete, neverRead, preAborted.signal)).rejects.toThrow(
      "cancelled-early",
    );
    expect(neverRead).not.toHaveBeenCalled();

    // Aborting while read(next) is pending rejects immediately and handles late rejection cleanly.
    const inFlight = Promise.withResolvers<CallResult>();
    const controller = new AbortController();
    const readPending = vi.fn(() => inFlight.promise);
    const pendingRun = sourceRows(
      source,
      makePage({ items: makeItems(2), nextCursor: "c2" }),
      readPending,
      controller.signal,
    );
    await vi.waitFor(() => expect(readPending).toHaveBeenCalledTimes(1));
    controller.abort(new Error("stopped-in-flight"));
    await expect(pendingRun).rejects.toThrow("stopped-in-flight");

    // Settling the discarded read promise later must not cause an unhandled rejection.
    inFlight.reject(new Error("late-transport-error"));
    await Promise.resolve();

    // Aborting synchronously inside read(next) rejects immediately.
    const syncController = new AbortController();
    const syncRead = vi.fn(async () => {
      syncController.abort(new Error("aborted-sync"));
      return makePage({ items: makeItems(2) });
    });
    await expect(
      sourceRows(
        source,
        makePage({ items: makeItems(2), nextCursor: "c2" }),
        syncRead,
        syncController.signal,
      ),
    ).rejects.toThrow("aborted-sync");
  });
});
