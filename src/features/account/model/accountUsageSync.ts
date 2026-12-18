import {
  UserUsageDaysUpload,
  type AccountClient,
  type UserUsageProviderDay,
  type UserUsageProviderHour,
} from "@bycoda/account-contracts";
import { utcDay } from "../../../shared/lib/time/timestamps";
import type { UsageLedgerQueryResult } from "../../../shared/model/host-contracts/usage-ledger";
import { dataTransfers, jsonSharingFile } from "../../data-sharing";
import {
  createUsagePricing,
  fetchModelPrices,
  rowCost,
  type UsagePricing,
} from "../../providers/public/providerUsage";
import { meteredTurnUsage, type UsageTurnReport } from "../../usage/public/usageAnalytics";
import { readLocalUsageLedger, readRecordedTurns } from "../../usage/public/usageReport";
import {
  getAnonymousUsageSince,
  getTokensMode,
  normalizeUsageModel,
  normalizeUsageProvider,
  setTokensMode,
  subscribeTokensMode,
} from "./anonymousUsage";

const DAY_MS = 86_400_000;
const MAX_DURATION_MS = DAY_MS * 32;
const STARTUP_DELAY_MS = 25_000;
const RETRY_MS = 10 * 60_000;

export type AccountUsageSyncOptions = {
  userId: string;
  deviceId: string;
  getApi: () => Pick<AccountClient, "uploadUsageDays">;
  getDestination: () => Promise<string | null>;
  onError?: (error: unknown) => void;
  isCurrentAccount?: () => boolean;
  review?: boolean;
  startupDelayMs?: number;
  retryMs?: number;
};

/**
 * Aggregates completed metered turns into per-day provider+model rollups and UTC hourly
 * provider rollups for authenticated account upload. Never includes prompts, titles, paths,
 * session ids or project names.
 */
export function summarizeUserUsage(
  report: UsageTurnReport,
  start: number,
  end: number,
  deviceId: string,
  pricing: ReturnType<typeof createUsagePricing>,
): { days: UserUsageProviderDay[]; hours: UserUsageProviderHour[] } {
  const days = new Map<
    string,
    {
      date: string;
      deviceId: string;
      provider: string;
      model: string | undefined;
      tokens: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      estimatedUsdMicros: number;
      pricedTurns: number;
      unpricedTurns: number;
      durationMs: number;
    }
  >();
  const hours = new Map<
    string,
    {
      date: string;
      deviceId: string;
      hour: number;
      provider: string;
      tokens: number;
      estimatedUsdMicros: number;
      turns: number;
    }
  >();

  for (const turn of report.turns) {
    if (turn.durationMs == null || turn.durationMs < 0 || turn.startedAt < start) continue;
    const finish = turn.startedAt + turn.durationMs;
    if (finish >= end) continue;
    const provider = normalizeUsageProvider(turn.provider);
    if (!provider) continue;
    const usage = meteredTurnUsage(turn, pricing);
    if (!usage) continue;
    const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
    if (tokens === 0) continue;
    const date = utcDay(finish);
    if (!date) continue;

    const model = normalizeUsageModel(turn.model);
    const dayKey = `${date}|${provider}|${model ?? ""}`;
    const day = days.get(dayKey) ?? {
      date,
      deviceId,
      provider,
      model,
      tokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedUsdMicros: 0,
      pricedTurns: 0,
      unpricedTurns: 0,
      durationMs: 0,
    };
    day.tokens += tokens;
    day.inputTokens += usage.input;
    day.outputTokens += usage.output;
    day.cacheReadTokens += usage.cacheRead;
    day.cacheWriteTokens += usage.cacheWrite;
    day.durationMs += Math.round(turn.durationMs);
    if (usage.cost === null) day.unpricedTurns++;
    else {
      day.pricedTurns++;
      day.estimatedUsdMicros += usage.cost * 1_000_000;
    }
    days.set(dayKey, day);

    const startedDate = utcDay(turn.startedAt);
    if (startedDate) {
      const hour = new Date(turn.startedAt).getUTCHours();
      const hourKey = `${startedDate}|${hour}|${provider}`;
      const hourRow = hours.get(hourKey) ?? {
        date: startedDate,
        deviceId,
        hour,
        provider,
        tokens: 0,
        estimatedUsdMicros: 0,
        turns: 0,
      };
      hourRow.tokens += tokens;
      if (usage.cost !== null) hourRow.estimatedUsdMicros += usage.cost * 1_000_000;
      hourRow.turns++;
      hours.set(hourKey, hourRow);
    }
  }

  const normalizedDays: UserUsageProviderDay[] = Array.from(days.values(), (entry) => ({
    date: entry.date,
    deviceId: entry.deviceId,
    provider: entry.provider,
    ...(entry.model !== undefined ? { model: entry.model } : {}),
    tokens: entry.tokens,
    inputTokens: entry.inputTokens,
    outputTokens: entry.outputTokens,
    cacheReadTokens: entry.cacheReadTokens,
    cacheWriteTokens: entry.cacheWriteTokens,
    estimatedUsdMicros: Math.round(entry.estimatedUsdMicros),
    pricedTurns: entry.pricedTurns,
    unpricedTurns: entry.unpricedTurns,
    durationMs: Math.min(entry.durationMs, MAX_DURATION_MS),
  }))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.provider.localeCompare(b.provider) ||
        (a.model ?? "").localeCompare(b.model ?? ""),
    )
    .slice(0, 500);

  const normalizedHours: UserUsageProviderHour[] = Array.from(hours.values(), (entry) => ({
    date: entry.date,
    deviceId: entry.deviceId,
    hour: entry.hour,
    provider: entry.provider,
    tokens: entry.tokens,
    estimatedUsdMicros: Math.round(entry.estimatedUsdMicros),
    turns: entry.turns,
  }))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.hour - b.hour || a.provider.localeCompare(b.provider),
    )
    .slice(0, 1_000);

  return { days: normalizedDays, hours: normalizedHours };
}

/**
 * Aggregates Host SQLite usage ledger rollups into per-day provider+model rollups and UTC hourly
 * provider rollups for authenticated account upload, preserving exact 5m and 1h cache-write pricing.
 * Never includes prompts, titles, paths, session ids or project names.
 */
export function summarizeUserUsageFromLedger(
  ledger: UsageLedgerQueryResult,
  start: number,
  end: number,
  deviceId: string,
  pricing: UsagePricing,
): { days: UserUsageProviderDay[]; hours: UserUsageProviderHour[] } {
  const days = new Map<
    string,
    {
      date: string;
      deviceId: string;
      provider: string;
      model: string | undefined;
      tokens: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      estimatedUsdMicros: number;
      pricedTurns: number;
      unpricedTurns: number;
      durationMs: number;
    }
  >();
  const hours = new Map<
    string,
    {
      date: string;
      deviceId: string;
      hour: number;
      provider: string;
      tokens: number;
      estimatedUsdMicros: number;
      turns: number;
    }
  >();

  for (const row of ledger.rollups) {
    const slotMs = row.slot * 1000;
    if (slotMs < start || slotMs >= end) continue;
    const provider = normalizeUsageProvider(row.provider);
    if (!provider) continue;
    const cacheWrite = row.cacheWrite5m + row.cacheWrite1h;
    const tokens = row.input + row.output + row.cacheRead + cacheWrite;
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
    const model = normalizeUsageModel(row.model);
    const dayKey = `${date}|${provider}|${model ?? ""}`;
    const day = days.get(dayKey) ?? {
      date,
      deviceId,
      provider,
      model,
      tokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedUsdMicros: 0,
      pricedTurns: 0,
      unpricedTurns: 0,
      durationMs: 0,
    };
    day.tokens += tokens;
    day.inputTokens += row.input;
    day.outputTokens += row.output;
    day.cacheReadTokens += row.cacheRead;
    day.cacheWriteTokens += cacheWrite;
    day.durationMs += Math.max(0, Math.round(row.durationMs));
    if (cost === null) day.unpricedTurns += turns;
    else {
      day.pricedTurns += turns;
      day.estimatedUsdMicros += cost * 1_000_000;
    }
    days.set(dayKey, day);

    const hour = new Date(slotMs).getUTCHours();
    const hourKey = `${date}|${hour}|${provider}`;
    const hourRow = hours.get(hourKey) ?? {
      date,
      deviceId,
      hour,
      provider,
      tokens: 0,
      estimatedUsdMicros: 0,
      turns: 0,
    };
    hourRow.tokens += tokens;
    if (cost !== null) hourRow.estimatedUsdMicros += cost * 1_000_000;
    hourRow.turns += turns;
    hours.set(hourKey, hourRow);
  }

  const normalizedDays: UserUsageProviderDay[] = Array.from(days.values(), (entry) => ({
    date: entry.date,
    deviceId: entry.deviceId,
    provider: entry.provider,
    ...(entry.model !== undefined ? { model: entry.model } : {}),
    tokens: entry.tokens,
    inputTokens: entry.inputTokens,
    outputTokens: entry.outputTokens,
    cacheReadTokens: entry.cacheReadTokens,
    cacheWriteTokens: entry.cacheWriteTokens,
    estimatedUsdMicros: Math.round(entry.estimatedUsdMicros),
    pricedTurns: entry.pricedTurns,
    unpricedTurns: entry.unpricedTurns,
    durationMs: Math.min(entry.durationMs, MAX_DURATION_MS),
  }))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.provider.localeCompare(b.provider) ||
        (a.model ?? "").localeCompare(b.model ?? ""),
    )
    .slice(0, 500);

  const normalizedHours: UserUsageProviderHour[] = Array.from(hours.values(), (entry) => ({
    date: entry.date,
    deviceId: entry.deviceId,
    hour: entry.hour,
    provider: entry.provider,
    tokens: entry.tokens,
    estimatedUsdMicros: Math.round(entry.estimatedUsdMicros),
    turns: entry.turns,
  }))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.hour - b.hour || a.provider.localeCompare(b.provider),
    )
    .slice(0, 1_000);

  return { days: normalizedDays, hours: normalizedHours };
}

async function sendCompletedUserUsage(
  options: AccountUsageSyncOptions,
  since: number,
  end: number,
  signal: AbortSignal,
  onDeclined: () => void,
): Promise<boolean> {
  if (getTokensMode() === "off" || signal.aborted) return false;
  const baseUrl = await options.getDestination();
  if (!baseUrl || signal.aborted) return false;

  const start = Math.max(since, end - 7 * DAY_MS);
  const ledger = await readLocalUsageLedger(start, end, false);
  if (signal.aborted) return false;
  let summary: { days: UserUsageProviderDay[]; hours: UserUsageProviderHour[] };
  if (ledger && !ledger.coverage.truncatedRollups) {
    const prices = ledger.rollups.length > 0 ? await fetchModelPrices() : null;
    summary = summarizeUserUsageFromLedger(
      ledger,
      start,
      end,
      options.deviceId,
      createUsagePricing(prices?.models),
    );
  } else {
    const report = await readRecordedTurns(start, end);
    if (report.truncated || signal.aborted) return false;
    const prices = report.turns.length > 0 ? await fetchModelPrices() : null;
    summary = summarizeUserUsage(
      report,
      start,
      end,
      options.deviceId,
      createUsagePricing(prices?.models),
    );
  }
  if (getAnonymousUsageSince() !== since || getTokensMode() === "off" || signal.aborted) {
    return false;
  }
  if (summary.days.length === 0) return true;

  const parsed = UserUsageDaysUpload.safeParse({
    days: summary.days,
    ...(summary.hours.length > 0 ? { hours: summary.hours } : {}),
  });
  if (!parsed.success) return false;

  const send = async () => {
    if (options.isCurrentAccount && !options.isCurrentAccount()) {
      throw new Error("Usage account changed before upload");
    }
    try {
      await options.getApi().uploadUsageDays({ body: parsed.data }, { signal });
    } catch (error) {
      options.onError?.(error);
      throw error;
    }
  };

  if (options.review) {
    return dataTransfers.run(
      {
        kind: "tokens",
        destination: baseUrl.replace(/\/+$/, "") + "/v1/usage/days",
        linkedToAccount: true,
        files: [jsonSharingFile("account-usage.json", parsed.data)],
      },
      { load: getTokensMode, save: setTokensMode, subscribe: subscribeTokensMode, onDeclined },
      send,
      signal,
    );
  }
  await send();
  return true;
}

/**
 * Periodically uploads completed UTC days of per-provider token & cost rollups for the
 * signed-in account and registered device. Inert unless token totals sharing is enabled.
 */
export function startAccountUsageSync(options: AccountUsageSyncOptions): () => void {
  let completed = "";
  let running: AbortController | undefined;

  const tick = () => {
    const since = getAnonymousUsageSince();
    const end = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const key = `${options.userId}:${options.deviceId}:${since}:${end}`;
    if (!since || since >= end || getTokensMode() === "off" || completed === key || running) return;
    const request = new AbortController();
    running = request;
    // A "Do not send" answer settles this window, so the retry interval does not ask again.
    void sendCompletedUserUsage(options, since, end, request.signal, () => (completed = key))
      .then((sent) => {
        if (sent) completed = key;
      })
      .catch(() => undefined)
      .finally(() => {
        if (running === request) running = undefined;
      });
  };

  const unsubscribe = subscribeTokensMode(() => {
    running?.abort();
    running = undefined;
    tick();
  });
  const onOnline = () => tick();
  if (typeof window !== "undefined") window.addEventListener("online", onOnline);
  const startup = setTimeout(tick, options.startupDelayMs ?? STARTUP_DELAY_MS);
  const timer = setInterval(tick, options.retryMs ?? RETRY_MS);

  return () => {
    running?.abort();
    clearTimeout(startup);
    clearInterval(timer);
    unsubscribe();
    if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
  };
}
