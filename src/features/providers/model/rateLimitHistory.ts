import { useQuery } from "@tanstack/react-query";
import { remoteRequest } from "../../connections/public/connections";
import type { RemoteMachine } from "../../connections/public/protocol";
import {
  HOST_USAGE_QUOTA_HISTORY,
  HOST_USAGE_QUOTA_HISTORY_IMPORT_METHOD,
  HOST_USAGE_QUOTA_HISTORY_METHOD,
  QUOTA_HISTORY_RETENTION_MS,
  QuotaHistoryReadResultSchema,
  QuotaHistorySampleSchema,
  type QuotaHistorySample,
} from "../../../shared/model/host-contracts/usage-quota-history";
import { localHostWith } from "./hostAccountQuota";

/**
 * Provider quota history is kept by this computer's Host, which makes every quota reading.
 * Older builds kept a copy in localStorage, where it filled the origin's quota; that copy is
 * handed to the Host once and then removed.
 */
export type QuotaSample = QuotaHistorySample;
export type RateLimitHistory = {
  samples: readonly QuotaSample[];
  /** `unavailable`: no local Host keeps history (an older Host, or outside the desktop app). */
  state: "loading" | "ready" | "unavailable" | "error";
};

const LEGACY_KEY = "bycoda.quotaHistory.v1";
const LEGACY_SEGMENT_PREFIX = `${LEGACY_KEY}.segment.`;
const QUERY_KEY = ["usage-quota-history"] as const;
const empty: readonly QuotaSample[] = [];

const request = <T>(machine: RemoteMachine, method: string, params: unknown) =>
  remoteRequest<T>(machine.id, method, params, false, false, machine.environmentId);

function legacyRaws(): Map<string, string> {
  const raws = new Map<string, string>();
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (key !== LEGACY_KEY && !key?.startsWith(LEGACY_SEGMENT_PREFIX)) continue;
    const raw = localStorage.getItem(key);
    if (raw !== null) raws.set(key, raw);
  }
  return raws;
}

/** Readable samples of one stored value; an unreadable value or row contributes nothing. */
export function parseLegacyQuotaSamples(raw: string, cutoff: number): QuotaSample[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data.flatMap((row: unknown) => {
    if (!row || typeof row !== "object") return [];
    const value = row as Record<string, unknown>;
    const parsed = QuotaHistorySampleSchema.safeParse({
      ...value,
      at: typeof value.at === "number" ? Math.round(value.at) : value.at,
      resetsAt: typeof value.resetsAt === "number" ? Math.round(value.resetsAt) : value.resetsAt,
    });
    return parsed.success && parsed.data.at > cutoff ? [parsed.data] : [];
  });
}

/**
 * Sends what older builds stored to the Host (an idempotent merge, so windows may race) and
 * removes a key only after the Host accepted it and only if no one rewrote it meanwhile.
 */
export async function importLegacyQuotaHistory(machine: RemoteMachine): Promise<void> {
  const raws = legacyRaws();
  if (!raws.size) return;
  const cutoff = Date.now() - QUOTA_HISTORY_RETENTION_MS;
  const samples = [...raws.values()]
    .flatMap((raw) => parseLegacyQuotaSamples(raw, cutoff))
    .sort((a, b) => a.at - b.at);
  for (let index = 0; index < samples.length; index += IMPORT_CHUNK)
    await request(machine, HOST_USAGE_QUOTA_HISTORY_IMPORT_METHOD, {
      samples: samples.slice(index, index + IMPORT_CHUNK),
    });
  for (const [key, raw] of raws)
    if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
}

/** Small requests: one rejected oversized request would keep the keys forever. */
const IMPORT_CHUNK = 5_000;
let handOver: Promise<void> | undefined;

/**
 * Moves an older build's stored history to this computer's Host once per window; quota polling
 * calls it at startup so the storage is freed without opening the Usage page. Never rejects:
 * the stored copy stays until the Host accepted it, and a failure is retried on the next call.
 */
export function handOverLegacyQuotaHistory(): Promise<void> {
  handOver ??= (async () => {
    if (!legacyRaws().size) return;
    const machine = await localHostWith(HOST_USAGE_QUOTA_HISTORY);
    if (!machine) {
      // An older Host: keep the stored copy and look again on a later call.
      handOver = undefined;
      return;
    }
    await importLegacyQuotaHistory(machine);
  })().catch((error: unknown) => {
    handOver = undefined;
    console.warn("Could not hand the stored limit history to the Host", error);
  });
  return handOver;
}

async function readHistory(): Promise<QuotaSample[] | null> {
  const machine = await localHostWith(HOST_USAGE_QUOTA_HISTORY);
  if (!machine) return null;
  await handOverLegacyQuotaHistory();
  const result = QuotaHistoryReadResultSchema.parse(
    await request(machine, HOST_USAGE_QUOTA_HISTORY_METHOD, {
      sinceMs: Date.now() - QUOTA_HISTORY_RETENTION_MS,
    }),
  );
  return result.samples;
}

/** This computer's recorded quota readings, oldest first. */
export function useRateLimitHistory(active = true): RateLimitHistory {
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: readHistory,
    enabled: active,
    staleTime: 60_000,
    // Readings arrive with each quota refresh (about every two minutes).
    refetchInterval: active ? 120_000 : false,
    retry: 1,
  });
  if (!active) return { samples: empty, state: "ready" };
  if (query.data === null) return { samples: empty, state: "unavailable" };
  if (query.data) return { samples: query.data, state: "ready" };
  return { samples: empty, state: query.isError ? "error" : "loading" };
}
