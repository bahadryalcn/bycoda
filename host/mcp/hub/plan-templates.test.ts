import { describe, expect, it, vi } from "vitest";
import { executePlan } from "./execution-plan";
import { PlanTemplates } from "./plan-templates";

const sampleSource = {
  server: "github",
  tool: "list",
  arguments: { repo: "bycoda/app", token: "secret-value" },
  path: "items",
  requestId: "old-receipt-1",
};

const samplePlan = {
  sources: [sampleSource],
  cachedOnly: true,
  where: "row => row.open === true",
  select: ["title"],
  limit: 10,
};

const result = (structuredContent: Record<string, unknown>) => ({
  text: "",
  structuredContent,
  truncated: false,
  isError: false,
  omittedParts: 0,
});

describe("PlanTemplates", () => {
  it("saves, lists, loads, overwrites and removes templates synchronously", () => {
    const templates = new PlanTemplates();
    expect(templates.list("s1", "p1")).toEqual([]);
    expect(templates.remove("s1", "p1", "open-prs")).toBe(false);
    expect(() => templates.load("s1", "p1", "open-prs")).toThrow(/not found/);

    templates.save("s1", "p1", "z-report", samplePlan);
    templates.save("s1", "p1", "a.report_1", {
      sources: [{ server: "jira", tool: "search" }],
      limit: 5,
    });
    expect(templates.list("s1", "p1")).toEqual(["a.report_1", "z-report"]);

    templates.save("s1", "p1", "z-report", {
      sources: [{ server: "github", tool: "pulls" }],
      limit: 25,
    });
    const reloaded = templates.load("s1", "p1", "z-report");
    expect(reloaded.limit).toBe(25);
    expect((reloaded.sources as Record<string, unknown>[])[0].tool).toBe("pulls");

    expect(templates.remove("s1", "p1", "z-report")).toBe(true);
    expect(templates.remove("s1", "p1", "z-report")).toBe(false);
    expect(templates.list("s1", "p1")).toEqual(["a.report_1"]);
  });

  it("isolates templates by sessionId and projectId without delimiter collisions", () => {
    const templates = new PlanTemplates();
    templates.save("s1", "p1", "shared", samplePlan);
    templates.save("a:b", "c", "delim", { sources: [{ server: "s1", tool: "t1" }] });
    templates.save("a", "b:c", "delim", { sources: [{ server: "s2", tool: "t2" }] });
    templates.save("a\0b", "c", "nul", { sources: [{ server: "s3", tool: "t3" }] });
    templates.save("a", "b\0c", "nul", { sources: [{ server: "s4", tool: "t4" }] });

    expect(templates.list("s2", "p1")).toEqual([]);
    expect(templates.list("s1", "p2")).toEqual([]);
    expect(() => templates.load("s2", "p1", "shared")).toThrow(/not found/);
    expect(() => templates.load("s1", "p2", "shared")).toThrow(/not found/);
    expect(templates.remove("s2", "p1", "shared")).toBe(false);
    expect(templates.list("s1", "p1")).toEqual(["shared"]);

    expect(
      (templates.load("a:b", "c", "delim").sources as Record<string, unknown>[])[0].server,
    ).toBe("s1");
    expect(
      (templates.load("a", "b:c", "delim").sources as Record<string, unknown>[])[0].server,
    ).toBe("s2");
    expect(
      (templates.load("a\0b", "c", "nul").sources as Record<string, unknown>[])[0].server,
    ).toBe("s3");
    expect(
      (templates.load("a", "b\0c", "nul").sources as Record<string, unknown>[])[0].server,
    ).toBe("s4");

    for (const bad of [
      "",
      "   ",
      "x".repeat(257),
      null as unknown as string,
      123 as unknown as string,
    ]) {
      expect(() => templates.save(bad, "p1", "ok", samplePlan)).toThrow(/sessionId/);
      expect(() => templates.save("s1", bad, "ok", samplePlan)).toThrow(/projectId/);
      expect(() => templates.list(bad, "p1")).toThrow(/sessionId/);
      expect(() => templates.list("s1", bad)).toThrow(/projectId/);
    }
  });

  it("never persists or returns tool arguments, cachedOnly or old requestIds and regenerates requestIds on every load", () => {
    const templates = new PlanTemplates();
    const input = {
      sources: [
        {
          server: "github",
          tool: "list",
          arguments: { repo: "private/repo", nested: { token: "super-secret" } },
          path: "items",
          requestId: "receipt-left",
        },
        {
          server: "jira",
          tool: "issues",
          arguments: { project: "SEC", apiKey: "top-secret" },
          path: "issues",
          requestId: "receipt-right",
        },
      ],
      join: { kind: "left" as const, left: "id", right: "key" },
      cachedOnly: true,
      where: "row => row.left.open === true",
      select: ["left.title", "right.status"],
    };

    templates.save("s1", "p1", "joined", input);

    // Mutating caller input after save has no effect.
    input.sources[0].server = "mutated";
    input.select.push("left.extra");

    const first = templates.load("s1", "p1", "joined");
    const second = templates.load("s1", "p1", "joined");

    expect("cachedOnly" in first).toBe(false);
    expect("cachedOnly" in second).toBe(false);
    expect(first.select).toEqual(["left.title", "right.status"]);

    const firstSources = first.sources as Record<string, unknown>[];
    const secondSources = second.sources as Record<string, unknown>[];
    expect(firstSources).toHaveLength(2);
    expect(firstSources[0].server).toBe("github");
    expect(firstSources[0].arguments).toEqual({});
    expect(firstSources[1].arguments).toEqual({});
    expect(secondSources[0].arguments).toEqual({});
    expect(secondSources[1].arguments).toEqual({});

    const ids = [
      firstSources[0].requestId,
      firstSources[1].requestId,
      secondSources[0].requestId,
      secondSources[1].requestId,
    ];
    for (const id of ids) {
      expect(typeof id).toBe("string");
      expect(id).toMatch(/^[a-zA-Z0-9_-]{1,100}$/);
      expect(id).not.toBe("receipt-left");
      expect(id).not.toBe("receipt-right");
    }
    expect(new Set(ids).size).toBe(4);

    // Also strip cachedOnly: false.
    templates.save("s1", "p1", "no-cache-false", {
      sources: [{ server: "github", tool: "list" }],
      cachedOnly: false,
    });
    expect("cachedOnly" in templates.load("s1", "p1", "no-cache-false")).toBe(false);

    // Mutating loaded plan does not affect subsequent loads.
    (firstSources[0].arguments as Record<string, unknown>).injected = "leaked";
    firstSources[0].server = "tampered";
    (first.select as string[]).push("tampered");
    const third = templates.load("s1", "p1", "joined");
    const thirdSources = third.sources as Record<string, unknown>[];
    expect(thirdSources[0].arguments).toEqual({});
    expect(thirdSources[0].server).toBe("github");
    expect(third.select).toEqual(["left.title", "right.status"]);
  });

  it("loads into a valid executePlan input after parent injects arguments by source index", async () => {
    const templates = new PlanTemplates();
    templates.save("s1", "p1", "paged-count", {
      sources: [
        {
          server: "issues",
          tool: "list",
          arguments: { repo: "old/repo", page: 99 },
          requestId: "stale-id",
          path: "items",
          stream: true,
          countBy: "state",
          pagination: { mode: "page", pageSize: 2, totalPath: "total" },
        },
      ],
      cachedOnly: true,
      sortBy: "key",
    });

    const loaded = templates.load("s1", "p1", "paged-count");
    const sources = loaded.sources as Record<string, unknown>[];
    expect(sources[0].arguments).toEqual({});
    expect("cachedOnly" in loaded).toBe(false);

    // Parent router injects fresh user args by source index and revalidates via executePlan.
    sources[0].arguments = { repo: "new/repo", page: 1 };

    const seenCalls: { args: Record<string, unknown>; requestId: string; cachedOnly: boolean }[] =
      [];
    const output = await executePlan(
      loaded,
      async () => {},
      async (src, cachedOnly) => {
        seenCalls.push({ args: { ...src.arguments }, requestId: src.requestId, cachedOnly });
        return src.arguments.page === 1
          ? result({ items: [{ state: "open" }, { state: "closed" }], total: 3 })
          : result({ items: [{ state: "open" }], total: 3 });
      },
    );

    expect(output.rows).toEqual([
      { key: "closed", count: 1 },
      { key: "open", count: 2 },
    ]);
    expect(seenCalls).toHaveLength(2);
    expect(seenCalls[0].args).toEqual({ repo: "new/repo", page: 1 });
    expect(seenCalls[1].args).toEqual({ repo: "new/repo", page: 2 });
    expect(seenCalls[0].cachedOnly).toBe(false);
    expect(seenCalls[0].requestId).not.toBe("stale-id");
  });

  it("validates template names and blocks prototype tricks", () => {
    const templates = new PlanTemplates();

    for (const valid of ["a", "open-prs", "daily_issues", "report.v1", "A".repeat(64)]) {
      templates.save("s1", "p1", valid, { sources: [{ server: "gh", tool: "list" }] });
      expect(templates.load("s1", "p1", valid)).toBeDefined();
    }

    const invalidNames: unknown[] = [
      "",
      " ",
      " lead",
      "trail ",
      "__proto__",
      "prototype",
      "constructor",
      "toString",
      "valueOf",
      "hasOwnProperty",
      "isPrototypeOf",
      "../escape",
      ".hidden",
      "trailing.",
      "double..dot",
      "slash/name",
      "back\\slash",
      "_underscore",
      "-dash",
      "has space",
      "new\nline",
      "null\0byte",
      "a".repeat(65),
      null,
      undefined,
      42,
      {},
    ];

    for (const bad of invalidNames) {
      expect(() => templates.save("s1", "p1", bad as string, samplePlan)).toThrow(/name/);
      expect(() => templates.load("s1", "p1", bad as string)).toThrow(/name/);
      expect(() => templates.remove("s1", "p1", bad as string)).toThrow(/name/);
    }
  });

  it("rejects prototype tricks, accessors, non-plain objects and invalid plans without clobbering existing entries", () => {
    const templates = new PlanTemplates();
    templates.save("s1", "p1", "keep", samplePlan);

    // JSON.parse own __proto__ on root, source, arguments, reduce.initial
    const rootProto = JSON.parse(
      '{"__proto__":{"polluted":true},"sources":[{"server":"gh","tool":"list"}]}',
    );
    const sourceProto = JSON.parse(
      '{"sources":[{"server":"gh","tool":"list","__proto__":{"polluted":true}}]}',
    );
    const argsProto = JSON.parse(
      '{"sources":[{"server":"gh","tool":"list","arguments":{"__proto__":{"polluted":true}}}]}',
    );
    const constructorKey = {
      sources: [{ server: "gh", tool: "list", arguments: { constructor: { prototype: {} } } }],
    };

    // Inherited prototype properties
    const inheritedPlan = Object.create({ sources: [{ server: "gh", tool: "list" }] });

    // Getter property
    const getterPlan = {};
    Object.defineProperty(getterPlan, "sources", {
      enumerable: true,
      get() {
        return [{ server: "gh", tool: "list" }];
      },
    });

    // Symbol key
    const symbolPlan = {
      [Symbol("sneaky")]: 1,
      sources: [{ server: "gh", tool: "list" }],
    };

    // Circular object
    const circular: Record<string, unknown> = { sources: [{ server: "gh", tool: "list" }] };
    (circular.sources as Record<string, unknown>[])[0].arguments = circular;

    // Sparse array and array with extra property
    const sparseSources: unknown[] = [];
    sparseSources[1] = { server: "gh", tool: "list" };
    const extraPropSources = [{ server: "gh", tool: "list" }] as unknown[] & { extra?: number };
    extraPropSources.extra = 1;

    const badPlans: unknown[] = [
      null,
      "not-an-object",
      [],
      new Date(),
      rootProto,
      sourceProto,
      argsProto,
      constructorKey,
      inheritedPlan,
      getterPlan,
      symbolPlan,
      circular,
      { sources: sparseSources },
      { sources: extraPropSources },
      { sources: [{ server: "gh", tool: "list", path: "items.__proto__.x" }] },
      { sources: [{ server: "gh", tool: "list", path: "constructor" }] },
      { sources: [{ server: "gh", tool: "list" }], unknownField: true },
      { sources: [{ server: "gh", tool: "list", arguments: "not-a-record" }] },
      { sources: [{ server: "gh", tool: "list" }], where: "row => evil()" },
      {
        sources: [
          { server: "gh", tool: "list" },
          { server: "jira", tool: "list" },
        ],
      }, // missing join
      {
        sources: [{ server: "gh", tool: "list", format: "json", analysis: "ocr" }],
      },
      {
        sources: [{ server: "gh", tool: "list", stream: true }],
      }, // stream requires countBy or reduce
      {
        sources: [{ server: "gh", tool: "list" }],
        limit: Number.NaN,
      },
    ];

    for (const bad of badPlans) {
      expect(() => templates.save("s1", "p1", "keep", bad)).toThrow();
    }

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // Existing valid template must remain intact after failed overwrites.
    expect(templates.load("s1", "p1", "keep").limit).toBe(10);

    // Null-prototype plain objects with valid own data are accepted.
    const nullProtoSource = Object.assign(Object.create(null), { server: "gh", tool: "list" });
    const nullProtoPlan = Object.assign(Object.create(null), { sources: [nullProtoSource] });
    templates.save("s1", "p1", "null-proto", nullProtoPlan);
    expect(
      (templates.load("s1", "p1", "null-proto").sources as Record<string, unknown>[])[0].server,
    ).toBe("gh");
  });

  it("expires templates after TTL without extending TTL on load, and resets TTL on overwrite", () => {
    vi.useFakeTimers();
    try {
      const templates = new PlanTemplates({ ttlMs: 1_000 });
      templates.save("s1", "p1", "ephemeral", samplePlan);

      vi.advanceTimersByTime(600);
      expect(templates.load("s1", "p1", "ephemeral")).toBeDefined();

      // Load does not extend TTL; 400ms later total elapsed is 1000ms -> expired.
      vi.advanceTimersByTime(400);
      expect(templates.list("s1", "p1")).toEqual([]);
      expect(() => templates.load("s1", "p1", "ephemeral")).toThrow(/not found/);
      expect(templates.remove("s1", "p1", "ephemeral")).toBe(false);

      // Overwriting resets TTL.
      templates.save("s1", "p1", "refreshed", samplePlan);
      vi.advanceTimersByTime(700);
      templates.save("s1", "p1", "refreshed", samplePlan);
      vi.advanceTimersByTime(700);
      expect(templates.list("s1", "p1")).toEqual(["refreshed"]);
      vi.advanceTimersByTime(300);
      expect(templates.list("s1", "p1")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("enforces per-session LRU, cross-session LRU and byte limits", () => {
    let now = 0;
    const templates = new PlanTemplates({
      ttlMs: 10_000,
      maxPerSession: 2,
      maxSessions: 2,
      now: () => now,
    });
    const minPlan = { sources: [{ server: "gh", tool: "list" }] };

    // Per-session LRU: promote "a" via load so "b" is evicted when "c" is added.
    templates.save("s1", "p1", "a", minPlan);
    templates.save("s1", "p1", "b", minPlan);
    expect(templates.load("s1", "p1", "a")).toBeDefined();
    templates.save("s1", "p1", "c", minPlan);
    expect(templates.list("s1", "p1")).toEqual(["a", "c"]);

    // Cross-session LRU: promote s1 via load so s2 is evicted when s3 is added.
    templates.save("s2", "p1", "x", minPlan);
    expect(templates.load("s1", "p1", "a")).toBeDefined();
    templates.save("s3", "p1", "y", minPlan);
    expect(templates.list("s1", "p1")).toEqual(["a", "c"]);
    expect(templates.list("s2", "p1")).toEqual([]);
    expect(templates.list("s3", "p1")).toEqual(["y"]);

    // Expired scopes are purged before live scopes are evicted.
    now = 5_000;
    templates.save("s3", "p1", "fresh", minPlan);
    now = 10_000; // s1 expired, s3 ("fresh") still live
    templates.save("s4", "p1", "z", minPlan);
    expect(templates.list("s1", "p1")).toEqual([]);
    expect(templates.list("s3", "p1")).toEqual(["fresh"]);
    expect(templates.list("s4", "p1")).toEqual(["z"]);

    // Per-template and total byte caps.
    const small = new PlanTemplates({
      maxTemplateBytes: 120,
      maxTotalBytes: 140,
      maxPerSession: 10,
      maxSessions: 10,
    });
    const tiny = { sources: [{ server: "a", tool: "b" }] };
    const medium = { sources: [{ server: "a", tool: "b" }], where: "row => row.alpha === 12345" };
    const oversized = {
      sources: [{ server: "a", tool: "b" }],
      transform: `rows => rows.map(r => ({ v: "${"x".repeat(200)}" }))`,
    };

    small.save("s1", "p1", "one", medium);
    expect(() => small.save("s1", "p1", "one", oversized)).toThrow(/size limit/);
    expect(small.list("s1", "p1")).toEqual(["one"]);

    small.save("s2", "p1", "two", medium);
    // Total budget (140 bytes) evicts s1/one when s2/two would exceed it.
    expect(small.list("s1", "p1")).toEqual([]);
    expect(small.list("s2", "p1")).toEqual(["two"]);

    // Same-scope overwrite/add under total byte budget evicts oldest within the same scope.
    small.save("s2", "p1", "three", medium);
    expect(small.list("s2", "p1")).toEqual(["three"]);

    // Single-slot boundary (maxSessions=1, maxPerSession=1).
    const single = new PlanTemplates({ maxSessions: 1, maxPerSession: 1 });
    single.save("s1", "p1", "first", tiny);
    single.save("s1", "p1", "second", tiny);
    expect(single.list("s1", "p1")).toEqual(["second"]);
    single.save("s2", "p1", "other", tiny);
    expect(single.list("s1", "p1")).toEqual([]);
    expect(single.list("s2", "p1")).toEqual(["other"]);
  });
});
