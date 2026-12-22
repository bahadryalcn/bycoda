import { createHash } from "node:crypto";
import type { PlanSource } from "./execution-plan";
import { field, type Row } from "./plan-filter";

export const MAX_STREAM_PAGES = 100;
export const MAX_STREAM_ROWS = 100000;

const FORBIDDEN_ARGS = new Set(["__proto__", "prototype", "constructor"]);

const IMPLICIT_TOTAL_PATHS = [
  "total",
  "totalCount",
  "total_count",
  "totalItems",
  "total_items",
  "meta.total",
  "meta.totalCount",
  "meta.total_count",
  "pagination.total",
  "pagination.totalCount",
  "pagination.total_count",
  "pageInfo.total",
  "pageInfo.totalCount",
  "pageInfo.total_count",
] as const;

const IMPLICIT_MORE_PATHS = [
  "hasMore",
  "has_more",
  "hasNext",
  "has_next",
  "hasNextPage",
  "has_next_page",
  "meta.hasMore",
  "meta.has_more",
  "meta.hasNextPage",
  "pagination.hasMore",
  "pagination.has_more",
  "pagination.hasNextPage",
  "pageInfo.hasNextPage",
  "pageInfo.hasMore",
] as const;

const IMPLICIT_LAST_PATHS = [
  "isLast",
  "is_last",
  "meta.isLast",
  "meta.is_last",
  "pagination.isLast",
  "pagination.is_last",
] as const;

const IMPLICIT_CURSOR_PATHS = [
  "nextCursor",
  "next_cursor",
  "nextPageToken",
  "next_page_token",
  "meta.nextCursor",
  "meta.next_cursor",
  "pagination.nextCursor",
  "pagination.next_cursor",
] as const;

const IMPLICIT_NEXT_PAGE_PATHS = ["nextPage", "next_page"] as const;

function isObject(value: unknown): value is Row {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function detectImplicitTotal(root: Row): { path: string; value: number } | undefined {
  let found: { path: string; value: number } | undefined;
  for (const path of IMPLICIT_TOTAL_PATHS) {
    const value = field(root, path);
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) continue;
    if (found && found.value !== value)
      throw new Error("Missing or inconsistent pagination total.");
    if (!found) found = { path, value };
  }
  return found;
}

/** The number of pages a numbered list reports, for example `{orders, page, total_pages}`. */
export function detectTotalPages(root: Row): number | undefined {
  for (const prefix of ["", "meta.", "pagination.", "page_info.", "pageInfo."])
    for (const name of [
      "total_pages",
      "totalPages",
      "page_count",
      "pageCount",
      "last_page",
      "lastPage",
    ]) {
      const value = field(root, prefix + name);
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
    }
  return undefined;
}

export function detectImplicitMore(root: Row): boolean | undefined {
  let more: boolean | undefined;
  for (const path of IMPLICIT_MORE_PATHS) {
    const value = field(root, path);
    if (typeof value !== "boolean") continue;
    if (more !== undefined && more !== value) throw new Error("Conflicting pagination flags.");
    more = value;
  }
  for (const path of IMPLICIT_LAST_PATHS) {
    const value = field(root, path);
    if (typeof value !== "boolean") continue;
    const derived = !value;
    if (more !== undefined && more !== derived) throw new Error("Conflicting pagination flags.");
    more = derived;
  }
  return more;
}

function hasImplicitContinuation(
  root: Row,
  excludeCursorPath?: string,
  includeNextPage = true,
): boolean {
  for (const path of IMPLICIT_CURSOR_PATHS) {
    if (path === excludeCursorPath) continue;
    // Some services close the last page with an empty cursor.
    if (field(root, path) != null && field(root, path) !== "") return true;
  }
  if (includeNextPage) {
    for (const path of IMPLICIT_NEXT_PAGE_PATHS) {
      const value = field(root, path);
      if (value != null && value !== false) return true;
    }
  }
  return false;
}

const PARTIAL_PAGE =
  "Partial MCP page. Remove explicit page, offset or cursor arguments to read every page, or narrow the filters. In mcp.execute, stream:true with countBy or reduce also accepts pagination.";

export function assertCompleteSinglePage(root: Row, size: number, envelope: boolean) {
  if (!isObject(root)) return;
  const implicitFlag = detectImplicitMore(root);
  if (implicitFlag === true || hasImplicitContinuation(root)) throw new Error(PARTIAL_PAGE);
  if (!envelope) return;
  const declared = detectImplicitTotal(root);
  if (declared && declared.value > size) throw new Error(PARTIAL_PAGE);
}

/** Whether a reply says that more rows exist than the ones it holds. */
export function isPartialPage(root: Row, size: number) {
  return (
    detectImplicitMore(root) === true ||
    hasImplicitContinuation(root) ||
    (detectImplicitTotal(root)?.value ?? 0) > size
  );
}

export function validatePagination(source: PlanSource) {
  const { stream, countBy, countTrue, reduce, pagination: p, format } = source;
  if (format === "media" && source.path)
    throw new Error("Media selects native parts directly. Omit path.");
  if ((stream && !!reduce === !!countBy) || (countTrue && !countBy) || (!stream && (reduce || p)))
    throw new Error(
      "stream needs exactly one of countBy or reduce. countTrue requires countBy. pagination and reduce require stream.",
    );
  if (format === "text" && (stream || source.path))
    throw new Error("Plain text uses a single text row without path or stream.");
  if (
    reduce &&
    (!Object.keys(reduce.initial).length ||
      Buffer.byteLength(JSON.stringify(reduce.initial)) > 16384)
  )
    throw new Error("Reducer needs a nonempty initial state up to 16 KiB.");
  if (!p) return;
  if (p.argument && FORBIDDEN_ARGS.has(p.argument)) throw new Error("Invalid pagination argument.");
  if (p.morePath && p.lastPath) throw new Error("Choose morePath or lastPath.");
  if (p.mode === "cursor") {
    if (p.pageSize || p.totalPath)
      throw new Error("Cursor pagination uses nextPath and optional morePath or lastPath.");
    return;
  }
  const start = source.arguments[p.argument ?? p.mode];
  if (
    typeof start !== "number" ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    p.nextPath ||
    !(p.morePath || p.lastPath || p.totalPath || p.pageSize)
  )
    throw new Error(
      "Numeric pagination needs an initial nonnegative argument and a stop condition.",
    );
  if (p.totalPath && p.mode === "page" && (!p.pageSize || start < 1))
    throw new Error("Page totals require pageSize and one-based pages.");
}

export function paginator(
  source: PlanSource,
  limits: { maxPages?: number; maxRows?: number } = {},
) {
  validatePagination(source);
  const maxPages = limits.maxPages ?? MAX_STREAM_PAGES;
  const maxRows = limits.maxRows ?? MAX_STREAM_ROWS;
  const p = source.pagination;
  const mode = p?.mode ?? "cursor";
  const argument = p?.argument ?? mode;
  const initial = source.arguments[argument];
  let current = initial;
  const seen = new Set<unknown>(initial != null ? [initial] : []);
  let collected = 0;
  let expectedTotal: number | undefined;
  let trackedTotalPath: string | undefined = p?.totalPath;

  return (root: Row, size: number, envelope = true): PlanSource | undefined => {
    collected += size;
    const objRoot = isObject(root);
    let more: boolean | undefined;
    const flag = p?.morePath ?? p?.lastPath;
    if (flag) {
      const value = objRoot ? field(root, flag) : undefined;
      if (typeof value !== "boolean") throw new Error("Missing or invalid pagination flag.");
      more = p?.lastPath ? !value : value;
    }
    const implicitFlag = !flag && objRoot ? detectImplicitMore(root) : undefined;

    const readTrackedTotal = (): number | undefined => {
      if (p?.totalPath) {
        const value = objRoot ? field(root, p.totalPath) : undefined;
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
          throw new Error("Missing or inconsistent pagination total.");
        return value;
      }
      if (!objRoot || !envelope) {
        if (trackedTotalPath) throw new Error("Missing or inconsistent pagination total.");
        return undefined;
      }
      const detected = detectImplicitTotal(root);
      if (trackedTotalPath) {
        const value = field(root, trackedTotalPath);
        if (
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < 0 ||
          (detected && detected.value !== value)
        )
          throw new Error("Missing or inconsistent pagination total.");
        return value;
      }
      if (detected) {
        trackedTotalPath = detected.path;
        return detected.value;
      }
      return undefined;
    };

    let next: unknown;
    if (mode === "cursor") {
      const cursorPath = p?.nextPath ?? "nextCursor";
      next = objRoot ? field(root, cursorPath) : undefined;
      const startedAtBeginning = initial == null || initial === "";
      const total = readTrackedTotal();
      if (total !== undefined) {
        if (total < collected || (expectedTotal !== undefined && total !== expectedTotal))
          throw new Error("Missing or inconsistent pagination total.");
        if (startedAtBeginning && total > maxRows)
          throw new Error(`Stream exceeds ${maxPages} pages or ${maxRows} rows. Narrow the query.`);
        expectedTotal = total;
        if (startedAtBeginning) {
          const remaining = collected < total;
          if (more !== undefined && more !== remaining)
            throw new Error("Pagination flag conflicts with total.");
          if (more === undefined && implicitFlag !== undefined && implicitFlag !== remaining)
            throw new Error("Pagination flag conflicts with total.");
        }
      }
      if (more === false) return;
      if (next == null) {
        if (more === true) throw new Error("Invalid or repeated MCP nextCursor.");
        if (objRoot && (implicitFlag === true || hasImplicitContinuation(root, cursorPath)))
          throw new Error(
            "Partial MCP page without a cursor this tool accepts. Narrow the filters. In mcp.execute, set pagination.nextPath and argument.",
          );
        if (expectedTotal !== undefined && startedAtBeginning && collected < expectedTotal)
          throw new Error(PARTIAL_PAGE);
        return;
      }
      if (more === undefined && implicitFlag === false)
        throw new Error(
          "Pagination flag conflicts with cursor. Configure pagination.morePath or lastPath.",
        );
      if (typeof next !== "string" || !next.length || next.length > 4096 || seen.has(next))
        throw new Error("Invalid or repeated MCP nextCursor.");
    } else {
      const n = Number(current);
      const initialNum = Number(initial);
      if (p?.pageSize && size > p.pageSize) throw new Error("Server exceeded expected pageSize.");
      const total = readTrackedTotal();
      if (total !== undefined) {
        const end =
          mode === "offset"
            ? n + size
            : p?.pageSize
              ? (initialNum === 0 ? n : n - 1) * p.pageSize + size
              : initialNum <= 1
                ? collected
                : undefined;
        if (end !== undefined && !Number.isSafeInteger(end))
          throw new Error("Invalid pagination range.");
        if (
          (end !== undefined ? total < end : total < collected) ||
          (expectedTotal !== undefined && total !== expectedTotal)
        )
          throw new Error("Missing or inconsistent pagination total.");
        const startOffset =
          mode === "offset"
            ? initialNum
            : p?.pageSize
              ? (initialNum === 0 ? initialNum : initialNum - 1) * p.pageSize
              : initialNum <= 1
                ? 0
                : undefined;
        if (startOffset !== undefined) {
          const requiredRows = total - startOffset;
          if (
            requiredRows > maxRows ||
            (mode === "page" && p?.pageSize && requiredRows > p.pageSize * maxPages)
          )
            throw new Error(
              `Stream exceeds ${maxPages} pages or ${maxRows} rows. Narrow the query.`,
            );
        }
        expectedTotal = total;
        if (end !== undefined) {
          const remaining = end < total;
          if (more !== undefined && more !== remaining)
            throw new Error("Pagination flag conflicts with total.");
          if (more === undefined && implicitFlag !== undefined && implicitFlag !== remaining)
            throw new Error("Pagination flag conflicts with total.");
          more = remaining;
        }
      }
      const shouldContinue = more ?? (implicitFlag === false ? false : size === p?.pageSize);
      if (!shouldContinue) {
        if (!flag && implicitFlag === true)
          throw new Error("Partial MCP page. Configure pagination.morePath or lastPath.");
        if (objRoot && hasImplicitContinuation(root, undefined, !flag))
          throw new Error(PARTIAL_PAGE);
        return;
      }
      if (!size || (mode === "page" && p?.pageSize && size !== p.pageSize))
        throw new Error("Incomplete intermediate page.");
      const nextNum = n + (mode === "page" ? 1 : size);
      if (!Number.isSafeInteger(nextNum) || nextNum <= n || seen.has(nextNum))
        throw new Error("Invalid pagination range.");
      next = nextNum;
    }
    current = next;
    seen.add(next);
    const requestId = createHash("sha256")
      .update(JSON.stringify([source.requestId, argument, next]))
      .digest("hex");
    return { ...source, requestId, arguments: { ...source.arguments, [argument]: next } };
  };
}
