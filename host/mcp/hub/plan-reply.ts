/** What one upstream reply says about itself: failure, a further page, or a requested position. */
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { field, type Row } from "./plan-filter";
import { detectImplicitMore } from "./plan-pagination";

export const CURSOR_ARGS = [
  "cursor",
  "start_cursor",
  "startCursor",
  "nextCursor",
  "next_cursor",
  "after",
] as const;
export const TOKEN_ARGS = [
  "pageToken",
  "page_token",
  "nextPageToken",
  "next_page_token",
  "nextToken",
  "next_token",
  "NextToken",
] as const;
export const PAGE_ARGS = ["page", "pageNumber", "page_number"] as const;
export const OFFSET_ARGS = ["offset", "skip", "startAt", "start_at"] as const;

const META_KEYS = new Set(
  (
    "total totalcount totalitems totalpages count size page pages perpage pagesize pagenumber " +
    "currentpage lastpage limit offset skip startat maxresults cursor nextcursor nextpagetoken " +
    "nextpage prevcursor previouscursor previouspage prevpage next previous prev hasmore hasnext " +
    "hasnextpage hasprevious haspreviouspage islast pageinfo pagination paging meta metadata " +
    "responsemetadata links object type kind etag url self ok success status error errors warnings " +
    "message requestid incompleteresults expand resultsizeestimate totalresults totalhits " +
    "nextsynctoken nexttoken nexturl nextpageurl nextlink @odata.nextlink @odata.context " +
    "@odata.count"
  ).split(" "),
);
/** A field of a list envelope that describes the list and is not one of its records. */
export const isMeta = (key: string) => META_KEYS.has(key.replace(/[_-]/g, "").toLowerCase());

const isRecord = (value: unknown): value is Row =>
  !!value && typeof value === "object" && !Array.isArray(value);

const LINK_NAMES = [
  "next",
  "cursor",
  "next_url",
  "nextUrl",
  "next_page_url",
  "nextPageUrl",
  "nextLink",
  "next_link",
];
const LINK_PATHS = [
  "@odata.nextLink",
  ...["", "links.", "_links.", "paging.", "meta.", "pagination."].flatMap((prefix) =>
    LINK_NAMES.map((name) => prefix + name),
  ),
];
/** The one path whose name holds a dot. */
export const linkValue = (root: Row, path: string) =>
  path.startsWith("@") ? root[path] : field(root, path);

/** Whether a continuation value only repeats a position this call already sent, or ends the list. */
export function endsList(value: unknown, sent: Record<string, unknown>) {
  if (value == null || value === "" || value === false || value === 0 || value === "0") return true;
  return [...CURSOR_ARGS, ...TOKEN_ARGS].some((name) => sent[name] === value);
}

/** A token a tool can take back, as opposed to an address or a marker. */
export const isToken = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 4096 && !/:\/\/|^[/?]/.test(value);

/**
 * A further page under a name that services use loosely, such as `next` or `links.next`. Only
 * meaningful beside a list: a single record may have any field of these names.
 */
export function looseNext(root: unknown, sent: Record<string, unknown>) {
  if (!isRecord(root) || detectImplicitMore(root) === false) return undefined;
  for (const path of LINK_PATHS) {
    let value = linkValue(root, path);
    if (isRecord(value)) value = value.href ?? value.url;
    if (value !== undefined && typeof value !== "object" && !endsList(value, sent))
      return { path, value };
  }
  return undefined;
}

/** Whether the caller chose where to read, so the call asks for that one page. */
export function hasPosition(args: Record<string, unknown>) {
  const numbered = [...PAGE_ARGS, ...OFFSET_ARGS].some((name) =>
    /^\d+$/.test(String(args[name] ?? "")),
  );
  return (
    numbered ||
    [...CURSOR_ARGS, ...TOKEN_ARGS, "starting_after", "ending_before"].some((name) => {
      const value = args[name];
      // "*" and "0" ask for the start, and `after` is also the name of a date filter.
      return typeof value === "string" && !/^(?:\*|0)?$|^\d{4}-\d\d-\d\d/.test(value);
    })
  );
}

export const ONE_PAGE_NOTE =
  "returned the requested page only; other pages exist. Drop the page, offset or cursor argument to read every page.";

/** The error a reply reports although the call succeeded. */
export function replyFailure(root: unknown, list: boolean) {
  if (!isRecord(root)) return undefined;
  const present = (value: unknown) =>
    !!value && (typeof value !== "object" || Object.keys(value).length > 0);
  if (root.success !== false && root.ok !== false && !present(root.error) && !present(root.errors))
    return undefined;
  // A single record may have such fields as data, unless the reply is nothing but the failure.
  if (!list && !Object.keys(root).every(isMeta)) return undefined;
  const texts = [root.error, root.errors, root.message]
    .flat()
    .map((item) => (isRecord(item) ? (item.message ?? item.detail ?? item.error) : item))
    .filter((item): item is string => typeof item === "string" && !!item);
  const text = texts.join("; ").replace(/[\p{Cc}\s]+/gu, " ");
  return text ? truncateGraphemes(text, 160) : "no message";
}
