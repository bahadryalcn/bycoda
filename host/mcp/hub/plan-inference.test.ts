import { describe, expect, it } from "vitest";
import { formatSchemaAsTypeScript } from "../../conversation/tool-schema-signature";
import { inferOutputSchema } from "./plan-inference";
import { arrayPathHint, planTypes } from "./plan-types";

describe("inferOutputSchema", () => {
  it("infers primitive and nested JSON schemas without leaking sample literals", () => {
    expect(inferOutputSchema("sk-live-secret-token-12345")).toEqual({ type: "string" });
    expect(inferOutputSchema(987654321.5)).toEqual({ type: "number" });
    expect(inferOutputSchema(true)).toEqual({ type: "boolean" });
    expect(inferOutputSchema(null)).toEqual({ type: "null" });

    const sample = {
      secretToken: "ghp_superSecretValue999",
      count: 424242,
      active: true,
      note: null,
      tags: ["confidential-tag", "internal-only"],
      emptyList: [],
      emptyMap: {},
    };
    const schema = inferOutputSchema(sample);
    expect(schema).toEqual({
      type: "object",
      properties: {
        secretToken: { type: "string" },
        count: { type: "number" },
        active: { type: "boolean" },
        note: { type: "null" },
        tags: { type: "array", items: { type: "string" } },
        emptyList: { type: "array" },
        emptyMap: { type: "object" },
      },
      required: ["secretToken", "count", "active", "note", "tags", "emptyList", "emptyMap"],
    });

    const serialized = JSON.stringify(schema);
    for (const leaked of [
      "ghp_superSecretValue999",
      "424242",
      "confidential-tag",
      "internal-only",
      '"const"',
      '"enum"',
      '"default"',
      '"examples"',
    ]) {
      expect(serialized).not.toContain(leaked);
    }
  });

  it("returns undefined for non-JSON root values and hostile proxies", () => {
    class Custom {
      x = 1;
    }
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();

    for (const value of [
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      10n,
      Symbol("s"),
      () => {},
      new Date(),
      /abc/,
      new Map(),
      new Set(),
      new Uint8Array([1, 2]),
      new Error("boom"),
      new Custom(),
      // oxlint-disable-next-line no-new-wrappers -- verifying boxed primitives are rejected as non-JSON
      new String("secret"),
      // oxlint-disable-next-line no-new-wrappers -- verifying boxed primitives are rejected as non-JSON
      new Number(42),
      // oxlint-disable-next-line no-new-wrappers -- verifying boxed primitives are rejected as non-JSON
      new Boolean(true),
      proxy,
    ]) {
      expect(inferOutputSchema(value)).toBeUndefined();
    }
  });

  it("supports null-prototype plain objects and skips getters without invoking them", () => {
    const nullProto = Object.assign(Object.create(null), { id: 1, name: "ok" });
    expect(inferOutputSchema(nullProto)).toEqual({
      type: "object",
      properties: { id: { type: "number" }, name: { type: "string" } },
      required: ["id", "name"],
    });

    let getterInvoked = false;
    const withGetter: Record<string, unknown> = { id: 1, absent: undefined };
    Object.defineProperty(withGetter, "trap", {
      enumerable: true,
      get() {
        getterInvoked = true;
        throw new Error("getter must not run");
      },
    });
    expect(inferOutputSchema(withGetter)).toEqual({
      type: "object",
      properties: { id: { type: "number" } },
      required: ["id"],
      additionalProperties: true,
    });
    expect(getterInvoked).toBe(false);
  });

  it("rejects prototype keys without polluting Object.prototype", () => {
    const sample = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"evil":1}},"prototype":"bad","id":1,"nested":{"__proto__":{"x":1},"ok":"yes"}}',
    );
    const schema = inferOutputSchema(sample);

    expect(schema).toEqual({
      type: "object",
      properties: {
        id: { type: "number" },
        nested: {
          type: "object",
          properties: { ok: { type: "string" } },
          required: ["ok"],
        },
      },
      required: ["id", "nested"],
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).evil).toBeUndefined();
    const serialized = JSON.stringify(schema);
    expect(serialized).not.toContain("__proto__");
    expect(serialized).not.toContain("constructor");
    expect(serialized).not.toContain("prototype");

    const onlyProto = JSON.parse('{"__proto__":{"polluted":true}}');
    expect(inferOutputSchema(onlyProto)).toEqual({ type: "object" });

    // Non-mutator Object.prototype method names work safely as ordinary JSON keys.
    expect(inferOutputSchema({ toString: "safe", valueOf: 1, hasOwnProperty: true })).toEqual({
      type: "object",
      properties: {
        toString: { type: "string" },
        valueOf: { type: "number" },
        hasOwnProperty: { type: "boolean" },
      },
      required: ["toString", "valueOf", "hasOwnProperty"],
    });
  });

  it("rejects cyclic structures while allowing shared non-cyclic references", () => {
    const selfObj: Record<string, unknown> = { id: 1 };
    selfObj.self = selfObj;
    expect(inferOutputSchema(selfObj)).toBeUndefined();

    const a: Record<string, unknown> = { name: "a" };
    const b: Record<string, unknown> = { a };
    a.b = b;
    expect(inferOutputSchema(a)).toBeUndefined();

    const selfArr: unknown[] = [];
    selfArr.push(selfArr);
    expect(inferOutputSchema(selfArr)).toBeUndefined();

    const objInArr: Record<string, unknown> = {};
    objInArr.items = [objInArr];
    expect(inferOutputSchema(objInArr)).toBeUndefined();

    // Cycle closing right at the depth limit is still caught.
    const deepCycle: Record<string, unknown> = {};
    deepCycle.l1 = { l2: { l3: { l4: { l5: deepCycle } } } };
    expect(inferOutputSchema(deepCycle)).toBeUndefined();

    // Shared references without a cycle are valid.
    const shared = { id: 1, label: "ok" };
    expect(inferOutputSchema({ first: shared, second: shared })).toEqual({
      type: "object",
      properties: {
        first: {
          type: "object",
          properties: { id: { type: "number" }, label: { type: "string" } },
          required: ["id", "label"],
        },
        second: {
          type: "object",
          properties: { id: { type: "number" }, label: { type: "string" } },
          required: ["id", "label"],
        },
      },
      required: ["first", "second"],
    });
  });

  it("merges optional, nullable, nested, empty, and mixed fields across array samples", () => {
    const sample = [
      {
        id: 1,
        code: 100,
        assignee: "alice",
        note: "hello",
        meta: { role: "owner", team: "core" },
        tags: [],
        payload: { count: 1 },
      },
      {
        id: 2,
        code: "E200",
        assignee: null,
        meta: { role: "member" },
        tags: ["bug", "p1"],
        payload: null,
      },
      {
        id: 3,
        code: true,
        assignee: "bob",
        note: undefined,
        meta: { role: "guest" },
        tags: [],
        payload: [1, 2],
      },
    ];

    const schema = inferOutputSchema(sample);
    expect(schema).toEqual({
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "number" },
          code: { type: ["string", "number", "boolean"] },
          assignee: { type: ["string", "null"] },
          note: { type: "string" },
          meta: {
            type: "object",
            properties: {
              role: { type: "string" },
              team: { type: "string" },
            },
            required: ["role"],
          },
          tags: { type: "array", items: { type: "string" } },
          payload: {
            anyOf: [
              { type: "array", items: { type: "number" } },
              {
                type: "object",
                properties: { count: { type: "number" } },
                required: ["count"],
              },
              { type: "null" },
            ],
          },
        },
        required: ["id", "code", "assignee", "meta", "tags", "payload"],
      },
    });

    // Merging empty and non-empty objects makes fields optional in either order.
    expect(inferOutputSchema([{}, { a: 1 }])).toEqual({
      type: "array",
      items: { type: "object", properties: { a: { type: "number" } } },
    });
    expect(inferOutputSchema([{ a: 1 }, {}])).toEqual({
      type: "array",
      items: { type: "object", properties: { a: { type: "number" } } },
    });

    // Mixed primitive order is canonical regardless of sample order.
    expect(inferOutputSchema([null, 1, "x"])).toEqual(inferOutputSchema(["x", null, 1]));

    // Nested non-JSON values and sparse array holes degrade safely to unknown.
    expect(inferOutputSchema({ id: 1, bad: Number.NaN, at: new Date() })).toEqual({
      type: "object",
      properties: { id: { type: "number" }, bad: {}, at: {} },
      required: ["id", "bad", "at"],
    });
    const sparse: unknown[] = [];
    sparse[0] = "a";
    sparse[2] = "b";
    expect(inferOutputSchema(sparse)).toEqual({ type: "array" });
  });

  it("bounds depth, object fields, array inspection, unsafe keys, work, and byte size", () => {
    // Depth bound: 200 levels deep stops cleanly without stack overflow.
    let deep: Record<string, unknown> = { leaf: "secret" };
    for (let i = 0; i < 200; i++) deep = { next: deep };
    const deepSchema = inferOutputSchema(deep);
    expect(deepSchema).toEqual({
      type: "object",
      properties: {
        next: {
          type: "object",
          properties: {
            next: {
              type: "object",
              properties: {
                next: {
                  type: "object",
                  properties: {
                    next: {
                      type: "object",
                      properties: { next: { type: "object" } },
                      required: ["next"],
                    },
                  },
                  required: ["next"],
                },
              },
              required: ["next"],
            },
          },
          required: ["next"],
        },
      },
      required: ["next"],
    });

    // Depth bound for deeply nested arrays stops cleanly without stack overflow.
    let deepArray: unknown = "secret";
    for (let i = 0; i < 200; i++) deepArray = [deepArray];
    expect(inferOutputSchema(deepArray)).toEqual({
      type: "array",
      items: {
        type: "array",
        items: {
          type: "array",
          items: {
            type: "array",
            items: {
              type: "array",
              items: { type: "array" },
            },
          },
        },
      },
    });

    // Field bound: 100 keys capped at 32 with additionalProperties: true.
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 100; i++) wide[`k${i}`] = i;
    const wideSchema = inferOutputSchema(wide);
    expect(wideSchema?.additionalProperties).toBe(true);
    expect(Object.keys((wideSchema?.properties as Record<string, unknown>) ?? {})).toHaveLength(32);

    // Merged field bound across array elements.
    const wideRows = Array.from({ length: 10 }, (_, row) =>
      Object.fromEntries(Array.from({ length: 6 }, (_, col) => [`r${row}c${col}`, col])),
    );
    const wideRowsSchema = inferOutputSchema(wideRows);
    const wideItem = wideRowsSchema?.items as Record<string, unknown>;
    expect(wideItem.additionalProperties).toBe(true);
    expect(Object.keys(wideItem.properties as Record<string, unknown>)).toHaveLength(32);

    // Array bound: element beyond prefix cap is not scanned.
    const many = Array.from({ length: 5000 }, () => ({ id: 1 }));
    many[4999] = { id: 1, hiddenLater: "never-seen" } as { id: number };
    expect(inferOutputSchema(many)).toEqual({
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "number" } },
        required: ["id"],
      },
    });

    // Unsafe keys (empty, too long, control/bidi characters) are skipped.
    const unsafeKeys: Record<string, unknown> = {
      "": "empty",
      ["x".repeat(200)]: "too-long",
      "bad\nkey": "newline",
      "bidi\u202ekey": "bidi",
      safe: "ok",
    };
    expect(inferOutputSchema(unsafeKeys)).toEqual({
      type: "object",
      properties: { safe: { type: "string" } },
      required: ["safe"],
      additionalProperties: true,
    });

    // Exponential DAG bomb (2^30 paths) and large nested matrix finish within work & byte caps.
    let dag: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 30; i++) dag = { a: dag, b: dag };
    const dagSchema = inferOutputSchema(dag);
    expect(dagSchema).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(dagSchema))).toBeLessThanOrEqual(16 * 1024);

    // Large matrix hitting work budget mid-array preserves required fields from completed rows.
    const matrix = Array.from({ length: 32 }, (_, i) => {
      const row: Record<string, unknown> = { id: i, title: `row-${i}` };
      for (let j = 0; j < 20; j++) {
        row[`g${j}`] = { a: 1, b: "x", c: true };
      }
      return row;
    });
    const matrixSchema = inferOutputSchema(matrix);
    expect(matrixSchema).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(matrixSchema))).toBeLessThanOrEqual(16 * 1024);
    const matrixItem = matrixSchema?.items as Record<string, unknown>;
    expect(matrixItem.required).toContain("id");
    expect(matrixItem.required).toContain("title");

    // Byte size cap even with many maximum-length keys.
    const longKeyGroup = () =>
      Object.fromEntries(Array.from({ length: 20 }, (_, j) => [`${"k".repeat(115)}_${j}`, j]));
    const hugeSchemaInput = Object.fromEntries(
      Array.from({ length: 16 }, (_, i) => [`${"p".repeat(115)}_${i}`, longKeyGroup()]),
    );
    const boundedBytesSchema = inferOutputSchema(hugeSchemaInput);
    expect(boundedBytesSchema).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(boundedBytesSchema))).toBeLessThanOrEqual(16 * 1024);
  });

  it("integrates cleanly with formatSchemaAsTypeScript, planTypes, and arrayPathHint", () => {
    const schema = inferOutputSchema({
      items: [
        { id: 1, score: 10, title: "secret-a", tag: "urgent" },
        { id: 2, score: 20.5, title: "secret-b", tag: null, extra: true },
      ],
      nextCursor: "opaque-cursor-token",
    });

    expect(schema).toBeDefined();
    expect(formatSchemaAsTypeScript(schema)).toBe(
      "{ items: ({ id: number; score: number; title: string; tag: string | null; extra?: boolean })[]; nextCursor: string }",
    );
    expect(arrayPathHint(schema)).toContain('sources[0].path to "items"');

    const declarations = planTypes([
      { schemas: { outputSchema: schema }, path: "items", countBy: "title" },
    ]);
    expect(declarations).toContain("type Output = { items:");
    expect(declarations).toContain("type Row = {key:string;count:number};");
    expect(declarations).not.toContain("secret-a");
    expect(declarations).not.toContain("opaque-cursor-token");
  });
});
