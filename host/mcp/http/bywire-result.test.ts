import { describe, expect, it } from "vitest";
import { formatExternalMcpResult } from "../../conversation/conversation-external-mcp-tools";
import { executePlan, type PlanSource } from "../hub/execution-plan";
import { bywireCall } from "./bywire";
import { compactBywireResult } from "./bywire-result";

const schema = {
  outputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "kind", "ms"],
          properties: {
            id: { type: "number" },
            kind: { type: "string" },
            ms: { type: "number" },
          },
        },
      },
    },
  },
};

const pages: Record<
  string,
  { items: { id: number; kind: string; ms: number }[]; nextCursor?: string }
> = {
  "0": {
    items: [
      { id: 1, kind: "ok", ms: 14 },
      { id: 2, kind: "bad", ms: 49 },
    ],
    nextCursor: "1",
  },
  "1": {
    items: [{ id: 3, kind: "ok", ms: 11 }],
  },
  all: {
    items: [
      { id: 1, kind: "ok", ms: 14 },
      { id: 2, kind: "bad", ms: 49 },
      { id: 3, kind: "ok", ms: 11 },
    ],
  },
  tied: {
    items: [
      { id: 1, kind: "ok", ms: 49 },
      { id: 2, kind: "bad", ms: 49 },
      { id: 3, kind: "ok", ms: 11 },
    ],
  },
  empty: { items: [] },
};

async function runBywire(args: unknown, first = "all") {
  const raw = await executePlan(
    bywireCall(args).input,
    async () => schema,
    async (source: PlanSource) => {
      const cursor = String(source.arguments.cursor ?? first);
      return {
        text: "",
        structuredContent: pages[cursor],
        truncated: false,
        isError: false,
        omittedParts: 0,
      };
    },
  );
  const compacted = compactBywireResult(raw);
  const formatted = formatExternalMcpResult({
    untrusted: true,
    source: "mcp-server",
    data: compacted,
  });
  return { raw, compacted, formatted };
}

describe("compactBywireResult", () => {
  it("compacts extremum results while preserving tie evidence and untrusted markers", async () => {
    const unique = await runBywire({ reads: { s: "bench/samples#items" }, max: "ms" });
    expect(unique.compacted).toEqual({
      max: "ms",
      uniqueTop: true,
      rows: [{ id: 2, kind: "bad", ms: 49 }],
    });
    expect(unique.formatted).toBeDefined();
    expect(unique.formatted?.isError).toBe(false);
    expect(unique.formatted?.structuredContent).toEqual({
      untrusted: true,
      source: "mcp-server",
      data: unique.compacted,
    });
    const fullText = textPart(
      formatExternalMcpResult({
        untrusted: true,
        source: "mcp-server",
        data: unique.raw,
      })!.content[0],
    );
    const compactText = textPart(unique.formatted!.content[0]);
    expect(Buffer.byteLength(compactText)).toBeLessThan(Buffer.byteLength(fullText));
    expect(JSON.parse(compactText)).toEqual(unique.formatted?.structuredContent);

    const tied = await runBywire(
      { reads: { s: "bench/samples#items" }, max: "ms", select: ["id"] },
      "tied",
    );
    expect(tied.compacted).toEqual({
      max: "ms",
      uniqueTop: false,
      rows: [{ id: 1 }],
    });

    const empty = await runBywire({ reads: { s: "bench/samples#items" }, min: "ms" }, "empty");
    expect(empty.compacted).toEqual({
      min: "ms",
      rows: [],
    });
  });

  it("compacts streamed groupBy and multi-read code programs without losing answers", async () => {
    const grouped = await runBywire({ reads: { e: "bench/events#items" }, groupBy: "kind" }, "0");
    expect(grouped.compacted).toEqual({
      rows: expect.arrayContaining([
        { key: "ok", count: 2 },
        { key: "bad", count: 1 },
      ]),
    });
    expect(grouped.compacted).not.toHaveProperty("matched");
    expect(grouped.compacted).not.toHaveProperty("total");
    expect(grouped.compacted).not.toHaveProperty("hasMore");

    const program = await runBywire({
      reads: { a: "bench/samples#items", b: "bench/samples#items" },
      code: "m => ({ count: m.a({}).length, maxMs: Math.max(...m.b({}).map(r => r.ms)) })",
    });
    // Ordinary executePlan still returns full metadata; compactBywireResult strips only the ByWire view.
    expect(program.raw).toMatchObject({
      transformApplied: true,
      readRows: { a: 3, b: 3 },
      matched: 1,
      total: 1,
      hasMore: false,
    });
    expect(program.compacted).toEqual({
      rows: [{ count: 3, maxMs: 49 }],
    });
    expect(program.compacted).not.toHaveProperty("readRows");
    expect(program.compacted).not.toHaveProperty("hasMore");
  });

  it("preserves readRows and completion metadata for empty/zero program results, empty reads and paged slices", async () => {
    const zeroAggregate = await runBywire({
      reads: { s: "bench/samples#items" },
      code: 'm => { const rows = m.s({}).filter(r => r.kind === "missing"); return { count: rows.length, totalMs: rows.reduce((n, r) => n + r.ms, 0) }; }',
    });
    expect(zeroAggregate.compacted).toEqual({
      transformApplied: true,
      readRows: { s: 3 },
      rows: [{ count: 0, totalMs: 0 }],
      hasMore: false,
    });
    expect(zeroAggregate.compacted).not.toHaveProperty("matched");
    expect(zeroAggregate.compacted).not.toHaveProperty("total");
    expect(zeroAggregate.formatted?.isError).toBe(false);
    expect(zeroAggregate.formatted?.structuredContent).toEqual({
      untrusted: true,
      source: "mcp-server",
      data: zeroAggregate.compacted,
    });
    const fullZeroText = textPart(
      formatExternalMcpResult({
        untrusted: true,
        source: "mcp-server",
        data: zeroAggregate.raw,
      })!.content[0],
    );
    const compactZeroText = textPart(zeroAggregate.formatted!.content[0]);
    expect(Buffer.byteLength(compactZeroText)).toBeLessThan(Buffer.byteLength(fullZeroText));
    expect(compactBywireResult(zeroAggregate.compacted)).toBe(zeroAggregate.compacted);

    const emptyRows = await runBywire({
      reads: { s: "bench/samples#items" },
      code: 'm => m.s({}).filter(r => r.kind === "missing")',
    });
    expect(emptyRows.compacted).toEqual({
      transformApplied: true,
      readRows: { s: 3 },
      rows: [],
      hasMore: false,
    });

    const emptySource = await runBywire(
      {
        reads: { s: "bench/samples#items" },
        code: "m => ({ count: m.s({}).length })",
      },
      "empty",
    );
    expect(emptySource.compacted).toEqual({
      transformApplied: true,
      readRows: { s: 0 },
      rows: [{ count: 0 }],
      hasMore: false,
    });

    // Empty source in a multi-read join stays visible even when the output row is non-zero.
    expect(
      compactBywireResult({
        transformApplied: true,
        readRows: { orders: 12, payments: 0 },
        matched: 1,
        total: 1,
        rows: [{ unpaid: 12 }],
        hasMore: false,
      }),
    ).toEqual({
      readRows: { orders: 12, payments: 0 },
      rows: [{ unpaid: 12 }],
    });

    // Non-finite read counts are treated as empty source reads so they stay visible.
    expect(
      compactBywireResult({
        transformApplied: true,
        readRows: { orders: 12, payments: Number.NaN },
        matched: 1,
        total: 1,
        rows: [{ unpaid: 12 }],
        hasMore: false,
      }),
    ).toEqual({
      readRows: { orders: 12, payments: Number.NaN },
      rows: [{ unpaid: 12 }],
    });

    // Vacuous lookups, scalar zeros and labeled zero aggregates retain readRows and completion metadata.
    for (const rows of [
      [{ value: 0 }],
      [{}],
      [{ state: null }],
      [{ found: false }],
      [{ items: [] }],
      [{ region: "eu", count: 0 }],
    ]) {
      expect(
        compactBywireResult({
          transformApplied: true,
          readRows: { s: 5 },
          matched: 1,
          total: 1,
          rows,
          hasMore: false,
        }),
      ).toEqual({
        transformApplied: true,
        readRows: { s: 5 },
        rows,
        hasMore: false,
      });
    }

    // Empty/zero program answers without recorded reads do not retain completion metadata.
    expect(
      compactBywireResult({
        transformApplied: true,
        matched: 1,
        total: 1,
        rows: [{ count: 0 }],
        hasMore: false,
      }),
    ).toEqual({
      rows: [{ count: 0 }],
    });
    expect(
      compactBywireResult({
        transformApplied: true,
        readRows: {},
        matched: 1,
        total: 1,
        rows: [{ count: 0 }],
        hasMore: false,
      }),
    ).toEqual({
      readRows: {},
      rows: [{ count: 0 }],
    });

    // Paged zero program slices keep paging on intermediate pages and completion metadata on the final page.
    expect(
      compactBywireResult({
        transformApplied: true,
        readRows: { s: 10 },
        matched: 2,
        total: 2,
        rows: [{ count: 0 }],
        hasMore: true,
        nextOffset: 1,
        requestId: "req-zero-page",
      }),
    ).toEqual({
      readRows: { s: 10 },
      total: 2,
      rows: [{ count: 0 }],
      hasMore: true,
      nextOffset: 1,
      requestId: "req-zero-page",
    });
    expect(
      compactBywireResult({
        transformApplied: true,
        readRows: { s: 10 },
        matched: 2,
        total: 2,
        rows: [{ count: 0 }],
        hasMore: false,
      }),
    ).toEqual({
      transformApplied: true,
      readRows: { s: 10 },
      total: 2,
      rows: [{ count: 0 }],
      hasMore: false,
    });

    // Non-empty string lookups and non-zero aggregates drop redundant readRows and completion metadata.
    for (const rows of [[{ state: "ready" }], [{ ok: 3, fail: 0 }], [{ value: 7 }]]) {
      const compacted = compactBywireResult({
        transformApplied: true,
        readRows: { s: 5 },
        matched: 1,
        total: 1,
        rows,
        hasMore: false,
      });
      expect(compacted).toEqual({ rows });
      expect(compactBywireResult(compacted)).toBe(compacted);
    }

    // Last page of a paged program preserves both total and readRows.
    expect(
      compactBywireResult({
        transformApplied: true,
        readRows: { s: 10 },
        matched: 3,
        total: 3,
        rows: [{ id: 3 }],
        hasMore: false,
      }),
    ).toEqual({
      readRows: { s: 10 },
      total: 3,
      rows: [{ id: 3 }],
    });

    // Explicit stats also retain readRows.
    expect(
      compactBywireResult({
        stats: {
          processedRows: 5,
          sourcePages: 1,
          cacheHits: 0,
          inputBytes: 50,
          elapsedMs: 1,
          outputBytes: 12,
        },
        transformApplied: true,
        readRows: { s: 5 },
        matched: 1,
        total: 1,
        rows: [{ count: 2 }],
        hasMore: false,
      }),
    ).toEqual({
      stats: {
        processedRows: 5,
        sourcePages: 1,
        cacheHits: 0,
        inputBytes: 50,
        elapsedMs: 1,
        outputBytes: 12,
      },
      readRows: { s: 5 },
      rows: [{ count: 2 }],
    });
  });

  it("preserves paging IDs, continuation offsets, totals and count-only results", async () => {
    const first = await runBywire({
      reads: { s: "bench/samples#items" },
      sortBy: "ms",
      descending: true,
      limit: 1,
    });
    expect(first.compacted).toEqual({
      total: 3,
      rows: [{ id: 2, kind: "bad", ms: 49 }],
      hasMore: true,
      nextOffset: 1,
      requestId: expect.any(String),
    });
    expect(first.compacted).not.toHaveProperty("matched");

    const requestId = (first.compacted as { requestId: string }).requestId;
    const last = await runBywire({
      reads: { s: "bench/samples#items" },
      sortBy: "ms",
      descending: true,
      offset: 2,
      limit: 1,
      cachedOnly: true,
      requestId,
    });
    expect(last.compacted).toEqual({
      total: 3,
      rows: [{ id: 3, kind: "ok", ms: 11 }],
    });
    expect(last.compacted).not.toHaveProperty("hasMore");
    expect(last.compacted).not.toHaveProperty("reused");

    const countOnly = await runBywire({ reads: { s: "bench/samples#items" }, limit: 0 });
    expect(countOnly.compacted).toEqual({
      total: 3,
      rows: [],
      hasMore: true,
    });

    const emptyCountOnly = await runBywire(
      { reads: { s: "bench/samples#items" }, limit: 0 },
      "empty",
    );
    expect(emptyCountOnly.compacted).toEqual({ rows: [] });
  });

  it("preserves matched on paged grouped results when matched differs from total", () => {
    const input = {
      transformApplied: true,
      readRows: { e: 1000 },
      matched: 1000,
      total: 2,
      rows: [{ key: "ok", count: 968 }],
      hasMore: true,
      nextOffset: 1,
      requestId: "req-group-1",
    };
    expect(compactBywireResult(input)).toEqual({
      readRows: { e: 1000 },
      matched: 1000,
      total: 2,
      rows: [{ key: "ok", count: 968 }],
      hasMore: true,
      nextOffset: 1,
      requestId: "req-group-1",
    });
  });

  it("preserves requested stats, media, app, omission and schema-inference metadata", () => {
    const stats = {
      processedRows: 3,
      sourcePages: 1,
      cacheHits: 0,
      inputBytes: 120,
      elapsedMs: 4,
      outputBytes: 30,
    };
    const media = [
      {
        info: { index: 0, type: "image", mimeType: "image/png", bytes: 4, inline: true },
        part: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
      },
    ];
    const input = {
      stats,
      media,
      app: { visualId: "v-1" },
      omittedParts: 2,
      inferredSources: [0],
      reused: true,
      matched: 1,
      total: 1,
      rows: [{ index: 0 }],
      hasMore: false,
    };
    const compacted = compactBywireResult(input);
    expect(compacted).toEqual({
      stats,
      media,
      app: { visualId: "v-1" },
      omittedParts: 2,
      inferredSources: [0],
      rows: [{ index: 0 }],
    });

    const formatted = formatExternalMcpResult({
      untrusted: true,
      source: "mcp-server",
      data: compacted,
    });
    expect(formatted?.isError).toBe(false);
    expect(formatted?.structuredContent).toEqual({
      untrusted: true,
      source: "mcp-server",
      data: {
        stats,
        attachments: [media[0].info],
        omittedParts: 2,
        inferredSources: [0],
        rows: [{ index: 0 }],
      },
    });
    expect(formatted?.content).toHaveLength(3);
    expect(formatted?.content[0]).toEqual({
      type: "text",
      text: `${JSON.stringify({ bycodaMcpApp: { visualId: "v-1" } })}\n`,
    });
    expect(formatted?.content[2]).toEqual(media[0].part[0]);
  });

  it("leaves error metadata, non-plan values and primitives untouched without mutating inputs", () => {
    const errored = {
      isError: true,
      error: "Upstream failed",
      code: "E_UPSTREAM",
      matched: 0,
      total: 0,
      rows: [],
      hasMore: false,
    };
    expect(compactBywireResult(errored)).toBe(errored);
    const formattedError = formatExternalMcpResult({
      untrusted: true,
      source: "mcp-server",
      data: compactBywireResult(errored),
    });
    expect(formattedError?.isError).toBe(true);
    expect(formattedError?.structuredContent.data).toEqual(errored);

    const unknownOutcome = {
      outcomeUnknown: true,
      rows: [],
      total: 0,
      hasMore: false,
    };
    expect(compactBywireResult(unknownOutcome)).toBe(unknownOutcome);

    const withErrorField = {
      error: { message: "Denied", retryable: false },
      rows: [],
      hasMore: false,
    };
    expect(compactBywireResult(withErrorField)).toBe(withErrorField);

    const wrappedEnvelope = {
      untrusted: true,
      source: "mcp-server",
      data: { matched: 1, total: 1, rows: [{ id: 1 }], hasMore: false },
    };
    expect(compactBywireResult(wrappedEnvelope)).toBe(wrappedEnvelope);

    const date = new Date(0);
    for (const value of [null, undefined, "ok", 42, true, [1, 2], date, { ok: true }]) {
      expect(compactBywireResult(value)).toBe(value);
    }

    const original = Object.freeze({
      transformApplied: true,
      readRows: { s: 1 },
      matched: 1,
      total: 1,
      rows: [{ id: 1 }],
      hasMore: false,
    });
    expect(compactBywireResult(original)).toEqual({
      rows: [{ id: 1 }],
    });

    const zeroOriginal = Object.freeze({
      transformApplied: true,
      readRows: { s: 3 },
      matched: 1,
      total: 1,
      rows: [{ count: 0 }],
      hasMore: false,
    });
    expect(compactBywireResult(zeroOriginal)).toEqual({
      transformApplied: true,
      readRows: { s: 3 },
      rows: [{ count: 0 }],
      hasMore: false,
    });
  });
});

function textPart(part: unknown) {
  if (!part || typeof part !== "object" || !("text" in part) || typeof part.text !== "string")
    throw new Error("Expected a text part");
  return part.text;
}
