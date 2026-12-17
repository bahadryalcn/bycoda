import { remoteMachineFor, remoteRequest } from "../../connections/public/connections";
import { localHostRequest } from "../../connections/public/localHost";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { createStore } from "../../../shared/lib/store";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";

const AVAILABILITY_TTL_MS = 60_000;
const REMOTE_HTTPS_API_KINDS = new Set(["api", "gateway"]);
const REMOTE_HTTPS_API_ADAPTERS = new Set(["systemone", "decisions", "custom"]);

export type DecisionSourceAvailability = {
  id: string;
  kind: string;
  adapter: string;
  endpoint?: string;
  status?: string;
};

export type DecisionRoutingAvailability = {
  generic?: { sourceIds?: readonly string[] };
};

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
  ) {
    return true;
  }
  return /^\[?::ffff:(?:127\.|0\.|7f[0-9a-f]{2}:|0{0,2}[0-9a-f]{1,2}:)/i.test(normalized);
}

/**
 * Matches the Host `decision.assist` route filter (`generic`, `personalData: true`,
 * `remoteHttpsApiOnly: true`): at least one active remote HTTPS API/gateway source must be
 * eligible and `localOnlyPersonalData` must be off.
 */
export function hasAvailableDecisionAssistSource(
  sources: readonly DecisionSourceAvailability[],
  routing: DecisionRoutingAvailability | undefined,
  localOnlyPersonalData: boolean,
): boolean {
  if (localOnlyPersonalData) return false;
  const eligible = (source: DecisionSourceAvailability): boolean => {
    if (!REMOTE_HTTPS_API_KINDS.has(source.kind)) return false;
    if (!REMOTE_HTTPS_API_ADAPTERS.has(source.adapter)) return false;
    if (source.status === "stopped") return false;
    if (!source.endpoint) return false;
    try {
      const url = new URL(source.endpoint);
      if (url.protocol !== "https:") return false;
      if (url.username || url.password) return false;
      return !isLoopbackOrUnspecifiedHost(url.hostname);
    } catch {
      return false;
    }
  };
  const routeIds = routing?.generic?.sourceIds;
  const candidates = routeIds
    ? routeIds
        .map((id) => sources.find((source) => source.id === id))
        .filter((source): source is DecisionSourceAvailability => source !== undefined)
    : sources;
  return candidates.some(eligible);
}

type CacheEntry = {
  available: boolean;
  checkedAt: number;
};

type ProbeTarget =
  | { key: "local"; kind: "local" }
  | { key: string; kind: "machine"; machineId: string }
  | { key: string; kind: "env"; environmentId: string };

const store = createStore();
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<void>>();
let generation = 0;

export function decisionAssistTargetKey(options: { cwd?: string; machineId?: string }): string {
  return resolveTarget(options).key;
}

function resolveTarget({ cwd, machineId }: { cwd?: string; machineId?: string }): ProbeTarget {
  if (machineId) return { key: `machine:${machineId}`, kind: "machine", machineId };
  const remote = cwd ? parseRemotePath(cwd) : null;
  if (remote) {
    return { key: `env:${remote.environmentId}`, kind: "env", environmentId: remote.environmentId };
  }
  return { key: "local", kind: "local" };
}

type SourcesListResponse = { sources?: DecisionSourceAvailability[] };
type RoutingGetResponse = {
  routing?: DecisionRoutingAvailability;
  localOnlyPersonalData?: boolean;
};

async function fetchAvailability(target: ProbeTarget): Promise<boolean> {
  try {
    let sourcesResult: SourcesListResponse;
    let routingResult: RoutingGetResponse;
    if (target.kind === "machine") {
      [sourcesResult, routingResult] = await Promise.all([
        remoteRequest<SourcesListResponse>(target.machineId, "decisionModels.sources.list", {}),
        remoteRequest<RoutingGetResponse>(target.machineId, "decisionModels.routing.get", {}),
      ]);
    } else if (target.kind === "env") {
      const machine = await remoteMachineFor(target.environmentId);
      if (!machine) return false;
      [sourcesResult, routingResult] = await Promise.all([
        remoteRequest<SourcesListResponse>(
          machine.id,
          "decisionModels.sources.list",
          {},
          false,
          false,
          target.environmentId,
        ),
        remoteRequest<RoutingGetResponse>(
          machine.id,
          "decisionModels.routing.get",
          {},
          false,
          false,
          target.environmentId,
        ),
      ]);
    } else {
      [sourcesResult, routingResult] = await Promise.all([
        localHostRequest<SourcesListResponse>("decisionModels.sources.list", {}),
        localHostRequest<RoutingGetResponse>("decisionModels.routing.get", {}),
      ]);
    }
    return hasAvailableDecisionAssistSource(
      Array.isArray(sourcesResult?.sources) ? sourcesResult.sources : [],
      routingResult?.routing,
      Boolean(routingResult?.localOnlyPersonalData),
    );
  } catch {
    return false;
  }
}

export function readDecisionAssistAvailable(options: {
  cwd?: string;
  machineId?: string;
}): boolean {
  const key = decisionAssistTargetKey(options);
  return cache.get(key)?.available ?? false;
}

export function ensureDecisionAssistAvailability(options: {
  cwd?: string;
  machineId?: string;
}): void {
  const target = resolveTarget(options);
  const existing = cache.get(target.key);
  if (existing && elapsedSince(existing.checkedAt) < AVAILABILITY_TTL_MS) return;
  if (inFlight.has(target.key)) return;
  const gen = generation;
  const run = fetchAvailability(target)
    .then((available) => {
      if (gen !== generation) return;
      const previous = cache.get(target.key)?.available;
      cache.set(target.key, { available, checkedAt: monotonicNow() });
      if (previous !== available) store.notify();
    })
    .catch(() => undefined)
    .finally(() => {
      if (inFlight.get(target.key) === run) inFlight.delete(target.key);
    });
  inFlight.set(target.key, run);
}

export function subscribeDecisionAssistAvailability(
  options: { cwd?: string; machineId?: string },
  listener: () => void,
): () => void {
  ensureDecisionAssistAvailability(options);
  return store.subscribe(() => {
    ensureDecisionAssistAvailability(options);
    listener();
  });
}

/** Clears cached availability so mounted decision-assist triggers re-probe immediately. */
export function invalidateDecisionAssistAvailability(): void {
  generation += 1;
  cache.clear();
  inFlight.clear();
  store.notify();
}

/** Test helper to seed cached availability for a target without hitting Host RPCs. */
export function seedDecisionAssistAvailabilityForTest(
  options: { cwd?: string; machineId?: string },
  available: boolean,
): void {
  const key = decisionAssistTargetKey(options);
  cache.set(key, { available, checkedAt: monotonicNow() });
  store.notify();
}
