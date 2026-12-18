import { readLocalUsageLedger, readRecordedTurns } from "../../usage/public/usageReport";
import { AnonymousUsage, createAccountClient } from "@bycoda/account-contracts";
import { createStoredSetting } from "../../../shared/lib/storedSetting";
import { utcDay } from "../../../shared/lib/time/timestamps";
import type { UsageLedgerQueryResult } from "../../../shared/model/host-contracts/usage-ledger";
import {
  createUsagePricing,
  fetchModelPrices,
  rowCost,
  type UsagePricing,
} from "../../providers/public/providerUsage";
import { meteredTurnUsage, type UsageTurnReport } from "../../usage/public/usageAnalytics";
import { isAccountMockMode } from "./accountClient";
import type { AccountNative } from "./accountNative";
import { installationId } from "./accountPrivacy";
import { dataTransfers, jsonSharingFile, sharingMode, type SharingMode } from "../../data-sharing";

const DAY_MS = 86_400_000;
const RETRY_MS = 10 * 60_000;
const sharing = createStoredSetting({
  key: "bycoda.account.anonymousUsage.since",
  fallback: 0,
  event: "bycoda:anonymous-usage-change",
  storageEvents: true,
  parse(value) {
    const since = Number(value);
    return Number.isSafeInteger(since) && since > 0 ? since : 0;
  },
  serialize: String,
});

export const subscribeAnonymousUsage = sharing.subscribe;
export const getAnonymousUsageSince = () => sharing.load();
export const isAnonymousUsageEnabled = () => sharing.load() > 0;
const tokensMode = sharingMode("tokens", "ask");
export const getTokensMode = (): SharingMode =>
  isAnonymousUsageEnabled() ? tokensMode.load() : "off";
export function subscribeTokensMode(listener: () => void) {
  const stop = tokensMode.subscribe(listener);
  const stopSharing = sharing.subscribe(listener);
  return () => {
    stop();
    stopSharing();
  };
}
export function setTokensMode(mode: SharingMode): boolean {
  if (!tokensMode.save(mode)) return false;
  setAnonymousUsageEnabled(mode !== "off");
  return true;
}

export function setAnonymousUsageEnabled(enabled: boolean): void {
  if (enabled !== isAnonymousUsageEnabled()) sharing.save(enabled ? Date.now() : 0);
}

export function normalizeUsageProvider(provider: string): string | null {
  const normalized = provider
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 48);
  return normalized.length > 0 ? normalized : null;
}

export function normalizeUsageModel(model: string): string | undefined {
  const trimmed = model.trim().slice(0, 96);
  return trimmed.length > 0 ? trimmed : undefined;
}

export function summarizeAnonymousUsage(
  report: UsageTurnReport,
  start: number,
  end: number,
  pricing: ReturnType<typeof createUsagePricing>,
): AnonymousUsage["days"] {
  type ProviderAccum = {
    provider: string;
    tokens: number;
    estimatedUsdMicros: number;
    pricedTurns: number;
    unpricedTurns: number;
  };
  type DayAccum = {
    date: string;
    tokens: number;
    estimatedUsdMicros: number;
    pricedTurns: number;
    unpricedTurns: number;
    providers: Map<string, ProviderAccum>;
  };
  const days = new Map<string, DayAccum>();
  for (const turn of report.turns) {
    if (turn.durationMs == null || turn.durationMs < 0 || turn.startedAt < start) continue;
    const finish = turn.startedAt + turn.durationMs;
    if (finish >= end) continue;
    const usage = meteredTurnUsage(turn, pricing);
    if (!usage) continue;
    const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
    if (tokens === 0) continue;
    const date = utcDay(finish);
    if (!date) continue;
    const day = days.get(date) ?? {
      date,
      tokens: 0,
      estimatedUsdMicros: 0,
      pricedTurns: 0,
      unpricedTurns: 0,
      providers: new Map(),
    };
    day.tokens += tokens;
    if (usage.cost === null) day.unpricedTurns++;
    else {
      day.pricedTurns++;
      day.estimatedUsdMicros += usage.cost * 1_000_000;
    }
    const provider = normalizeUsageProvider(turn.provider);
    if (provider) {
      const entry = day.providers.get(provider) ?? {
        provider,
        tokens: 0,
        estimatedUsdMicros: 0,
        pricedTurns: 0,
        unpricedTurns: 0,
      };
      entry.tokens += tokens;
      if (usage.cost === null) entry.unpricedTurns++;
      else {
        entry.pricedTurns++;
        entry.estimatedUsdMicros += usage.cost * 1_000_000;
      }
      day.providers.set(provider, entry);
    }
    days.set(date, day);
  }
  return Array.from(days.values(), (day) => {
    const providers = Array.from(day.providers.values(), (entry) => ({
      ...entry,
      estimatedUsdMicros: Math.round(entry.estimatedUsdMicros),
    }))
      .sort((a, b) => b.tokens - a.tokens || a.provider.localeCompare(b.provider))
      .slice(0, 32);
    return {
      date: day.date,
      tokens: day.tokens,
      estimatedUsdMicros: Math.round(day.estimatedUsdMicros),
      pricedTurns: day.pricedTurns,
      unpricedTurns: day.unpricedTurns,
      ...(providers.length > 0 ? { providers } : {}),
    };
  });
}

export function summarizeAnonymousUsageFromLedger(
  ledger: UsageLedgerQueryResult,
  start: number,
  end: number,
  pricing: UsagePricing,
): AnonymousUsage["days"] {
  type ProviderAccum = {
    provider: string;
    tokens: number;
    estimatedUsdMicros: number;
    pricedTurns: number;
    unpricedTurns: number;
  };
  type DayAccum = {
    date: string;
    tokens: number;
    estimatedUsdMicros: number;
    pricedTurns: number;
    unpricedTurns: number;
    providers: Map<string, ProviderAccum>;
  };
  const days = new Map<string, DayAccum>();
  for (const row of ledger.rollups) {
    const slotMs = row.slot * 1000;
    if (slotMs < start || slotMs >= end) continue;
    const tokens = row.input + row.output + row.cacheRead + row.cacheWrite5m + row.cacheWrite1h;
    if (tokens <= 0) continue;
    const date = utcDay(slotMs);
    if (!date) continue;
    const cost = rowCost(
      {
        slot: row.slot,
        model: row.model,
        project: row.project,
        input: row.input,
        output: row.output,
        cacheRead: row.cacheRead,
        cacheWrite5m: row.cacheWrite5m,
        cacheWrite1h: row.cacheWrite1h,
      },
      pricing,
    );
    const turns = Math.max(1, Math.round(row.meteredTurns || row.turns || 1));
    const day = days.get(date) ?? {
      date,
      tokens: 0,
      estimatedUsdMicros: 0,
      pricedTurns: 0,
      unpricedTurns: 0,
      providers: new Map(),
    };
    day.tokens += tokens;
    if (cost === null) day.unpricedTurns += turns;
    else {
      day.pricedTurns += turns;
      day.estimatedUsdMicros += cost * 1_000_000;
    }
    const provider = normalizeUsageProvider(row.provider);
    if (provider) {
      const entry = day.providers.get(provider) ?? {
        provider,
        tokens: 0,
        estimatedUsdMicros: 0,
        pricedTurns: 0,
        unpricedTurns: 0,
      };
      entry.tokens += tokens;
      if (cost === null) entry.unpricedTurns += turns;
      else {
        entry.pricedTurns += turns;
        entry.estimatedUsdMicros += cost * 1_000_000;
      }
      day.providers.set(provider, entry);
    }
    days.set(date, day);
  }
  return Array.from(days.values(), (day) => {
    const providers = Array.from(day.providers.values(), (entry) => ({
      ...entry,
      estimatedUsdMicros: Math.round(entry.estimatedUsdMicros),
    }))
      .sort((a, b) => b.tokens - a.tokens || a.provider.localeCompare(b.provider))
      .slice(0, 32);
    return {
      date: day.date,
      tokens: day.tokens,
      estimatedUsdMicros: Math.round(day.estimatedUsdMicros),
      pricedTurns: day.pricedTurns,
      unpricedTurns: day.unpricedTurns,
      ...(providers.length > 0 ? { providers } : {}),
    };
  });
}

async function sendCompletedDays(
  native: Pick<AccountNative, "status">,
  since: number,
  end: number,
  signal: AbortSignal,
  review: boolean,
  onDeclined: () => void,
): Promise<boolean> {
  const status = await native.status();
  if (!status.configured || !status.apiBaseUrl || signal.aborted) return false;
  const installId = installationId();
  if (!installId) return false;
  const start = Math.max(since, end - 7 * DAY_MS);
  const ledger = await readLocalUsageLedger(start, end, false);
  if (signal.aborted) return false;
  let days: AnonymousUsage["days"];
  if (ledger && !ledger.coverage.truncatedRollups) {
    const prices = ledger.rollups.length > 0 ? await fetchModelPrices() : null;
    days = summarizeAnonymousUsageFromLedger(
      ledger,
      start,
      end,
      createUsagePricing(prices?.models),
    );
  } else {
    const report = await readRecordedTurns(start, end);
    if (report.truncated || signal.aborted) return false;
    const prices = report.turns.length > 0 ? await fetchModelPrices() : null;
    days = summarizeAnonymousUsage(report, start, end, createUsagePricing(prices?.models));
  }
  if (sharing.load() !== since || signal.aborted) return false;
  if (days.length === 0) return true;
  const body = AnonymousUsage.safeParse({ installId, days });
  if (!body.success) return false;
  const client = createAccountClient({
    baseUrl: status.apiBaseUrl,
    getAccessToken: async () => null,
    fetch: (input, init) =>
      globalThis.fetch(input, {
        ...init,
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      }),
  });
  const send = () => client.anonymousUsage({ body: body.data }, { signal });
  if (review)
    return dataTransfers.run(
      {
        kind: "tokens",
        destination: status.apiBaseUrl.replace(/\/+$/, "") + "/v1/anonymous/usage",
        linkedToAccount: false,
        files: [jsonSharingFile("anonymous-usage.json", body.data)],
      },
      { load: getTokensMode, save: setTokensMode, subscribe: subscribeTokensMode, onDeclined },
      send,
      signal,
    );
  await send();
  return true;
}

/** Sample completed UTC days on launch and day rollover. The server deduplicates retries. */
export function startAnonymousUsage(
  native: Pick<AccountNative, "status">,
  review = false,
): () => void {
  if (isAccountMockMode()) return () => undefined;
  let completed = "";
  let running: AbortController | undefined;
  const tick = () => {
    const since = sharing.load();
    const end = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const key = `${since}:${end}`;
    if (!since || since >= end || completed === key || running) return;
    const request = new AbortController();
    running = request;
    // A "Do not send" answer settles this window, so the retry interval does not ask again.
    void sendCompletedDays(native, since, end, request.signal, review, () => (completed = key))
      .then((sent) => {
        if (sent) completed = key;
      })
      .catch(() => undefined)
      .finally(() => {
        if (running === request) running = undefined;
      });
  };
  const unsubscribe = subscribeAnonymousUsage(() => {
    running?.abort();
    running = undefined;
    tick();
  });
  const startup = setTimeout(tick, 20_000);
  const timer = setInterval(tick, RETRY_MS);
  return () => {
    running?.abort();
    clearTimeout(startup);
    clearInterval(timer);
    unsubscribe();
  };
}
