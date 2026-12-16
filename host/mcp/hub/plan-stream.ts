import {
  assertCompleteSinglePage,
  MAX_STREAM_PAGES,
  MAX_STREAM_ROWS,
  paginator,
  validatePagination,
} from "./plan-pagination";
import { reduceRows } from "./plan-transform";
import { field, type Row } from "./plan-filter";
import { planInputs, PlanCache } from "./plan-cache";
import type { CallResult } from "./tool-results";
import type { PlanSource } from "./execution-plan";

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

export function pageOf(
  result: CallResult,
  { path, stream, format }: PlanSource,
  delivered?: string,
) {
  if (result.isError) throw new Error("MCP read failed. Inspect the source separately.");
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
    };
  }
  if (format === "text") {
    if (result.truncated || !result.text) throw new Error("Expected complete MCP text.");
    return { root: {}, rows: [{ text: result.text }], envelope: false };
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
  return { rows, root, envelope };
}

export function scalar(row: Row, path: string) {
  const value = field(row, path);
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  throw new Error("Expected a scalar join, group or sort key.");
}

const summaries = new PlanCache();

class Counts {
  private groups = new Map<
    string | number | boolean,
    { key: string | number | boolean; count: number; trueCount?: number }
  >();
  private keyBytes = 0;
  constructor(
    private path: string,
    private countTrue?: string,
  ) {}
  add(rows: Row[]) {
    for (const row of rows) {
      const key = scalar(row, this.path);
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
      return JSON.parse(saved);
    }
  }
  const counts = source.countBy ? new Counts(source.countBy, source.countTrue) : undefined;
  let nextPage = source.stream
    ? paginator(source, { maxPages: streamMaxPages, maxRows: streamMaxRows })
    : undefined;
  let state: Row | undefined = source.reduce ? { ...source.reduce.initial } : undefined;
  let total = 0;
  let collected: Row[] | undefined;
  let collectedBytes = 2;
  let current: CallResult | undefined = first;
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    const delivered = options.takePage?.(current!);
    let parsed: ReturnType<typeof pageOf> | undefined = pageOf(current!, source, delivered);
    // Keep complete single-page root objects intact. Only collect bounded
    // JSON pages when the tool accepts cursors and supplies a continuation.
    if (
      page === 1 &&
      options.cursorPath &&
      parsed.root?.nextCursor != null &&
      parsed.root.nextCursor !== ""
    ) {
      nextPage = paginator(source, { maxPages: 16, maxRows: 10000 });
      source = { ...source, path: options.cursorPath, stream: true };
      parsed = pageOf(current!, source, delivered);
      collected = [];
    }
    current = undefined;
    const rowCount = parsed.rows.length;
    total += rowCount;
    if (source.stream && total > streamMaxRows)
      throw new Error(`Stream exceeds ${streamMaxRows} rows. Narrow the query.`);
    if (!source.stream) assertCompleteSinglePage(parsed.root, rowCount, parsed.envelope);
    if (!counts && !state && !collected) {
      options.onPage?.(rowCount);
      return parsed.rows;
    }
    const next = nextPage ? nextPage(parsed.root, rowCount, parsed.envelope) : undefined;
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
      if (total > 10000 || collectedBytes > 524288 || (next && (page >= 16 || total >= 10000)))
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
  }
  signal.throwIfAborted();
  if (collected) return collected;
  const rows = state ? [state] : counts!.rows();
  if (source.stream) summaries.put([first], JSON.stringify(rows), key);
  return rows;
}
