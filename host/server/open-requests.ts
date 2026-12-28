import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";

/** Requests the Host still answers, each with its start, so a stop can wait for and name them. */
export type OpenRequests = Map<Promise<void>, { label: string; startedAt: number }>;

const REPORTED = 5;

/**
 * The first path segment only: the rest, and any query, can carry a token. A segment that is
 * not a plain lower-case word could be one itself and is recorded as "other".
 */
export function requestLabel(method: string | undefined, url: string | undefined): string {
  const segment = /^\/([a-z][a-z-]{0,23})(?=[/?]|$)/.exec(url ?? "")?.[1];
  return `${method ?? "GET"} ${segment ? `/${segment}` : "other"}`;
}

/** The oldest open requests, as "POST /rpc 1234ms", for a slow shutdown's log. */
export function openRequestSummary(
  requests: OpenRequests,
  now: () => number = monotonicNow,
): string {
  const at = now();
  const oldest = [...requests.values()].sort((a, b) => a.startedAt - b.startedAt);
  const named = oldest
    .slice(0, REPORTED)
    .map((entry) => `${entry.label} ${Math.round(elapsedSince(entry.startedAt, at))}ms`);
  if (oldest.length > REPORTED) named.push(`${oldest.length - REPORTED} more`);
  return named.join(", ");
}
