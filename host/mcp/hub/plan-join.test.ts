import { describe, expect, it, vi } from "vitest";
import { executePlan, executionPlanSchema } from "./execution-plan";
import { JOIN_SLOTS, MAX_PLAN_SOURCES, joinCacheKey, joinRows, validateJoin } from "./plan-join";
import { planTypes } from "./plan-types";

const itemSchema = {
  type: "object",
  required: ["id", "score"],
  properties: {
    id: { type: "number" },
    score: { type: "number" },
    late: { type: "boolean" },
    day: { type: "string" },
  },
};

const check = async () => ({
  outputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: itemSchema,
      },
    },
  },
});

const result = (items: unknown[]) => ({
  text: "",
  structuredContent: { items },
  truncated: false,
  isError: false,
  omittedParts: 0,
});

function makeSource(index: number, overrides: Record<string, unknown> = {}) {
  return {
    server: `srv${index}`,
    tool: `list${index}`,
    arguments: {},
    path: "items",
    requestId: `req-${index}`,
    ...overrides,
  };
}

function makeSources(count: number, overrides: Record<string, unknown> = {}) {
  return Array.from({ length: count }, (_, i) => makeSource(i, overrides));
}

function makeJoin(
  count: number,
  key = "id",
  kind?: "inner" | "left" | "full",
): Record<string, string> {
  const join: Record<string, string> = {};
  if (kind) join.kind = kind;
  for (let i = 0; i < count; i++) {
    join[JOIN_SLOTS[i]] = key;
  }
  return join;
}

describe("plan-join schema and validation", () => {
  it("exposes up to 8 sources, named slots and join.kind in executionPlanSchema", () => {
    const props = executionPlanSchema.properties as Record<string, Record<string, unknown>>;
    expect(props.sources.maxItems).toBe(MAX_PLAN_SOURCES);
    const joinProps = props.join.properties as Record<string, Record<string, unknown>>;
    expect(joinProps.kind.enum).toEqual(["inner", "left", "full"]);
    for (const slot of JOIN_SLOTS) {
      expect(joinProps[slot]).toBeDefined();
    }
  });

  it("rejects invalid source counts, missing/extra slots, duplicate requestIds and bad kinds before discovery or reads", async () => {
    const inspect = vi.fn(check);
    const read = vi.fn(async () => result([]));
    const invalidPlans: unknown[] = [
      { sources: makeSources(9), join: makeJoin(8) },
      { sources: makeSources(1), join: makeJoin(2) },
      { sources: makeSources(4) },
      { sources: makeSources(4), join: { left: "id", right: "id", third: "id" } },
      { sources: makeSources(3), join: makeJoin(4) },
      { sources: makeSources(4), join: { left: "id", right: "id", fourth: "id" } },
      { sources: makeSources(2), join: { left: "id", right: "id", kind: "right" } },
      { sources: makeSources(2), join: { left: "id", right: "id", ninth: "id" } },
      {
        sources: [makeSource(0), makeSource(1), makeSource(2), makeSource(0)],
        join: makeJoin(4),
      },
    ];
    for (const input of invalidPlans) {
      await expect(executePlan(input, inspect, read)).rejects.toThrow();
    }
    expect(inspect).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("plan-join execution across 4 to 8 sources and join kinds", () => {
  it("joins 4 and 8 sources with backwards-compatible inner joins", async () => {
    const sources4 = makeSources(4);
    const data4 = new Map<string, unknown[]>([
      [
        "req-0",
        [
          { id: 1, score: 10 },
          { id: 2, score: 20 },
        ],
      ],
      [
        "req-1",
        [
          { id: 1, score: 1 },
          { id: 2, score: 2 },
        ],
      ],
      ["req-2", [{ id: 1, score: 100 }]],
      [
        "req-3",
        [
          { id: 1, score: 1000 },
          { id: 2, score: 2000 },
        ],
      ],
    ]);
    const out4 = await executePlan(
      {
        sources: sources4,
        join: makeJoin(4),
        transform:
          "rows => rows.map(r => ({ id: r.left.id, total: r.left.score + r.right.score + r.third.score + r.fourth.score }))",
      },
      check,
      async (s) => result(data4.get(s.requestId) ?? []),
    );
    expect(out4.rows).toEqual([{ id: 1, total: 1111 }]);

    const sources8 = makeSources(8);
    const out8 = await executePlan(
      {
        sources: sources8,
        join: makeJoin(8, "id", "inner"),
        transform:
          "rows => rows.map(r => ({ id: r.left.id, sum: r.left.score + r.right.score + r.third.score + r.fourth.score + r.fifth.score + r.sixth.score + r.seventh.score + r.eighth.score }))",
      },
      check,
      async (s) => {
        const idx = Number(s.requestId.split("-")[1]);
        return result([
          { id: 7, score: idx + 1 },
          { id: 100 + idx, score: 99 },
        ]);
      },
    );
    expect(out8.rows).toEqual([{ id: 7, sum: 36 }]);
  });

  it("executes LEFT joins across 4 sources with null unmatched slots and order preservation", async () => {
    const sources = makeSources(4);
    const data = new Map<string, unknown[]>([
      [
        "req-0",
        [
          { id: 2, score: 20 },
          { id: 1, score: 10 },
          { id: 3, score: 30 },
        ],
      ],
      [
        "req-1",
        [
          { id: 1, score: 100 },
          { id: 9, score: 900 },
        ],
      ],
      [
        "req-2",
        [
          { id: 2, score: 200 },
          { id: 1, score: 101 },
        ],
      ],
      [
        "req-3",
        [
          { id: 1, score: 1000 },
          { id: 1, score: 1001 },
        ],
      ],
    ]);
    const out = await executePlan(
      {
        sources,
        join: makeJoin(4, "id", "left"),
      },
      check,
      async (s) => result(data.get(s.requestId) ?? []),
    );
    expect(out.rows).toEqual([
      { left: { id: 2, score: 20 }, right: null, third: { id: 2, score: 200 }, fourth: null },
      {
        left: { id: 1, score: 10 },
        right: { id: 1, score: 100 },
        third: { id: 1, score: 101 },
        fourth: { id: 1, score: 1000 },
      },
      {
        left: { id: 1, score: 10 },
        right: { id: 1, score: 100 },
        third: { id: 1, score: 101 },
        fourth: { id: 1, score: 1001 },
      },
      { left: { id: 3, score: 30 }, right: null, third: null, fourth: null },
    ]);
  });

  it("executes FULL joins across 4 and 8 sources including non-left-only and duplicate keys", async () => {
    const sources = makeSources(4);
    const data = new Map<string, unknown[]>([
      ["req-0", [{ id: 1, score: 10 }]],
      [
        "req-1",
        [
          { id: 1, score: 11 },
          { id: 2, score: 20 },
          { id: 2, score: 21 },
        ],
      ],
      [
        "req-2",
        [
          { id: 2, score: 200 },
          { id: 3, score: 300 },
        ],
      ],
      [
        "req-3",
        [
          { id: 3, score: 3000 },
          { id: 4, score: 4000 },
        ],
      ],
    ]);
    const out = await executePlan(
      {
        sources,
        join: makeJoin(4, "id", "full"),
      },
      check,
      async (s) => result(data.get(s.requestId) ?? []),
    );
    expect(out.rows).toEqual([
      { left: { id: 1, score: 10 }, right: { id: 1, score: 11 }, third: null, fourth: null },
      { left: null, right: { id: 2, score: 20 }, third: { id: 2, score: 200 }, fourth: null },
      { left: null, right: { id: 2, score: 21 }, third: { id: 2, score: 200 }, fourth: null },
      { left: null, right: null, third: { id: 3, score: 300 }, fourth: { id: 3, score: 3000 } },
      { left: null, right: null, third: null, fourth: { id: 4, score: 4000 } },
    ]);

    const sources8 = makeSources(8);
    const out8 = await executePlan(
      {
        sources: sources8,
        join: makeJoin(8, "id", "full"),
        transform:
          "rows => rows.map(r => ({ id: r.left?.id ?? r.fourth?.id ?? r.eighth?.id ?? 0, hasEighth: r.eighth !== null }))",
      },
      check,
      async (s) => {
        if (s.requestId === "req-3") return result([{ id: 40, score: 4 }]);
        if (s.requestId === "req-7")
          return result([
            { id: 40, score: 8 },
            { id: 80, score: 80 },
          ]);
        return result([]);
      },
    );
    expect(out8.rows).toEqual([
      { id: 40, hasEighth: true },
      { id: 80, hasEighth: true },
    ]);
  });
});

describe("planTypes and typed nullability preflight", () => {
  it("emits accurate Row nullability for inner, left and full joins up to 8 sources", () => {
    const four = Array.from({ length: 4 }, () => ({ schemas: undefined }));
    expect(planTypes(four)).toContain(
      "type Row = {left:LeftRow;right:RightRow;third:ThirdRow;fourth:FourthRow};",
    );
    expect(planTypes(four, "left")).toContain(
      "type Row = {left:LeftRow;right:RightRow|null;third:ThirdRow|null;fourth:FourthRow|null};",
    );
    expect(planTypes(four, "full")).toContain(
      "type Row = {left:LeftRow|null;right:RightRow|null;third:ThirdRow|null;fourth:FourthRow|null};",
    );
    const eight = Array.from({ length: 8 }, () => ({ schemas: undefined }));
    expect(planTypes(eight, "full")).toContain(
      "type Row = {left:LeftRow|null;right:RightRow|null;third:ThirdRow|null;fourth:FourthRow|null;fifth:FifthRow|null;sixth:SixthRow|null;seventh:SeventhRow|null;eighth:EighthRow|null};",
    );
  });

  it("rejects unguarded nullable access in where and transform before reading, and accepts null-safe checks", async () => {
    const read = vi.fn(async () => result([]));
    const sources = makeSources(4);

    await expect(
      executePlan(
        {
          sources,
          join: makeJoin(4, "id", "left"),
          transform: "rows => rows.map(r => ({ v: r.fourth.score }))",
        },
        check,
        read,
      ),
    ).rejects.toThrow("TS18047");

    await expect(
      executePlan(
        {
          sources,
          join: makeJoin(4, "id", "left"),
          where: "row => row.right.late",
        },
        check,
        read,
      ),
    ).rejects.toThrow("TS18047");

    await expect(
      executePlan(
        {
          sources,
          join: makeJoin(4, "id", "full"),
          transform: "rows => rows.map(r => ({ v: r.left.score }))",
        },
        check,
        read,
      ),
    ).rejects.toThrow("TS18047");

    await expect(
      executePlan(
        {
          sources,
          join: makeJoin(4, "id", "full"),
          where: "row => row.left.score > 1",
        },
        check,
        read,
      ),
    ).rejects.toThrow("TS18047");

    expect(read).not.toHaveBeenCalled();

    const data = new Map<string, unknown[]>([
      [
        "req-0",
        [
          { id: 1, score: 5 },
          { id: 2, score: 8 },
        ],
      ],
      ["req-1", [{ id: 1, score: 10, late: true }]],
      ["req-2", []],
      ["req-3", [{ id: 3, score: 30 }]],
    ]);
    const leftFiltered = await executePlan(
      {
        sources,
        join: makeJoin(4, "id", "left"),
        where: "row => row.right === null || row.right.late",
        transform: "rows => rows.map(r => ({ id: r.left.id, bonus: r.right?.score ?? 0 }))",
      },
      check,
      async (s) => result(data.get(s.requestId) ?? []),
    );
    expect(leftFiltered.rows).toEqual([
      { id: 1, bonus: 10 },
      { id: 2, bonus: 0 },
    ]);

    const fullFiltered = await executePlan(
      {
        sources,
        join: makeJoin(4, "id", "full"),
        where: "row => row.left === null && row.fourth !== null && row.fourth.score > 10",
        transform:
          "rows => rows.map(r => ({ id: r.fourth?.id ?? 0, score: r.fourth?.score ?? 0 }))",
      },
      check,
      async (s) => result(data.get(s.requestId) ?? []),
    );
    expect(fullFiltered.rows).toEqual([{ id: 3, score: 30 }]);
  });
});

describe("bounded join explosion, shared sort key and cache identity", () => {
  it("bounds Cartesian and disjoint join explosions across 4 to 8 sources without false positives on empty inner buckets", () => {
    const ten = Array.from({ length: 10 }, () => ({ id: 1 }));
    expect(() => joinRows([ten, ten, ten, ten], validateJoin(4, makeJoin(4) as never)!)).toThrow(
      "5000",
    );

    const fourDup = Array.from({ length: 4 }, () => ({ id: 1 }));
    expect(() =>
      joinRows(
        Array.from({ length: 8 }, () => fourDup),
        validateJoin(8, makeJoin(8, "id", "full") as never)!,
      ),
    ).toThrow("5000");

    const hundred = Array.from({ length: 100 }, () => ({ id: 1 }));
    expect(() =>
      joinRows(
        [[{ id: 1 }], [], hundred, hundred],
        validateJoin(4, makeJoin(4, "id", "left") as never)!,
      ),
    ).toThrow("5000");

    expect(
      joinRows(
        [[{ id: 1 }], hundred, hundred, []],
        validateJoin(4, makeJoin(4, "id", "inner") as never)!,
      ),
    ).toEqual([]);

    const disjoint = Array.from({ length: 6 }, (_, s) =>
      Array.from({ length: 1000 }, (_, i) => ({ id: s * 1000 + i })),
    );
    expect(() => joinRows(disjoint, validateJoin(6, makeJoin(6, "id", "full") as never)!)).toThrow(
      "5000",
    );

    expect(() =>
      joinRows(
        [[], [{ id: 1 }], [{ id: 1 }], [{ id: null }]],
        validateJoin(4, makeJoin(4, "id", "left") as never)!,
      ),
    ).toThrow("scalar");
  });

  it("sorts inner, left and full countBy joins by shared key even when left is null", async () => {
    const sources = makeSources(4, { countBy: "day" });
    const data = new Map<string, unknown[]>([
      ["req-0", [{ day: "C" }]],
      ["req-1", [{ day: "A" }, { day: "A" }]],
      ["req-2", [{ day: "D" }]],
      ["req-3", [{ day: "B" }, { day: "C" }]],
    ]);
    const fullSorted = await executePlan(
      {
        sources,
        join: makeJoin(4, "key", "full"),
        sortBy: "key",
        select: ["left.count", "right.count", "third.count", "fourth.count"],
      },
      check,
      async (s) => result(data.get(s.requestId) ?? []),
    );
    expect(fullSorted.rows).toEqual([
      { "left.count": null, "right.count": 2, "third.count": null, "fourth.count": null },
      { "left.count": null, "right.count": null, "third.count": null, "fourth.count": 1 },
      { "left.count": 1, "right.count": null, "third.count": null, "fourth.count": 1 },
      { "left.count": null, "right.count": null, "third.count": 1, "fourth.count": null },
    ]);

    const innerExplicit = await executePlan(
      {
        sources: makeSources(2, { countBy: "day" }),
        join: { left: "key", right: "key", kind: "inner" },
        sortBy: "key",
        descending: true,
        select: ["left.key", "right.count"],
      },
      check,
      async () => result([{ day: "A" }, { day: "B" }]),
    );
    expect(innerExplicit.rows).toEqual([
      { "left.key": "B", "right.count": 1 },
      { "left.key": "A", "right.count": 1 },
    ]);
  });

  it("separates cache entries by join kind and canonicalizes omitted inner and property order", async () => {
    expect(joinCacheKey(validateJoin(2, { left: "id", right: "id" }))).toEqual(
      joinCacheKey(validateJoin(2, { right: "id", left: "id", kind: "inner" })),
    );
    expect(joinCacheKey(validateJoin(2, { left: "id", right: "id", kind: "left" }))).not.toEqual(
      joinCacheKey(validateJoin(2, { left: "id", right: "id", kind: "full" })),
    );

    const a = result([
      { id: 1, score: 1 },
      { id: 2, score: 2 },
    ]);
    const b = result([
      { id: 1, score: 10 },
      { id: 3, score: 30 },
    ]);
    const sources = makeSources(2);
    const read = async (s: { requestId: string }) => (s.requestId === "req-0" ? a : b);
    const transform = "rows => rows.map(r => ({ l: r.left?.id ?? null, r: r.right?.id ?? null }))";

    const innerDefault = await executePlan(
      { sources, join: { left: "id", right: "id" }, transform },
      check,
      read,
    );
    expect(innerDefault.rows).toEqual([{ l: 1, r: 1 }]);
    expect(innerDefault.reused).toBeUndefined();

    const innerExplicit = await executePlan(
      { sources, join: { right: "id", left: "id", kind: "inner" }, transform },
      check,
      read,
    );
    expect(innerExplicit.rows).toEqual([{ l: 1, r: 1 }]);
    expect(innerExplicit.reused).toBe(true);

    const leftOut = await executePlan(
      { sources, join: { left: "id", right: "id", kind: "left" }, transform },
      check,
      read,
    );
    expect(leftOut.rows).toEqual([
      { l: 1, r: 1 },
      { l: 2, r: null },
    ]);
    expect(leftOut.reused).toBeUndefined();

    const fullOut = await executePlan(
      { sources, join: { left: "id", right: "id", kind: "full" }, transform },
      check,
      read,
    );
    expect(fullOut.rows).toEqual([
      { l: 1, r: 1 },
      { l: 2, r: null },
      { l: null, r: 3 },
    ]);
    expect(fullOut.reused).toBeUndefined();

    const fullAgain = await executePlan(
      { sources, join: { left: "id", right: "id", kind: "full" }, transform },
      check,
      read,
    );
    expect(fullAgain.reused).toBe(true);
    expect(fullAgain.rows).toEqual(fullOut.rows);
  });
});
