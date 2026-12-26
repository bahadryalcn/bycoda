import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useEffect, useRef, useState } from "react";
import type {
  Capability,
  SocialAccount,
  SocialCampaign,
  SocialJob,
  SocialSnapshot,
} from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";
import { socialRows } from "../../model/socialWorkspace";

const OVERVIEW_POLL_MS = 30_000;
const NEXT_POSTS_WINDOW_MS = 14 * 86_400_000;
const NEXT_POSTS_LIMIT = 20;

type OverviewState = {
  scope: string;
  accountsSnapshot?: SocialSnapshot;
  accounts: SocialAccount[];
  capabilities: Record<string, Capability[]>;
  accountsLoaded: boolean;
  accountsLoading: boolean;
  accountsError?: string;
  scheduledJobs: SocialJob[];
  scheduledCampaigns: SocialCampaign[];
  scheduledLoaded: boolean;
  needsHumanAccountIds?: Set<string>;
  needsHumanUnavailableAsHealthy: boolean;
};

function emptyState(scope: string): OverviewState {
  return {
    scope,
    accounts: [],
    capabilities: {},
    accountsLoaded: false,
    accountsLoading: false,
    scheduledJobs: [],
    scheduledCampaigns: [],
    scheduledLoaded: false,
    needsHumanUnavailableAsHealthy: true,
  };
}

/**
 * Lightweight Control Room data reader: accounts + capabilities, upcoming 14-day scheduled publish
 * jobs and per-account NEEDS_HUMAN flags. Polls every 30s while active, drops
 * stale responses across Host/project changes, and degrades cleanly when test stubs omit APIs.
 */
export function useOverviewData(
  client: SocialClient,
  projectId: string | undefined,
  active: boolean,
  disabled = false,
) {
  const scopeKey = `${socialQueryScope(client)[1]}:${projectId ?? ""}`;
  const hasSnapshotApi = typeof client.sectionSnapshot === "function";
  const [stored, setStored] = useState<OverviewState>(() => emptyState(scopeKey));
  const [refreshTick, setRefreshTick] = useState(0);
  const currentState = stored.scope === scopeKey ? stored : emptyState(scopeKey);
  const runIdRef = useRef(0);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Polls lightweight Control Room snapshots only while this Host and project are active.
  useEffect(() => {
    if (!active || disabled || !hasSnapshotApi) return;
    let mounted = true;
    const isCurrent = (runId: number) => mounted && runIdRef.current === runId;

    const load = async () => {
      const runId = ++runIdRef.current;
      setStored((prev) => {
        const base = prev.scope === scopeKey ? prev : emptyState(scopeKey);
        return { ...base, accountsLoading: true };
      });
      let accountsSnap: SocialSnapshot;
      try {
        const response = await client.sectionSnapshot({ section: "accounts", projectId });
        if (!response?.snapshot) throw new Error("The Host did not return the account snapshot.");
        accountsSnap = response.snapshot;
      } catch (caught) {
        if (!isCurrent(runId)) return;
        const message = caught instanceof Error ? redactDiagnosticText(caught.message) : "";
        setStored((prev) => {
          const base = prev.scope === scopeKey ? prev : emptyState(scopeKey);
          return { ...base, accountsLoading: false, accountsError: message };
        });
        return;
      }
      if (!isCurrent(runId)) return;
      const accounts = Array.isArray(accountsSnap.accounts) ? accountsSnap.accounts : [];
      const capabilities = accountsSnap.capabilities ?? {};
      if (accounts.length === 0) {
        setStored({
          scope: scopeKey,
          accountsSnapshot: accountsSnap,
          accounts,
          capabilities,
          accountsLoaded: true,
          accountsLoading: false,
          accountsError: undefined,
          scheduledJobs: [],
          scheduledCampaigns: [],
          scheduledLoaded: true,
          needsHumanAccountIds: new Set(),
          needsHumanUnavailableAsHealthy: true,
        });
        return;
      }

      setStored((prev) => {
        const base = prev.scope === scopeKey ? prev : emptyState(scopeKey);
        return {
          ...base,
          accountsSnapshot: accountsSnap,
          accounts,
          capabilities,
          accountsLoaded: true,
          accountsLoading: false,
          accountsError: undefined,
        };
      });

      const now = Date.now();
      const readCampaigns = client
        .sectionSnapshot({
          section: "campaigns",
          projectId,
          limit: NEXT_POSTS_LIMIT,
          filters: {
            jobs: {
              kind: "publish",
              scheduledFrom: now,
              scheduledTo: now + NEXT_POSTS_WINDOW_MS,
            },
          },
        })
        .catch(() => undefined);

      const hasNeedsHumanApi = typeof client.browser?.needsHuman?.list === "function";
      const readNeedsHuman = hasNeedsHumanApi
        ? client.browser.needsHuman.list().then(
            (res) => ({ ok: true as const, items: Array.isArray(res?.items) ? res.items : [] }),
            () => ({ ok: false as const }),
          )
        : Promise.resolve(undefined);

      const [campaignsRes, needsHumanRes] = await Promise.all([readCampaigns, readNeedsHuman]);
      if (!isCurrent(runId)) return;

      const campaignsSnap = campaignsRes?.snapshot;

      setStored((prev) => {
        const base = prev.scope === scopeKey ? prev : emptyState(scopeKey);
        const scheduledJobs = campaignsSnap
          ? socialRows(campaignsSnap.jobs ?? [], campaignsSnap.related?.jobs ?? [])
          : base.scheduledJobs;
        const scheduledCampaigns = campaignsSnap
          ? socialRows(campaignsSnap.campaigns ?? [], campaignsSnap.related?.campaigns ?? [])
          : base.scheduledCampaigns;
        return {
          ...base,
          scheduledJobs,
          scheduledCampaigns,
          scheduledLoaded: campaignsSnap ? true : base.scheduledLoaded,
          ...(needsHumanRes
            ? needsHumanRes.ok
              ? {
                  needsHumanAccountIds: new Set(needsHumanRes.items.map((item) => item.accountId)),
                  needsHumanUnavailableAsHealthy: false,
                }
              : {
                  needsHumanAccountIds: undefined,
                  needsHumanUnavailableAsHealthy: false,
                }
            : {}),
        };
      });
    };

    void load().catch(() => undefined);
    const timer = setInterval(() => {
      void load().catch(() => undefined);
    }, OVERVIEW_POLL_MS);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [active, client, disabled, hasSnapshotApi, projectId, refreshTick, scopeKey]);

  const refresh = () => setRefreshTick((value) => value + 1);

  return {
    hasSnapshotApi,
    accountsSnapshot: currentState.accountsSnapshot,
    accounts: currentState.accounts,
    capabilities: currentState.capabilities,
    accountsLoaded: currentState.accountsLoaded,
    accountsLoading: currentState.accountsLoading && active && !disabled,
    accountsError: currentState.accountsError,
    scheduledJobs: currentState.scheduledJobs,
    scheduledCampaigns: currentState.scheduledCampaigns,
    scheduledLoaded: currentState.scheduledLoaded,
    needsHumanAccountIds: currentState.needsHumanAccountIds,
    needsHumanUnavailableAsHealthy: currentState.needsHumanUnavailableAsHealthy,
    refresh,
  };
}
