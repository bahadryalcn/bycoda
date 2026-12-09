import { truncateCodeUnits } from "../../../src/shared/lib/text/truncate";
import { pullRequestError } from "../../../src/shared/model/host-contracts/pull-requests";
import { GithubQuota, rateLimitedError, rateLimitStop, type ReadMode } from "./github-quota";
import type { TokenSource } from "./github-token";

export const GITHUB_API = "https://api.github.com";
const API_VERSION = "2022-11-28";
const USER_AGENT = "bycoda-host";
const JSON_MEDIA = "application/vnd.github+json";
export const DIFF_MEDIA = "application/vnd.github.diff";
const DEADLINE_MS = 30_000;
/** Diffs and job logs. */
export const SLOW_DEADLINE_MS = 60_000;
const CONCURRENCY = 6;
const ETAG_ENTRIES = 512;
const ETAG_TTL_MS = 60 * 60_000;
/** Larger bodies (big file lists, long comment pages) are not kept for revalidation. */
export const ETAG_BODY_BYTES = 256 * 1024;
/** What the ETag store holds at most, counted in response bytes. */
export const ETAG_TOTAL_BYTES = 16 * 1024 * 1024;
/** Error bodies are read only this far; they are short JSON documents. */
const ERROR_BODY_BYTES = 64 * 1024;

export type RequestOptions = {
  signal?: AbortSignal;
  /** Background reads stop earlier when quota runs low. Default interactive. */
  mode?: ReadMode;
  deadlineMs?: number;
};

export type RestOptions = RequestOptions & {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  accept?: string;
  query?: Record<string, string | number | undefined>;
};

export type GraphqlError = { type?: string; message: string; path?: (string | number)[] };

export type GithubHttpDeps = {
  token: TokenSource;
  quota?: GithubQuota;
  fetch?: typeof fetch;
  /** Wall clock for ETag ages and quota resets. */
  now?: () => number;
  concurrency?: number;
};

/** At most `limit` requests at once; waiters leave the queue when their caller gives up. */
class Gate {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    if (this.active >= this.limit) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const index = this.waiting.indexOf(start);
          if (index >= 0) this.waiting.splice(index, 1);
          reject(signal!.reason);
        };
        const start = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        this.waiting.push(start);
      });
    } else this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    };
  }
}

type EtagEntry = { etag: string; body: unknown; at: number; bytes: number };

const isAbort = (error: unknown) =>
  error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");

/** GitHub's `message` from an error body, bounded; never the request or its headers. */
function errorDetail(status: number, body: string): string {
  let message = "";
  try {
    const parsed = JSON.parse(body) as { message?: unknown; errors?: { message?: unknown }[] };
    message = typeof parsed.message === "string" ? parsed.message : "";
    const first = parsed.errors?.[0]?.message;
    if (typeof first === "string") message = message ? `${message}: ${first}` : first;
  } catch {
    message = "";
  }
  return truncateCodeUnits(
    message ? `GitHub returned ${status}: ${message}` : `GitHub returned ${status}`,
    500,
  );
}

/** Maps a refused REST or GraphQL request to its `PULL_REQUEST_<REASON>:` error. */
export function statusError(status: number, body: string): Error {
  const detail = errorDetail(status, body);
  if (status === 401)
    return pullRequestError(
      "UNAUTHENTICATED",
      "GitHub refused the sign-in token. Run gh auth login in a terminal, then try again.",
    );
  if (status === 403) return pullRequestError("FORBIDDEN", detail);
  if (status === 404 || status === 410) return pullRequestError("NOT_FOUND", detail);
  if (status === 408 || status === 504) return pullRequestError("TIMEOUT", detail);
  return pullRequestError("FAILED", detail);
}

/** Maps GraphQL `errors` to one error; `type` decides the reason. */
export function graphqlError(errors: GraphqlError[]): Error {
  const first = errors[0];
  const message = truncateCodeUnits(first?.message ?? "GitHub GraphQL request failed", 500);
  switch (first?.type) {
    case "NOT_FOUND":
      return pullRequestError("NOT_FOUND", message);
    case "FORBIDDEN":
    case "INSUFFICIENT_SCOPES":
      return pullRequestError("FORBIDDEN", message);
    case "UNAUTHENTICATED":
      return pullRequestError("UNAUTHENTICATED", message);
    default:
      return pullRequestError("FAILED", message);
  }
}

/** Reads a body up to `max` bytes; with `keepTail` the last `max` bytes instead of the first. */
async function readCapped(
  response: Response,
  max: number,
  keepTail: boolean,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      chunks.push(chunk.value);
      size += chunk.value.byteLength;
      if (size <= max) continue;
      truncated = true;
      if (!keepTail) break;
      while (chunks.length > 1 && size - chunks[0]!.byteLength >= max)
        size -= chunks.shift()!.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  let bytes = Buffer.concat(chunks);
  if (bytes.byteLength > max)
    bytes = keepTail ? bytes.subarray(bytes.byteLength - max) : bytes.subarray(0, max);
  // A cut can split a UTF-8 sequence; the decoder replaces the broken edge character.
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(bytes), truncated };
}

/**
 * GitHub API transport: one token, six requests at a time, a deadline on every request, quota
 * and rate-limit handling, an ETag store for REST GETs (a 304 returns the stored body and costs
 * no quota), and errors mapped to `PULL_REQUEST_<REASON>:`. A 401 rereads the token once.
 */
export class GithubHttp {
  readonly quota: GithubQuota;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly gate: Gate;
  private readonly etags = new Map<string, EtagEntry>();
  private etagBytes = 0;

  constructor(private readonly deps: GithubHttpDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.quota = deps.quota ?? new GithubQuota(this.now);
    this.fetchImpl = deps.fetch ?? fetch;
    this.gate = new Gate(deps.concurrency ?? CONCURRENCY);
  }

  /** A REST call returning parsed JSON, or `undefined` for 204. */
  async rest<T>(path: string, options: RestOptions = {}): Promise<T> {
    return (await this.restBody(path, options, "json")) as T;
  }

  /** A REST GET of text, e.g. a diff with `accept: DIFF_MEDIA`. */
  async restText(path: string, options: RestOptions = {}): Promise<string> {
    return (await this.restBody(path, options, "text")) as string;
  }

  /** A REST GET whose body may be huge (job logs): keeps the last `maxBytes`. */
  async restTail(
    path: string,
    maxBytes: number,
    options: RequestOptions = {},
  ): Promise<{ text: string; truncated: boolean }> {
    return await this.send(
      this.url(path),
      { method: "GET", headers: { accept: JSON_MEDIA } },
      "core",
      { deadlineMs: SLOW_DEADLINE_MS, ...options },
      (response) => readCapped(response, maxBytes, true),
    );
  }

  /** A GraphQL query or mutation; any error in the response throws. */
  async graphql<T>(
    query: string,
    variables: Record<string, unknown>,
    options: RequestOptions = {},
  ): Promise<T> {
    const result = await this.graphqlPartial<T>(query, variables, options);
    if (result.errors.length || result.data === null) throw graphqlError(result.errors);
    return result.data;
  }

  /** A GraphQL call that keeps partial data; aliased batches map `errors[].path[0]` per alias. */
  async graphqlPartial<T>(
    query: string,
    variables: Record<string, unknown>,
    options: RequestOptions = {},
  ): Promise<{ data: T | null; errors: GraphqlError[] }> {
    const parsed = await this.send(
      `${GITHUB_API}/graphql`,
      {
        method: "POST",
        headers: { accept: JSON_MEDIA, "content-type": "application/json" },
        body: JSON.stringify({ query, variables }),
      },
      "graphql",
      options,
      async (response) => (await response.json()) as { data?: T | null; errors?: GraphqlError[] },
    );
    const errors = Array.isArray(parsed.errors) ? parsed.errors : [];
    if (errors.some((error) => error.type === "RATE_LIMITED"))
      throw rateLimitedError(this.quota.pause());
    return { data: parsed.data ?? null, errors };
  }

  private url(path: string, query?: RestOptions["query"]): string {
    const url = new URL(path.startsWith("/") ? `${GITHUB_API}${path}` : `${GITHUB_API}/${path}`);
    for (const [key, value] of Object.entries(query ?? {}))
      if (value !== undefined) url.searchParams.set(key, String(value));
    return url.toString();
  }

  private async restBody(
    path: string,
    options: RestOptions,
    as: "json" | "text",
  ): Promise<unknown> {
    const method = options.method ?? "GET";
    const accept = options.accept ?? JSON_MEDIA;
    const url = this.url(path, options.query);
    // A diff is read once per head and can be megabytes; it is never kept for revalidation.
    const key = method === "GET" && accept !== DIFF_MEDIA ? `${accept} ${url}` : undefined;
    const cached = key ? this.etagEntry(key) : undefined;
    const headers: Record<string, string> = { accept };
    if (cached) headers["if-none-match"] = cached.etag;
    const init: RequestInit & { headers: Record<string, string> } = { method, headers };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    return await this.send(url, init, "core", options, async (response) => {
      if (response.status === 304 && cached) {
        cached.at = this.now();
        return cached.body;
      }
      if (response.status === 204) return undefined;
      const text = await response.text();
      // Some writes (reruns, approvals) answer 201/202 with an empty body.
      const body: unknown = as === "text" ? text : text.trim() ? JSON.parse(text) : undefined;
      const etag = response.headers.get("etag");
      if (key) {
        const bytes = Buffer.byteLength(text);
        if (etag && bytes <= ETAG_BODY_BYTES)
          this.remember(key, { etag, body, at: this.now(), bytes });
        else this.forget(key);
      }
      return body;
    });
  }

  private etagEntry(key: string): EtagEntry | undefined {
    const entry = this.etags.get(key);
    if (!entry) return undefined;
    this.forget(key);
    if (this.now() - entry.at > ETAG_TTL_MS) return undefined;
    this.remember(key, entry);
    return entry;
  }

  private forget(key: string) {
    const entry = this.etags.get(key);
    if (!entry) return;
    this.etags.delete(key);
    this.etagBytes -= entry.bytes;
  }

  private remember(key: string, entry: EtagEntry) {
    this.forget(key);
    this.etags.set(key, entry);
    this.etagBytes += entry.bytes;
    while (this.etags.size > ETAG_ENTRIES || this.etagBytes > ETAG_TOTAL_BYTES)
      this.forget(this.etags.keys().next().value!);
  }

  private async send<R>(
    url: string,
    init: RequestInit & { headers: Record<string, string> },
    resource: "core" | "graphql",
    options: RequestOptions,
    read: (response: Response) => Promise<R>,
  ): Promise<R> {
    this.quota.admit(resource, options.mode ?? "interactive");
    const release = await this.gate.acquire(options.signal);
    try {
      for (let attempt = 0; ; attempt += 1) {
        const token = await this.deps.token.get(options.signal);
        options.signal?.throwIfAborted();
        const deadline = AbortSignal.timeout(options.deadlineMs ?? DEADLINE_MS);
        const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
        try {
          const response = await this.fetchImpl(url, {
            ...init,
            headers: {
              ...init.headers,
              authorization: `Bearer ${token}`,
              "x-github-api-version": API_VERSION,
              "user-agent": USER_AGENT,
            },
            signal,
          });
          this.quota.observe(response.headers);
          if (response.status === 401 && attempt === 0) {
            await response.body?.cancel().catch(() => undefined);
            this.deps.token.invalidate();
            continue;
          }
          if (response.status === 304 || (response.status >= 200 && response.status < 300)) {
            const result = await read(response);
            this.quota.succeeded();
            return result;
          }
          const body = (await readCapped(response, ERROR_BODY_BYTES, false)).text;
          const stop = rateLimitStop(response.status, response.headers, body, this.now());
          if (stop) throw rateLimitedError(this.quota.pause(stop.until));
          if (response.status === 401) this.deps.token.invalidate();
          throw statusError(response.status, body);
        } catch (error) {
          if (options.signal?.aborted) throw options.signal.reason;
          if (error instanceof Error && error.message.startsWith("PULL_REQUEST_")) throw error;
          if (error instanceof SyntaxError)
            throw pullRequestError("FAILED", "GitHub sent a response Bycoda could not read.");
          if (isAbort(error) || deadline.aborted)
            throw pullRequestError("TIMEOUT", "GitHub did not answer in time.");
          throw pullRequestError("NETWORK", "GitHub could not be reached. Check the connection.");
        }
      }
    } finally {
      release();
    }
  }
}
