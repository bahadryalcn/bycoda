import { redactSecretValues } from "../secrets/secret-redact";
import { sanitizeUntrustedLabel } from "./name-matcher";
import { VALID_ENTITY_ID_RE, type RawHaState } from "./ha-allowlist";
import { resolveSameOriginRedirect, type ValidatedSmartHomeUrl } from "./url-policy";

export type SmartHomeClientErrorCode =
  | "unauthorized"
  | "not_found"
  | "offline"
  | "redirect_rejected"
  | "timeout"
  | "aborted"
  | "invalid_response"
  | "http_error";

export class SmartHomeClientError extends Error {
  readonly code: SmartHomeClientErrorCode;
  readonly httpStatus?: number;
  /** True only when no connection was made, so Home Assistant cannot have seen the request. */
  readonly neverSent: boolean;
  constructor(
    code: SmartHomeClientErrorCode,
    message: string,
    httpStatus?: number,
    neverSent = false,
  ) {
    super(message);
    this.name = "SmartHomeClientError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.neverSent = neverSent;
  }

  /** True when a write certainly had no effect. Everything else must be reported as unknown. */
  get definitelyRefused(): boolean {
    return (
      this.neverSent ||
      this.code === "redirect_rejected" ||
      this.httpStatus === 400 ||
      this.httpStatus === 401 ||
      this.httpStatus === 403 ||
      this.httpStatus === 404
    );
  }
}

export type HaConfigSummary = {
  locationName?: string;
  version?: string;
  state?: string;
};

export type HaAreaMap = {
  available: boolean;
  areas: string[];
  /** Complete untrusted area names. Sanitize them before showing. */
  entityAreas: Map<string, string>;
};

export type HomeAssistantClientOptions = {
  url: ValidatedSmartHomeUrl;
  token: string;
  request?: typeof fetch;
  readTimeoutMs?: number;
  writeTimeoutMs?: number;
  maxResponseBytes?: number;
};

const DEFAULT_READ_TIMEOUT_MS = 8_000;
const DEFAULT_WRITE_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_SAME_ORIGIN_GET_REDIRECTS = 2;
const SAFE_SEGMENT_RE = /^[a-z][a-z0-9_]*$/;

/** Official Home Assistant Jinja2 template functions (`areas`, `area_name`, `area_entities`, `to_json`). */
const AREAS_TEMPLATE =
  '{%- set ns = namespace(items=[]) -%}{%- for a in areas() -%}{%- set ns.items = ns.items + [{"area_id": a, "name": area_name(a), "entities": area_entities(a)}] -%}{%- endfor -%}{{ ns.items | to_json }}';

function combineSignals(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; timeoutSignal: AbortSignal } {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) return { signal: timeoutSignal, timeoutSignal };
  return { signal: AbortSignal.any([callerSignal, timeoutSignal]), timeoutSignal };
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new SmartHomeClientError(
          "invalid_response",
          "Home Assistant response exceeded the allowed size limit.",
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/** Name lookup and connect failures happen before any byte of the request is sent. */
function failedBeforeConnecting(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  if (!cause || typeof cause !== "object") return false;
  const attempts = cause instanceof AggregateError ? cause.errors : [cause];
  return (
    attempts.length > 0 &&
    attempts.every((attempt: { syscall?: unknown; code?: unknown } | undefined) => {
      return (
        attempt?.syscall === "connect" ||
        attempt?.syscall === "getaddrinfo" ||
        attempt?.code === "UND_ERR_CONNECT_TIMEOUT"
      );
    })
  );
}

function parseRawState(raw: unknown): RawHaState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.entity_id !== "string" || typeof obj.state !== "string") return undefined;
  const attributes =
    obj.attributes && typeof obj.attributes === "object" && !Array.isArray(obj.attributes)
      ? (obj.attributes as Record<string, unknown>)
      : {};
  return {
    entity_id: obj.entity_id,
    state: obj.state,
    attributes,
    ...(typeof obj.last_changed === "string" ? { last_changed: obj.last_changed } : {}),
    ...(typeof obj.last_updated === "string" ? { last_updated: obj.last_updated } : {}),
  };
}

/**
 * HTTP client for one pinned Home Assistant origin.
 * Uses `redirect: "manual"` on every request so tokens are never forwarded to another origin.
 */
export class HomeAssistantClient {
  private readonly request: typeof fetch;
  private readonly readTimeoutMs: number;
  private readonly writeTimeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly url: ValidatedSmartHomeUrl;
  private readonly token: string;

  constructor(options: HomeAssistantClientOptions) {
    this.url = options.url;
    this.token = options.token;
    this.request = options.request ?? fetch;
    this.readTimeoutMs = options.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
    this.writeTimeoutMs = options.writeTimeoutMs ?? DEFAULT_WRITE_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  }

  private redact(text: string): string {
    return redactSecretValues(text, [{ name: "home-assistant-token", value: this.token }]);
  }

  private async fetchApi(
    method: "GET" | "POST",
    apiPath: string,
    options: { body?: unknown; signal?: AbortSignal; timeoutMs: number },
  ): Promise<{ status: number; text: string }> {
    let currentUrl = `${this.url.baseUrl}${apiPath}`;
    const serializedBody = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const { signal, timeoutSignal } = combineSignals(options.signal, options.timeoutMs);

    for (let redirectCount = 0; ; redirectCount++) {
      let response: Response;
      try {
        response = await this.request(currentUrl, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: "application/json",
            ...(serializedBody !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          ...(serializedBody !== undefined ? { body: serializedBody } : {}),
          redirect: "manual",
          signal,
        });
      } catch (error) {
        if (options.signal?.aborted) {
          throw new SmartHomeClientError("aborted", "Home Assistant request was cancelled.");
        }
        if (timeoutSignal.aborted || (error instanceof Error && error.name === "TimeoutError")) {
          throw new SmartHomeClientError(
            "timeout",
            "Home Assistant did not respond before the deadline.",
          );
        }
        throw new SmartHomeClientError(
          "offline",
          this.redact(
            "Could not reach Home Assistant. Check that the server is running and reachable.",
          ),
          undefined,
          failedBeforeConnecting(error),
        );
      }

      if (isRedirectStatus(response.status)) {
        // Cancel any unread redirect body to avoid socket leaks.
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get("location");
        let nextUrl: string;
        try {
          nextUrl = resolveSameOriginRedirect(this.url.origin, currentUrl, location);
        } catch (redirectError) {
          throw new SmartHomeClientError(
            "redirect_rejected",
            this.redact(
              redirectError instanceof Error
                ? redirectError.message
                : "Home Assistant redirected to another origin; request refused.",
            ),
            response.status,
          );
        }
        // Never silently follow redirects on mutating POST requests.
        if (method !== "GET" || redirectCount >= MAX_SAME_ORIGIN_GET_REDIRECTS) {
          throw new SmartHomeClientError(
            "redirect_rejected",
            method !== "GET"
              ? "Home Assistant redirected a write request; request refused."
              : "Home Assistant returned too many redirects; request refused.",
            response.status,
          );
        }
        currentUrl = nextUrl;
        continue;
      }

      let text: string;
      try {
        text = await readBoundedText(response, this.maxResponseBytes);
      } catch (readError) {
        if (readError instanceof SmartHomeClientError) throw readError;
        if (options.signal?.aborted) {
          throw new SmartHomeClientError("aborted", "Home Assistant request was cancelled.");
        }
        if (timeoutSignal.aborted) {
          throw new SmartHomeClientError(
            "timeout",
            "Home Assistant response timed out while reading.",
          );
        }
        throw new SmartHomeClientError(
          "offline",
          "Connection to Home Assistant closed before the response finished.",
        );
      }

      if (response.status === 401 || response.status === 403) {
        throw new SmartHomeClientError(
          "unauthorized",
          "Home Assistant rejected the access token.",
          response.status,
        );
      }
      if (response.status === 404) {
        throw new SmartHomeClientError(
          "not_found",
          "Requested Home Assistant endpoint or entity was not found.",
          404,
        );
      }
      if (!response.ok) {
        throw new SmartHomeClientError(
          "http_error",
          `Home Assistant returned HTTP ${response.status}.`,
          response.status,
        );
      }
      return { status: response.status, text };
    }
  }

  async getConfig(signal?: AbortSignal): Promise<HaConfigSummary> {
    const { text } = await this.fetchApi("GET", "/api/config", {
      signal,
      timeoutMs: this.readTimeoutMs,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new SmartHomeClientError(
        "invalid_response",
        "Home Assistant returned invalid config JSON.",
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new SmartHomeClientError(
        "invalid_response",
        "Home Assistant config payload was malformed.",
      );
    }
    const obj = parsed as Record<string, unknown>;
    return {
      locationName: sanitizeUntrustedLabel(obj.location_name, 160) || undefined,
      version: sanitizeUntrustedLabel(obj.version, 80) || undefined,
      state: sanitizeUntrustedLabel(obj.state, 64) || undefined,
    };
  }

  async getStates(signal?: AbortSignal): Promise<RawHaState[]> {
    const { text } = await this.fetchApi("GET", "/api/states", {
      signal,
      timeoutMs: this.readTimeoutMs,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new SmartHomeClientError(
        "invalid_response",
        "Home Assistant returned invalid states JSON.",
      );
    }
    if (!Array.isArray(parsed)) {
      throw new SmartHomeClientError(
        "invalid_response",
        "Home Assistant states payload was not a list.",
      );
    }
    const out: RawHaState[] = [];
    for (const item of parsed) {
      const state = parseRawState(item);
      if (state) out.push(state);
    }
    return out;
  }

  async getState(entityId: string, signal?: AbortSignal): Promise<RawHaState | undefined> {
    if (!VALID_ENTITY_ID_RE.test(entityId)) {
      throw new Error(`Invalid Home Assistant entity_id "${entityId}".`);
    }
    try {
      const { text } = await this.fetchApi("GET", `/api/states/${encodeURIComponent(entityId)}`, {
        signal,
        timeoutMs: this.readTimeoutMs,
      });
      const parsed: unknown = JSON.parse(text);
      const state = parseRawState(parsed);
      if (!state) {
        throw new SmartHomeClientError(
          "invalid_response",
          "Home Assistant returned an invalid entity state.",
        );
      }
      return state;
    } catch (error) {
      if (error instanceof SmartHomeClientError && error.code === "not_found") {
        return undefined;
      }
      if (error instanceof SmartHomeClientError) throw error;
      throw new SmartHomeClientError(
        "invalid_response",
        "Home Assistant returned invalid entity state JSON.",
      );
    }
  }

  /** Queries area assignments via `POST /api/template`. Degrades gracefully if unavailable. */
  async getAreaMap(signal?: AbortSignal): Promise<HaAreaMap> {
    try {
      const { text } = await this.fetchApi("POST", "/api/template", {
        body: { template: AREAS_TEMPLATE },
        signal,
        timeoutMs: this.readTimeoutMs,
      });
      const parsed: unknown = JSON.parse(text);
      if (!Array.isArray(parsed)) {
        return { available: false, areas: [], entityAreas: new Map() };
      }
      const areas: string[] = [];
      const seenAreas = new Set<string>();
      const entityAreas = new Map<string, string>();
      for (const entry of parsed) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const item = entry as Record<string, unknown>;
        const areaName = sanitizeUntrustedLabel(item.name, 100);
        if (!areaName) continue;
        if (!seenAreas.has(areaName)) {
          seenAreas.add(areaName);
          areas.push(areaName);
        }
        if (Array.isArray(item.entities)) {
          for (const eid of item.entities) {
            if (typeof eid === "string" && VALID_ENTITY_ID_RE.test(eid)) {
              entityAreas.set(eid, item.name as string);
            }
          }
        }
      }
      return { available: true, areas, entityAreas };
    } catch (error) {
      // Templates need an administrator token. Without one, areas are unavailable and the gate
      // asks more often; a wrong token still fails on the state request made alongside.
      if (
        error instanceof SmartHomeClientError &&
        (error.code === "redirect_rejected" || error.code === "aborted")
      ) {
        throw error;
      }
      return { available: false, areas: [], entityAreas: new Map() };
    }
  }

  async callService(
    domain: string,
    service: string,
    serviceData: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<RawHaState[]> {
    if (!SAFE_SEGMENT_RE.test(domain) || !SAFE_SEGMENT_RE.test(service)) {
      throw new Error("Invalid Home Assistant service domain or name.");
    }
    const { text } = await this.fetchApi(
      "POST",
      `/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`,
      {
        body: serviceData,
        signal,
        timeoutMs: this.writeTimeoutMs,
      },
    );
    if (!text.trim()) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    const out: RawHaState[] = [];
    for (const item of parsed) {
      const state = parseRawState(item);
      if (state) out.push(state);
    }
    return out;
  }
}
