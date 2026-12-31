import { EmptyState } from "../../../shared/ui/EmptyState";
import { t, useLocale } from "../../../shared/i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { loadHiddenPickerProviders, subscribePickerVisibility } from "../../sessions/public/models";
import { HARNESSES } from "../../sessions/public/session";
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
  getHarnessAvailabilitySnapshot,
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
import { GrokLimits } from "./GrokLimits";

export type ExtraQuota = {
  provider: "opencode" | "pi";
  source: "opencode" | "pi-anthropic" | "pi-openai-codex";
  id: string;
  label: string;
};

function CliQuota({ quota, refresh }: { quota: ExtraQuota; refresh: number }) {
  const { limits, retry } = useUsageAccountQuota(quota.source, "default", refresh);
  const showRemaining = useShowRemainingUsage();
  return (
    <UsageAccountRow
      provider={quota.provider}
      name={quota.label}
      limits={limits}
      showRemaining={showRemaining}
      color={providerAccountColorValue(quota)}
      retryLabel={`${t("Retry")}: ${quota.label}`}
      onRetry={retry}
    />
  );
}

export function UsagePage({ limitsOnly = false }: { limitsOnly?: boolean }) {
  useLocale();
  const [refresh, setRefresh] = useState(0);
  const [hidden] = useStoredPreferenceState(loadHiddenPickerProviders, subscribePickerVisibility);
  useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  const active = HARNESSES.filter((id) => !hidden.includes(id) && isHarnessAvailable(id));
  const extra: ExtraQuota[] = [];
  if (active.includes("opencode"))
    extra.push({
      provider: "opencode",
      source: "opencode",
      id: "default",
      label: t("Default account"),
    });
  if (active.includes("pi"))
    extra.push(
      { provider: "pi", source: "pi-anthropic", id: "anthropic", label: "Anthropic" },
      { provider: "pi", source: "pi-openai-codex", id: "openai-codex", label: "OpenAI Codex" },
    );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listen for the workspace refresh action while the page is open
  useEffect(() => {
    const reload = () => setRefresh((v) => v + 1);
    window.addEventListener(WORKSPACE_REFRESH_EVENT, reload);
    return () => window.removeEventListener(WORKSPACE_REFRESH_EVENT, reload);
  }, []);
  return (
    <div className="usage-page">
      <UsageOverview
        activeTime={limitsOnly ? null : <UsageActiveTime />}
        activeProviders={active}
        hiddenProviders={hidden}
        extraQuotas={extra}
        limitsOnly={limitsOnly}
        refresh={refresh}
        onRefresh={() => setRefresh((v) => v + 1)}
        limits={(filters) => (
          <UsageLimits filters={filters} refresh={refresh} extra={extra} hidden={hidden} />
        )}
      />
    </div>
  );
}

function UsageLimits({
  filters,
  refresh,
  extra,
  hidden,
}: {
  filters: UsageFilters;
  refresh: number;
  extra: ExtraQuota[];
  hidden: string[];
}) {
  const [version, setVersion] = useState(0);
  const accounts = (["codex", "claude"] as const)
    .filter((id) => !hidden.includes(id))
    .flatMap(providerAccounts);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- refresh account rows on provider profile changes
  useEffect(() => subscribeProviderAccounts(() => setVersion((v) => v + 1)), []);
  const antigravityInstalled = isHarnessAvailable("antigravity");
  const antigravity = useCachedRateLimits("antigravity");
  const matches = (provider: string, accountId: string) =>
    !hidden.includes(provider) &&
    (!filters.provider.length || filters.provider.includes(provider)) &&
    (!filters.account.length || filters.account.includes(`${provider}:${accountId}`));
  const shown = accounts.filter((account) => matches(account.provider, account.id));
  const additional = extra.filter((item) => matches(item.provider, item.id));
  const showGrok = matches("grok", "default");
  const agyAccounts = providerAccounts("antigravity").filter(
    (account) =>
      matches("antigravity", account.id) &&
      (antigravityInstalled ||
        antigravity.status === "ok" ||
        account.id !== "default" ||
        filters.provider.includes("antigravity") ||
        filters.account.includes(`antigravity:${account.id}`)),
  );
  const identities = useProviderAccountIdentities([...accounts, ...agyAccounts], refresh);
  return (
    <div className="usage-limits-content" data-accounts-version={version}>
      <section id="setting-account-limits" data-setting-id="account-limits" className="grid gap-3">
        <div className="usage-toolbar">
          <Heading size="section" level={2}>
            {t("Provider account limits")}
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
          {agyAccounts.map((account) => (
            <AccountLimits
              key={identityKey(account)}
              provider="antigravity"
              account={account}
              accounts={agyAccounts}
              refresh={refresh}
              identity={identities[identityKey(account)]}
            />
          ))}
          {additional.map((quota) => (
            <CliQuota key={quota.source} quota={quota} refresh={refresh} />
          ))}
          {!shown.length && !showGrok && !agyAccounts.length && !additional.length ? (
            <EmptyState
              size="inline"
              kind="filtered"
              inset="row"
              descriptionText={{ tone: "muted" }}
              description={t("No accounts match the filters.")}
            />
          ) : null}
        </Surface>
      </section>
      <UsageBudgets refresh={refresh} hidden={hidden} extra={extra} />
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
  // Emails belong in ProviderAccountSubtitle (masked via PrivateEmail), never unmasked in headings or aria-labels.
  const name = accountDisplayLabel(account, accounts);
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
