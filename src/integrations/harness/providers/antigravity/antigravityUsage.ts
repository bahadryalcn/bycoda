import type { HarnessEvent } from "../../core/types";

type TurnMetrics = Omit<Extract<HarnessEvent, { type: "turn.metrics" }>, "type">;

function counter(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function antigravityCounters(usage: Record<string, unknown>): TurnMetrics {
  const input = counter(usage.inputTokens ?? usage.input_tokens);
  const output = counter(usage.outputTokens ?? usage.output_tokens);
  const cache = counter(
    usage.cacheReadTokens ??
      usage.cachedReadTokens ??
      usage.cache_read_input_tokens ??
      usage.cache_read_tokens,
  );
  const write = counter(
    usage.cacheWriteTokens ?? usage.cachedWriteTokens ?? usage.cache_creation_input_tokens,
  );
  const total = counter(usage.totalTokens ?? usage.total_tokens);
  // If the provider total already includes cached input, keep the ledger buckets disjoint.
  const inclusive = input != null && output != null && total === input + output;
  const uncached = inclusive ? counter(input - (cache ?? 0) - (write ?? 0)) : input;
  // Missing fields must not overwrite a previously observed count, including zero.
  return {
    ...(uncached != null ? { inputTokens: uncached } : {}),
    ...(output != null ? { outputTokens: output } : {}),
    ...(cache != null ? { cacheReadTokens: cache } : {}),
    ...(write != null ? { cacheWriteTokens: write } : {}),
  };
}

export type AntigravityRange = {
  id: string;
  accountId: string;
  startedAt: number;
  endedAt: number;
  prompts: number;
};

type Reader = (range: AntigravityRange) => Promise<TurnMetrics | undefined>;
let readLocal: Reader | undefined;

// Only the Host running the child installs a reader. No client path or RPC.
export function setAntigravityUsageReader(reader?: Reader) {
  readLocal = reader;
}

export async function missingAntigravityUsage(
  range: AntigravityRange,
  reported: () => TurnMetrics | undefined,
  cancelled: () => boolean,
) {
  const complete = () => {
    const metrics = reported();
    return (
      metrics?.inputTokens != null &&
      metrics.outputTokens != null &&
      metrics.cacheReadTokens != null
    );
  };
  if (!readLocal || cancelled() || complete()) return;
  const local = await readLocal(range).catch(() => undefined);
  // A late direct snapshot supersedes the entire local measurement.
  if (!cancelled() && !complete()) return local;
}
