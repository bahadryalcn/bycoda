import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { BlockList, isIP } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  WEB_RESEARCH_DEFAULT_READ_MAX_CHARS,
  WEB_RESEARCH_URL_MAX_CHARS,
  type WebReadInput,
  type WebReadResponse,
} from "../../src/shared/model/host-contracts/web-research";
import {
  isPublicAddress,
  pinnedGet,
  redirectLocation,
  type PinnedAddress,
  type PinnedReply,
} from "../security/public-https";
import { extractDocumentText } from "./html-to-text";
import { authorityRevoked, untilAborted, WebResearchToolError } from "./web-research-error";

export const WEB_READ_DEADLINE_MS = 12_000;
export const WEB_READ_MAX_BYTES = 1_048_576;
export const WEB_READ_MAX_REDIRECTS = 5;
/** Parsing runs on the Host's only thread, so it gets far less time than the network. */
const PARSE_BUDGET_MS = 2_000;

const ALLOWED_HTTP_PORTS = new Set(["", "80", "8080"]);
const ALLOWED_HTTPS_PORTS = new Set(["", "443", "8443"]);
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa"];
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);
/** In public ranges, yet never a public page: Azure's machine-local service, documentation. */
const blockedAddresses = new BlockList();
blockedAddresses.addAddress("168.63.129.16", "ipv4");
blockedAddresses.addSubnet("3fff::", 20, "ipv6");

const ALLOWED_EXACT_CONTENT_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/xml",
  "application/xml",
  "application/rss+xml",
  "application/atom+xml",
  "application/json",
  "application/ld+json",
]);

const TOO_LARGE = "Web page response exceeds the size limit.";
const blocked = (message: string) => new WebResearchToolError("blocked_address", message);
const privateAddress = () =>
  blocked("Private, loopback, link-local, CGNAT or reserved addresses are not allowed.");

function isReadableAddress(address: string): boolean {
  // A zone index (`%7`) names a local network interface.
  return (
    !address.includes("%") &&
    isPublicAddress(address) &&
    !blockedAddresses.check(address, isIP(address) === 6 ? "ipv6" : "ipv4")
  );
}

export type WebReadLookup = (hostname: string, signal: AbortSignal) => Promise<PinnedAddress[]>;
export type WebReadPinnedRequest = (
  url: URL,
  address: PinnedAddress,
  options: {
    headers: Record<string, string>;
    signal: AbortSignal;
    maxBytes: number;
    tooLarge: string;
    readable: (status: number, headers: IncomingHttpHeaders) => boolean;
  },
) => Promise<PinnedReply>;

export interface WebReadDependencies {
  /** Overrides DNS resolution (every returned IP is still checked with `isPublicAddress`). */
  lookupAddresses?: WebReadLookup;
  /** Overrides the pinned HTTP/HTTPS transport (for local fake-server tests). */
  pinnedRequest?: WebReadPinnedRequest;
  deadlineMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

function isAllowedContentType(raw: string | undefined): boolean {
  if (!raw) return false;
  const mediaType = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  if (ALLOWED_EXACT_CONTENT_TYPES.has(mediaType)) return true;
  return /^application\/[a-z0-9.+-]+\+json$/.test(mediaType);
}

function sanitizedMediaType(raw: string | undefined): string {
  const mediaType = raw?.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType.slice(0, 120) || "text/plain";
}

/** Validates an http/https URL before DNS resolution: public hostnames/IPs, safe ports, no credentials. */
export function validateWebReadUrl(raw: string, base?: string): URL {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > WEB_RESEARCH_URL_MAX_CHARS)
    throw new WebResearchToolError("invalid_input", "Invalid web page URL.");
  // Catch empty-credential authority forms such as `https://@example.com` or `//@example.com`.
  if (/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\/[^/?#]*@/.test(trimmed))
    throw blocked("URLs containing credentials are not allowed.");
  let url: URL;
  try {
    url = base ? new URL(trimmed, base) : new URL(trimmed);
  } catch {
    throw new WebResearchToolError("invalid_input", "Invalid web page URL.");
  }
  if (url.href.length > WEB_RESEARCH_URL_MAX_CHARS)
    throw new WebResearchToolError("invalid_input", "Web page URL is too long.");
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw blocked("Only http and https URLs are allowed.");
  if (url.username || url.password) throw blocked("URLs containing credentials are not allowed.");
  const allowedPorts = url.protocol === "https:" ? ALLOWED_HTTPS_PORTS : ALLOWED_HTTP_PORTS;
  if (!allowedPorts.has(url.port))
    throw blocked("Non-standard ports are not allowed; use default http(s) ports or 8080/8443.");

  const rawHost = url.hostname.toLowerCase();
  const bareHost = rawHost.replace(/^\[|\]$/g, "");
  const normalizedHost = bareHost.replace(/\.+$/, "");
  if (!normalizedHost) throw new WebResearchToolError("invalid_input", "Invalid web page URL.");
  if (
    BLOCKED_HOSTNAMES.has(normalizedHost) ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => normalizedHost.endsWith(suffix))
  )
    throw privateAddress();
  if (isIP(bareHost) !== 0 && !isReadableAddress(bareHost)) throw privateAddress();
  // The fragment never reaches the server, so two URLs that differ only there are the same page.
  url.hash = "";
  return url;
}

/**
 * The exact URL `web.read` fetches for `raw`, for comparing two URLs, or `undefined` when it would
 * refuse it. Pure: it resolves no name, so a host can still be refused once DNS answers.
 */
export function normalizeWebReadUrl(raw: string): string | undefined {
  try {
    return validateWebReadUrl(raw).href;
  } catch {
    return undefined;
  }
}

/** Low-level pinned plain-HTTP GET matching `host/security/public-https.ts`'s `pinnedGet` semantics. */
export function pinnedHttpGet(
  url: URL,
  address: PinnedAddress,
  options: {
    headers: Record<string, string>;
    signal: AbortSignal;
    maxBytes: number;
    tooLarge: string;
    readable: (status: number, headers: IncomingHttpHeaders) => boolean;
  },
): Promise<PinnedReply> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let answered = false;
    let activeResponse: { destroy(): void } | undefined;
    const onAbort = () => {
      activeResponse?.destroy();
      outgoing.destroy();
      done(() => reject(abortError(options.signal)));
    };
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      options.signal.removeEventListener("abort", onAbort);
      fn();
    };
    const outgoing = httpRequest(
      url,
      {
        method: "GET",
        signal: options.signal,
        agent: false,
        family: address.family,
        headers: options.headers,
        lookup: (_hostname, lookupOptions, callback) => {
          const cb = callback as unknown as (
            err: Error | null,
            addr: string | Array<{ address: string; family: number }>,
            family?: number,
          ) => void;
          if (
            typeof lookupOptions === "object" &&
            lookupOptions &&
            "all" in lookupOptions &&
            lookupOptions.all
          ) {
            cb(null, [{ address: address.address, family: address.family }]);
          } else {
            cb(null, address.address, address.family);
          }
        },
      },
      (response) => {
        answered = true;
        activeResponse = response;
        const status = response.statusCode ?? 0;
        const finish = (body: Buffer) =>
          done(() => resolve({ status, headers: response.headers, body }));
        const declaredLength = Number(response.headers["content-length"]);
        if (Number.isFinite(declaredLength) && declaredLength > options.maxBytes) {
          response.destroy();
          done(() => reject(new Error(options.tooLarge)));
          return;
        }
        if (!options.readable(status, response.headers)) {
          response.destroy();
          finish(Buffer.alloc(0));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > options.maxBytes) {
            response.destroy();
            done(() => reject(new Error(options.tooLarge)));
          } else {
            chunks.push(chunk);
          }
        });
        response.on("error", (error) => done(() => reject(error)));
        response.on("close", () => {
          if (!response.complete && !settled) {
            done(() =>
              reject(
                options.signal.aborted
                  ? abortError(options.signal)
                  : new Error("The server closed the connection before finishing the response."),
              ),
            );
          }
        });
        response.on("end", () => finish(Buffer.concat(chunks)));
      },
    );
    outgoing.on("error", (error) => done(() => reject(error)));
    outgoing.on("close", () => {
      if (!answered)
        done(() =>
          reject(
            options.signal.aborted
              ? abortError(options.signal)
              : new Error("The server closed the connection without an answer."),
          ),
        );
    });
    options.signal.addEventListener("abort", onAbort, { once: true });
    if (options.signal.aborted) {
      onAbort();
      return;
    }
    outgoing.end();
  });
}

function defaultPinnedRequest(
  url: URL,
  address: PinnedAddress,
  options: Parameters<WebReadPinnedRequest>[2],
): Promise<PinnedReply> {
  if (url.protocol === "https:") return pinnedGet(url, address, options);
  return pinnedHttpGet(url, address, options);
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error(typeof signal.reason === "string" ? signal.reason : "Web read aborted.");
  error.name = "AbortError";
  return error;
}

async function resolvePublicPinnedAddress(
  hostname: string,
  signal: AbortSignal,
  lookupAddresses: WebReadLookup = (name) => lookup(name, { all: true, verbatim: true }),
): Promise<PinnedAddress> {
  signal.throwIfAborted();
  const bare = hostname.replace(/^\[|\]$/g, "");
  const ipFamily = isIP(bare);
  if (ipFamily !== 0) {
    if (!isReadableAddress(bare)) throw privateAddress();
    return { address: bare, family: ipFamily };
  }
  const addresses = await untilAborted(lookupAddresses(bare, signal), signal);
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(({ address }) => !isReadableAddress(address)))
    throw privateAddress();
  return addresses[0]!;
}

/** Network errors quote host names, addresses and certificate text; only fixed causes pass. */
function connectionFailure(error: unknown): WebResearchToolError {
  if (error instanceof WebResearchToolError) return error;
  if (error instanceof Error && error.message === TOO_LARGE)
    return new WebResearchToolError("too_large", TOO_LARGE);
  return new WebResearchToolError("page_unavailable", "The web page could not be reached.");
}

function statusFailure(status: number): WebResearchToolError {
  if (status === 404 || status === 410)
    return new WebResearchToolError("page_not_found", `The web page was not found (${status}).`);
  if ([401, 402, 403, 407, 451].includes(status))
    return new WebResearchToolError(
      "access_refused",
      `The site refused access to the web page (${status}).`,
    );
  return new WebResearchToolError(
    "page_unavailable",
    `Web page request failed with status ${status}.`,
  );
}

function decodeContentEncoding(
  body: Buffer,
  encodingHeader: string | undefined,
  maxBytes: number,
): Buffer {
  const encoding = encodingHeader?.trim().toLowerCase();
  if (!encoding || encoding === "identity") return body;
  try {
    if (encoding === "gzip" || encoding === "x-gzip")
      return gunzipSync(body, { maxOutputLength: maxBytes });
    if (encoding === "deflate") return inflateSync(body, { maxOutputLength: maxBytes });
    if (encoding === "br") return brotliDecompressSync(body, { maxOutputLength: maxBytes });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE")
      throw new WebResearchToolError("too_large", TOO_LARGE);
    throw new WebResearchToolError(
      "unsupported_content",
      "Web page response could not be decoded.",
    );
  }
  throw new WebResearchToolError(
    "unsupported_content",
    "Unsupported content encoding in web page response.",
  );
}

/**
 * Fetches one public http/https URL safely: validates scheme/port/credentials, pins DNS per hop,
 * revalidates every redirect, sends no cookies or credentials, enforces body size/type/deadline,
 * and converts HTML to bounded plain text without executing scripts. Fails with a
 * `WebResearchToolError`, or with the caller's own reason when the caller aborts.
 */
export async function readWebPage(
  input: WebReadInput,
  options: {
    signal?: AbortSignal;
    authorized?: () => boolean | Promise<boolean>;
    deps?: WebReadDependencies;
  } = {},
): Promise<WebReadResponse> {
  const deps = options.deps ?? {};
  const timeout = AbortSignal.timeout(deps.deadlineMs ?? WEB_READ_DEADLINE_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    return await fetchPage(input, signal, options.authorized ?? (() => true), deps);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (timeout.aborted) throw timedOut();
    throw error;
  }
}

const timedOut = () => new WebResearchToolError("timeout", "The web page took too long.");

async function fetchPage(
  input: WebReadInput,
  signal: AbortSignal,
  authorized: () => boolean | Promise<boolean>,
  deps: WebReadDependencies,
): Promise<WebReadResponse> {
  const startedAt = monotonicNow();
  const deadlineMs = deps.deadlineMs ?? WEB_READ_DEADLINE_MS;
  const maxBytes = deps.maxBytes ?? WEB_READ_MAX_BYTES;
  const maxRedirects = deps.maxRedirects ?? WEB_READ_MAX_REDIRECTS;
  const maxChars = input.maxChars ?? WEB_RESEARCH_DEFAULT_READ_MAX_CHARS;
  const pinnedRequest = deps.pinnedRequest ?? defaultPinnedRequest;

  const checkReady = async () => {
    signal.throwIfAborted();
    if (!(await authorized())) throw authorityRevoked();
    signal.throwIfAborted();
  };

  await checkReady();
  const initialUrl = validateWebReadUrl(input.url);
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    await checkReady();
    const pinned = await resolvePublicPinnedAddress(
      currentUrl.hostname,
      signal,
      deps.lookupAddresses,
    ).catch((error: unknown) => {
      throw connectionFailure(error);
    });
    await checkReady();

    let tooLarge = false;
    const readable = (status: number, headers: IncomingHttpHeaders) => {
      const declaredLength = Number(headers["content-length"]);
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        tooLarge = true;
        return false;
      }
      return status >= 200 && status < 300 && isAllowedContentType(headers["content-type"]);
    };

    const reply = await untilAborted(
      pinnedRequest(currentUrl, pinned, {
        headers: {
          Accept:
            "text/html, application/xhtml+xml, text/plain, text/markdown, application/json;q=0.9",
          "Accept-Encoding": "identity",
          "User-Agent": "BycodaWebReader/1.0",
        },
        signal,
        maxBytes,
        tooLarge: TOO_LARGE,
        readable,
      }),
      signal,
    ).catch((error: unknown) => {
      throw connectionFailure(error);
    });
    signal.throwIfAborted();

    if (tooLarge) throw new WebResearchToolError("too_large", TOO_LARGE);

    const location = redirectLocation(reply);
    if (location !== undefined) {
      if (!location)
        throw new WebResearchToolError("page_unavailable", "Web page redirect has no location.");
      if (hop >= maxRedirects) break;
      currentUrl = validateWebReadUrl(location, currentUrl.href);
      continue;
    }

    if (reply.status < 200 || reply.status >= 300) throw statusFailure(reply.status);
    if (!isAllowedContentType(reply.headers["content-type"]))
      throw new WebResearchToolError(
        "unsupported_content",
        "Web page content type is not readable text.",
      );

    await checkReady();
    // Timers cannot fire while the parser runs, so the parser asks for itself.
    const parseStartedAt = monotonicNow();
    const check = () => {
      if (elapsedSince(startedAt) > deadlineMs || elapsedSince(parseStartedAt) > PARSE_BUDGET_MS)
        throw timedOut();
    };
    const rawBody = decodeContentEncoding(reply.body, reply.headers["content-encoding"], maxBytes);
    const extracted = extractDocumentText(
      rawBody,
      reply.headers["content-type"] ?? "text/plain",
      maxChars,
      { check },
    );

    return {
      url: initialUrl.href,
      finalUrl: currentUrl.href,
      title: extracted.title,
      text: extracted.text,
      truncated: extracted.truncated,
      contentType: sanitizedMediaType(reply.headers["content-type"]),
      bytesRead: rawBody.byteLength,
      untrustedData: true,
    };
  }

  throw new WebResearchToolError("page_unavailable", "Web page redirect limit exceeded.");
}
