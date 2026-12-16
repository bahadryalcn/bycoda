import {
  clampUsedPercent,
  type ProviderRateLimits,
  type RateLimitWindow,
} from "../../features/providers/model/rateLimits";

export function usageErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
export { updatedLabel } from "../../features/providers/model/rateLimits";

export type UsageWindowEntry = {
  key: "session" | "weekly" | "monthly";
  window: RateLimitWindow;
};
export function usageWindows(limits: ProviderRateLimits): UsageWindowEntry[] {
  return [
    limits.session ? ({ key: "session", window: limits.session } as const) : null,
    limits.weekly ? ({ key: "weekly", window: limits.weekly } as const) : null,
    limits.monthly ? ({ key: "monthly", window: limits.monthly } as const) : null,
  ].filter((entry): entry is UsageWindowEntry => entry != null);
}

export function windowExpired(window: RateLimitWindow, now: number) {
  return window.resetsAt != null && window.resetsAt <= now;
}

/** Only measured windows still in effect can contribute to the summary. */
export function peakUsedPercent(limits: ProviderRateLimits, now: number): number | null {
  const values = usageWindows(limits)
    .filter(({ window }) => !windowExpired(window, now))
    .map(({ window }) => clampUsedPercent(window.usedPercent));
  return values.length ? Math.max(...values) : null;
}

/** The tone a usage value earns; null while it needs no attention. Shared by text and marks. */
export function usageAttentionTone(usedPercent: number): "danger" | "warning" | null {
  return usedPercent >= 90 ? "danger" : usedPercent >= 80 ? "warning" : null;
}
