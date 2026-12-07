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

/** The fullest window of a provider, 0 when it reports none. */
export function peakUsedPercent(limits: ProviderRateLimits): number {
  return Math.max(
    0,
    ...usageWindows(limits).map((entry) => clampUsedPercent(entry.window.usedPercent)),
  );
}

/** The tone a usage value earns; null while it needs no attention. Shared by text and marks. */
export function usageAttentionTone(usedPercent: number): "danger" | "warning" | null {
  return usedPercent >= 90 ? "danger" : usedPercent >= 80 ? "warning" : null;
}
