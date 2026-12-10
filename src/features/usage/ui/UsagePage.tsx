import { EmptyState } from "../../../shared/ui/EmptyState";
import { t, useLocale } from "../../../shared/i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import "./UsagePage.css";
import { WORKSPACE_REFRESH_EVENT } from "../../../app/shell/WorkspaceControls";
import {
  accountDisplayLabel,
  providerAccounts,
  providerAccountColorValue,
  type ProviderAccount,
  subscribeProviderAccounts,
} from "../../providers/model/providerAccounts";
import { useCachedRateLimits } from "../../providers/model/rateLimitsCache";
import type { RateLimitProvider } from "../../providers/model/rateLimits";
import {
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availabilityState";
import { UsageAccountRow, useUsageAccountQuota } from "./UsageAccountRow";
import { providerAccountSignedOut } from "../../providers/public/accountUsage";
import { ProviderSignInDialog } from "../../sessions/public/ProviderSignInDialog";
import { UsageOverview } from "./UsageOverview";
import type { UsageFilters } from "../model/usageAnalytics";
import { UsageDisplaySettings } from "./UsageDisplaySettings";
import { useShowRemainingUsage } from "../../settings/model/displayPrefs";
import {
  identityKey,
  useProviderAccountIdentities,
  type ProviderAccountIdentity,
} from "../../providers/model/providerAccountIdentity";
import { ProviderAccountSubtitle } from "../../providers/ui/ProviderAccountSubtitle";
import { Heading } from "../../../shared/ui/Heading";
import { Surface } from "../../../shared/ui/Surface";
import { UsageBudgets } from "./UsageBudgets";
import { UsageActiveTime } from "./UsageActiveTime";
import { AntigravityLimits, GrokLimits } from "./GrokLimits";

const antigravityAvailable = () => isHarnessAvailable("antigravity");

export function UsagePage({ limitsOnly = false }: { limitsOnly?: boolean }) {
  useLocale();
  const [refresh, setRefresh] = useState(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listen for the workspace refresh action while the page is open
  useEffect(() => {
    const reload = () => setRefresh((v) => v + 1);
    window.addEventListener(WORKSPACE_REFRESH_EVENT, reload);
    return () => window.removeEventListener(WORKSPACE_REFRESH_EVENT, reload);
  }, []);
  return (
    <div id="setting-account-limits" data-setting-id="account-limits" className="usage-page">
      {limitsOnly ? null : <UsageActiveTime />}
      <UsageOverview
        limitsOnly={limitsOnly}
        refresh={refresh}
        onRefresh={() => setRefresh((v) => v + 1)}
        limits={(filters) => <UsageLimits filters={filters} refresh={refresh} />}
      />
    </div>
  );
}

function UsageLimits({ filters, refresh }: { filters: UsageFilters; refresh: number }) {
  const [version, setVersion] = useState(0);
  const accounts = (["codex", "claude"] as const).flatMap(providerAccounts);
  const identities = useProviderAccountIdentities(accounts, refresh);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- refresh account rows on provider profile changes
  useEffect(() => subscribeProviderAccounts(() => setVersion((v) => v + 1)), []);
  const antigravityInstalled = useSyncExternalStore(
    subscribeHarnessAvailability,
    antigravityAvailable,
    antigravityAvailable,
  );
  const antigravity = useCachedRateLimits("antigravity");
  const matches = (provider: string, accountId: string) =>
    (!filters.provider.length || filters.provider.includes(provider)) &&
    (!filters.account.length || filters.account.includes(`${provider}:${accountId}`));
  const shown = accounts.filter((account) => matches(account.provider, account.id));
  const showGrok = matches("grok", "default");
  const showAntigravity =
    matches("antigravity", "default") &&
    (antigravityInstalled ||
      antigravity.status === "ok" ||
      filters.provider.includes("antigravity") ||
      filters.account.includes("antigravity:default"));
  return (
    <div className="usage-limits-content" data-accounts-version={version}>
      <div className="usage-toolbar">
        <Heading size="section" level={2}>
          {t("Provider account limit")}
        </Heading>
        <UsageDisplaySettings />
      </div>
      <Surface variant="card" padding="none" dividers="card" className="usage-accounts">
        {shown.map((account) => (
          <AccountLimits
            key={identityKey(account)}
            provider={account.provider as RateLimitProvider}
            account={account}
            accounts={accounts}
            refresh={refresh}
            identity={identities[identityKey(account)]}
          />
        ))}
        {showGrok ? <GrokLimits refresh={refresh} /> : null}
        {showAntigravity ? <AntigravityLimits refresh={refresh} /> : null}
        {!shown.length && !showGrok && !showAntigravity ? (
          <EmptyState
            size="inline"
            kind="filtered"
            inset="row"
            descriptionText={{ tone: "muted" }}
            description={t("No accounts match the filters.")}
          />
        ) : null}
      </Surface>
      <UsageBudgets refresh={refresh} />
    </div>
  );
}

function AccountLimits({
  provider,
  account,
  accounts,
  refresh,
  identity,
}: {
  provider: RateLimitProvider;
  account: ProviderAccount;
  accounts: readonly ProviderAccount[];
  refresh: number;
  identity?: ProviderAccountIdentity | null;
}) {
  useLocale();
  const { id: accountId } = account;
  const name = accountDisplayLabel(account, accounts, identity?.email);
  const showRemaining = useShowRemainingUsage();
  const { limits, retry } = useUsageAccountQuota(provider, accountId, refresh);
  const [signInOpen, setSignInOpen] = useState(false);
  return (
    <>
      <UsageAccountRow
        provider={provider}
        account={account}
        name={name}
        limits={limits}
        showRemaining={showRemaining}
        color={providerAccountColorValue(account)}
        subtitle={
          <ProviderAccountSubtitle
            identity={identity}
            wrap
            size="caption"
            tone="muted"
            className="usage-account-subtitle"
          />
        }
        retryLabel={`${t("Retry")}: ${name}`}
        onRetry={retry}
        onSignIn={providerAccountSignedOut(limits) ? () => setSignInOpen(true) : undefined}
      />
      {signInOpen ? (
        <ProviderSignInDialog
          harness={account.provider}
          accountId={accountId}
          onClose={() => setSignInOpen(false)}
          onSignedIn={() => {
            setSignInOpen(false);
            retry();
          }}
        />
      ) : null}
    </>
  );
}
