import { createHash } from "node:crypto";
import { field, type Row } from "./plan-filter";
import { detectImplicitMore, detectImplicitTotal, detectTotalPages } from "./plan-pagination";
import {
  CURSOR_ARGS,
  endsList,
  isMeta,
  isToken,
  linkValue,
  looseNext,
  OFFSET_ARGS,
  PAGE_ARGS,
  TOKEN_ARGS,
} from "./plan-reply";

type Arguments = Record<string, unknown>;
/** Takes each page in order and returns the arguments of the next one, or undefined at the end. */
export type AutoPager = (root: Row, rows: Row[]) => Arguments | undefined;

const SIZE_ARGS = [
  "perPage",
  "per_page",
  "pageSize",
  "page_size",
  "limit",
  "maxResults",
  "max_results",
  "first",
] as const;

/** Where services report the next page, with the arguments that accept that value. */
const CONTINUATIONS: [string, readonly string[]][] = [
  ...["", "meta.", "pagination.", "response_metadata."].flatMap(
    (prefix): [string, readonly string[]][] => [
      [prefix + "nextCursor", CURSOR_ARGS],
      [prefix + "next_cursor", CURSOR_ARGS],
      [prefix + "nextPageToken", TOKEN_ARGS],
      [prefix + "next_page_token", TOKEN_ARGS],
      [prefix + "nextToken", TOKEN_ARGS],
      [prefix + "next_token", TOKEN_ARGS],
      [prefix + "NextToken", TOKEN_ARGS],
      [prefix + "nextPage", PAGE_ARGS],
      [prefix + "next_page", PAGE_ARGS],
    ],
  ),
  ["pageInfo.endCursor", ["after", "cursor"]],
  ["page_info.end_cursor", ["after", "cursor"]],
];

function properties(inputSchema: unknown): Record<string, unknown> {
  const props = (inputSchema as { properties?: unknown } | undefined)?.properties;
  return props && typeof props === "object" ? (props as Record<string, unknown>) : {};
}

function numericArg(props: Record<string, unknown>, names: readonly string[]) {
  return names.find((name) => {
    if (!Object.hasOwn(props, name)) return false;
    const type = (props[name] as { type?: unknown } | null)?.type;
    return [type].flat().some((t) => t === "integer" || t === "number");
  });
}

function schemaNumber(props: Record<string, unknown>, name: string, key: string) {
  const value = (props[name] as Record<string, unknown> | null)?.[key];
  return typeof value === "number" ? value : undefined;
}

/** The largest page a tool allows, from its schema or a description such as "Default 30, max 100." */
function maximumSize(props: Record<string, unknown>, name: string) {
  const declared = schemaNumber(props, name, "maximum");
  if (declared !== undefined) return declared;
  const text = (props[name] as { description?: unknown } | null)?.description;
  const match =
    typeof text === "string" &&
    /\b(?:max(?:imum)?|up to|at most|between \d+ and)\D{0,12}(\d{1,6})\b/i.exec(text);
  return match ? Number(match[1]) : undefined;
}

const POSITION_ARGS = [
  ...CURSOR_ARGS,
  ...TOKEN_ARGS,
  ...PAGE_ARGS,
  ...OFFSET_ARGS,
  "starting_after",
  "ending_before",
];
/** Large enough to save most round trips, and what services commonly allow. */
const FULL_PAGE = 100;

/**
 * Asks for the largest stated page when every page will be read anyway: a list of 300 rows then
 * takes 3 round trips instead of 30. A size, position or larger default of the tool stays.
 */
export function withFullPages(inputSchema: unknown, args: Arguments): Arguments {
  const props = properties(inputSchema);
  const has = (name: string) => Object.hasOwn(props, name);
  if (!POSITION_ARGS.some(has)) return args;
  if ([...SIZE_ARGS, ...POSITION_ARGS].some((name) => args[name] !== undefined)) return args;
  const name = numericArg(props, SIZE_ARGS);
  const size = name && Math.min(maximumSize(props, name) ?? 0, FULL_PAGE);
  if (!name || !size || size <= (schemaNumber(props, name, "default") ?? 0)) return args;
  return { ...args, [name]: size };
}

/**
 * Whether a finished read is known to hold every row the arguments select. `followed` means that
 * a pager ran until it saw the last page.
 */
export function readsEveryRow(inputSchema: unknown, args: Arguments, followed: boolean) {
  if (POSITION_ARGS.some((name) => args[name] !== undefined)) return false;
  if (followed) return true;
  // A tool that states its arguments and offers none for paging sends the whole list.
  const props = (inputSchema as { properties?: object } | undefined)?.properties;
  return !!props && ![...SIZE_ARGS, ...POSITION_ARGS].some((name) => Object.hasOwn(props, name));
}

/** The page size in force, from the call or the tool's declared default. */
function pageSize(props: Record<string, unknown>, args: Arguments) {
  for (const name of SIZE_ARGS) {
    if (!Object.hasOwn(props, name)) continue;
    const size = args[name] ?? schemaNumber(props, name, "default");
    // A server may silently cap a larger request, so a short page proves nothing without a limit.
    if (typeof size === "number" && size > 0)
      return { size, trusted: size <= (maximumSize(props, name) ?? 0) };
  }
  return undefined;
}

function continuation(root: Row) {
  for (const [path, accepted] of CONTINUATIONS) {
    const value = field(root, path);
    if ((typeof value === "string" && value) || typeof value === "number")
      return { path, accepted };
  }
  return undefined;
}

/** The continuation of a reply or of the only object it wraps, such as `{content:{result:{...}}}`. */
function wrappedContinuation(root: unknown) {
  let level = root;
  let prefix = "";
  for (let depth = 0; depth < 4 && isRecord(level); depth++) {
    const found = continuation(level);
    if (found) return { ...found, prefix };
    const keys = Object.keys(level).filter((key) => !isMeta(key));
    if (keys.length !== 1 || !/^[\w-]{1,64}$/.test(keys[0]) || keys[0] === "__proto__")
      return undefined;
    prefix += keys[0] + ".";
    level = level[keys[0]];
  }
  return undefined;
}

/** Whether a reply names a further page. */
export function hasNextPage(root: unknown) {
  return isRecord(root) && (!!wrappedContinuation(root) || detectImplicitMore(root) === true);
}

/** Fails on the first page instead of spending every allowed read on a list that cannot fit. */
function assertReachable(
  total: number | undefined,
  pageRows: number,
  { maxPages, maxRows }: { maxPages: number; maxRows: number },
) {
  if (total !== undefined && (total > maxRows || (pageRows && total > pageRows * maxPages)))
    throw new Error(
      `The tool reports ${total} rows, more than ${maxPages} pages of ${pageRows} or ${maxRows} rows. Narrow the filters or request larger pages.`,
    );
}

const digest = (rows: Row[]) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");

/** Follows a loosely named token until it is absent or only repeats the one just sent. */
function linkPager(
  path: string,
  argument: string,
  args: Arguments,
  limits: { maxPages: number; maxRows: number },
): AutoPager {
  const seen = new Set<unknown>([args[argument]]);
  let sent = args;
  let previous: string | undefined;
  return (root, rows) => {
    if (detectImplicitMore(root) === false) return undefined;
    assertReachable(detectImplicitTotal(root)?.value, rows.length, limits);
    const value = linkValue(root, path);
    if (endsList(value, sent)) return undefined;
    const current = digest(rows);
    if (!isToken(value) || seen.has(value) || (rows.length && current === previous))
      throw new Error("Invalid or repeated MCP cursor.");
    previous = current;
    seen.add(value);
    return (sent = { ...args, [argument]: value });
  };
}

/**
 * Detects how a tool pages from its declared input and its first reply, so callers never have to
 * describe it. Returns undefined when nothing suggests more rows can be requested. Following stops
 * only on evidence of the last page; repeated or contradictory pages throw instead of miscounting.
 * A reply without a row array, such as a map keyed by name, is followed by its token only: each
 * page is then one row.
 */
export function autoPager(
  inputSchema: unknown,
  args: Arguments,
  first: { root: Row; rows: Row[]; list: boolean },
  limits: { maxPages: number; maxRows: number },
): AutoPager | undefined {
  const props = properties(inputSchema);
  let collected = 0;

  const found = wrappedContinuation(first.root);
  // `next` and `cursor` are followed only as a token the tool declares an argument for.
  const link = !found && first.list ? looseNext(first.root, args) : undefined;
  if (link && isToken(link.value)) {
    const accepts = [...CURSOR_ARGS, ...TOKEN_ARGS].find((name) => Object.hasOwn(props, name));
    if (accepts) return linkPager(link.path, accepts, args, limits);
  }
  const argument = found?.accepted.find((name) => Object.hasOwn(props, name));
  const numbered = found?.accepted === PAGE_ARGS;
  // Code that follows the token of such a reply itself asks for one page at a time.
  if (!first.list && (!argument || numbered || args[argument] !== undefined)) return undefined;
  if (found && argument && !(numbered && args[argument] !== undefined)) {
    const seen = new Set<unknown>([args[argument]]);
    return (root, rows) => {
      collected += rows.length;
      const level = found.prefix ? field(root, found.prefix.slice(0, -1)) : root;
      if (!isRecord(level)) throw new Error("Partial MCP page. A later page has another shape.");
      const more = detectImplicitMore(level);
      if (more === false) return undefined;
      const known = first.list ? detectImplicitTotal(level)?.value : undefined;
      assertReachable(known, first.rows.length, limits);
      const next = field(level, found.path);
      if (next == null || next === "" || next === false) {
        const total = args[argument] === undefined ? known : undefined;
        if (more || (total !== undefined && collected < total))
          throw new Error("Partial MCP page. The tool reports more rows without a next cursor.");
        return undefined;
      }
      if ((typeof next !== "string" && typeof next !== "number") || seen.has(next))
        throw new Error("Invalid or repeated MCP cursor.");
      if (typeof next === "string" && next.length > 4096) throw new Error("Invalid MCP cursor.");
      seen.add(next);
      return { ...args, [argument]: next };
    };
  }

  if (Object.hasOwn(props, "starting_after") && detectImplicitMore(first.root) === true) {
    const seen = new Set<unknown>([args.starting_after]);
    return (root, rows) => {
      if (detectImplicitMore(root) !== true) return undefined;
      const id = rows.at(-1)?.id;
      if (typeof id !== "string" || !id || seen.has(id))
        throw new Error("Partial MCP page. The last row has no new id to continue from.");
      seen.add(id);
      return { ...args, starting_after: id };
    };
  }

  const page = numericArg(props, PAGE_ARGS);
  const numeric = page ?? numericArg(props, OFFSET_ARGS);
  // An explicit page is a deliberate single read. Following it would count a manual loop twice.
  if (!numeric || [...PAGE_ARGS, ...OFFSET_ARGS].some((name) => args[name] !== undefined))
    return undefined;
  const echoed = page ? field(first.root, page) : undefined;
  const start =
    schemaNumber(props, numeric, "default") ??
    (typeof echoed === "number"
      ? echoed
      : page && schemaNumber(props, numeric, "minimum") !== 0
        ? 1
        : 0);
  const size = pageSize(props, args);
  const expected = detectImplicitTotal(first.root)?.value;
  const firstCount = first.rows.length;
  let pages = 0;
  let previous: string | undefined;
  return (root, rows) => {
    const count = rows.length;
    collected += count;
    pages++;
    const total = detectImplicitTotal(root)?.value;
    const totalPages = page ? detectTotalPages(root) : undefined;
    const more =
      detectImplicitMore(root) ?? (totalPages === undefined ? undefined : pages < totalPages);
    if (total !== expected || (total !== undefined && collected > total))
      throw new Error("Missing or inconsistent pagination total.");
    if (total !== undefined ? collected === total : more === false) return undefined;
    assertReachable(total, firstCount, limits);
    if (total !== undefined && more === false)
      throw new Error("Pagination flag conflicts with total.");
    if (!count) {
      if (total !== undefined || more)
        throw new Error("Partial MCP page. The tool returned an empty page before the last row.");
      return undefined;
    }
    if (total === undefined && more === undefined) {
      if (pages === 1 ? size?.trusted && count < size.size : count < firstCount) return undefined;
    }
    const current = digest(rows);
    if (current === previous)
      throw new Error(
        `The tool returned the same page twice, so its rows cannot be counted. Pass ${numeric} explicitly to read one page.`,
      );
    previous = current;
    return { ...args, [numeric]: start + (page ? pages : collected) };
  };
}

/** Explains a full page that nothing proves to be the last one. */
export function fullPageNote(
  inputSchema: unknown,
  args: Arguments,
  { root, rows, list }: { root: Row; rows: Row[]; list: boolean },
) {
  const pages = list ? detectTotalPages(root) : undefined;
  if (pages !== undefined && pages > 1) return `holds one of ${pages} pages only.`;
  const size = list ? pageSize(properties(inputSchema), args)?.size : undefined;
  if (
    size === undefined ||
    rows.length < size ||
    detectImplicitTotal(root) ||
    detectImplicitMore(root) !== undefined ||
    CONTINUATIONS.some(([path]) => field(root, path) !== undefined)
  )
    return undefined;
  return `returned a full page of ${rows.length} rows; more may exist upstream.`;
}

const isRecord = (value: unknown): value is Row =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * Finds the row array of a pure list envelope such as `{issues:[...], totalCount}`. An object with
 * any field of its own (an issue with labels, for example) is a record and keeps its root.
 * `uses` tells whether the caller addresses a key, so code written for the root keeps the root.
 */
export function envelopePath(root: unknown, uses: (key: string) => boolean): string | undefined {
  const path: string[] = [];
  const outer: string[] = [];
  let value = root;
  while (path.length < 3) {
    if (!isRecord(value)) return undefined;
    const keys = Object.keys(value);
    let own = keys.filter((key) => !isMeta(key));
    // A record never announces a next page, so extra fields beside one belong to the list.
    if (own.length > 1 && (continuation(value) || detectImplicitMore(value) !== undefined)) {
      const level = value;
      own = own.filter((key) => Array.isArray(level[key]));
    }
    if (own.length !== 1 || !/^[\w-]{1,64}$/.test(own[0]) || own[0] === "__proto__")
      return undefined;
    outer.push(...keys);
    path.push(own[0]);
    value = value[own[0]];
    if (!Array.isArray(value)) continue;
    if (!value.every(isRecord)) return undefined;
    const row = value[0] as Row | undefined;
    if (outer.some((key) => uses(key) && !(row && Object.hasOwn(row, key)))) return undefined;
    return path.join(".");
  }
  return undefined;
}

/** Whether program source reads a property of this name: `.key`, `["key"]` or destructuring. */
export function codeUses(code: string) {
  return (key: string) =>
    /^[\w-]+$/.test(key) &&
    new RegExp(
      `\\.\\s*${key}(?![\\w$]|\\s*\\()|\\[\\s*["'\`]${key}["'\`]\\s*\\]|` +
        `\\{[^{}]*\\b${key}\\b[^{}]*\\}\\s*(?:=(?!=)|\\)\\s*=>)`,
    ).test(code);
}
