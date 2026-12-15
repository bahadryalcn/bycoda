import { isAllowedAuthHeader } from "./contract-adapters/common";
import {
  DEFAULT_THRESHOLD,
  type DecisionConfig,
  type DecisionSource,
  type DecisionTaskType,
} from "./decision-types";

export type PlannedSource = { source: DecisionSource; threshold: number };

export type PlanRouteOptions = {
  /** Restrict planned sources strictly to remote HTTPS API/gateway sources. */
  remoteHttpsApiOnly?: boolean;
  localOnly?: boolean;
};

/** Default order when a task has no route: local, then API, then gateway, then LLM. */
const KIND_ORDER: DecisionSource["kind"][] = ["local", "api", "gateway", "llm"];
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const REMOTE_HTTPS_API_KINDS = new Set<DecisionSource["kind"]>(["api", "gateway"]);
const REMOTE_HTTPS_API_ADAPTERS = new Set<DecisionSource["adapter"]>([
  "systemone",
  "decisions",
  "custom",
]);

function isLoopbackOrUnspecifiedHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/, "");
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "localhost.localdomain" ||
    normalized.endsWith(".localhost.localdomain") ||
    normalized === "127.0.0.1" ||
    normalized.startsWith("127.") ||
    normalized === "0.0.0.0" ||
    normalized.startsWith("0.") ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    normalized === "::" ||
    normalized === "[::]" ||
    normalized === "[0:0:0:0:0:0:0:1]" ||
    normalized === "[0:0:0:0:0:0:0:0]"
  )
    return true;
  // IPv4-mapped IPv6 loopback (127.0.0.0/8) or unspecified (0.0.0.0/8) in dotted or URL-normalized hex form.
  if (/^\[?::ffff:(?:127\.|0\.|7f[0-9a-f]{2}:|0{0,2}[0-9a-f]{1,2}:)/i.test(normalized)) return true;
  return false;
}

/**
 * A local source must never use an LLM harness and must point at loopback without credentials when
 * it names an endpoint. Otherwise the "personal data stays local" rule could send data to a remote
 * host or cloud harness through a source labeled local.
 */
export function isLocalSource(source: DecisionSource): boolean {
  if (source.kind !== "local") return false;
  if (source.adapter === "llm-structured") return false;
  if (!source.endpoint) return true;
  try {
    const url = new URL(source.endpoint);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (url.username || url.password) return false;
    return LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/**
 * True only for remote HTTPS API/gateway sources with an HTTP decision contract adapter.
 * Excludes local runtimes, local LLM harnesses, non-HTTPS URLs, URL credentials, loopback/unspecified
 * hosts, and invalid custom auth headers.
 */
export function isRemoteHttpsApiSource(source: DecisionSource): boolean {
  if (!REMOTE_HTTPS_API_KINDS.has(source.kind)) return false;
  if (!REMOTE_HTTPS_API_ADAPTERS.has(source.adapter)) return false;
  if (source.status === "stopped") return false;
  if (source.authHeader !== undefined && !isAllowedAuthHeader(source.authHeader)) return false;
  if (!source.endpoint) return false;
  try {
    const url = new URL(source.endpoint);
    if (url.protocol !== "https:") return false;
    if (url.username || url.password) return false;
    if (isLoopbackOrUnspecifiedHost(url.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Ordered sources for one task. An empty list means nothing may answer; the caller then reports
 * "unavailable" and never falls back to a remote source for personal data.
 */
export function planRoute(
  config: DecisionConfig,
  taskType: DecisionTaskType,
  personalData: boolean,
  options: PlanRouteOptions = {},
): PlannedSource[] {
  const route = config.routing[taskType];
  const threshold =
    route && route.threshold > 0 && route.threshold <= 1 ? route.threshold : DEFAULT_THRESHOLD;
  let sources: DecisionSource[];
  if (route) {
    const byId = new Map(config.sources.map((source) => [source.id, source]));
    const seen = new Set<string>();
    sources = [];
    for (const id of route.sourceIds) {
      const source = byId.get(id);
      if (source && !seen.has(id)) {
        seen.add(id);
        sources.push(source);
      }
    }
  } else {
    sources = KIND_ORDER.flatMap((kind) => config.sources.filter((source) => source.kind === kind));
  }
  if (options.localOnly || (personalData && config.localOnlyPersonalData))
    sources = sources.filter(isLocalSource);
  if (options.remoteHttpsApiOnly) sources = sources.filter(isRemoteHttpsApiSource);
  return sources.map((source) => ({ source, threshold }));
}
