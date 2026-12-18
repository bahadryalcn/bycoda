/** Different job: Account rows combine live quota meters and account status; RadioGroup owns selection and keyboard focus. */
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Text } from "../../../shared/ui/Text";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Divider } from "../../../shared/ui/Divider";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import { UsageMeter } from "../../../shared/ui/UsageMeter";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { Check } from "../../../shared/ui/icons";
import {
  accountUsageKey,
  providerAccountSignedOut,
  updatedLabel,
  useProviderAccountUsage,
} from "../../providers/public/accountUsage";
import type { ProviderRateLimits } from "../../../shared/model/provider-quota";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccounts,
  subscribeProviderAccounts,
  supportsProviderAccounts,
  type ProviderAccount,
} from "../../providers/public/providerAccounts";
import { modelAccountIdentities } from "../model/accountModelChoices";
import { ModelAccountNumber, type ModelAccountIdentity } from "./ModelAccountIdentity";
import {
  accountSwitcherKind,
  accountUsageSummary,
  type AccountUsageSummary,
} from "../model/modelPanelData";
import type { HarnessId } from "../model/session";
import { distinctProviderAccounts } from "../../providers/public/providerAccountId";
import { useModelSource } from "./modelSource";
import { useShowRemainingUsage } from "../../settings/public/settings";

/** Usage at or above these shares reads as running low, then nearly exhausted. */
const USAGE_WARNING = 75;
const USAGE_DANGER = 90;

type PanelAccount = ModelAccountIdentity & {
  id: string;
  label: string;
  usedPercent: number | null;
  resetsAt: number | null;
  limitReason?: string;
  status?: string;
};

export type AccountLimitReason = (harness: HarnessId, accountId?: string) => string | undefined;

const EMPTY_USAGE: Record<string, ProviderRateLimits> = {};
const NOOP_SUBSCRIBE = () => () => undefined;
const EMPTY_SNAPSHOT = () => EMPTY_USAGE;

/**
 * The Accounts rows, trigger badges, send guard, and all model choices share one snapshot of
 * account usage — from local storage/local sync Host on this computer, or `usage.limits.read`
 * on a remote Host. `fetchOnOpen` controls whether to trigger an initial read when none is cached;
 * already-cached usage is always evaluated so trigger warnings stay live even while closed.
 */
export function usePickerAccountUsage(accountsVersion: string, fetchOnOpen: boolean) {
  const t = useT();
  const source = useModelSource();
  const { formatResetDuration } = useFormat();
  const isLocal = source.accounts === undefined || source.local === true;
  const remoteUsageHandle = !isLocal ? source.usage : undefined;
  const localUsage = useProviderAccountUsage(accountsVersion, {
    enabled: isLocal && fetchOnOpen,
    extraAccounts: isLocal ? source.accounts : undefined,
  });
  const remoteUsage = useSyncExternalStore(
    remoteUsageHandle?.subscribe ?? NOOP_SUBSCRIBE,
    remoteUsageHandle?.snapshot ?? EMPTY_SNAPSHOT,
    EMPTY_SNAPSHOT,
  );
  const [remoteRefreshing, setRemoteRefreshing] = useState(false);
  const [resetTick, setResetTick] = useState(0);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- primes the external remote Host quota store while mounted
  useEffect(() => {
    if (!remoteUsageHandle) return;
    void remoteUsageHandle.load(false).catch(() => undefined);
  }, [remoteUsageHandle, fetchOnOpen]);

  const usage = isLocal ? localUsage.usage : remoteUsageHandle ? remoteUsage : EMPTY_USAGE;
  const hasUsageSource = isLocal || remoteUsageHandle !== undefined;
  const now = Math.max(localUsage.now, resetTick);
  const summaries = new Map<string, AccountUsageSummary>();
  let nextReset = Infinity;
  if (hasUsageSource) {
    for (const [key, limits] of Object.entries(usage)) {
      const summary = accountUsageSummary(limits, now);
      summaries.set(key, summary);
      if (summary.exhausted && summary.resetsAt != null) {
        nextReset = Math.min(nextReset, summary.resetsAt);
      }
    }
  }
  // Cross the actual reset instant. The existing clock handles longer countdowns.
  useEffect(() => {
    if (nextReset > now + 60_000) return;
    const timer = setTimeout(() => setResetTick(Date.now()), Math.max(0, nextReset - Date.now()));
    return () => clearTimeout(timer);
  }, [nextReset, now]);

  const summaryFor = (
    harness: HarnessId,
    id: string = DEFAULT_PROVIDER_ACCOUNT_ID,
  ): AccountUsageSummary | undefined => {
    const direct = summaries.get(`${harness}:${id}`);
    if (direct) return direct;
    const profiles = supportsProviderAccounts(harness) ? source.accounts?.[harness] : undefined;
    const match = profiles?.find((account) => account.id === id);
    if (match?.duplicateOf) {
      const dup = summaries.get(`${harness}:${match.duplicateOf}`);
      if (dup) return dup;
    }
    if (id === DEFAULT_PROVIDER_ACCOUNT_ID && profiles?.length === 1) {
      return summaries.get(`${harness}:${profiles[0]!.id}`);
    }
    return undefined;
  };

  const limitReason: AccountLimitReason = (harness, id = DEFAULT_PROVIDER_ACCOUNT_ID) => {
    const summary = summaryFor(harness, id);
    if (!summary?.exhausted) return undefined;
    return summary.resetsAt == null
      ? t("Limit reached")
      : t("Limit reached · resets in {p0}", { p0: formatResetDuration(summary.resetsAt - now) });
  };

  const refresh = () => {
    if (isLocal) {
      localUsage.refresh();
      return;
    }
    if (remoteUsageHandle) {
      setRemoteRefreshing(true);
      void remoteUsageHandle
        .load(true)
        .catch(() => undefined)
        .finally(() => setRemoteRefreshing(false));
    }
  };

  return {
    usage,
    summaries,
    now,
    limitReason,
    summaryFor,
    refresh,
    refreshing: isLocal ? localUsage.refreshing : remoteRefreshing,
    hasUsageSource,
  };
}

/**
 * One provider's accounts with their cached usage. Any provider with account profiles gets
 * the same control; local, local sync, and capable remote Hosts all show live quota.
 */
export function usePanelAccounts(
  harness: HarnessId | undefined,
  { usage, summaries, now, limitReason, hasUsageSource }: ReturnType<typeof usePickerAccountUsage>,
  accountId?: string,
) {
  const t = useT();
  const source = useModelSource();
  const provider = harness && supportsProviderAccounts(harness) ? harness : undefined;
  const localStore = source.accounts === undefined;
  const hasUsage = hasUsageSource;
  // Local profiles live in browser storage, so React reads them through their store.
  const localAccounts: ProviderAccount[] = JSON.parse(
    useSyncExternalStore(
      subscribeProviderAccounts,
      () => (provider && localStore ? JSON.stringify(providerAccounts(provider)) : "[]"),
      () => (provider && localStore ? JSON.stringify(providerAccounts(provider)) : "[]"),
    ),
  );
  const raw = distinctProviderAccounts(
    !provider ? [] : localStore ? localAccounts : (source.accounts?.[provider] ?? []),
    accountId,
  );
  const identities = harness ? modelAccountIdentities(harness, raw) : [];
  const accounts: PanelAccount[] = raw.map((account, index) => {
    const key =
      hasUsage && provider
        ? localStore
          ? accountUsageKey(account as ProviderAccount)
          : `${provider}:${account.id}`
        : undefined;
    const limits = key ? usage[key] : undefined;
    const summary = key ? summaries.get(key) : undefined;
    // Fixed wording only: a provider's raw error text never reaches the list.
    const status = !key
      ? undefined
      : !limits ||
          limits.status === "idle" ||
          (limits.status === "fetching" && summary?.usedPercent == null)
        ? localStore
          ? t("Checking…")
          : undefined
        : providerAccountSignedOut(limits)
          ? t("Not signed in")
          : limits.status === "error" && summary?.usedPercent != null
            ? t("Refresh failed. {p0}", { p0: updatedLabel(limits, now, t) })
            : limits.status === "error" || limits.status === "unavailable"
              ? t("Usage unavailable")
              : undefined;
    return {
      ...identities[index],
      id: account.id,
      label: identities[index]?.accountLabel ?? account.label,
      usedPercent: summary?.usedPercent ?? null,
      resetsAt: summary?.resetsAt ?? null,
      limitReason: provider ? limitReason(provider, account.id) : undefined,
      status,
    };
  });
  return accounts;
}

/** Share of the account's limit used. */
function Percent({ value }: { value: number | null }) {
  const { formatNumber } = useFormat();
  const t = useT();
  const remaining = useShowRemainingUsage();
  if (value == null) return null;
  const percent = formatNumber((remaining ? 100 - value : value) / 100, {
    style: "percent",
    maximumFractionDigits: 0,
  });
  return (
    <span className="shrink-0 tabular-nums ui-caption-text">
      {percent} {remaining ? t("remaining") : t("used")}
    </span>
  );
}

/** Marks the account containing this project's default model. */
function DefaultMark() {
  const t = useT();
  return (
    <Text size="caption" tone="secondary">
      {t("Default model")}
    </Text>
  );
}

/** Disclosure for providers with more accounts than fit above the models. */
export function ModelAccountControl({
  accounts,
  accountId,
  defaultAccountId,
  listOpen,
  onToggleList,
}: {
  accounts: PanelAccount[];
  accountId: string;
  /** Account the default model lives on, when it is on this provider. */
  defaultAccountId?: string;
  listOpen: boolean;
  onToggleList: () => void;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const remaining = useShowRemainingUsage();
  const source = useModelSource();
  const current = accounts.find((account) => account.id === accountId);
  const label =
    current?.label ??
    (source.accounts === undefined ? t("Removed account") : t("Unavailable Host account"));
  const showListTitle = !accountId || (listOpen && !!current);
  // The default lives on another account: hint at it so the path to it stays visible.
  const elsewhere =
    defaultAccountId && defaultAccountId !== accountId
      ? accounts.find((account) => account.id === defaultAccountId)
      : undefined;
  const quota =
    current?.usedPercent != null
      ? ` · ${formatNumber((remaining ? 100 - current.usedPercent : current.usedPercent) / 100, { style: "percent", maximumFractionDigits: 0 })} ${remaining ? t("remaining") : t("used")}`
      : "";
  const name = elsewhere
    ? `${t("Account: {p0}", { p0: label })}${quota} · ${t("Default: {p0}", { p0: elsewhere.label })}`
    : `${t("Account: {p0}", { p0: label })}${quota}`;
  return (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      fullWidth
      align="start"
      motion="none"
      className="min-w-0 flex-1"
      data-model-account-menu
      expanded={listOpen}
      aria-label={showListTitle ? undefined : name}
      tooltip={showListTitle ? undefined : name}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onToggleList}
    >
      {!listOpen ? <ModelAccountNumber account={current} /> : null}
      <Text size="inherit" tone="inherit" truncate className="min-w-0 flex-1 text-start">
        {showListTitle ? t("Accounts") : label}
      </Text>
      {!listOpen && elsewhere ? <StatusDot data-model-default-elsewhere /> : null}
      {!listOpen ? <Percent value={current?.usedPercent ?? null} /> : null}
    </Button>
  );
}

/** Account list shown above the models; searchable from six accounts. */
export function ModelAccountList({
  accounts,
  accountId,
  defaultAccountId,
  now,
  inline,
  onSelect,
}: {
  accounts: PanelAccount[];
  accountId: string;
  defaultAccountId?: string;
  now: number;
  inline: boolean;
  onSelect: (accountId: string) => void;
}) {
  const t = useT();
  const { formatResetDuration } = useFormat();
  const showRemaining = useShowRemainingUsage();
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reveal the opened account controls even when models are scrolled to the bottom.
  useLayoutEffect(() => {
    if (!inline) list.current?.scrollIntoView?.({ block: "nearest" });
  }, [inline]);
  const searchable = accountSwitcherKind(accounts.length) === "search";
  const needle = query.trim().toLocaleLowerCase();
  const shown = needle
    ? accounts.filter((account) => account.label.toLocaleLowerCase().includes(needle))
    : accounts;
  return (
    <div ref={list} className="shrink-0" data-model-account-list>
      {searchable ? (
        <div className="px-2 pt-1 pb-1.5">
          <SearchInput
            type="search"
            appearance="field"
            autoFocus
            aria-label={t("Find account")}
            placeholder={t("Find account")}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
      ) : null}
      {shown.length === 0 ? (
        <EmptyState
          size="inline"
          kind="filtered"
          inset="row"
          className="ui-caption-text"
          description={t("No matching accounts")}
        />
      ) : (
        <div className="p-1">
          <RadioGroup
            variant="tiles"
            label={inline ? t("Account") : t("Accounts")}
            value={accountId}
            keepFocus
            tileLayout="list"
            tileClassName="min-h-9 text-start"
            tile={{ fullWidth: true }}
            options={shown.map((account) => {
              const selected = account.id === accountId;
              const detail =
                account.limitReason ??
                account.status ??
                (account.resetsAt != null
                  ? t("Resets in {p0}", { p0: formatResetDuration(account.resetsAt - now) })
                  : undefined);
              return {
                value: account.id,
                disabled: !!account.limitReason,
                content: (
                  <>
                    <ModelAccountNumber account={account} />
                    <span className="min-w-0 flex-1">
                      <Text
                        as="span"
                        size="inherit"
                        tone="inherit"
                        leading="snug"
                        className="flex min-w-0 flex-wrap items-baseline gap-x-1.5"
                      >
                        <Text
                          data-model-account-name
                          size="inherit"
                          tone="inherit"
                          leading="snug"
                          weight="medium"
                          wrap="anywhere"
                          className="min-w-0"
                        >
                          {account.label}
                        </Text>
                        {account.id === defaultAccountId ? (
                          <Text
                            data-model-default-account
                            size="caption"
                            tone="secondary"
                            wrap="anywhere"
                          >
                            <DefaultMark />
                          </Text>
                        ) : null}
                      </Text>
                      {detail ? (
                        <Text
                          as="span"
                          size="caption"
                          tone={(account.usedPercent ?? 0) >= USAGE_DANGER ? "danger" : "secondary"}
                          wrap="anywhere"
                          className="block"
                        >
                          {detail}
                        </Text>
                      ) : null}
                    </span>
                    {account.usedPercent != null ? (
                      <span className="grid w-max min-w-14 shrink-0 justify-items-end gap-0.5">
                        <Percent value={account.usedPercent} />
                        <UsageMeter
                          compact
                          showLegend={false}
                          showRemaining={showRemaining}
                          decimals={0}
                          className="w-full"
                          segments={[
                            { id: "usage", label: account.label, value: account.usedPercent },
                          ]}
                          limit={100}
                          tone={
                            account.usedPercent >= USAGE_DANGER
                              ? "danger"
                              : account.usedPercent >= USAGE_WARNING
                                ? "warning"
                                : "accent"
                          }
                          label={t("Usage of {p0}", { p0: account.label })}
                        />
                      </span>
                    ) : null}
                    {selected ? (
                      <Check className="icon-sm shrink-0" tone="secondary" />
                    ) : (
                      <span className="size-3.5 shrink-0" aria-hidden />
                    )}
                  </>
                ),
              };
            })}
            onValueChange={onSelect}
          />
        </div>
      )}
      <Divider decorative inset="sm" />
    </div>
  );
}
