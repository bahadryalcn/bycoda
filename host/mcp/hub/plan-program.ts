import { createHash } from "node:crypto";
import { z } from "zod";
import { argumentHint, assertDepth, canonicalJson, checkArguments } from "./plan-arguments";
import { planInputs } from "./plan-cache";
import { field, type Row } from "./plan-filter";
import { MAX_PLAN_SOURCES } from "./plan-join";
import { acceptsCursor, failureNote, MAX_READ_BYTES, pageOf } from "./plan-stream";
import {
  autoPager,
  codeUses,
  envelopePath,
  fullPageNote,
  hasNextPage,
  readsEveryRow,
  withFullPages,
} from "./plan-autopage";
import { prefetchCalls } from "./plan-prefetch";
import { Lookahead } from "./plan-lookahead";
import { assertCompleteSinglePage, isPartialPage, paginator } from "./plan-pagination";
import { hasPosition, looseNext, ONE_PAGE_NOTE } from "./plan-reply";
import { checkProgram, MissingRowFields, runProgramWorker } from "./plan-transform";
import { planTypes, singleRowArray, type PlanSchemas } from "./plan-types";
import type { PlanSource } from "./execution-plan";
import type { CallResult } from "./tool-results";

const MAX_ARGUMENT_BYTES = 16384;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;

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
/** A read started ahead turned out to have more pages. */
class UnfinishedGuess extends Error {}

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

/**
 * Whether a field is null, absent beside rows that have it, or never seen. The search covers every
 * object of the rows, because the check knows the name of the field but not its place.
 */
function lacksField(rows: unknown, name: string) {
  let seen = false;
  let lacking = false;
  const visit = (value: unknown) => {
    if (lacking || !value || typeof value !== "object") return;
    const items = Object.values(value);
    if (Array.isArray(value)) {
      const objects = items.filter((item) => item && typeof item === "object");
      const having = objects.filter((item) => Object.hasOwn(item, name)).length;
      if (having && having < items.length) lacking = true;
    } else if (Object.hasOwn(value, name)) {
      seen = true;
      if ((value as Row)[name] == null) lacking = true;
    }
    for (const item of items) visit(item);
  };
  visit(rows);
  return lacking || !seen;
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
    onNote?: (note: string) => void;
    /** Whether each finished read is known to hold every row its arguments select. */
    onRead?: (complete: boolean) => void;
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
      return await checkProgram(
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
        if (changed) {
          try {
            return await checkProgram(
              program.code,
              programTypes(reads, schemas, program.allowImplicitAny),
              signal,
              program.allowImplicitAny,
            );
          } catch (retry) {
            // Code for both shapes, such as `r.coins ? r.coins : r`, still names the list.
            const wrapper = reads.find(
              ([, { path }]) =>
                path && retry instanceof Error && retry.message.includes(`Property '${path}'`),
            );
            if (wrapper && retry instanceof Error)
              retry.message = insertProgramHint(
                retry.message,
                `Code already gets the rows of .${wrapper[1].path} as one array. Remove that field.`,
              );
            throw retry;
          }
        }
      }
      if (!/TS(?:2339|2551|2345)/.test(error.message) || error.message.includes("on type 'Mcp'"))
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
  const nullable = await validateProgram();
  const declared = new Map(reads.map(([alias, spec], i) => [alias, { spec, i }]));
  const maxCalls = program.maxCalls ?? 16;
  let calls = 0;
  function takeCall() {
    if (++calls > maxCalls) throw new Error(`MCP program exceeds ${maxCalls} calls.`);
  }
  let total = 0;
  // Identical calls in this run share one read. The memo dies with the run, so a
  // later execution never sees these rows, and the program already holds them.
  type Reply = {
    reply: string;
    bytes: number;
    rows: Row[];
    pages: [number, number][];
    complete: boolean;
  };
  const replies = new Map<string, Promise<Reply>>();
  const rowsRead: Row[] = [];
  const lookahead = new Lookahead();
  /**
   * `guess` reads one page only. A `deferred` read leaves the statistics to the call that claims it.
   */
  const readOnce = async (
    alias: string,
    spec: z.infer<typeof read>,
    canonical: string,
    guess = false,
    deferred = guess,
  ): Promise<Reply> => {
    const counted: [number, number][] = [];
    const entry = declared.get(alias)!;
    const schema = schemas[entry.i]?.inputSchema;
    const sourceFor = (json: string) =>
      sourceOf(spec, JSON.parse(json), programRequestId(program.requestId, spec, json));
    const enlarged =
      program.inferRowPath && !spec.format
        ? canonicalJson(withFullPages(schema, JSON.parse(canonical)))
        : canonical;
    let source = sourceFor(enlarged);
    const onePage = hasPosition(source.arguments);
    let nextPage: ReturnType<typeof paginator> | undefined;
    let auto: ReturnType<typeof autoPager>;
    let selected: PlanSource = source;
    let pages = 0;
    let complete = false;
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
        // The Host chose the larger page, so its failure must not fail the caller's read.
        if (result.isError && !pages && enlarged !== canonical) {
          source = selected = current = sourceFor(canonical);
          result = await fetchPage(current, cachedOnly, signal);
        }
        // The earlier pages prove the query valid, so one retry can save the whole read.
        if (result.isError && rows.length) result = await fetchPage(current, cachedOnly, signal);
        signal.throwIfAborted();
        if (result.truncated && !result.structuredContent) full = planInputs.take(result, readId);
      } finally {
        planInputs.endRead();
      }
      let parsed: ReturnType<typeof pageOf>;
      try {
        parsed = pageOf(result, selected, full, rows.length);
      } catch (error) {
        if (result.isError && !rows.length && error instanceof Error) {
          const hint = argumentHint(schema, source.arguments);
          if (hint) error.message += ` ${hint}`;
        }
        // A guessed path such as #items on a bare array: use the list the reply really holds.
        if (pages || !spec.path || !program.inferRowPath || spec.format || result.isError)
          throw error;
        const whole = pageOf(result, { ...source, path: undefined }, full);
        const path = whole.list ? undefined : envelopePath(whole.root, () => false);
        if (field(whole.root, spec.path) !== undefined || (!whole.list && !path)) throw error;
        selected = { ...source, path };
        parsed = path ? pageOf(result, selected, full) : whole;
      }
      if (!pages++ && spec.format !== "text") {
        // The declared types may hide a list envelope. Unwrap it unless the code reads the root.
        const path =
          program.inferRowPath && !spec.path && !spec.format && !parsed.list
            ? envelopePath(parsed.root, codeUses(program.code))
            : undefined;
        if (path) {
          selected = { ...source, path };
          parsed = pageOf(result, selected, full);
        } else if (program.inferRowPath && !spec.path && !spec.format && !parsed.list) {
          // Code that opens the wrapper itself would see one page only, so say what it gets instead.
          const list = envelopePath(parsed.root, () => false);
          const size = list ? (field(parsed.root, list) as Row[]).length : 0;
          if (list && !onePage && (isPartialPage(parsed.root, size) || hasNextPage(parsed.root)))
            throw new Error(
              `Code gets the rows of ${alias} from every page as one array. Remove .${list} and other wrapper fields: rows=>rows.filter(...).`,
            );
        }
        const cursor = acceptsCursor(schema);
        if (!onePage && (!cursor || parsed.root?.nextCursor == null))
          auto = autoPager(schema, source.arguments, parsed, {
            maxPages: maxCalls,
            maxRows: 10000,
          });
        if (!onePage && !auto && cursor)
          nextPage = paginator(source, { maxPages: maxCalls, maxRows: 10000 });
        const further =
          !auto &&
          !(cursor && parsed.root?.nextCursor != null) &&
          parsed.list &&
          !!looseNext(parsed.root, source.arguments);
        const unreachable = "names a further page that this tool cannot be asked for.";
        let note: string | undefined;
        if (
          onePage &&
          (isPartialPage(parsed.root, parsed.rows.length) || hasNextPage(parsed.root) || further)
        )
          note = ONE_PAGE_NOTE;
        else if (further) note = unreachable;
        // A tool that takes cursors ends its list by omitting one.
        else if (!auto && !cursor)
          note =
            fullPageNote(schema, source.arguments, parsed) ??
            (hasNextPage(parsed.root) && readsEveryRow(schema, source.arguments, true)
              ? unreachable
              : undefined);
        if (note) options.onNote?.(`${alias} ${note}`);
        const followed = !!auto || (!onePage && cursor && parsed.root?.nextCursor != null);
        // Each page of a reply without a row array is a row, and code may look at the first only.
        const pagesAsRows = !!auto && !parsed.list;
        if (pagesAsRows && /\[\s*0\s*\]|\.at\(\s*0\s*\)/.test(program.code))
          options.onNote?.(`${alias} returned one row per page. Loop over every row.`);
        complete =
          (parsed.list || selected.path !== undefined || pagesAsRows) &&
          (followed || !isPartialPage(parsed.root, parsed.rows.length)) &&
          readsEveryRow(schema, source.arguments, followed || cursor);
      }
      const failed = failureNote(parsed, selected, rows.length);
      if (failed) options.onNote?.(`${alias} ${failed}`);
      const count = parsed.rows.length;
      const pageBytes = Buffer.byteLength(JSON.stringify(parsed.rows));
      // Count array brackets once and a comma between non-empty pages.
      bytesSeen += pageBytes - 2 + (count && rows.length ? 1 : 0);
      rows.push(...parsed.rows);
      if (rows.length > 10000 || bytesSeen > MAX_READ_BYTES)
        throw new Error(
          "MCP program read exceeds 4 MiB or 10000 rows. Narrow its arguments or path.",
        );
      if (deferred) counted.push([count, pageBytes]);
      else options.onCall?.(count, pageBytes, alias);
      if (!nextPage && !auto) {
        if (!onePage) assertCompleteSinglePage(parsed.root, count, parsed.envelope);
        break;
      }
      const nextArguments = auto
        ? auto(parsed.root, parsed.rows)
        : nextPage!(parsed.root, count, parsed.envelope)?.arguments;
      if (!nextArguments) break;
      if (rows.length >= 10000) throw new Error("MCP program read exceeds 10000 rows.");
      checkArguments(schema, nextArguments);
      if (guess) throw new UnfinishedGuess();
      takeCall();
      const nextCanonical = canonicalJson(nextArguments);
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
    if (bytes > MAX_READ_BYTES)
      throw new Error("MCP program read exceeds 4 MiB. Narrow its arguments or path.");
    return { reply, bytes, rows, pages: counted, complete };
  };
  // Reads nobody has asked for yet. Every program read is trusted and read-only, so one that fails
  // can be dropped and sent again.
  const ahead = new Map<string, { alias: string; pending: Promise<Reply> }>();
  const unguessed = new Set<string>();
  function startAhead(
    alias: string,
    spec: z.infer<typeof read>,
    canonical: string,
    guess: boolean,
  ) {
    const key = alias + "\n" + canonical;
    const pending = readOnce(alias, spec, canonical, guess, true);
    pending.catch(() => {});
    replies.set(key, pending);
    ahead.set(key, { alias, pending });
  }
  // The program blocks on each read, so start independent ones together. Its own calls still
  // validate, count and claim them; a call that cannot be prepared simply runs in order.
  const early = prefetchCalls(program.code, [...declared.keys()]).flatMap(
    ({ alias, arguments: args }) => {
      const { spec, i } = declared.get(alias)!;
      try {
        assertDepth(args);
        const supplied = canonicalJson(args);
        if (fixed[i] !== undefined && supplied !== "{}" && supplied !== fixed[i]) return [];
        if (fixed[i] === undefined) checkArguments(schemas[i]?.inputSchema, args);
        return [{ alias, spec, canonical: fixed[i] ?? supplied }];
      } catch {
        return [];
      }
    },
  );
  if (new Set(early.map(({ alias, canonical }) => alias + "\n" + canonical)).size > 1)
    for (const { alias, spec, canonical } of early.slice(0, Math.min(maxCalls, MAX_PLAN_SOURCES))) {
      const key = alias + "\n" + canonical;
      if (replies.has(key)) continue;
      startAhead(alias, spec, canonical, false);
    }
  const result = runProgramWorker(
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
      if (bound === undefined && !unguessed.has(alias))
        for (const args of lookahead.next(alias, parsed as Record<string, unknown>)) {
          const guessed = canonicalJson(args);
          if (!replies.has(alias + "\n" + guessed)) startAhead(alias, entry.spec, guessed, true);
        }
      const { reply, bytes, rows, pages, complete } = await pending.catch(
        async (error: unknown) => {
          signal.throwIfAborted();
          // A guess that met a paged reply is simply read again as a call that follows its pages.
          if (!(error instanceof UnfinishedGuess)) {
            if (!ahead.has(key)) throw error;
            unguessed.add(alias);
            // The other reads in flight may be the reason, such as a rate limit.
            await Promise.allSettled(
              [...ahead.values()].flatMap((item) => (item.alias === alias ? [item.pending] : [])),
            );
          }
          ahead.delete(key);
          const whole = readOnce(alias, entry.spec, canonical);
          replies.set(key, whole);
          return whole;
        },
      );
      for (const [count, size] of pages.splice(0)) options.onCall?.(count, size, alias);
      options.onRead?.(complete);
      lookahead.addRows(rows);
      if (nullable) for (const row of rows) rowsRead.push(row);
      signal.throwIfAborted();
      // Shared replies still count toward this run's call and byte caps.
      total += bytes;
      if (total > MAX_TOTAL_BYTES) throw new Error("MCP program reads exceed 16 MiB in total.");
      return reply;
    },
    options.deadline,
    signal,
    inputJson,
  );
  if (!nullable) return await result;
  // Null counts as 0 in arithmetic, so a result that met one could be silently wrong. A missing
  // number usually fails the program instead, with an error that does not name the field.
  const assertFields = () => {
    const lacking = rowsRead.length
      ? nullable.fields.find((name) => lacksField(rowsRead, name))
      : undefined;
    if (lacking)
      throw new Error(`${nullable.error} Some rows have no ${lacking}: use ?? or skip those rows.`);
  };
  const rows = await result.catch((error: unknown) => {
    signal.throwIfAborted();
    assertFields();
    throw error;
  });
  assertFields();
  return rows;
}
