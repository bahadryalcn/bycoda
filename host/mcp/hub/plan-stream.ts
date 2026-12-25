import { createHash } from "node:crypto";
import {
  assertCompleteSinglePage,
  isPartialPage,
  MAX_STREAM_PAGES,
  MAX_STREAM_ROWS,
  paginator,
  validatePagination,
} from "./plan-pagination";
import { autoPager, envelopePath, fullPageNote, hasNextPage } from "./plan-autopage";
import { hasPosition, looseNext, ONE_PAGE_NOTE, replyFailure } from "./plan-reply";
import { reduceRows } from "./plan-transform";
import { field, type Row } from "./plan-filter";
import { planInputs, PlanCache } from "./plan-cache";
import type { CallResult } from "./tool-results";
import type { PlanSource } from "./execution-plan";

/** All pages of one nonstreaming read. plan-worker.mjs must have memory for a parsed read this big. */
export const MAX_READ_BYTES = 4 * 1024 * 1024;

function raceAbort<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  const promise = run();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function pageOf(result: CallResult, source: PlanSource, delivered?: string, readRows = 0) {
  const { path, stream, format, server, tool } = source;
  if (result.isError)
    throw new Error(
      `MCP read failed: ${server}/${tool} returned an error${
        readRows
          ? ` after ${readRows} rows, and again on a second try. The data is incomplete: report that instead of a partial answer`
          : ". Call it directly to see why"
      }.`,
    );
  if (format === "media") {
    const media = result.media ?? [];
    if (stream && result.omittedParts > media.filter((item) => !item.part).length)
      throw new Error("Incomplete media page. Inspect omitted parts before aggregation.");
    if (stream && result.truncated && !result.structuredContent)
      throw new Error("Truncated media page. Narrow the query to preserve pagination fields.");
    return {
      root: result.structuredContent ?? {},
      rows: media.map((item) => ({ ...item.info })),
      envelope: true,
      list: false,
    };
  }
  if (format === "text") {
    if (result.truncated || !result.text) throw new Error("Expected complete MCP text.");
    return { root: {}, rows: [{ text: result.text }], envelope: false, list: false };
  }
  // A server may also send the complete structured result as a long text fallback.
  let value: unknown = result.structuredContent;
  if (!value) {
    const json = result.truncated ? (delivered ?? planInputs.take(result)) : result.text;
    if (json === undefined)
      throw new Error(
        "MCP result truncated or expired. Narrow the source query or request a fresh read.",
      );
    try {
      value = JSON.parse(json);
    } catch {
      throw new Error("Expected structured MCP output or JSON text.");
    }
  }
  const root = value as Row;
  if (path) value = field(value as Row, path);
  // A failure that omits the list must not read as a wrong path.
  if (path && value === undefined) {
    const message = replyFailure(root, false);
    if (message !== undefined) throw reportedFailure(source, message);
  }
  const selectedIsArray = Array.isArray(value);
  if (stream && !selectedIsArray)
    throw new Error("Stream path must select an array on every page.");
  if (!selectedIsArray) value = [value];
  const items = value as unknown[];
  const pageCap = stream ? MAX_STREAM_ROWS : 10000;
  if (items.length > pageCap)
    throw new Error(
      stream ? `Stream exceeds ${pageCap} rows.` : "Expected up to 10000 object rows.",
    );
  const rows =
    format === "values"
      ? items.map((item) => {
          if (item !== null && typeof item === "object")
            throw new Error("Expected JSON primitives.");
          return { value: item };
        })
      : items;
  if (!rows.every((row): row is Row => !!row && typeof row === "object" && !Array.isArray(row)))
    throw new Error("Expected up to 10000 object rows. Check the source path.");
  const envelope =
    !!root &&
    typeof root === "object" &&
    !Array.isArray(root) &&
    (selectedIsArray || Array.isArray(field(root, "items")));
  return { rows, root, envelope, list: selectedIsArray };
}

function reportedFailure({ server, tool }: PlanSource, message: string) {
  return new Error(
    `MCP read failed: ${server}/${tool} reported an error. Untrusted upstream text: ${JSON.stringify(message)}`,
  );
}

/** Fails a reply that only reports an error, and returns a note for one that also holds rows. */
export function failureNote(
  { root, rows, list }: { root: Row; rows: Row[]; list: boolean },
  source: PlanSource,
  readRows: number,
) {
  const message = replyFailure(root, list);
  if (message === undefined) return undefined;
  // A reply that is nothing but the failure is not a row, also after earlier pages.
  if (!list || (!rows.length && !readRows)) throw reportedFailure(source, message);
  return "reports an error beside its rows, so they may be incomplete.";
}

/** Explains a key no row can supply, naming fields but never values. */
function missingKey(rows: Row[], path: string) {
  const value = rows.map((row) => field(row, path)).find((item) => item != null);
  const nested = value && typeof value === "object" && !Array.isArray(value);
  const names = Object.keys((nested ? (value as Row) : rows[0]) ?? {})
    .filter((name) => /^[\w-]{1,32}$/.test(name))
    .slice(0, 12)
    .map((name) => (nested ? `${path}.${name}` : name));
  return new Error(
    `Expected a scalar join, group or sort key. ${
      nested ? `${path} is an object` : value ? `${path} is a list` : `No row has ${path}`
    }.${names.length && (nested || !value) ? ` Available: ${names.join(", ")}.` : ""}`,
  );
}

function hasField(row: Row, path: string) {
  const dot = path.lastIndexOf(".");
  const parent = dot < 0 ? row : field(row, path.slice(0, dot));
  // A null parent, such as an unassigned owner, makes the nested value null as well.
  if (parent === null) return true;
  return !!parent && typeof parent === "object" && Object.hasOwn(parent, path.slice(dot + 1));
}

/** A scalar key, or null for a row without a value. Objects and lists still throw. */
export function nullableScalar(row: Row, path: string) {
  return field(row, path) == null ? null : scalar(row, path);
}

/** Null keys are fine when the field exists somewhere. A field no row has is a mistake. */
export function assertKnownKey(rows: Row[], path: string) {
  if (rows.length && !rows.some((row) => hasField(row, path))) throw missingKey(rows, path);
}

export function scalar(row: Row, path: string) {
  const value = field(row, path);
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  throw missingKey([row], path);
}

export function acceptsCursor(inputSchema: unknown) {
  const properties = (inputSchema as { properties?: object } | undefined)?.properties;
  return !!properties && Object.hasOwn(properties, "cursor");
}

const summaries = new PlanCache();

class Counts {
  private groups = new Map<
    string | number | boolean | null,
    { key: string | number | boolean | null; count: number; trueCount?: number }
  >();
  private known = false;
  private sample: Row | undefined;
  private keyBytes = 0;
  constructor(
    private path: string,
    private countTrue?: string,
  ) {}
  add(rows: Row[]) {
    for (const row of rows) {
      const key = nullableScalar(row, this.path);
      this.known ||= key !== null || hasField(row, this.path);
      this.sample ??= row;
      let group = this.groups.get(key);
      if (!group) {
        this.keyBytes += Buffer.byteLength(JSON.stringify(key));
        if (this.groups.size >= 10000 || this.keyBytes > 512 * 1024)
          throw new Error("Too many groups or large keys. Narrow countBy.");
        group = { key, count: 0, ...(this.countTrue ? { trueCount: 0 } : {}) };
        this.groups.set(key, group);
      }
      group.count++;
      if (this.countTrue) {
        const flag = field(row, this.countTrue);
        if (typeof flag !== "boolean") throw new Error("countTrue requires a boolean field.");
        if (flag) group.trueCount = (group.trueCount ?? 0) + 1;
      }
    }
  }
  rows() {
    if (this.sample && !this.known) throw missingKey([this.sample], this.path);
    return [...this.groups.values()];
  }
}

export function countRows(rows: Row[], path: string) {
  const counts = new Counts(path);
  counts.add(rows);
  return counts.rows();
}

export async function sourceRows(
  source: PlanSource,
  first: CallResult,
  read: (source: PlanSource) => Promise<CallResult>,
  signal: AbortSignal,
  options: {
    cursorPath?: string;
    inputSchema?: unknown;
    /** Fields the plan reads from each row, used to tell a list envelope from a record. */
    fields?: readonly string[];
    /** Return the rows of a pure list envelope although no field is named. */
    unwrap?: boolean;
    /** Follow detected pages for a nonstreaming read. Plain listings keep the first page. */
    collectAll?: boolean;
    onNote?: (note: string) => void;
    streamMaxRows?: number;
    streamMaxPages?: number;
    onPage?: (rows: number) => void;
    onHit?: () => void;
    takePage?: (result: CallResult) => string | undefined;
  } = {},
): Promise<Row[]> {
  signal.throwIfAborted();
  validatePagination(source);
  const { streamMaxRows = MAX_STREAM_ROWS, streamMaxPages = MAX_STREAM_PAGES } = options;
  const key = JSON.stringify([
    streamMaxRows,
    streamMaxPages,
    source.analysis,
    source.path,
    source.countBy,
    source.countTrue,
    source.pagination,
    source.format,
    source.reduce,
  ]);
  if (source.stream) {
    const saved = summaries.get([first], key);
    if (saved) {
      options.onHit?.();
      const { rows, note } = JSON.parse(saved);
      if (note) options.onNote?.(note);
      return rows;
    }
  }
  const counts = source.countBy ? new Counts(source.countBy, source.countTrue) : undefined;
  // A position the caller chose asks for that page. A raw cursor stream starts there instead.
  const onePage =
    !source.pagination &&
    hasPosition(source.arguments) &&
    !(source.stream && !source.collectCursor && acceptsCursor(options.inputSchema));
  let nextPage:
    | ((root: Row, size: number, envelope?: boolean, rows?: Row[]) => PlanSource | undefined)
    | undefined =
    source.stream && !onePage
      ? paginator(source, { maxPages: streamMaxPages, maxRows: streamMaxRows })
      : undefined;
  let state: Row | undefined = source.reduce ? { ...source.reduce.initial } : undefined;
  let total = 0;
  let collected: Row[] | undefined;
  let collectedBytes = 2;
  let note: string | undefined;
  let current: CallResult | undefined = first;
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    const delivered = options.takePage?.(current!);
    const detect =
      page === 1 &&
      (source.stream || source.collectCursor) &&
      !source.pagination &&
      (!source.format || source.format === "json" || source.format === "values");
    let parsed: ReturnType<typeof pageOf> | undefined = pageOf(
      current!,
      detect && source.stream && !source.path ? { ...source, stream: false } : source,
      delivered,
      total,
    );
    if (detect && !source.path && !parsed.list) {
      const fields = (options.fields ?? []).map((name) => name.split(".")[0]);
      const path =
        fields.length || options.unwrap
          ? envelopePath(parsed.root, (key) => fields.includes(key))
          : undefined;
      if (path) source = { ...source, path };
      if (path || source.stream) parsed = pageOf(current!, source, delivered);
    }
    const failed = failureNote(parsed, source, total);
    if (failed) options.onNote?.("The read " + (note = failed));
    if (onePage) {
      const further =
        isPartialPage(parsed.root, parsed.rows.length) ||
        hasNextPage(parsed.root) ||
        looseNext(parsed.root, source.arguments)
          ? ONE_PAGE_NOTE
          : acceptsCursor(options.inputSchema)
            ? undefined
            : fullPageNote(options.inputSchema, source.arguments, parsed);
      if (further) options.onNote?.("The read " + (note = further));
    }
    // Keep complete single-page root objects intact. Only collect bounded
    // JSON pages when the tool accepts cursors and supplies a continuation.
    if (
      page === 1 &&
      !onePage &&
      options.cursorPath &&
      parsed.root?.nextCursor != null &&
      parsed.root.nextCursor !== ""
    ) {
      nextPage = paginator(source, { maxPages: 16, maxRows: 10000 });
      source = { ...source, path: options.cursorPath, stream: true };
      parsed = pageOf(current!, source, delivered);
      collected = [];
    } else if (
      detect &&
      !onePage &&
      (parsed.root?.nextCursor == null || !acceptsCursor(options.inputSchema))
    ) {
      const follow = !!(source.stream || options.collectAll);
      // A plain listing never follows pages, so no total is out of reach for it.
      const pager = autoPager(options.inputSchema, source.arguments, parsed, {
        maxPages: !follow ? Infinity : source.stream ? streamMaxPages : 16,
        maxRows: !follow ? Infinity : source.stream ? streamMaxRows : 10000,
      });
      const base = source;
      if (pager && follow && parsed.list) {
        nextPage = (root, _size, _envelope, rows = []) => {
          const next = pager(root, rows);
          return (
            next && {
              ...base,
              arguments: next,
              requestId: createHash("sha256")
                .update(JSON.stringify([base.requestId, next]))
                .digest("hex"),
            }
          );
        };
        if (!source.stream) {
          collected = [];
          source = { ...source, stream: true };
        }
      } else if (pager?.(parsed.root, parsed.rows)) {
        options.onNote?.(
          "First page only; more rows exist or may exist upstream. Use groupBy, max, min, sortBy or code to read every page.",
        );
        options.onPage?.(parsed.rows.length);
        return parsed.rows;
      } else if (!pager) {
        const further =
          parsed.list && looseNext(parsed.root, source.arguments)
            ? "names a further page that this tool cannot be asked for."
            : acceptsCursor(options.inputSchema)
              ? undefined
              : fullPageNote(options.inputSchema, source.arguments, parsed);
        if (further) options.onNote?.("The read " + (note = further));
      }
    }
    current = undefined;
    const rowCount = parsed.rows.length;
    total += rowCount;
    if (source.stream && total > streamMaxRows)
      throw new Error(`Stream exceeds ${streamMaxRows} rows. Narrow the query.`);
    if (!source.stream && !onePage)
      assertCompleteSinglePage(parsed.root, rowCount, parsed.envelope);
    if (!counts && !state && !collected) {
      options.onPage?.(rowCount);
      return parsed.rows;
    }
    const next = nextPage
      ? nextPage(parsed.root, rowCount, parsed.envelope, parsed.rows)
      : undefined;
    if (next && (page >= streamMaxPages || total >= streamMaxRows))
      throw new Error(
        `Stream exceeds ${streamMaxPages} pages or ${streamMaxRows} rows. Narrow the query.`,
      );
    let pageRows: Row[] | undefined = parsed.rows;
    // Release the parsed page envelope before awaiting reducer workers or the next page.
    parsed = undefined;
    if (collected) {
      collectedBytes +=
        Buffer.byteLength(JSON.stringify(pageRows)) -
        2 +
        (pageRows.length && collected.length ? 1 : 0);
      if (
        total > 10000 ||
        collectedBytes > MAX_READ_BYTES ||
        (next && (page >= 16 || total >= 10000))
      )
        throw new Error("Cursor read too large. Use groupBy or a streaming reducer.");
      collected.push(...pageRows);
      pageRows = undefined;
    } else if (state && source.reduce) {
      const currentState = state;
      const code = source.reduce.code;
      const chunkRows = pageRows;
      pageRows = undefined;
      state = await raceAbort(() => reduceRows(code, currentState, chunkRows, signal), signal);
    } else {
      counts!.add(pageRows);
      pageRows = undefined;
    }
    signal.throwIfAborted();
    options.onPage?.(rowCount);
    if (!next) break;
    current = await raceAbort(() => read(next), signal);
    // The earlier pages prove the query valid, so one retry can save the whole read.
    if (current.isError) current = await raceAbort(() => read(next), signal);
  }
  signal.throwIfAborted();
  if (collected) return collected;
  const rows = state ? [state] : counts!.rows();
  if (source.stream)
    summaries.put([first], JSON.stringify({ rows, note: note && "The read " + note }), key);
  return rows;
}
