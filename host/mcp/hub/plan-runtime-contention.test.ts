import { describe, expect, it, vi } from "vitest";
import { executePlan, type PlanSource } from "./execution-plan";
import { PlanCache, planInputs } from "./plan-cache";
import { sourceRows } from "./plan-stream";
import { callResult, type CallResult } from "./tool-results";

const check = async () => ({
  outputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "tag", "score", "flagged"],
          properties: {
            id: { type: "number" },
            tag: { type: "string" },
            score: { type: "number" },
            flagged: { type: "boolean" },
          },
        },
      },
      nextCursor: { type: "string" },
    },
  },
});

const baseSource: PlanSource = {
  server: "stress",
  tool: "list",
  arguments: {},
  requestId: "shared_req",
  path: "items",
  stream: true,
  countBy: "tag",
};

function makeBigPage(sessionId: number, rowCount = 4_000, padLen = 160) {
  const pad = String(sessionId).padStart(4, "0") + "x".repeat(padLen);
  const items = Array.from({ length: rowCount }, (_, i) => ({
    id: sessionId * rowCount + i,
    tag: `s${sessionId}-${i % 4}`,
    score: (sessionId + 1) * ((i % 7) + 1),
    flagged: (i + sessionId) % 3 === 0,
    pad,
  }));
  return callResult({ structuredContent: { items } }, [], undefined, true);
}

describe("plan runtime contention, bounded buffers, cancellation and isolation", () => {
  it("delivers 20 concurrent big pages across event-loop turns with per-session isolation", async () => {
    const count = 20;
    let arrived = 0;
    const allProduced = Promise.withResolvers<void>();

    const results = await Promise.all(
      Array.from({ length: count }, (_, sessionId) =>
        executePlan(
          {
            sources: [{ ...baseSource }],
            sortBy: "key",
            limit: 10,
          },
          check,
          async () => {
            const page = makeBigPage(sessionId);
            expect(page.truncated).toBe(true);
            expect(page.structuredContent).toBeUndefined();
            // Stagger across real event-loop ticks so setImmediate fires before consumer resumes.
            await new Promise<void>((resolve) => setImmediate(resolve));
            arrived++;
            if (arrived === count) allProduced.resolve();
            await allProduced.promise;
            return page;
          },
        ),
      ),
    );

    for (let sessionId = 0; sessionId < count; sessionId++) {
      expect(results[sessionId].rows).toEqual([
        { key: `s${sessionId}-0`, count: 1_000 },
        { key: `s${sessionId}-1`, count: 1_000 },
        { key: `s${sessionId}-2`, count: 1_000 },
        { key: `s${sessionId}-3`, count: 1_000 },
      ]);
    }
  });

  it("delivers a shared big-page receipt to concurrent waiters under 20-way eviction pressure", async () => {
    const sharedReady = Promise.withResolvers<CallResult>();
    const releaseAll = Promise.withResolvers<void>();
    let produced = 0;

    const producer = async () => {
      const page = makeBigPage(99);
      expect(page.truncated).toBe(true);
      sharedReady.resolve(page);
      produced++;
      if (produced === 20) releaseAll.resolve();
      await releaseAll.promise;
      return page;
    };

    const sharedPromise = producer();
    // Distinct countBy keys ensure waiterB cannot reuse waiterA's computed summary
    // and must receive the shared truncated page payload directly.
    const waiterA = executePlan(
      { sources: [{ ...baseSource, countBy: "tag" }], sortBy: "key", limit: 10 },
      check,
      async () => sharedPromise,
    );
    const waiterB = executePlan(
      { sources: [{ ...baseSource, countBy: "flagged" }], sortBy: "key", limit: 10 },
      check,
      async () => {
        const receipt = await sharedPromise;
        // Independent authorization checks may finish on different event-loop turns.
        await new Promise<void>((resolve) => setImmediate(resolve));
        return receipt;
      },
    );

    const others = Array.from({ length: 19 }, (_, idx) =>
      executePlan({ sources: [{ ...baseSource }], sortBy: "key", limit: 10 }, check, async () => {
        await sharedReady.promise;
        const page = makeBigPage(idx);
        produced++;
        if (produced === 20) releaseAll.resolve();
        await releaseAll.promise;
        return page;
      }),
    );

    const [outA, outB, ...otherOuts] = await Promise.all([waiterA, waiterB, ...others]);
    const expectedShared = [
      { key: "s99-0", count: 1_000 },
      { key: "s99-1", count: 1_000 },
      { key: "s99-2", count: 1_000 },
      { key: "s99-3", count: 1_000 },
    ];
    expect(outA.rows).toEqual(expectedShared);
    expect(outB.rows).toEqual([
      { key: false, count: 2_666 },
      { key: true, count: 1_334 },
    ]);
    expect(otherOuts[0].rows[0]).toEqual({ key: "s0-0", count: 1_000 });
    expect(otherOuts[18].rows[0]).toEqual({ key: "s18-0", count: 1_000 });
    // A later, unrelated lookup must not turn the delivery buffer into a second cache.
    expect(planInputs.take(await sharedPromise)).toBeUndefined();
  });

  it("does not let abandoned unclaimed big pages starve a subsequent 20-way big-page burst", async () => {
    // Produce >32 MiB of unclaimed big pages (~2.1 MiB each x 18 = ~37.8 MiB) whose callers never consume them.
    for (let i = 0; i < 18; i++) {
      const payload = { items: [{ id: i, pad: "z".repeat(2_200_000) }] };
      const abandoned = callResult({ structuredContent: payload }, [], undefined, true);
      expect(abandoned.truncated).toBe(true);
    }

    // Immediately run 20 concurrent ~750 KiB big-page plans (total ~15 MiB) without yielding first.
    let arrived = 0;
    const barrier = Promise.withResolvers<void>();
    const outs = await Promise.all(
      Array.from({ length: 20 }, (_, sessionId) =>
        executePlan({ sources: [{ ...baseSource }], sortBy: "key", limit: 10 }, check, async () => {
          const page = makeBigPage(sessionId);
          arrived++;
          if (arrived === 20) barrier.resolve();
          await barrier.promise;
          return page;
        }),
      ),
    );

    for (let sessionId = 0; sessionId < 20; sessionId++) {
      expect(outs[sessionId].rows[0]).toEqual({ key: `s${sessionId}-0`, count: 1_000 });
    }
  });

  it("deduplicates identical PlanCache puts without evicting live peers and ignores empty result lists", () => {
    const cache = new PlanCache(1024);
    const receipts = Array.from({ length: 16 }, () => ({
      text: "",
      isError: false,
      truncated: false,
      omittedParts: 0,
    }));
    for (let i = 0; i < 16; i++) {
      cache.put([receipts[i]], JSON.stringify({ i }), "k");
    }
    // Re-putting the same receipt/key 20 times must not evict any of the other 15 live receipts.
    for (let n = 0; n < 20; n++) {
      cache.put([receipts[15]], JSON.stringify({ i: 15, n }), "k");
    }
    expect(cache.get([receipts[0]], "k")).toBe(JSON.stringify({ i: 0 }));
    expect(cache.get([receipts[15]], "k")).toBe(JSON.stringify({ i: 15, n: 19 }));
    expect(() => cache.put([], "{}")).not.toThrow();
    expect(cache.get([])).toBeUndefined();
    // Bounded receipt cache still fails closed for a consumed page after >16 newer pages evict it.
    const oldPage = makeBigPage(500, 1_000, 200);
    expect(planInputs.take(oldPage)).toBeDefined();
  });

  it("runs 6 simultaneous cold TypeScript reducers with distinct code and preserves isolation", async () => {
    const sessions = 6;
    const pagesPerSession = 4;
    const rowsPerPage = 500;

    const results = await Promise.all(
      Array.from({ length: sessions }, async (_, sessionId) => {
        const code = `(state, rows) => { let sum = state.sum; let n = state.n; for (const r of rows) { sum += r.score + ${sessionId}; n++; } return { sum, n }; }`;
        let calls = 0;
        const out = await executePlan(
          {
            sources: [
              {
                ...baseSource,
                countBy: undefined,
                reduce: { initial: { sum: 0, n: 0 }, code },
              },
            ],
            limit: 5,
          },
          check,
          async (source) => {
            const pageIdx = Number(source.arguments.cursor ?? 0);
            calls++;
            const items = Array.from({ length: rowsPerPage }, (_, i) => ({
              id: pageIdx * rowsPerPage + i,
              tag: `s${sessionId}`,
              score: ((pageIdx * rowsPerPage + i) % 5) + 1,
              flagged: false,
            }));
            const nextCursor = pageIdx + 1 < pagesPerSession ? String(pageIdx + 1) : undefined;
            return callResult(
              { structuredContent: nextCursor ? { items, nextCursor } : { items } },
              [],
              undefined,
              true,
            );
          },
        );
        expect(calls).toBe(pagesPerSession);
        return out.rows[0];
      }),
    );

    const totalRows = pagesPerSession * rowsPerPage;
    // score cycles 1,2,3,4,5 evenly across 2000 rows -> mean 3 -> sum = 6000
    const baseScoreSum = totalRows * 3;
    for (let sessionId = 0; sessionId < sessions; sessionId++) {
      expect(results[sessionId]).toEqual({
        sum: baseScoreSum + sessionId * totalRows,
        n: totalRows,
      });
    }
  }, 30_000);

  it("cancels active and queued concurrent TS reducers cleanly without leaking worker slots", async () => {
    const controllers = Array.from({ length: 8 }, () => new AbortController());
    const cancelSet = new Set([1, 4, 6]); // mix of active (<4) and queued (>=4)
    const reduceCode =
      "(state, rows) => { let s = state.s; for (const r of rows) s += r.score; return { s, n: state.n + rows.length }; }";

    // Pre-warm typecheck once so all 8 hit the reducer worker pool simultaneously.
    await executePlan(
      {
        sources: [
          {
            ...baseSource,
            countBy: undefined,
            reduce: { initial: { s: 0, n: 0 }, code: reduceCode },
          },
        ],
      },
      check,
      async () =>
        callResult(
          { structuredContent: { items: [{ id: 1, tag: "a", score: 1, flagged: false }] } },
          [],
          undefined,
          true,
        ),
    );

    const settled = await Promise.allSettled(
      controllers.map(async (controller, idx) => {
        if (cancelSet.has(idx)) {
          setTimeout(() => controller.abort(new Error(`cancelled-${idx}`)), idx === 1 ? 5 : 1);
        }
        return executePlan(
          {
            sources: [
              {
                ...baseSource,
                countBy: undefined,
                reduce: { initial: { s: 0, n: 0 }, code: reduceCode },
              },
            ],
          },
          check,
          async (source) => {
            const p = Number(source.arguments.cursor ?? 0);
            const items = Array.from({ length: 1_000 }, (_, i) => ({
              id: p * 1_000 + i,
              tag: `s${idx}`,
              score: idx + 1,
              flagged: false,
            }));
            const nextCursor = p < 4 ? String(p + 1) : undefined;
            return callResult(
              { structuredContent: nextCursor ? { items, nextCursor } : { items } },
              [],
              undefined,
              true,
            );
          },
          controller.signal,
        );
      }),
    );

    for (let idx = 0; idx < controllers.length; idx++) {
      const outcome = settled[idx];
      if (cancelSet.has(idx)) {
        expect(outcome.status).toBe("rejected");
      } else {
        expect(outcome.status).toBe("fulfilled");
        if (outcome.status === "fulfilled") {
          expect(outcome.value.rows).toEqual([{ s: (idx + 1) * 5_000, n: 5_000 }]);
        }
      }
    }

    // Verify full 6-way concurrency still succeeds after cancellations (zero leaked slots).
    const post = await Promise.all(
      Array.from({ length: 6 }, (_, idx) =>
        executePlan(
          {
            sources: [
              {
                ...baseSource,
                countBy: undefined,
                reduce: { initial: { s: 0, n: 0 }, code: reduceCode },
              },
            ],
          },
          check,
          async () =>
            callResult(
              {
                structuredContent: {
                  items: [{ id: idx, tag: "ok", score: idx + 10, flagged: false }],
                },
              },
              [],
              undefined,
              true,
            ),
        ),
      ),
    );
    expect(post.map((r) => r.rows[0])).toEqual(
      Array.from({ length: 6 }, (_, idx) => ({ s: idx + 10, n: 1 })),
    );
  }, 30_000);

  it("bounds the TS worker queue when oversubscribed and recovers cleanly", async () => {
    const slowCode =
      "(state, rows) => { const until = Date.now() + 80; while (Date.now() < until) {} return { n: state.n + rows.length }; }";
    // Pre-warm checkTransform
    await executePlan(
      {
        sources: [
          {
            ...baseSource,
            countBy: undefined,
            reduce: { initial: { n: 0 }, code: slowCode },
          },
        ],
      },
      check,
      async () =>
        callResult(
          { structuredContent: { items: [{ id: 1, tag: "a", score: 1, flagged: false }] } },
          [],
          undefined,
          true,
        ),
    );

    // 4 active + 32 queued = 36 capacity; launching 42 simultaneous workers must cleanly reject overflow.
    const outcomes = await Promise.allSettled(
      Array.from({ length: 42 }, (_, idx) =>
        executePlan(
          {
            sources: [
              {
                ...baseSource,
                countBy: undefined,
                reduce: { initial: { n: 0 }, code: slowCode },
              },
            ],
          },
          check,
          async () =>
            callResult(
              { structuredContent: { items: [{ id: idx, tag: "q", score: 1, flagged: false }] } },
              [],
              undefined,
              true,
            ),
        ),
      ),
    );

    const rejected = outcomes.filter((o) => o.status === "rejected");
    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    expect(fulfilled.length).toBeGreaterThanOrEqual(36);
    expect(rejected.length).toBeGreaterThan(0);
    for (const r of rejected) {
      if (r.status === "rejected") {
        expect(String(r.reason)).toMatch(/queue is full/i);
      }
    }

    // Recovery after queue overflow.
    const recovered = await executePlan(
      {
        sources: [
          {
            ...baseSource,
            countBy: undefined,
            reduce: { initial: { n: 0 }, code: "(state, rows) => ({ n: state.n + rows.length })" },
          },
        ],
      },
      check,
      async () =>
        callResult(
          { structuredContent: { items: [{ id: 1, tag: "ok", score: 1, flagged: false }] } },
          [],
          undefined,
          true,
        ),
    );
    expect(recovered.rows).toEqual([{ n: 1 }]);
  }, 30_000);

  it("does not expose or mutate initial reducer state on empty streams", async () => {
    const initial = { sum: 7 };
    const source: PlanSource = {
      ...baseSource,
      countBy: undefined,
      reduce: { initial, code: "(s, rows) => ({ sum: s.sum + rows.length })" },
    };
    const first = callResult({ structuredContent: { items: [] } }, [], undefined, true);
    const rows = await sourceRows(
      source,
      first,
      async () => {
        throw new Error("should not read");
      },
      new AbortController().signal,
    );
    expect(rows).toEqual([{ sum: 7 }]);
    rows[0].sum = 999;
    expect(initial.sum).toBe(7);
  });

  it("expires unclaimed pending pages after the bounded TTL while keeping receipt eviction fail-closed", () => {
    vi.useFakeTimers();
    try {
      const target = makeBigPage(701, 1_000, 200);
      // Push >16 newer big pages so `target` is evicted from the 16-entry PlanCache
      // and survives only in the bounded pending delivery buffer.
      for (let i = 0; i < 18; i++) {
        makeBigPage(710 + i, 1_000, 200);
      }
      // Still deliverable before TTL expiry.
      expect(planInputs.take(target)).toBeDefined();

      // A second unclaimed page evicted from PlanCache expires cleanly once TTL elapses.
      const unclaimed = makeBigPage(702, 1_000, 200);
      for (let i = 0; i < 18; i++) {
        makeBigPage(740 + i, 1_000, 200);
      }
      vi.advanceTimersByTime(2_500);
      expect(planInputs.take(unclaimed)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
