import { createHash } from "node:crypto";
import { z } from "zod";
import { assertDepth, canonicalJson, checkArguments } from "./plan-arguments";
import { planInputs } from "./plan-cache";
import type { Row } from "./plan-filter";
import { MAX_PLAN_SOURCES } from "./plan-join";
import { pageOf } from "./plan-stream";
import { assertCompleteSinglePage, paginator } from "./plan-pagination";
import { checkProgram, MissingRowFields, runProgramWorker } from "./plan-transform";
import { planTypes, singleRowArray, type PlanSchemas } from "./plan-types";
import type { PlanSource } from "./execution-plan";
import type { CallResult } from "./tool-results";

const MAX_ARGUMENT_BYTES = 16384;
const MAX_CALL_BYTES = 524288;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;

const requestId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const read = z.strictObject({
  server: z.string().min(1).max(100),
  tool: z.string().min(1).max(2100),
  fixedArguments: z.record(z.string(), z.unknown()).optional(),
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
        "Synchronous TypeScript (mcp: Mcp, input: Record<string, unknown>) => Result. No async/await. mcp.<name>(args) returns the typed Row[] at path directly, without an items wrapper. Call each read once into a variable, compute locally and return only the answer; skip shape checks. Example: mcp => mcp.issues({state:'open'}).length",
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
    inferRowPath: z.boolean().optional(),
    allowImplicitAny: z.boolean().optional(),
    maxCalls: z.number().int().min(1).max(64).optional().describe("Default 16."),
  })
  .describe("Instead of sources: call declared reads from TypeScript with computed arguments.");
export type PlanProgram = z.infer<typeof programSchema>;

type Check = (source: PlanSource, needsTypes: boolean) => Promise<void | PlanSchemas>;
type Read = (source: PlanSource, cachedOnly: boolean, signal: AbortSignal) => Promise<CallResult>;

/** Declarations for `Mcp`: one namespace per read with Input, Output, Selected and Row. */
export function programTypes(
  reads: [
    string,
    Pick<PlanSource, "path" | "format"> & { fixedArguments?: Record<string, unknown> },
  ][],
  schemas: (void | PlanSchemas)[],
  allowImplicitAny = false,
) {
  const spaces = reads.map(([alias, { path, format }], i) => {
    let decls = planTypes([{ schemas: schemas[i], path, format }]).replace(
      /^type /gm,
      "export type ",
    );
    if (
      allowImplicitAny &&
      (!format || format === "json") &&
      /^export type Output = unknown;$/m.test(decls)
    ) {
      decls = decls.replace(/^export type Row = .+$/m, "export type Row = any;");
    }
    return "export namespace " + alias + " {\n" + decls + "\n}";
  });
  // The worker maps omitted arguments to {}. Only permit that for compatible schemas.
  const members = reads.map(([alias, spec]) => {
    const input = `Reads.${alias}.Input`;
    if (spec.fixedArguments)
      return `readonly ${alias}: (args?: Record<string, never> | (${input} & Record<string, unknown>)) => Reads.${alias}.Row[];`;
    const args = `${input} & Record<string, unknown>`;
    return `readonly ${alias}: (...args: {} extends ${input} ? [args?: ${args}] : [args: ${args}]) => Reads.${alias}.Row[];`;
  });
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

/** Place actionable program hints before the raw TypeScript message so truncation never hides them. */
function insertProgramHint(message: string, hint: string) {
  const detail = message.indexOf(" Property '");
  if (detail !== -1) return message.slice(0, detail) + " " + hint + message.slice(detail);
  const prefix = /^TypeScript TS\d+:\s+(?:program:\d+:\d+\s+)?/.exec(message);
  if (prefix) return prefix[0] + hint + " " + message.slice(prefix[0].length);
  return message + " " + hint;
}

export async function runProgram(
  program: PlanProgram,
  check: Check,
  fetchPage: Read,
  options: {
    cachedOnly: boolean;
    deadline: number;
    signal: AbortSignal;
    onCall?: (rows: number, bytes: number, alias: string) => void;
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
  const fixed = reads.map(([, spec], i) => {
    if (!spec.fixedArguments) return undefined;
    assertDepth(spec.fixedArguments);
    const json = canonicalJson(spec.fixedArguments);
    if (Buffer.byteLength(json) > MAX_ARGUMENT_BYTES)
      throw new Error("MCP program call arguments exceed 16 KiB.");
    checkArguments(schemas[i]?.inputSchema, spec.fixedArguments);
    return json;
  });
  async function validateProgram() {
    try {
      await checkProgram(
        program.code,
        programTypes(reads, schemas, program.allowImplicitAny),
        signal,
        program.allowImplicitAny,
      );
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      // Recheck once before any dispatch. Valid root programs are never rewritten.
      if (program.inferRowPath && error instanceof MissingRowFields) {
        let changed = false;
        for (const [alias, field] of error.fields) {
          const i = reads.findIndex(([name]) => name === alias);
          if (i < 0) continue;
          const spec = reads[i][1];
          if (spec.path || (spec.format && spec.format !== "json")) continue;
          const path = singleRowArray(schemas[i]?.outputSchema, field);
          if (!path) continue;
          reads[i] = [alias, { ...spec, path }];
          changed = true;
        }
        if (changed)
          return checkProgram(
            program.code,
            programTypes(reads, schemas, program.allowImplicitAny),
            signal,
            program.allowImplicitAny,
          );
      }
      if (
        (!error.message.includes("TS2339") && !error.message.includes("TS2345")) ||
        error.message.includes("on type 'Mcp'")
      )
        throw error;
      const paths = reads.flatMap(([alias, spec], i) => {
        if (spec.path || (spec.format && spec.format !== "json")) return [];
        const path = singleRowArray(schemas[i]?.outputSchema);
        return path ? [alias + ".path=" + JSON.stringify(path)] : [];
      });
      if (paths.length) {
        error.message = insertProgramHint(
          error.message,
          "For nested rows set " + paths.join(", ") + ".",
        );
      }
      throw error;
    }
  }
  await validateProgram();
  const declared = new Map(reads.map(([alias, spec], i) => [alias, { spec, i }]));
  const maxCalls = program.maxCalls ?? 16;
  let calls = 0;
  function takeCall() {
    if (++calls > maxCalls) throw new Error(`MCP program exceeds ${maxCalls} calls.`);
  }
  let total = 0;
  // Identical calls in this run share one read. The memo dies with the run, so a
  // later execution never sees these rows, and the program already holds them.
  const replies = new Map<string, Promise<{ reply: string; bytes: number }>>();
  const readOnce = async (alias: string, spec: z.infer<typeof read>, canonical: string) => {
    const source = sourceOf(
      spec,
      JSON.parse(canonical),
      programRequestId(program.requestId, spec, canonical),
    );
    const entry = declared.get(alias)!;
    const schema = schemas[entry.i]?.inputSchema as
      | { properties?: Record<string, unknown> }
      | undefined;
    const canFollow =
      !!schema?.properties && Object.hasOwn(schema.properties, "cursor") && spec.format !== "text";
    const nextPage = canFollow
      ? paginator(source, { maxPages: maxCalls, maxRows: 10000 })
      : undefined;
    const rows: Row[] = [];
    let current: PlanSource = source;
    let bytesSeen = 2;
    for (;;) {
      signal.throwIfAborted();
      const readId = planInputs.beginRead();
      let result: CallResult;
      let full: string | undefined;
      try {
        result = await fetchPage(current, cachedOnly, signal);
        signal.throwIfAborted();
        if (result.truncated && !result.structuredContent) full = planInputs.take(result, readId);
      } finally {
        planInputs.endRead();
      }
      const parsed = pageOf(result, source, full);
      const count = parsed.rows.length;
      const pageBytes = Buffer.byteLength(JSON.stringify(parsed.rows));
      // Count array brackets once and a comma between non-empty pages.
      bytesSeen += pageBytes - 2 + (count && rows.length ? 1 : 0);
      rows.push(...parsed.rows);
      if (rows.length > 10000 || bytesSeen > MAX_CALL_BYTES)
        throw new Error(
          "MCP program read exceeds 512 KiB or 10000 rows. Narrow its arguments or path.",
        );
      options.onCall?.(count, pageBytes, alias);
      if (!nextPage) {
        assertCompleteSinglePage(parsed.root, count, parsed.envelope);
        break;
      }
      const next = nextPage(parsed.root, count, parsed.envelope);
      if (!next) break;
      if (rows.length >= 10000) throw new Error("MCP program read exceeds 10000 rows.");
      takeCall();
      checkArguments(schema, next.arguments);
      const nextCanonical = canonicalJson(next.arguments);
      if (Buffer.byteLength(nextCanonical) > MAX_ARGUMENT_BYTES)
        throw new Error("MCP program call arguments exceed 16 KiB.");
      // Explicit and automatic cursor reads share the same receipt fingerprint.
      current = sourceOf(
        spec,
        JSON.parse(nextCanonical),
        programRequestId(program.requestId, spec, nextCanonical),
      );
    }
    const reply = JSON.stringify(rows);
    const bytes = Buffer.byteLength(reply);
    if (bytes > MAX_CALL_BYTES)
      throw new Error("MCP program read exceeds 512 KiB. Narrow its arguments or path.");
    return { reply, bytes };
  };
  return await runProgramWorker(
    program.code,
    reads.map(([alias]) => alias),
    async (alias, json) => {
      signal.throwIfAborted();
      takeCall();
      const entry = declared.get(alias);
      if (!entry) throw new Error("MCP program called an undeclared read.");
      if (Buffer.byteLength(json) > MAX_ARGUMENT_BYTES)
        throw new Error("MCP program call arguments exceed 16 KiB.");
      const parsed: unknown = JSON.parse(json);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("MCP program call arguments must be a JSON object.");
      assertDepth(parsed);
      const supplied = canonicalJson(parsed);
      const bound = fixed[entry.i];
      if (bound !== undefined && supplied !== "{}" && supplied !== bound)
        throw new Error("Conflicting read arguments. Pass filters in one place only.");
      if (bound === undefined) checkArguments(schemas[entry.i]?.inputSchema, parsed);
      const canonical = bound ?? supplied;
      const key = alias + "\n" + canonical;
      let pending = replies.get(key);
      if (!pending) {
        pending = readOnce(alias, entry.spec, canonical);
        replies.set(key, pending);
      }
      const { reply, bytes } = await pending;
      signal.throwIfAborted();
      // Shared replies still count toward this run's call and byte caps.
      total += bytes;
      if (total > MAX_TOTAL_BYTES) throw new Error("MCP program reads exceed 2 MiB in total.");
      return reply;
    },
    options.deadline,
    signal,
    inputJson,
  );
}
