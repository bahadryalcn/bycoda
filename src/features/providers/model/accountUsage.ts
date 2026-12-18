import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  accountUsageSummary,
  clampUsedPercent,
  exhaustedWindowResetAt,
  formatResetCountdownWith,
  formatResetDuration,
  type ProviderRateLimits,
  updatedLabel,
} from "./rateLimits";
import { getAllRateLimits, loadRateLimits, subscribeRateLimits } from "./rateLimitsCache";
import {
  PROVIDER_ACCOUNT_PROVIDERS,
  providerAccounts,
  type ProviderAccount,
  type ProviderAccountProvider,
} from "./providerAccounts";
import { identityKey } from "./providerAccountIdentity";
import { useMinuteNow } from "../../../shared/hooks/useMinuteNow";
import { t } from "../../../shared/i18n";
import type { t as Translate } from "../../../shared/i18n";
import type { BoundFormat } from "../../../shared/i18n/boundFormat";

/** At or below this much headroom an account reads as "Running low". */
export const LOW_HEADROOM_PERCENT = 20;
/** At or below this much headroom a low account reads as critical (red instead of yellow). */
export const CRITICAL_HEADROOM_PERCENT = 10;

/** Same `provider:id` key the identity cache uses. */
export const accountUsageKey = identityKey;

export type AccountStatusTone = "ready" | "low" | "exhausted" | "checking" | "unknown";

export type AccountStatus = {
  tone: AccountStatusTone;
  label: string;
  /** Extra context, e.g. "back in 31m" for an exhausted account. */
  detail: string | null;
  /** A low account at or below `CRITICAL_HEADROOM_PERCENT`. */
  critical?: boolean;
};

/**
 * Remaining percent of the tightest window, or null without usage data.
 * A window whose reset time has passed counts as fully available.
 */
export function accountHeadroom(
  limits: ProviderRateLimits | undefined,
  now: number,
): number | null {
  const windows = [limits?.session, limits?.weekly, limits?.monthly].filter(
    (window) => window != null,
  );
  if (windows.length === 0) return null;
  return Math.min(
    ...windows.map((window) =>
      window.resetsAt != null && window.resetsAt <= now
        ? 100
        : 100 - clampUsedPercent(window.usedPercent),
    ),
  );
}

/** Ready / Running low / Exhausted for an account, shared by every surface. */
export function accountStatus(limits: ProviderRateLimits | undefined, now: number): AccountStatus {
  return accountStatusWith(limits, now, t, { formatResetDuration });
}

/** Locale-bound status derivation for render callers; no mutable module locale reads. */
export function accountStatusWith(
  limits: ProviderRateLimits | undefined,
  now: number,
  translate: typeof Translate,
  format: Pick<BoundFormat, "formatResetDuration">,
): AccountStatus {
  if (limits?.status === "fetching" || limits?.status === "idle") {
    return { tone: "checking", label: "Checking…", detail: null };
  }
  if (limits?.status === "error" || limits?.status === "unavailable") {
    const { usedPercent } = accountUsageSummary(limits, now);
    if (usedPercent !== null) {
      return {
        tone: "unknown",
        label: translate("Refresh failed. {p0}", { p0: updatedLabel(limits, now, translate) }),
        detail: translate("{p0}% left", { p0: 100 - usedPercent }),
      };
    }
    return {
      tone: "unknown",
      label: providerAccountSignedOut(limits)
        ? "Not signed in"
        : limits.error || "Usage unavailable",
      detail: null,
    };
  }
  const headroom = accountHeadroom(limits, now);
  if (!limits || headroom == null) {
    if (!limits) {
      return { tone: "checking", label: "Checking…", detail: null };
    }
    return {
      tone: "unknown",
      label: "Usage unavailable",
      detail: null,
    };
  }
  if (headroom <= 0) {
    return {
      tone: "exhausted",
      label: "Exhausted",
      detail: backIn(limits, now, translate, format),
    };
  }
  if (headroom <= LOW_HEADROOM_PERCENT) {
    return {
      tone: "low",
      label: "Running low",
      detail: translate("{p0}% left", { p0: Math.round(headroom) }),
      critical: headroom <= CRITICAL_HEADROOM_PERCENT,
    };
  }
  return { tone: "ready", label: "Ready", detail: null };
}

/**
 * Signed out or expired, and a browser sign-in can fix it (the CLI exists).
 * Only the fetch layer's structured `reason` counts; the error text is display-only.
 */
export function providerAccountSignedOut(limits: ProviderRateLimits): boolean {
  return (
    (limits.status === "error" || limits.status === "unavailable") && limits.reason === "signedOut"
  );
}

/** "Resets in 31m" for the used-up window that stays blocked longest. */
function backIn(
  limits: ProviderRateLimits,
  now: number,
  translate: typeof Translate,
  format: Pick<BoundFormat, "formatResetDuration">,
): string | null {
  const resetAt = exhaustedWindowResetAt(limits);
  if (resetAt == null || resetAt <= now) return null;
  return formatResetCountdownWith(resetAt - now, translate, format);
}

/** The account with the most headroom, if it is comfortably above "low". */
export function bestAlternativeAccount(
  accounts: ProviderAccount[],
  usageFor: (account: ProviderAccount) => ProviderRateLimits | undefined,
  now: number,
): ProviderAccount | null {
  let best: { account: ProviderAccount; headroom: number } | null = null;
  for (const account of accounts) {
    const limits = usageFor(account);
    if (limits?.status !== "ok") continue;
    const headroom = accountHeadroom(limits, now);
    if (headroom == null || headroom <= LOW_HEADROOM_PERCENT) continue;
    if (!best || headroom > best.headroom) best = { account, headroom };
  }
  return best?.account ?? null;
}

export type AccountUsageExtraAccounts = Partial<
  Record<ProviderAccountProvider, ReadonlyArray<{ id: string }>>
>;

type UsageTarget = { provider: ProviderAccountProvider; id: string };

function accountsFor(
  provider?: ProviderAccountProvider,
  extraAccounts?: AccountUsageExtraAccounts,
): UsageTarget[] {
  const base: UsageTarget[] = provider
    ? providerAccounts(provider)
    : PROVIDER_ACCOUNT_PROVIDERS.flatMap((entry) => providerAccounts(entry));
  if (!extraAccounts) return base;
  const seen = new Set(base.map((account) => `${account.provider}:${account.id}`));
  const combined = [...base];
  const providers = provider ? [provider] : PROVIDER_ACCOUNT_PROVIDERS;
  for (const entry of providers) {
    for (const extra of extraAccounts[entry] ?? []) {
      const key = `${entry}:${extra.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push({ provider: entry, id: extra.id });
    }
  }
  return combined;
}

export type AccountUsage = {
  usage: Record<string, ProviderRateLimits>;
  now: number;
  refreshing: boolean;
  refresh: () => void;
};

/**
 * Usage windows for every account of `provider` (or of every provider), so
 * Settings and the footer account picker can show which account has
 * headroom. `accountsVersion` should change when accounts are added or
 * removed. While `enabled`, accounts without a window snapshot load once;
 * `refresh` explicitly reloads every account.
 */
export function useProviderAccountUsage(
  accountsVersion: unknown,
  {
    provider,
    enabled = true,
    extraAccounts,
  }: {
    provider?: ProviderAccountProvider;
    enabled?: boolean;
    extraAccounts?: AccountUsageExtraAccounts;
  } = {},
): AccountUsage {
  const usage = useSyncExternalStore(subscribeRateLimits, getAllRateLimits, getAllRateLimits);
  const [inflight, setInflight] = useState(0);
  // Shared minute clock, only subscribed while the usage is being displayed.
  const tick = useMinuteNow(enabled);
  const now = tick || Date.now();

  const load = useCallback(async (targets: UsageTarget[], force = false) => {
    if (targets.length === 0) return;
    setInflight((count) => count + 1);
    try {
      await Promise.allSettled(
        targets.map((account) => loadRateLimits(account.provider, account.id, force)),
      );
    } finally {
      setInflight((count) => count - 1);
    }
  }, []);

  // Renames also bump the version; the shared cache prevents repeat probes.
  useEffect(() => {
    if (!enabled) return;
    const cached = getAllRateLimits();
    void load(
      accountsFor(provider, extraAccounts).filter(
        (account) => !cached[`${account.provider}:${account.id}`],
      ),
    );
  }, [accountsVersion, enabled, extraAccounts, load, provider]);

  const refresh = useCallback(
    () => void load(accountsFor(provider, extraAccounts), true),
    [extraAccounts, load, provider],
  );

  return { usage, now, refreshing: inflight > 0, refresh };
}

/** An idle Claude account: usage is simply not known until it is used again. Not a failure. */
export function usageRenewalPending(limits: ProviderRateLimits | undefined): boolean {
  return limits?.status === "error" && limits.renewalPending === true;
}
