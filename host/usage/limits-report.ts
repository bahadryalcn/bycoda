import type { HostProviderAccountCatalog } from "../providers/provider-accounts";
import type { LimitsFetch } from "./limits-fetch";
import type { NamedWindow, WindowKind } from "./limits-parse";
import { windowReading, type WindowReading } from "./limits-pace";
import { recordHostQuotaReading } from "./quota-history";
import {
  errorRateLimits,
  fetchingRateLimits,
  idleRateLimits,
  mergeCodexQuotaWindows,
  quotaBillingProvider,
  QUOTA_POLL_MS,
  QUOTA_RETRY_MS,
  unavailableRateLimits,
  type ProviderRateLimits,
  type QuotaSource,
} from "../../src/shared/model/provider-quota";

const providersWithQuota = ["claude", "codex", "opencode", "grok", "antigravity"] as const;
type Provider = (typeof providersWithQuota)[number];
export type QuotaTarget = { provider: Provider; accountId: string };

export function isQuotaProvider(provider: unknown): provider is Provider {
  return providersWithQuota.some((candidate) => candidate === provider);
}
export function isQuotaSource(source: unknown): source is QuotaSource {
  return isQuotaProvider(source) || source === "pi-anthropic" || source === "pi-openai-codex";
}
type Account = {
  id: string;
  label: string;
  color: string;
  kind?: "personal" | "work" | "shared";
  derivedKind?: "personal" | "work";
};

export type AccountLimit = {
  id: string;
  label: string;
  color: string;
  kind?: "personal" | "work" | "shared";
  derivedKind?: "personal" | "work";
  reading: WindowReading;
};
export type LimitCard = {
  key: string;
  kind: WindowKind;
  model: string | null;
  /** The account with the most headroom: the one a person would switch to. */
  best: WindowReading;
  accounts: AccountLimit[];
};
export type AccountStatus = {
  id: string;
  label: string;
  color: string;
  kind?: "personal" | "work" | "shared";
  derivedKind?: "personal" | "work";
  status: "ok" | "unavailable" | "error";
  error: string | null;
  resetCredits: number | null;
  observedAt?: number | null;
};
export type UsageLimitsReport = {
  environmentId: string;
  sampledAt: number;
  source: "host-provider-api";
  providers: {
    provider: Provider;
    cards: LimitCard[];
    accounts: AccountStatus[];
  }[];
};

export type LimitsDeps = {
  environmentId: string;
  /** OpenCode exposes one synthetic account while connected. */
  accounts: () => Promise<HostProviderAccountCatalog & { opencode?: Account[] }>;
  fetchAccount: (provider: QuotaSource, accountId: string) => Promise<LimitsFetch>;
  now?: () => number;
};

const KIND_ORDER: Record<WindowKind, number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
};
type Good = { observedAt: number; result: Extract<LimitsFetch, { status: "ok" }> };
type QuotaObservation = {
  latest: LimitsFetch;
  good: Good | null;
  attemptedAt: number;
  nextReadAt: number;
};
type CacheEntry = {
  pending?: Promise<QuotaObservation>;
  observation?: QuotaObservation;
  nextReadAt: number;
  failures: number;
  approvedAt?: number;
};
const cache = new Map<string, CacheEntry>();
const refreshVersion = new Map<string, number>();
const quotaKey = (environmentId: string, provider: QuotaSource, accountId: string) =>
  JSON.stringify([environmentId, provider, accountId]);
const refreshKey = (provider: QuotaSource, accountId: string) => `${provider}:${accountId}`;

/** Monotonic version incremented on every explicit refresh or live Codex observation for an account. */
export function quotaRefreshVersion(provider: QuotaSource, accountId: string): number {
  return refreshVersion.get(refreshKey(provider, accountId)) ?? 0;
}

function bumpQuotaRefreshVersion(provider: QuotaSource, accountId: string) {
  const key = refreshKey(provider, accountId);
  refreshVersion.set(key, (refreshVersion.get(key) ?? 0) + 1);
}

/** Latest future reset timestamp when an account-wide window is already exhausted. */
function exhaustedUntil(good: Good | null, now: number): number | undefined {
  if (!good) return undefined;
  let latest: number | undefined;
  for (const named of good.result.limits.windows) {
    if (named.model !== null) continue;
    const { usedPercent, resetsAt } = named.window;
    if (!(usedPercent >= 100) || resetsAt == null || resetsAt <= now) continue;
    latest = Math.max(latest ?? now, resetsAt);
  }
  return latest;
}

/** The active Codex child can update known overall windows without another probe. */
export function observeCodexQuota(
  environmentId: string,
  accountId: string,
  update: ProviderRateLimits,
) {
  const observation = cache.get(quotaKey(environmentId, "codex", accountId))?.observation;
  if (observation?.latest.status !== "ok" || !observation.good) return;
  const { result } = observation.good;
  if (!result.desktop) return;
  const desktop = mergeCodexQuotaWindows(result.desktop, update);
  const windows = result.limits.windows.map((window) => {
    const observed = update[window.kind];
    return window.model === null && observed ? { ...window, window: observed } : window;
  });
  const merged = { ...result, desktop, limits: { ...result.limits, windows } };
  observation.latest = merged;
  observation.good.result = merged;
  const observedAt =
    Number.isFinite(update.updatedAt) && update.updatedAt > 0 ? update.updatedAt : Date.now();
  bumpQuotaRefreshVersion("codex", accountId);
  recordHostQuotaReading("codex", accountId, desktop, observedAt);
}

/** The account-wide windows of a good reading, as the desktop shows and records them. */
function overallLimits(provider: QuotaSource, good: Good): ProviderRateLimits {
  const billing = quotaBillingProvider(provider);
  return {
    ...(good.result.desktop ?? {
      ...idleRateLimits(billing),
      ...Object.fromEntries(
        good.result.limits.windows
          .filter(({ model }) => model === null)
          .map(({ kind, window }) => [kind, window]),
      ),
      status: "ok" as const,
    }),
    updatedAt: good.observedAt,
  };
}

/** Report readers and individual consumers share one provider call per Host account. */
export function readAccountQuota(
  deps: LimitsDeps,
  target: { provider: QuotaSource; accountId: string },
  intent: "read" | "refresh" | "approved" = "read",
  maxAgeMs = QUOTA_POLL_MS[target.provider],
): Promise<QuotaObservation> {
  const { provider, accountId } = target;
  const key = quotaKey(deps.environmentId, provider, accountId);
  const clock = deps.now ?? Date.now;
  const now = clock();
  const entry = cache.get(key) ?? { nextReadAt: 0, failures: 0 };
  const last = entry.observation;
  const fresh =
    last &&
    last.latest.status === "ok" &&
    (now - last.attemptedAt < maxAgeMs || exhaustedUntil(last.good, now) !== undefined);
  // An ordinary read reuses fresh or still-exhausted observations until reset; explicit refresh fetches anew.
  if (intent === "read" && fresh) return Promise.resolve(last);
  if (entry.pending) return entry.pending;
  if (intent === "approved" && entry.approvedAt !== undefined && now - entry.approvedAt < 300_000) {
    throw new Error("Wait before refreshing this account's quota again");
  }
  const withinBackoff = last && last.latest.status !== "ok" && now < entry.nextReadAt;
  if (
    last &&
    ((intent === "read" && withinBackoff) ||
      (withinBackoff &&
        last.latest.status === "error" &&
        last.latest.reason !== "signedOut" &&
        !last.latest.renewalPending &&
        // Codex can retry a failed probe on demand. Keep provider-requested delays.
        (provider !== "codex" || now < last.attemptedAt + (last.latest.retryAfterMs ?? 0))))
  ) {
    return Promise.resolve(last);
  }
  if (intent === "approved") entry.approvedAt = now;
  if (!cache.has(key) && cache.size >= 256) {
    const evictable = [...cache].find(([, candidate]) => !candidate.pending);
    if (evictable) cache.delete(evictable[0]);
  }
  cache.set(key, entry);
  entry.pending = Promise.resolve()
    .then(() => deps.fetchAccount(provider, accountId))
    .catch((): LimitsFetch => ({ status: "error", error: "Quota read failed" }))
    .then((latest) => {
      const attemptedAt = clock();
      const good =
        latest.status === "ok"
          ? { result: latest, observedAt: attemptedAt }
          : latest.status === "unavailable" || latest.reason === "signedOut"
            ? null
            : (entry.observation?.good ?? null);
      const delay =
        latest.status === "ok"
          ? QUOTA_POLL_MS[provider]
          : latest.renewalPending && entry.failures < 10
            ? 15_000
            : Math.max(
                latest.retryAfterMs ?? 0,
                QUOTA_RETRY_MS[Math.min(entry.failures, QUOTA_RETRY_MS.length - 1)],
              );
      entry.failures = latest.status === "ok" ? 0 : entry.failures + 1;
      entry.nextReadAt = attemptedAt + delay;
      entry.observation = { latest, good, attemptedAt, nextReadAt: entry.nextReadAt };
      if (intent !== "read") bumpQuotaRefreshVersion(provider, accountId);
      if (latest.status === "ok" && good)
        recordHostQuotaReading(provider, accountId, overallLimits(provider, good), attemptedAt);
      return entry.observation;
    })
    .finally(() => {
      delete entry.pending;
    });
  return entry.pending;
}
export const clearLimitsCache = () => {
  cache.clear();
  refreshVersion.clear();
};

export async function readDesktopQuota(
  deps: LimitsDeps,
  target: { provider: QuotaSource; accountId: string },
  intent: "read" | "refresh" | "approved",
  maxAgeMs?: number,
  preview = false,
): Promise<ProviderRateLimits> {
  const provider = quotaBillingProvider(target.provider);
  const reading = readAccountQuota(deps, target, intent, maxAgeMs);
  if (preview && intent === "read") {
    const entry = cache.get(quotaKey(deps.environmentId, target.provider, target.accountId));
    const last = entry?.observation;
    // A fresh hit is a different promise. Only preview a prior success while its
    // replacement is in flight. Manual refreshes and older clients await the result.
    if (entry?.pending === reading && last?.latest.status === "ok" && last.good) {
      void reading.catch(() => {}); // The client can disconnect before joining the read.
      return fetchingRateLimits(provider, overallLimits(target.provider, last.good));
    }
  }
  const { latest, good, attemptedAt, nextReadAt } = await reading;
  const previous = good ? overallLimits(target.provider, good) : null;
  if (latest.status === "ok" && previous) return previous;
  if (latest.status === "ok") throw new Error("Quota observation missing");
  const failure =
    latest.status === "unavailable"
      ? unavailableRateLimits(provider, latest.error, latest.reason)
      : errorRateLimits(provider, latest.error, previous, latest.reason);
  return {
    ...failure,
    updatedAt: previous?.updatedAt ?? attemptedAt,
    retryAt: nextReadAt,
    ...(latest.renewalPending ? { renewalPending: true } : {}),
  };
}

/** Groups accounts' windows into one card per window, ranked by most headroom. */
export function buildCards(
  readings: { account: Account; windows: NamedWindow[] }[],
  now: number,
): LimitCard[] {
  const groups = new Map<string, { sample: NamedWindow; accounts: AccountLimit[] }>();
  for (const { account, windows } of readings)
    for (const named of windows) {
      const group = groups.get(named.key) ?? { sample: named, accounts: [] };
      group.accounts.push({
        ...account,
        reading: windowReading(named.window, now),
      });
      groups.set(named.key, group);
    }
  return [...groups.values()]
    .map(({ sample, accounts }) => {
      accounts.sort(
        (a, b) => b.reading.leftPercent - a.reading.leftPercent || a.label.localeCompare(b.label),
      );
      return {
        key: sample.key,
        kind: sample.kind,
        model: sample.model,
        best: accounts[0].reading,
        accounts,
      };
    })
    .sort(
      (a, b) =>
        Number(a.model !== null) - Number(b.model !== null) ||
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
        (a.model ?? "").localeCompare(b.model ?? ""),
    );
}

export async function readUsageLimits(
  deps: LimitsDeps,
  target?: QuotaTarget,
  intent: "read" | "refresh" = "read",
): Promise<UsageLimitsReport> {
  const now = (deps.now ?? Date.now)();
  const catalog = await deps.accounts();
  const providers = await Promise.all(
    (target ? [target.provider] : providersWithQuota).map(async (provider) => {
      const accounts = (catalog[provider] ?? []).filter(
        (account) => !target || account.id === target.accountId,
      );
      const results = await Promise.all(
        accounts.map(async (account) => ({
          account,
          observation: await readAccountQuota(deps, { provider, accountId: account.id }, intent),
        })),
      );
      // OpenCode Go is optional: without a key or plan it is left out rather than shown as an error.
      if (
        (provider === "opencode" || provider === "grok" || provider === "antigravity") &&
        results.every(({ observation }) => observation.latest.status === "unavailable")
      )
        return null;
      return {
        provider,
        cards: buildCards(
          results.map(({ account, observation }) => ({
            account,
            windows: observation.good?.result.limits.windows ?? [],
          })),
          now,
        ),
        accounts: results.map(({ account, observation: { latest, good } }): AccountStatus => ({
          ...account,
          status: latest.status,
          error: latest.status === "ok" ? null : latest.error,
          resetCredits: latest.status === "ok" ? latest.limits.resetCredits : null,
          observedAt: good?.observedAt ?? null,
        })),
      };
    }),
  );
  return {
    environmentId: deps.environmentId,
    sampledAt: (deps.now ?? Date.now)(),
    source: "host-provider-api",
    providers: providers.filter((entry): entry is NonNullable<typeof entry> => entry !== null),
  };
}
