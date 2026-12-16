import { createHash } from "node:crypto";
import { z } from "zod";
import { assertDepth, canonicalJson, checkArguments } from "./plan-arguments";
import { planInputs } from "./plan-cache";
import type { Row } from "./plan-filter";
import { MAX_PLAN_SOURCES } from "./plan-join";
import { sourceRows } from "./plan-stream";
import { checkProgram, runProgramWorker } from "./plan-transform";
import { planTypes, type PlanSchemas } from "./plan-types";
import type { PlanSource } from "./execution-plan";
import type { CallResult } from "./tool-results";

const MAX_ARGUMENT_BYTES = 16384;
const MAX_CALL_BYTES = 524288;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;

const requestId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const read = z.strictObject({
  server: z.string().min(1).max(100),
  tool: z.string().min(1).max(200),
  path: z
    .string()
    .max(128)
    .regex(/^[\w-]+(?:\.[\w-]+){0,7}$/)
    .optional()
    .describe("Array path. Omit for root."),
  format: z.enum(["json", "text", "values"]).optional(),
  timeoutSeconds: z.number().int().min(1).max(110).optional(),
});

export const programSchema = z
  .strictObject({
    code: z
      .string()
      .min(1)
      .max(16384)
      .describe(
        "Isolated sync TypeScript (mcp: Mcp, input: Record<string, unknown>) => Result. mcp.<name>(args) runs one checked read and returns its typed Row[]. Example: mcp => mcp.issues({state:'open'}).map(i => ({id:i.id}))",
      ),
    arguments: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("JSON data passed to the program as its second parameter."),
    reads: z
      .record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/), read)
      .describe("Trusted read-only tools the program may call, by name."),
    requestId: requestId.describe(
      "Base read ID. Each call derives its own from this and its arguments; change it for fresh reads.",
    ),
    maxCalls: z.number().int().min(1).max(64).optional().describe("Default 16."),
  })
  .describe("Instead of sources: call declared reads from TypeScript with computed arguments.");
export type PlanProgram = z.infer<typeof programSchema>;

type Check = (source: PlanSource, needsTypes: boolean) => Promise<void | PlanSchemas>;
type Read = (source: PlanSource, cachedOnly: boolean, signal: AbortSignal) => Promise<CallResult>;

/** Declarations for `Mcp`: one namespace per read with Input, Output, Selected and Row. */
export function programTypes(
  reads: [string, Pick<PlanSource, "path" | "format">][],
  schemas: (void | PlanSchemas)[],
) {
  const spaces = reads.map(
    ([alias, { path, format }], i) =>
      "export namespace " +
      alias +
      " {\n" +
      planTypes([{ schemas: schemas[i], path, format }]).replace(/^type /gm, "export type ") +
      "\n}",
  );
  const members = reads.map(
    ([alias]) =>
      "readonly " +
      alias +
      ": (args: Reads." +
      alias +
      ".Input & Record<string, unknown>) => Reads." +
      alias +
      ".Row[];",
  );
  return (
    "declare namespace Reads {\n" +
    spaces.join("\n") +
    "\n}\ntype Mcp = {\n" +
    members.join("\n") +
    "\n};"
  );
}

/** Stable per base ID, read and canonical arguments, so a reused ID never names another call. */
export function programRequestId(
  base: string,
  spec: z.infer<typeof read>,
  canonicalArguments: string,
) {
  return (
    "p-" +
    createHash("sha256")
      .update(
        JSON.stringify([
          base,
          spec.server,
          spec.tool,
          canonicalArguments,
          spec.timeoutSeconds ?? null,
        ]),
      )
      .digest("hex")
      .slice(0, 48)
  );
}

export async function runProgram(
  program: PlanProgram,
  check: Check,
  fetchPage: Read,
  options: {
    cachedOnly: boolean;
    deadline: number;
    signal: AbortSignal;
    onCall?: (rows: number, bytes: number) => void;
  },
): Promise<Row[]> {
  const { signal, cachedOnly } = options;
  const input = program.arguments ?? {};
  assertDepth(input);
  const inputJson = JSON.stringify(input);
  if (Buffer.byteLength(inputJson) > MAX_ARGUMENT_BYTES)
    throw new Error("MCP program input exceeds 16 KiB.");
  const reads = Object.entries(program.reads);
  if (!reads.length || reads.length > MAX_PLAN_SOURCES)
    throw new Error(`Declare 1 to ${MAX_PLAN_SOURCES} program reads.`);
  const sourceOf = (spec: z.infer<typeof read>, args: Record<string, unknown>, id: string) => ({
    server: spec.server,
    tool: spec.tool,
    arguments: args,
    requestId: id,
    ...(spec.path ? { path: spec.path } : {}),
    ...(spec.format ? { format: spec.format } : {}),
    ...(spec.timeoutSeconds ? { timeoutSeconds: spec.timeoutSeconds } : {}),
  });
  // Authorization and trusted read-only classification come first, before any code runs.
  const schemas = await Promise.all(
    reads.map(([, spec]) => check(sourceOf(spec, {}, program.requestId), true)),
  );
  signal.throwIfAborted();
  await checkProgram(program.code, programTypes(reads, schemas), signal);
  const declared = new Map(reads.map(([alias, spec], i) => [alias, { spec, i }]));
  const maxCalls = program.maxCalls ?? 16;
  let calls = 0;
  let total = 0;
  return await runProgramWorker(
    program.code,
    reads.map(([alias]) => alias),
    async (alias, json) => {
      signal.throwIfAborted();
      if (++calls > maxCalls) throw new Error(`MCP program exceeds ${maxCalls} calls.`);
      const entry = declared.get(alias);
      if (!entry) throw new Error("MCP program called an undeclared read.");
      if (Buffer.byteLength(json) > MAX_ARGUMENT_BYTES)
        throw new Error("MCP program call arguments exceed 16 KiB.");
      const parsed: unknown = JSON.parse(json);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("MCP program call arguments must be a JSON object.");
      assertDepth(parsed);
      checkArguments(schemas[entry.i]?.inputSchema, parsed);
      const canonical = canonicalJson(parsed);
      const source = sourceOf(
        entry.spec,
        JSON.parse(canonical),
        programRequestId(program.requestId, entry.spec, canonical),
      );
      const readId = planInputs.beginRead();
      let result: CallResult;
      let full: string | undefined;
      try {
        result = await fetchPage(source, cachedOnly, signal);
        signal.throwIfAborted();
        if (result.truncated && !result.structuredContent) full = planInputs.take(result, readId);
      } finally {
        planInputs.endRead();
      }
      const rows = await sourceRows(
        source,
        result,
        async () => {
          throw new Error("MCP program reads do not stream.");
        },
        signal,
        { takePage: () => full },
      );
      const reply = JSON.stringify(rows);
      const bytes = Buffer.byteLength(reply);
      if (bytes > MAX_CALL_BYTES)
        throw new Error("MCP program read exceeds 512 KiB. Narrow its arguments or path.");
      total += bytes;
      if (total > MAX_TOTAL_BYTES) throw new Error("MCP program reads exceed 2 MiB in total.");
      options.onCall?.(rows.length, bytes);
      return reply;
    },
    options.deadline,
    signal,
    inputJson,
  );
}
