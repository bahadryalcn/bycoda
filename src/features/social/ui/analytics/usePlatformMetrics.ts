import { useEffect, useState } from "react";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import {
  analyticsRequestForAccount,
  eligibleAnalyticsAccounts,
  normalizePlatformMetrics,
  type AnalyticsRange,
  type NormalizedPlatformMetrics,
  type PlatformMetricsEntryInput,
} from "./analyticsModel";

const EMPTY_ACCOUNTS: readonly SocialAccount[] = [];
const EMPTY_ENTRIES: readonly PlatformMetricsEntryInput[] = [];

export type PlatformMetricsState = {
  eligibleAccounts: SocialAccount[];
  canSync: boolean;
  data: NormalizedPlatformMetrics;
  syncing: boolean;
  sync: () => void;
};

/**
 * Loads and normalizes live engagement metrics for analytics-capable connected accounts.
 * Runs automatically when eligible accounts exist and on explicit user sync; every provider
 * call settles independently so a single provider error never blocks the Analytics screen.
 */
export function usePlatformMetrics(input: {
  client: SocialClient;
  accounts: readonly SocialAccount[] | undefined;
  capabilities: SocialSnapshot["capabilities"] | undefined;
  accountId: string;
  range: AnalyticsRange;
  now: number;
  active: boolean;
  disabled?: boolean;
}): PlatformMetricsState {
  const { client, accounts, capabilities, accountId, range, now, active, disabled = false } = input;
  const stableAccounts = accounts ?? EMPTY_ACCOUNTS;
  const canRequest = typeof client.request === "function";
  const eligibleAccounts = canRequest
    ? eligibleAnalyticsAccounts(stableAccounts, capabilities, accountId, range, now)
    : [];

  const [entries, setEntries] = useState<readonly PlatformMetricsEntryInput[]>(EMPTY_ENTRIES);
  const [syncing, setSyncing] = useState(false);
  const [syncTick, setSyncTick] = useState(0);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs live platform metrics across analytics-capable accounts when active scope, range or manual sync changes; stale replies are ignored on scope change or unmount.
  useEffect(() => {
    if (!active || disabled || typeof client.request !== "function") {
      setSyncing(false);
      return;
    }
    const targets = eligibleAnalyticsAccounts(
      accounts ?? EMPTY_ACCOUNTS,
      capabilities,
      accountId,
      range,
      now,
    );
    if (targets.length === 0) {
      setEntries(EMPTY_ENTRIES);
      setSyncing(false);
      return;
    }

    let alive = true;
    setSyncing(true);

    void Promise.allSettled(
      targets.map(async (account) => {
        const request = analyticsRequestForAccount(account, range, now);
        if (!request) return undefined;
        return await client.request(request.action, request.input);
      }),
    )
      .then((results) => {
        if (!alive) return;
        const nextEntries: PlatformMetricsEntryInput[] = results.map((result, index) => {
          const account = targets[index];
          if (result.status === "fulfilled") {
            return { account, payload: result.value };
          }
          return {
            account,
            error: presentRemoteError(result.reason, { explicit: true }),
          };
        });
        setEntries(nextEntries);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setSyncing(false);
      });

    return () => {
      alive = false;
    };
  }, [accounts, accountId, active, capabilities, client, disabled, now, range, syncTick]);

  const data = normalizePlatformMetrics(entries);
  const sync = () => setSyncTick((value) => value + 1);

  return {
    eligibleAccounts,
    canSync: canRequest && eligibleAccounts.length > 0,
    data,
    syncing,
    sync,
  };
}
