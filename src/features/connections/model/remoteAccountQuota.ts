import { createStore } from "../../../shared/lib/store";
import {
  exhaustedResetAt,
  idleRateLimits,
  type ProviderRateLimits,
  type RateLimitProvider,
  type RateLimitWindow,
} from "../../../shared/model/provider-quota";
import { remoteRequest } from "./connections";

type RemoteLimitWindow = {
  usedPercent: number;
  windowMinutes: number;
  resetsAt: number | null;
};

type RemoteLimitsReport = {
  sampledAt: number;
  providers: Array<{
    provider: RateLimitProvider;
    cards: Array<{
      kind: "session" | "weekly" | "monthly";
      model: string | null;
      accounts: Array<{
        id: string;
        reading: RemoteLimitWindow;
      }>;
    }>;
    accounts: Array<{
      id: string;
      status: "ok" | "unavailable" | "error";
      error: string | null;
      observedAt?: number | null;
    }>;
  }>;
};

export type ModelSourceAccountUsage = {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => Record<string, ProviderRateLimits>;
  load: (force?: boolean) => Promise<void>;
};

const REMOTE_QUOTA_TTL_MS = 120_000;
const MAX_REMOTE_QUOTA_ENTRIES = 16;

type Entry = {
  usage: Record<string, ProviderRateLimits>;
  loadedAt: number;
  pending?: Promise<void>;
  listeners: ReturnType<typeof createStore>;
  handle: ModelSourceAccountUsage;
};

const entries = new Map<string, Entry>();
const EMPTY: Record<string, ProviderRateLimits> = {};

/** Convert a Host `usage.limits.read` report into the desktop `provider:accountId` map. */
export function remoteLimitsReportToUsage(
  report: RemoteLimitsReport | undefined,
): Record<string, ProviderRateLimits> {
  if (!report || !Array.isArray(report.providers)) return EMPTY;
  const out: Record<string, ProviderRateLimits> = {};
  for (const provider of report.providers) {
    for (const account of provider.accounts) {
      const base: ProviderRateLimits = {
        ...idleRateLimits(provider.provider),
        status: account.status,
        error: account.error,
        updatedAt: account.observedAt ?? report.sampledAt,
      };
      for (const card of provider.cards) {
        // Only account-wide windows gate all models of an account.
        if (card.model !== null) continue;
        const match = card.accounts.find((item) => item.id === account.id);
        if (!match) continue;
        const win: RateLimitWindow = {
          usedPercent: match.reading.usedPercent,
          windowMinutes: match.reading.windowMinutes,
          resetsAt: match.reading.resetsAt,
        };
        const existing = base[card.kind];
        if (!existing || win.usedPercent > existing.usedPercent) base[card.kind] = win;
      }
      out[`${provider.provider}:${account.id}`] = base;
    }
  }
  return out;
}

/** True while an entry is still fresh or all exhausted accounts have future resets and no unexhausted account is stale. */
function isEntryFresh(entry: Entry, now: number): boolean {
  if (entry.loadedAt <= 0) return false;
  if (now - entry.loadedAt < REMOTE_QUOTA_TTL_MS) return true;
  const values = Object.values(entry.usage);
  if (!values.length) return false;
  return values.every((limits) => exhaustedResetAt(limits, now) !== undefined);
}

/** Shared per-Host quota handle for remote ModelSources; skips polling while exhausted until reset. */
export function remoteHostAccountUsage(
  machineId: string,
  environmentId: string,
): ModelSourceAccountUsage {
  const key = JSON.stringify([machineId, environmentId]);
  const existing = entries.get(key);
  if (existing) return existing.handle;

  if (entries.size >= MAX_REMOTE_QUOTA_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }

  const listeners = createStore();
  const entry: Entry = {
    usage: EMPTY,
    loadedAt: 0,
    listeners,
    handle: {
      subscribe: (listener) => listeners.subscribe(listener),
      snapshot: () => entry.usage,
      load: (force = false) => {
        if (!force && isEntryFresh(entry, Date.now())) return Promise.resolve();
        if (entry.pending) return entry.pending;
        const task = remoteRequest<RemoteLimitsReport>(
          machineId,
          "usage.limits.read",
          force ? { refresh: true } : {},
          false,
          false,
          environmentId,
        )
          .then((report) => {
            entry.usage = remoteLimitsReportToUsage(report);
            entry.loadedAt = Date.now();
            entry.listeners.notify();
          })
          .catch(() => {
            // Keep the last known snapshot when a remote host cannot answer quota.
          })
          .finally(() => {
            if (entry.pending === task) delete entry.pending;
          });
        entry.pending = task;
        return task;
      },
    },
  };
  entries.set(key, entry);
  return entry.handle;
}

/** Reset remote quota cache between unit tests. */
export function resetRemoteAccountQuotaCacheForTests(): void {
  entries.clear();
}
