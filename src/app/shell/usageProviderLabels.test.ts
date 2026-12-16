import { expect, it } from "vitest";
import type { ProviderRateLimits } from "../../features/providers/model/rateLimits";
import { t } from "../../shared/i18n";
import {
  peakUsedPercent,
  updatedLabel,
  usageAttentionTone,
  usageErrorMessage,
  usageWindows,
} from "./usageProviderLabels";

const limits = {
  provider: "codex",
  updatedAt: 1,
  session: null,
  weekly: null,
  monthly: null,
} as ProviderRateLimits;

it("preserves checked and updated labels at every time boundary", () => {
  expect(updatedLabel({ ...limits, updatedAt: 0 }, 1, t)).toBe("Rate-limit details");
  for (const [minutes, suffix] of [
    [0, "just now"],
    [59, "59m ago"],
    [60, "1h ago"],
  ] as const) {
    const now = 1 + minutes * 60_000;
    expect(updatedLabel(limits, now, t)).toBe(`Checked ${suffix}`);
    expect(
      updatedLabel({ ...limits, resetCredits: { availableCount: 0, credits: [] } }, now, t),
    ).toBe(`Updated ${suffix}`);
  }
});

it("takes the fullest window as a provider's peak and tones it at 80 and 90 percent", () => {
  const window = (usedPercent: number) => ({ usedPercent, windowMinutes: 5, resetsAt: null });
  expect(peakUsedPercent(limits, 1)).toBeNull();
  const mixed = { ...limits, session: window(24), weekly: { ...window(93), resetsAt: 2 } };
  expect(peakUsedPercent(mixed, 1)).toBe(93);
  expect(peakUsedPercent(mixed, 2)).toBe(24);
  expect(peakUsedPercent({ ...mixed, session: null }, 2)).toBeNull();
  // An overrun reads as a full window, never past it.
  expect(peakUsedPercent({ ...limits, monthly: window(140) }, 1)).toBe(100);
  expect([0, 79, 80, 89, 90, 100].map(usageAttentionTone)).toEqual([
    null,
    null,
    "warning",
    "warning",
    "danger",
    "danger",
  ]);
});

it("keeps window identity and ordering and preserves error text", () => {
  const window = { usedPercent: 10, windowMinutes: 5, resetsAt: null };
  const entries = usageWindows({ ...limits, session: window, monthly: window });
  expect(entries).toEqual([
    { key: "session", window },
    { key: "monthly", window },
  ]);
  expect(entries[0].window).toBe(window);
  expect(usageErrorMessage(new Error("Exact error"), "fallback")).toBe("Exact error");
  expect(usageErrorMessage(null, "fallback")).toBe("fallback");
});
