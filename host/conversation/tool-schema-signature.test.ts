import { describe, expect, it } from "vitest";
import {
  extractSchemaPropertyNames,
  formatSchemaAsTypeScript,
  formatToolSignature,
} from "./tool-schema-signature";

describe("tool-schema-signature", () => {
  it("formats common JSON Schema constructs into compact TypeScript types", () => {
    const schema = {
      type: "object",
      required: ["owner", "repo"],
      properties: {
        owner: { type: "string" },
        repo: { type: "string" },
        state: { enum: ["open", "closed", "all"] },
        labels: { type: "array", items: { type: "string" } },
        "per-page": { type: "integer" },
        draft: { type: ["boolean", "null"] },
      },
      additionalProperties: false,
    };
    expect(formatToolSignature("list_prs", schema)).toBe(
      'list_prs(input: { owner: string; repo: string; state?: "open" | "closed" | "all"; labels?: string[]; "per-page"?: number; draft?: boolean | null })',
    );
  });

  it("distinguishes empty closed objects from optional or unspecified schemas", () => {
    expect(
      formatToolSignature("ping", { type: "object", properties: {}, additionalProperties: false }),
    ).toBe("ping()");
    expect(
      formatToolSignature("list", {
        type: "object",
        properties: { limit: { type: "integer" } },
      }),
    ).toBe("list(input?: { limit?: number })");
    expect(formatToolSignature("mystery", {})).toBe("mystery(input?: Record<string, unknown>)");
  });

  it("handles tuples, unions, intersections, const literals, and additionalProperties", () => {
    expect(
      formatSchemaAsTypeScript({
        anyOf: [
          { const: "auto" },
          { type: "array", prefixItems: [{ type: "number" }, { type: "number" }] },
        ],
      }),
    ).toBe('"auto" | [number, number]');
    expect(
      formatSchemaAsTypeScript({
        allOf: [
          { type: "object", required: ["id"], properties: { id: { type: "string" } } },
          {
            type: "object",
            properties: { meta: { type: "object", additionalProperties: { type: "string" } } },
          },
        ],
      }),
    ).toBe("{ id: string } & { meta?: Record<string, string> }");
    expect(
      formatSchemaAsTypeScript({
        type: "array",
        items: { oneOf: [{ type: "string" }, { type: "number" }] },
      }),
    ).toBe("(string | number)[]");
  });

  it("resolves local $ref definitions and guards against cycles", () => {
    const schema = {
      $defs: {
        Node: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string" },
            child: { $ref: "#/$defs/Node" },
          },
        },
      },
      $ref: "#/$defs/Node",
    };
    expect(formatSchemaAsTypeScript(schema)).toBe("{ name: string; child?: Node }");
  });

  it("renders sanitized property descriptions and respects truncation bounds", () => {
    const schema = {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Search text /* with */ newlines\nand spaces" },
        mode: { enum: ["a", "b", "c", "d", "e"] },
      },
    };
    const detailed = formatToolSignature("search", schema, {
      includeDescriptions: true,
      maxEnumValues: 3,
    });
    expect(detailed).toContain("/** Search text /* with * / newlines and spaces */");
    expect(detailed).toContain('mode?: "a" | "b" | "c" /* +2 more */');
    const truncated = formatToolSignature("search", schema, { maxChars: 24 });
    expect(truncated).toHaveLength(24);
    expect(truncated.endsWith("...")).toBe(true);
    expect(truncated).not.toContain("…");
  });

  it("bounds $ref DAG fan-out, combinator branches, tuples, and closes truncated comments", () => {
    // 3-level DAG fan-out: without a visit budget this would trigger exponential recursion.
    const wideBranches = Array.from({ length: 40 }, () => ({ $ref: "#/$defs/Mid" }));
    const dagSchema = {
      $defs: {
        Leaf: { type: "object", properties: { value: { type: "string" } } },
        Mid: { anyOf: Array.from({ length: 40 }, () => ({ $ref: "#/$defs/Leaf" })) },
      },
      anyOf: wideBranches,
    };
    const dagText = formatSchemaAsTypeScript(dagSchema, { maxBranches: 4, maxVisits: 20 });
    expect(dagText).toContain("/* +36 more */");

    const hugeTuple = {
      type: "array",
      prefixItems: Array.from({ length: 50 }, () => ({ type: "string" })),
    };
    expect(formatSchemaAsTypeScript(hugeTuple, { maxBranches: 3 })).toBe(
      "[string, string, string, /* +47 more */]",
    );

    // Truncating mid-JSDoc closes the comment so subsequent declarations remain uncommented.
    const longDescSchema = {
      type: "object",
      required: ["a"],
      properties: {
        a: { type: "string", description: "Very long description ".repeat(10) },
      },
    };
    const cut = formatToolSignature("fn", longDescSchema, {
      includeDescriptions: true,
      maxChars: 42,
    });
    expect(cut.length).toBeLessThanOrEqual(42);
    expect(cut.lastIndexOf("*/")).toBeGreaterThan(cut.lastIndexOf("/*"));
  });

  it("sanitizes untrusted tool names and handles root $ref required + sibling properties", () => {
    expect(
      formatToolSignature("bad\n// injected\r\tname", {
        type: "object",
        properties: {},
        additionalProperties: false,
      }),
    ).toBe("bad // injected name()");
    expect(
      formatToolSignature("withRootRef", {
        $defs: {
          Args: {
            type: "object",
            required: ["id"],
            properties: { id: { type: "string" } },
          },
        },
        $ref: "#/$defs/Args",
      }),
    ).toBe("withRootRef(input: { id: string })");
    expect(
      formatToolSignature("closedWithRequired", {
        type: "object",
        properties: {},
        required: ["x"],
        additionalProperties: false,
      }),
    ).toBe("closedWithRequired(input: {})");
    expect(
      formatSchemaAsTypeScript({
        type: "object",
        required: ["base"],
        properties: { base: { type: "string" } },
        oneOf: [
          { type: "object", properties: { a: { type: "number" } } },
          { type: "object", properties: { b: { type: "boolean" } } },
        ],
      }),
    ).toBe("{ base: string } & ({ a?: number } | { b?: boolean })");
  });

  it("extracts top-level property names across direct definitions, refs, and combinators", () => {
    const schema = {
      $defs: {
        Paging: {
          type: "object",
          properties: { cursor: { type: "string" }, limit: { type: "integer" } },
        },
      },
      allOf: [
        { $ref: "#/$defs/Paging" },
        {
          type: "object",
          properties: { repository: { type: "string" }, milestone: { type: "string" } },
        },
      ],
    };
    expect(extractSchemaPropertyNames(schema)).toEqual([
      "cursor",
      "limit",
      "repository",
      "milestone",
    ]);
    expect(extractSchemaPropertyNames(null)).toEqual([]);
    // Pathological empty allOf list stops at visit cap.
    const emptyBranches = { allOf: Array.from({ length: 5000 }, () => ({})) };
    expect(extractSchemaPropertyNames(emptyBranches)).toEqual([]);
  });

  it("renders up to 24 union branches and 32 enum literals by default without hiding entries", () => {
    const branches = Array.from({ length: 20 }, (_, i) => ({
      type: "object",
      required: ["type"],
      properties: { type: { const: `action${i}` }, target: { type: "string" } },
    }));
    const unionText = formatSchemaAsTypeScript({ oneOf: branches });
    expect(unionText).toContain('"action0"');
    expect(unionText).toContain('"action19"');
    expect(unionText).not.toContain("/* +");

    const enumText = formatSchemaAsTypeScript({
      enum: Array.from({ length: 26 }, (_, i) => `view${i}`),
    });
    expect(enumText).toContain('"view0"');
    expect(enumText).toContain('"view25"');
    expect(enumText).not.toContain("/* +");
  });
});
