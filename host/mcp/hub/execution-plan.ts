import { z } from "zod";
import { assertKnownKey, countRows, nullableScalar, scalar, sourceRows } from "./plan-stream";
import { PlanCache, planInputs, structuredPageBytes } from "./plan-cache";
import { inferOutputSchema } from "./plan-inference";
import { checkArguments } from "./plan-arguments";
import { resolveMedia } from "./plan-media-cache";
import { field, planFilter, type Row } from "./plan-filter";
import { keyOrder, type SortKey } from "./plan-order";
import { checkTransform, transformRows } from "./plan-transform";
import {
  arrayPathHint,
  singleRowArray,
  planTypes,
  stateType,
  type PlanSchemas,
} from "./plan-types";
import {
  MAX_PLAN_SOURCES,
  isSharedJoinKeySort,
  joinCacheKey,
  joinRows,
  planJoinSchema,
  sharedJoinSortKey,
  validateJoin,
} from "./plan-join";
import { validatePagination } from "./plan-pagination";
import { programSchema, runProgram, type PlanProgram } from "./plan-program";
import { shortenLists } from "./plan-sample";
import type { CallResult } from "./tool-results";

const path = z
  .string()
  .max(128)
  .regex(/^[\w-]+(?:\.[\w-]+){0,7}$/);
const source = z.strictObject({
  inferTypes: z
    .boolean()
    .optional()
    .describe("Infer missing types from the first authorized JSON page."),
  analysis: z.enum(["ocr", "transcribe", "document", "video"]).optional(),
  mediaRef: z
    .number()
    .int()
    .min(0)
    .max(31)
    .optional()
    .describe(
      "Cached image/audio index for OCR or transcription. Reuse requestId with cachedOnly.",
    ),
  format: z
    .enum(["json", "text", "values", "media"])
    .optional()
    .describe(
      "JSON rows by default. text gives {text}, values gives {value}, media gives metadata including PCM16 WAV levels.",
    ),
  pagination: z
    .strictObject({
      mode: z.enum(["cursor", "page", "offset"]),
      argument: z
        .string()
        .regex(/^(?!__proto__$|prototype$|constructor$)[\w-]{1,64}$/)
        .optional(),
      nextPath: path.optional(),
      morePath: path.optional(),
      lastPath: path.optional(),
      totalPath: path.optional(),
      pageSize: z.number().int().positive().max(10000).optional(),
    })
    .optional()
    .describe(
      "Stream defaults to cursor/nextCursor. For page or offset supply an initial argument and stop path or actual pageSize (not sent).",
    ),
  reduce: z
    .strictObject({
      initial: z.record(
        z.string().regex(/^(?!__proto__$|prototype$|constructor$)[a-zA-Z_]\w{0,63}$/),
        z.union([z.string().max(4096), z.number(), z.boolean()]),
      ),
      code: z.string().min(1).max(8192),
    })
    .optional()
    .describe(
      "Stream chunks via (state, rows) => state. Keep initial scalar fields. Returns one row.",
    ),
  stream: z
    .boolean()
    .optional()
    .describe("Aggregate pages with countBy or reduce. Default 100 pages, 100000 rows."),
  countTrue: path.optional().describe("Add trueCount to countBy."),
  collectCursor: z.boolean().optional(),
  countBy: path.optional().describe("Before joins, emit {key,count} per group."),
  server: z.string().min(1).max(100),
  tool: z.string().min(1).max(2100),
  arguments: z.record(z.string(), z.unknown()),
  timeoutSeconds: z.number().int().min(1).max(110).optional(),
  requestId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,100}$/)
    .describe("Unique per read. Reuse for identical inputs."),
  path: path.optional().describe("Array path. Omit for root."),
});
const plan = z.strictObject({
  streamMaxRows: z
    .number()
    .int()
    .positive()
    .max(1000000)
    .optional()
    .describe("Per stream. Default 100000."),
  streamMaxPages: z
    .number()
    .int()
    .positive()
    .max(1000)
    .optional()
    .describe("Per stream. Default 100."),
  deadlineSeconds: z
    .number()
    .int()
    .min(1)
    .max(110)
    .optional()
    .describe("Overall deadline. Default 110s."),
  includeStats: z.boolean().optional().describe("Rows, pages, cache hits, time and bytes."),
  includeMedia: z
    .boolean()
    .optional()
    .describe(
      "Attach filtered images/audio from one nonstreaming source. No transform or grouping.",
    ),
  transform: z
    .string()
    .min(1)
    .max(8192)
    .optional()
    .describe(
      "Isolated sync TypeScript after where, before grouping. Return scalar, object or object array. Example: (rows: Row[]) => rows.map(r => ({n:r.score*2})).",
    ),
  sources: z
    .array(source)
    .min(1)
    .max(MAX_PLAN_SOURCES)
    .optional()
    .describe("Required without program."),
  program: programSchema.optional(),
  cachedOnly: z.boolean().optional().describe("Require cached reads."),
  join: planJoinSchema(path),
  where: z
    .string()
    .min(1)
    .max(512)
    .optional()
    .describe("Predicate without calls, e.g. row => row.open === true."),
  groupBy: path.optional().describe("Count filtered rows by field."),
  sortBy: path.optional().describe("Output field or shared join key."),
  extremum: z
    .boolean()
    .optional()
    .describe("Return one sorted row with tie status. No joins or paging."),
  descending: z.boolean().optional(),
  select: z.array(path).min(1).max(16).optional(),
  offset: z
    .number()
    .int()
    .min(0)
    .max(10000)
    .optional()
    .describe("Use nextOffset with cachedOnly and unchanged sources."),
  limit: z.number().int().min(0).max(100).optional().describe("Default 20. Use 0 for count only."),
});

export const executionPlanSchema = z.toJSONSchema(plan, { target: "draft-7" });
export function parseExecutionPlan(input: unknown) {
  const parsed = plan.safeParse(input);
  if (!parsed.success)
    throw new Error("Invalid MCP plan. Check " + parsed.error.issues[0].path.join("."));
  const { program, sources } = parsed.data;
  if (parsed.data.extremum) {
    if (
      !parsed.data.sortBy ||
      parsed.data.join ||
      parsed.data.offset !== undefined ||
      (parsed.data.limit ?? 1) !== 1
    )
      throw new Error("An extremum requires sortBy and no join or paging.");
    parsed.data.limit = 1;
  }
  if (
    program ? sources || PROGRAM_EXCLUDES.some((key) => parsed.data[key] !== undefined) : !sources
  )
    throw new Error(
      "Use sources or program. A program allows only groupBy, sortBy, descending, extremum, select, offset, limit, includeStats, deadlineSeconds and cachedOnly.",
    );
  if (
    program &&
    (Object.keys(program.reads).length < 1 || Object.keys(program.reads).length > MAX_PLAN_SOURCES)
  )
    throw new Error("Invalid number of declared program reads.");
  return parsed;
}

export type PlanSource = z.infer<typeof source>;

const computed = new PlanCache();
const MAX_SAMPLE_BYTES = 2_000;
const MAX_WHOLE_BYTES = 8_000;
/** Whether code returns its rows as they are: `rows => rows` or `m => m.list({top: 5})`. */
function returnsWholeRows(code: string) {
  // ByFuse wraps the code of a single call: `m => (rows => rows\n)(m.read())`.
  const own = /^m => \(\n?([\s\S]*)\n\)\(m\.\w+\(\)\)$/.exec(code)?.[1] ?? code;
  return /^\s*\(?([A-Za-z_$][\w$]*)(?::\s*[\w[\]]+)?\)?\s*=>\s*\1(?:\.\w+\([^()]*\))?\s*;?\s*$/.test(
    own,
  );
}

type Check = (source: PlanSource, needsTypes: boolean) => Promise<void | PlanSchemas>;
type Read = (source: PlanSource, cachedOnly: boolean, signal: AbortSignal) => Promise<CallResult>;
export type PlanProgress = {
  stage: "reading" | "processing" | "completed";
  /** Completed source pages. Streams may have no known page count. */
  completed: number;
  total?: number;
  stats: {
    processedRows: number;
    sourcePages: number;
    cacheHits: number;
    elapsedMs: number;
    inputBytes: number;
  };
};
type ProgressListener = (progress: PlanProgress) => void;
export async function executePlan(
  input: unknown,
  check: Check,
  read: Read,
  parent?: AbortSignal,
  onProgress?: ProgressListener,
) {
  parent?.throwIfAborted();
  const parsed = parseExecutionPlan(input);
  const { program, sources } = parsed.data;
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
  const seconds = parsed.data.deadlineSeconds ?? 110;
  const deadline = Date.now() + seconds * 1000;
  const timer = setTimeout(
    () => controller.abort(new Error("MCP plan deadline exceeded.")),
    seconds * 1000,
  );
  let abort: () => void = () => {};
  try {
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    const run = program
      ? runProgramPlan(parsed.data, program, check, read, signal, deadline, onProgress)
      : runPlan(
          { data: { ...parsed.data, sources: sources ?? [] } },
          check,
          read,
          signal,
          onProgress,
        );
    return await Promise.race([run, stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    controller.abort();
  }
}

type Plan = z.infer<typeof plan>;
type PlanStats = {
  processedRows: number;
  sourcePages: number;
  cacheHits: number;
  inputBytes: number;
};
const PROGRAM_EXCLUDES = [
  "join",
  "where",
  "transform",
  "includeMedia",
  "streamMaxRows",
  "streamMaxPages",
] as const satisfies (keyof Plan)[];

function progressReporter(
  onProgress: ProgressListener | undefined,
  signal: AbortSignal,
  started: number,
  stats: PlanStats,
) {
  return (stage: PlanProgress["stage"], total: number | undefined) => {
    if (!onProgress || signal.aborted) return;
    try {
      const delivery: unknown = onProgress({
        stage,
        completed: stats.sourcePages,
        ...(total ? { total } : {}),
        stats: { ...stats, elapsedMs: Math.round(performance.now() - started) },
      });
      if (delivery instanceof Promise) void delivery.catch(() => {});
    } catch {
      // A disconnected progress observer must not change the tool outcome.
    }
  };
}

/** Sorts by a scalar key. Rows without a value go last in both directions. */
function sortRows(rows: Row[], keyOf: (row: Row) => unknown, descending?: boolean) {
  const keyed = rows.map((row) => ({ row, key: keyOf(row) as SortKey | null }));
  const order = keyOrder(keyed.map((item) => item.key));
  return keyed
    .sort((a, b) => {
      if (a.key === null || b.key === null) return Number(a.key === null) - Number(b.key === null);
      return (descending ? -1 : 1) * order(a.key, b.key);
    })
    .map((item) => item.row);
}

/** A one-row ranking can tell whether the first result is tied before projection. */
function rankRows(rows: Row[], sortBy: string, descending?: boolean) {
  const op = descending ? "max" : "min";
  // Nulls sort last, so a leading null means no row has a value to rank.
  if (!rows.length || nullableScalar(rows[0], sortBy) === null)
    return { rank: { [op]: sortBy }, rows: [] };
  const next = rows.length > 1 ? nullableScalar(rows[1], sortBy) : null;
  const order = keyOrder(rows.map((row) => nullableScalar(row, sortBy)));
  const unique = next === null || order(next, scalar(rows[0], sortBy)) !== 0;
  return { rank: { [op]: sortBy, uniqueTop: unique }, rows: rows.slice(0, 1) };
}

/** One output page within the 24 KB reply budget. */
export function pageRows(rows: Row[], select: string[] | undefined, offset: number, limit: number) {
  let bytes = 2; // JSON array brackets
  const output = [];
  for (const row of rows.slice(offset, offset + limit)) {
    const projected = select
      ? Object.fromEntries(select.map((key) => [key, field(row, key) ?? null]))
      : row;
    const rowBytes = Buffer.byteLength(JSON.stringify(projected)) + (output.length ? 1 : 0);
    if (bytes + rowBytes > 24000) {
      if (!output.length)
        throw new Error("Plan row too large. Reduce select or summarize with transform.");
      break;
    }
    bytes += rowBytes;
    output.push(projected);
  }
  const nextOffset = offset + output.length;
  return { output, bytes, nextOffset, hasMore: nextOffset < rows.length };
}

async function runProgramPlan(
  data: Plan,
  program: PlanProgram,
  check: Check,
  read: Read,
  signal: AbortSignal,
  deadline: number,
  onProgress?: ProgressListener,
): Promise<Awaited<ReturnType<typeof runPlan>>> {
  const started = performance.now();
  const stats = { processedRows: 0, sourcePages: 0, cacheHits: 0, inputBytes: 0 };
  const report = progressReporter(onProgress, signal, started, stats);
  const { groupBy, sortBy, descending, select, limit = 20, offset = 0 } = data;
  const readRows = new Map<string, number>();
  let everyRow = true;
  const notes = new Set<string>();
  report("reading", undefined);
  let rows = await runProgram(program, check, read, {
    cachedOnly: data.cachedOnly ?? false,
    deadline,
    signal,
    onRead: (complete) => {
      everyRow &&= complete;
    },
    onNote: (note) => notes.add(note),
    onCall: (count, bytes, alias) => {
      readRows.set(alias, (readRows.get(alias) ?? 0) + count);
      stats.processedRows += count;
      stats.sourcePages++;
      // A successful cached-only read cannot have contacted the server.
      if (data.cachedOnly) stats.cacheHits++;
      stats.inputBytes += bytes;
      report("reading", undefined);
    },
  });
  signal.throwIfAborted();
  report("processing", stats.sourcePages);
  const matched = rows.length;
  if (groupBy) rows = countRows(rows, groupBy);
  if (sortBy) {
    assertKnownKey(rows, sortBy);
    rows = sortRows(rows, (row) => nullableScalar(row, sortBy), descending);
  }
  for (const key of select ?? []) assertKnownKey(rows, key);
  const ranked = data.extremum && sortBy ? rankRows(rows, sortBy, descending) : undefined;
  if (ranked) rows = ranked.rows;
  // `rows => rows` asks to see the rows, not to compute with the chart points inside them.
  if (
    !select &&
    !groupBy &&
    returnsWholeRows(program.code) &&
    Buffer.byteLength(JSON.stringify(rows)) > MAX_WHOLE_BYTES
  ) {
    const { shown, cut } = shortenLists(rows, "series");
    if (cut) {
      rows = shown as Row[];
      notes.add("Long number lists are cut. Name the field in code or select to read them.");
    }
  }
  const { output, bytes, nextOffset, hasMore } = pageRows(rows, select, offset, limit);
  report("completed", stats.sourcePages);
  return {
    ...(data.includeStats
      ? {
          stats: {
            ...stats,
            elapsedMs: Math.round(performance.now() - started),
            outputBytes: bytes,
          },
        }
      : {}),
    transformApplied: true,
    ...(notes.size ? { notes: [...notes] } : {}),
    ...ranked?.rank,
    ...(readRows.size ? { readRows: Object.fromEntries(readRows) } : {}),
    // Without this a careful caller spends further queries on proving that no page is missing.
    ...(readRows.size && everyRow && !notes.size ? { allRowsRead: true } : {}),
    matched,
    total: rows.length,
    rows: output,
    hasMore,
    ...(hasMore && output.length ? { nextOffset, requestId: program.requestId } : {}),
  };
}

async function runPlan(
  parsed: { data: Plan & { sources: PlanSource[] } },
  check: Check,
  fetchPage: Read,
  signal: AbortSignal,
  onProgress?: ProgressListener,
) {
  const started = performance.now();
  const delivered = new WeakMap<CallResult, string>();
  const stats = { processedRows: 0, sourcePages: 0, cacheHits: 0, inputBytes: 0 };
  const streaming = parsed.data.sources.some((source) => source.stream);
  const progress = progressReporter(onProgress, signal, started, stats);
  const report = (stage: PlanProgress["stage"]) =>
    progress(
      stage,
      stage === "reading"
        ? streaming
          ? undefined
          : parsed.data.sources.length
        : stats.sourcePages,
    );
  const read = async (source: PlanSource, only: boolean) => {
    signal.throwIfAborted();
    const readId = planInputs.beginRead();
    let result: CallResult;
    try {
      result = await fetchPage(
        source.mediaRef === undefined ? source : { ...source, analysis: undefined },
        only,
        signal,
      );
      signal.throwIfAborted();
      if (source.mediaRef === undefined && result.truncated && !result.structuredContent) {
        const full = planInputs.take(result, readId);
        if (full !== undefined) delivered.set(result, full);
      }
    } finally {
      planInputs.endRead();
    }
    if (source.mediaRef !== undefined) {
      const original = result.media?.[source.mediaRef];
      const part = original && resolveMedia(original);
      if (result.isError || !part) throw new Error("Media reference expired or unavailable.");
      if ((part.type === "image" ? "ocr" : "transcribe") !== source.analysis)
        throw new Error("Analysis does not match media type.");
      const { readMedia } = await import("./tool-media");
      signal.throwIfAborted();
      const [analyzed] = await readMedia([part], source.analysis, undefined, signal);
      signal.throwIfAborted();
      if (!analyzed) throw new Error("Invalid referenced media.");
      stats.inputBytes += analyzed.info.bytes;
      stats.cacheHits++;
      return {
        ...result,
        media: [{ info: { ...analyzed.info, index: source.mediaRef, inline: false } }],
        omittedParts: 0,
      };
    }
    if (parsed.data.includeStats || onProgress) {
      const size = result.structuredContent
        ? (structuredPageBytes.get(result) ??
          Buffer.byteLength(JSON.stringify(result.structuredContent)))
        : Buffer.byteLength(delivered.get(result) ?? result.text);
      stats.inputBytes += size + (result.media?.reduce((n, item) => n + item.info.bytes, 0) ?? 0);
    }
    return result;
  };
  const {
    sources,
    join,
    where,
    sortBy,
    descending,
    select,
    groupBy,
    limit = 20,
    offset = 0,
    cachedOnly = false,
  } = parsed.data;
  if (new Set(sources.map((s) => s.requestId)).size !== sources.length)
    throw new Error("Use distinct request IDs for each source.");
  const normalizedJoin = validateJoin(sources.length, join);
  for (const source of sources) {
    if (
      source.mediaRef !== undefined &&
      (!cachedOnly || source.stream || parsed.data.includeMedia || !source.analysis)
    )
      throw new Error("mediaRef needs cachedOnly, analysis and no stream or includeMedia.");
    if (source.analysis && source.format !== "media")
      throw new Error("Media analysis requires format media.");
    validatePagination(source);
  }
  const attach = parsed.data.includeMedia;
  if (
    attach &&
    (sources.length !== 1 ||
      sources[0].format !== "media" ||
      sources[0].countBy ||
      sources[0].stream ||
      parsed.data.transform ||
      groupBy)
  )
    throw new Error("includeMedia needs one untransformed, ungrouped media source.");
  const filter = where ? planFilter(where) : undefined;
  // Only infer for declarative reads. Never change the row type seen by user code.
  const single = sources.length === 1 ? sources[0] : undefined;
  const collect =
    single?.collectCursor &&
    !single.stream &&
    !single.countBy &&
    !single.format &&
    (!parsed.data.transform || !!single.path) &&
    !where &&
    !groupBy;
  // ByFuse also sets it on a grouped read, where it only marks a query rather than a raw stream.
  if (!collect && sources.some((s) => s.collectCursor && !(s.stream && s.countBy)))
    throw new Error("collectCursor requires one plain JSON read.");
  const inferKey =
    single &&
    !single.path &&
    (!single.format || single.format === "json") &&
    !where &&
    !parsed.data.transform &&
    !single.reduce &&
    !groupBy
      ? single.stream
        ? single.countBy
        : !single.countBy
          ? sortBy
          : undefined
      : undefined;
  const schemas = await Promise.all(
    sources.map((source) =>
      check(source, !!(parsed.data.transform || where || source.reduce || inferKey || collect)),
    ),
  );
  if (single && inferKey) {
    const path = singleRowArray(schemas[0]?.outputSchema, inferKey);
    if (path) single.path = path;
  }
  const input = schemas[0]?.inputSchema as { properties?: Record<string, unknown> } | undefined;
  const cursorPath =
    collect && input?.properties && Object.hasOwn(input.properties, "cursor")
      ? (single?.path ?? singleRowArray(schemas[0]?.outputSchema))
      : undefined;
  const notes = new Set<string>();
  const samples = new Map<number, CallResult>();
  signal.throwIfAborted();
  report("reading");
  for (const [i, s] of sources.entries()) {
    if (
      s.inferTypes &&
      (!s.format || s.format === "json") &&
      !schemas[i]?.outputSchema &&
      (s.reduce || where || parsed.data.transform)
    ) {
      const sample = await read(s, cachedOnly);
      if (sample.isError) throw new Error("MCP sample read failed.");
      samples.set(i, sample);
      let value: unknown = sample.structuredContent;
      if (value === undefined) {
        const raw = sample.truncated ? delivered.get(sample) : sample.text;
        if (!raw) throw new Error("No complete JSON sample available.");
        try {
          value = JSON.parse(raw);
        } catch {
          throw new Error("Expected a JSON sample.");
        }
      }
      const outputSchema = inferOutputSchema(value);
      if (!outputSchema) throw new Error("No usable schema in the MCP sample.");
      schemas[i] = { ...schemas[i], outputSchema };
    }
    if (s.reduce)
      await checkTransform(
        s.reduce.code,
        planTypes([{ schemas: schemas[i], path: s.path, format: s.format }]),
        undefined,
        stateType(s.reduce.initial),
        signal,
      );
  }
  const typedFilter =
    where && schemas.every((schema, i) => schema?.outputSchema || sources[i].format === "media")
      ? where
      : undefined;
  if (parsed.data.transform || typedFilter) {
    const types = planTypes(
      sources.map(({ path, countBy, countTrue, format, reduce }, i) => ({
        format,
        state: reduce && stateType(reduce.initial),
        schemas: schemas[i],
        path,
        countBy,
        countTrue,
      })),
      normalizedJoin?.kind,
    );
    try {
      await checkTransform(parsed.data.transform, types, typedFilter, undefined, signal);
    } catch (error) {
      if (
        sources.length === 1 &&
        !sources[0].path &&
        error instanceof Error &&
        /^TypeScript TS(2339|2551):/.test(error.message)
      )
        error.message += arrayPathHint(schemas[0]?.outputSchema);
      throw error;
    }
  }
  // Authorization, receipt scope and fingerprints are always checked before reuse.
  const results = await Promise.all(
    sources.map((source, i) => samples.get(i) ?? read(source, cachedOnly)),
  );
  const key = JSON.stringify([
    cursorPath,
    parsed.data.streamMaxRows,
    parsed.data.streamMaxPages,
    sources.map((s) => [
      s.analysis,
      s.mediaRef,
      s.inferTypes,
      s.path,
      s.countBy,
      s.countTrue,
      s.stream,
      s.pagination,
      s.format,
      s.reduce,
    ]),
    joinCacheKey(normalizedJoin),
    where,
    parsed.data.transform,
    groupBy,
    sortBy,
    descending,
  ]);
  const saved = computed.get(results, key);
  let rows: Row[];
  let matched: number;
  if (saved) {
    stats.cacheHits++;
    const cached = JSON.parse(saved);
    ({ rows, matched } = cached);
    for (const note of cached.notes) notes.add(note);
  } else {
    const sets = await Promise.all(
      sources.map((source, i) =>
        sourceRows(
          source,
          results[i],
          (next) => {
            if (cursorPath || collect) checkArguments(input, next.arguments);
            return read(next, cachedOnly);
          },
          signal,
          {
            cursorPath,
            inputSchema: schemas[i]?.inputSchema,
            fields: [source.countBy, source.countTrue, sortBy, ...(select ?? [])].filter(
              (name) => name !== undefined,
            ),
            unwrap: parsed.data.limit !== undefined || offset > 0,
            collectAll: !!(sortBy || parsed.data.transform),
            onNote: (note) => notes.add(note),
            streamMaxRows: parsed.data.streamMaxRows,
            streamMaxPages: parsed.data.streamMaxPages,
            onPage: (count) => {
              stats.processedRows += count;
              stats.sourcePages++;
              report("reading");
            },
            onHit: () => {
              stats.cacheHits++;
            },
            takePage: (result) => {
              const json = delivered.get(result);
              delivered.delete(result);
              return json;
            },
          },
        ),
      ),
    );
    signal.throwIfAborted();
    report("processing");
    rows = normalizedJoin ? joinRows(sets, normalizedJoin) : sets[0];
    if (filter) rows = rows.filter(filter);
    if (parsed.data.transform) rows = await transformRows(parsed.data.transform, rows, signal);
    matched = rows.length;
    if (groupBy) rows = countRows(rows, groupBy);
    if (sortBy) {
      const sharedSort = isSharedJoinKeySort(
        normalizedJoin,
        sortBy,
        !!parsed.data.transform,
        !!groupBy,
      );
      if (!sharedSort) assertKnownKey(rows, sortBy);
      rows = sortRows(
        rows,
        (row) =>
          sharedSort ? sharedJoinSortKey(row, normalizedJoin!) : nullableScalar(row, sortBy),
        descending,
      );
    }
    // A raw many-to-many join may expand beyond the serialization budget.
    if (parsed.data.transform || groupBy || (!join && (sortBy || sources[0].countBy || filter)))
      computed.put(results, JSON.stringify({ rows, matched, notes: [...notes] }), key);
  }
  for (const key of select ?? []) assertKnownKey(rows, key);
  const ranked = parsed.data.extremum && sortBy ? rankRows(rows, sortBy, descending) : undefined;
  if (ranked) rows = ranked.rows;
  const outputLimit =
    cursorPath && stats.sourcePages > 1 && parsed.data.limit === undefined ? 100 : limit;
  const { output, bytes, nextOffset, hasMore } = pageRows(rows, select, offset, outputLimit);
  // One to three plain rows are asked for to learn their shape, not to read a list inside them.
  const sampled =
    parsed.data.limit !== undefined &&
    limit <= 3 &&
    bytes > MAX_SAMPLE_BYTES &&
    !select &&
    !sortBy &&
    !groupBy &&
    !join &&
    !where &&
    !parsed.data.transform &&
    sources.every((source) => !source.stream && !source.countBy && !source.format)
      ? shortenLists(output, "sample")
      : undefined;
  if (sampled?.cut)
    notes.add("Sample: long lists inside the rows are cut. Read them with code or select.");
  const media = attach
    ? rows.slice(offset, nextOffset).map((row) => results[0].media![Number(row.index)])
    : [];
  const omittedParts = results.reduce(
    (n, r, i) => n + (sources[i].format === "media" ? r.omittedParts : 0),
    0,
  );
  signal.throwIfAborted();
  report("completed");
  return {
    ...(parsed.data.includeStats
      ? {
          stats: {
            ...stats,
            elapsedMs: Math.round(performance.now() - started),
            outputBytes: bytes,
          },
        }
      : {}),
    ...(media.length ? { media } : {}),
    ...(samples.size ? { inferredSources: [...samples.keys()] } : {}),
    ...(omittedParts ? { omittedParts } : {}),
    ...(parsed.data.transform ? { transformApplied: true } : {}),
    ...(saved ? { reused: true } : {}),
    ...(notes.size ? { notes: [...notes] } : {}),
    ...ranked?.rank,
    matched,
    total: rows.length,
    rows: sampled?.cut ? (sampled.shown as Row[]) : output,
    hasMore,
    ...(hasMore && output.length
      ? { nextOffset, ...(sources.length === 1 ? { requestId: sources[0].requestId } : {}) }
      : {}),
  };
}
