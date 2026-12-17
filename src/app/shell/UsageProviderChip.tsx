import {
  windowExpired,
  updatedLabel,
  usageAttentionTone,
  usageErrorMessage,
  usageWindows,
  type UsageWindowEntry,
} from "./usageProviderLabels";
import { StatusDot } from "../../shared/ui/StatusDot";
import { UsageWindowStat } from "./UsageWindowStat";
import { AccountExternalLink } from "../../features/account/ui/AccountExternalLink";
import { UsageRefreshButton } from "./UsageRefreshButton";
import { UnknownUsageBar } from "./UnknownUsageBar";
import { Text } from "../../shared/ui/Text";
import { motionAttributes } from "../../shared/ui/Motion";
import { UsageMeter as QuotaMeter } from "../../shared/ui/UsageMeter";
import { useDismissPopover } from "../../shared/hooks/useDismissPopover";
import { useFormat, useT } from "../../shared/i18n";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  clampUsedPercent,
  formatResetCountdownWith,
  formatUsagePercentWith,
  formatWindowLabel,
  rateLimitWindowTooltipWith,
  type ProviderRateLimits,
  type RateLimitResetCredit,
  type RateLimitWindow,
} from "../../features/providers/model/rateLimits";
import type { CodexRateLimitResetOutcome } from "../../features/providers/model/rateLimitsFetch";
import {
  FULL_DATE_TIME,
  isResetOutcome,
  resetKindLabel,
  resetOutcomeLabel,
  type ResetActionState,
} from "./usageResetModel";
import { HARNESS_TITLE, type HarnessId } from "../../features/sessions/model/session";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { ArrowLeft, Check, ChevronRight, Plus } from "../../shared/ui/icons";
import { Popover } from "../../shared/ui/Popover";
import { Badge } from "../../shared/ui/Badge";
import { InlineError } from "../../shared/ui/InlineError";
import { LoadingText } from "../../shared/ui/LoadingText";
import { Heading } from "../../shared/ui/Heading";
import { SectionLabel } from "../../shared/ui/SectionLabel";
import { surfaceAttributes, Surface } from "../../shared/ui/Surface";
import { Tooltip } from "../../shared/ui/Tooltip";
import { LiveText } from "../../shared/ui/LiveText";
import { Button } from "../../shared/ui/Button";
import {
  ProviderSignInPanel,
  type ProviderSignInState,
} from "../../features/sessions/ui/ProviderSignInPanel";
import {
  newProviderAccount,
  supportsProviderAccounts,
  type ProviderAccount,
  type ProviderAccountProvider,
} from "../../features/providers/model/providerAccounts";
import { providerAccountErrorTextWith } from "../../features/providers/public/providerAccountError";
import { ProviderAccountDialog } from "../../features/providers/public/accountIdentity";
import {
  accountStatusWith,
  accountUsageKey,
  bestAlternativeAccount,
  providerAccountSignedOut,
  useProviderAccountUsage,
} from "../../features/providers/model/accountUsage";
import {
  AccountStatusLabel,
  meterWindowsWith,
  UsageMeter,
} from "../../features/providers/ui/ProviderAccountUsage";
import {
  identityKey,
  useProviderAccountIdentities,
  type ProviderAccountIdentity,
} from "../../features/providers/model/providerAccountIdentity";
import { ProviderAccountSubtitle } from "../../features/providers/ui/ProviderAccountSubtitle";
import { AccountColorDot } from "../../features/providers/ui/AccountColorDot";
import { useShowRemainingUsage } from "../../features/settings/model/displayPrefs";
import {
  loadRateLimits,
  useCachedRateLimits,
} from "../../features/providers/model/rateLimitsCache";
import { usageRenewalPending } from "../../features/providers/model/accountUsage";
export type UsageProviderChipProps = {
  limits: ProviderRateLimits;
  usageOnly?: boolean;
  /** One control wide (a rail or the title bar): the provider icon, marked only at a warning. */
  iconOnly?: boolean;
  /** Compact sidebar-footer form: icon + peak percentage, always visible even in narrow sidebars. */
  compactStat?: boolean | "rail";
  /** Where the details Popover opens; collapsed rail uses `"right"`. */
  popoverSide?: "top" | "right";
  /** Controlled Popover state, so a rotating strip pauses while details are open. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** When the parent hosts a shared tabbed Popover, handle trigger clicks externally. */
  expanded?: boolean;
  onTriggerClick?: () => void;
  /** Optional provider tab bar shown at the top of the Popover. */
  providerSwitcher?: ReactNode;
  now: number;
  presentation?: { harness: HarnessId; label: string; sourceLabel?: string };
  accounts?: ProviderAccount[];
  accountId?: string;
  onSelectAccount?: (accountId: string) => void;
  onSelectUsageAccount?: (accountId: string) => void;
  onAddAccount?: (account: ProviderAccount, signal: AbortSignal) => Promise<void>;
  onManageAccounts?: () => void;
  onConsumeReset?: (creditId?: string) => Promise<CodexRateLimitResetOutcome>;
  onReconnect?: () => Promise<void>;
  onRefresh?: (accountId?: string) => Promise<void | boolean>;
  refreshing?: boolean;
};
export function UsageProviderChip(props: UsageProviderChipProps) {
  const {
    limits,
    now,
    accounts = [],
    accountId,
    presentation,
    iconOnly = false,
    compactStat = false,
    open: controlledOpen,
    onOpenChange,
    expanded,
    onTriggerClick,
  } = props;
  const t = useT();
  const format = useFormat();
  const showRemaining = useShowRemainingUsage();
  const trigger = useRef<HTMLButtonElement>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean | ((current: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(open) : next;
    if (controlledOpen === undefined) setUncontrolledOpen(resolved);
    onOpenChange?.(resolved);
  };
  // Browsing usage never changes the account pinned to a conversation.
  const [usageAccountId, setUsageAccountId] = useState<string | null>(null);
  const loading =
    limits.status === "idle" ||
    (limits.status === "fetching" && !limits.session && !limits.weekly && !limits.monthly);
  const disconnected = providerAccountSignedOut(limits);
  const windows = usageWindows(limits);
  const currentWindows = windows.filter(({ window }) => !windowExpired(window, now));
  const tooltip = currentWindows
    .map((entry) => rateLimitWindowTooltipWith(entry.window, now, showRemaining, t, format))
    .join(" · ");
  const errorNote = usageRenewalPending(limits)
    ? t("Usage updates the next time this account is used.")
    : limits.error;
  const providerLabel = presentation?.label ?? HARNESS_TITLE[limits.provider];
  const iconHarness = presentation?.harness ?? limits.provider;
  const activeAccount = accounts.find((account) => account.id === accountId);
  const dismiss = useDismissPopover(setOpen, trigger);
  // Without room for the percentages the icon alone carries a warning or limit.
  const peakWindow = currentWindows.reduce<UsageWindowEntry | undefined>(
    (best, entry) => (!best || entry.window.usedPercent > best.window.usedPercent ? entry : best),
    undefined,
  );
  const attention = disconnected
    ? "warning"
    : usageAttentionTone(peakWindow?.window.usedPercent ?? 0);
  const compactTone =
    attention === "danger" ? "danger" : attention === "warning" ? "warning" : "secondary";
  const content = (
    <>
      <HarnessIcon harness={iconHarness} className="icon-md shrink-0" />
      {attention && !compactStat ? (
        <span
          data-usage-attention={attention}
          className={iconOnly ? "inline-flex" : "hidden @max-[13rem]/usage:inline-flex"}
        >
          <StatusDot tone={attention} appearance="solid" />
        </span>
      ) : null}
      {iconOnly ? null : compactStat ? (
        loading ? (
          <Text size="inherit" tone="muted" className="tabular-nums">
            …
          </Text>
        ) : disconnected ? (
          <StatusDot tone="warning" appearance="solid" />
        ) : peakWindow ? (
          <Text
            as="span"
            size="inherit"
            tone={compactTone}
            weight={attention ? "medium" : undefined}
            className="tabular-nums"
            data-compact=""
            data-tone={attention || undefined}
            data-usage-attention={attention || undefined}
          >
            {formatUsagePercentWith(
              showRemaining
                ? 100 - clampUsedPercent(peakWindow.window.usedPercent)
                : peakWindow.window.usedPercent,
              format,
            )}
          </Text>
        ) : (
          <Text size="inherit" tone="muted" className="tabular-nums">
            —
          </Text>
        )
      ) : (
        <>
          {accounts.length > 1 && activeAccount ? (
            <span className="inline-flex min-w-0 items-center gap-1 @max-[40rem]/usage:hidden">
              <AccountColorDot account={activeAccount} className="size-1.5" />
              <Text size="inherit" tone="secondary" truncate className="max-w-24">
                {activeAccount.label}
              </Text>
            </span>
          ) : null}
          {loading ? (
            <UnknownUsageBar label={t("Loading usage…")} loading />
          ) : disconnected ? (
            <Text size="inherit" tone="secondary" className="@max-[13rem]/usage:hidden">
              {t("not connected")}
            </Text>
          ) : windows.length === 0 ? (
            <UnknownUsageBar label={t("Usage unavailable")} detail={errorNote || undefined} />
          ) : (
            <span className="flex min-w-0 items-center gap-2 tabular-nums @max-[13rem]/usage:hidden">
              {windows.map((entry) =>
                windowExpired(entry.window, now) ? (
                  <Text key={entry.key} size="inherit" tone="muted">
                    —
                  </Text>
                ) : (
                  <UsageWindowStat key={entry.key} window={entry.window} now={now} />
                ),
              )}
            </span>
          )}
        </>
      )}
    </>
  );
  return (
    <>
      <Button
        variant="ghost"
        motion="none"
        ref={trigger}
        type="button"
        size="sm"
        padding={compactStat === "rail" ? { inline: "none", block: "xxs" } : { inline: "xs" }}
        controlHeight={compactStat === "rail" ? "auto" : undefined}
        className="min-w-0 shrink-0 gap-1 whitespace-nowrap"
        aria-label={t("{p0} usage details", { p0: providerLabel })}
        aria-expanded={onTriggerClick ? Boolean(expanded) : open}
        aria-haspopup="dialog"
        tooltip={
          tooltip ||
          errorNote ||
          (disconnected ? t("Not connected") : loading ? t("Loading usage…") : t("Usage details"))
        }
        onClick={() => (onTriggerClick ? onTriggerClick() : setOpen((value) => !value))}
      >
        {compactStat === "rail" ? (
          <span className="flex flex-col items-center">{content}</span>
        ) : (
          content
        )}
      </Button>
      {!onTriggerClick && open ? (
        <UsageProviderDetails
          {...props}
          trigger={trigger}
          dismiss={dismiss}
          close={() => setOpen(false)}
          usageAccountId={usageAccountId}
          setUsageAccountId={setUsageAccountId}
        />
      ) : null}
    </>
  );
}
/**
 * Popover body: view, reset and sign-in state start fresh on each open, without a reset effect.
 */
export function UsageProviderDetails({
  limits,
  now,
  accounts = [],
  accountId,
  onSelectAccount,
  onSelectUsageAccount,
  onAddAccount,
  onManageAccounts,
  onConsumeReset,
  onReconnect,
  onRefresh,
  refreshing = false,
  presentation,
  usageOnly = false,
  popoverSide = "top",
  providerSwitcher,
  trigger,
  dismiss,
  close,
  usageAccountId,
  setUsageAccountId,
}: UsageProviderChipProps & {
  trigger: RefObject<HTMLElement | null>;
  dismiss: (reason: string) => void;
  close: () => void;
  usageAccountId: string | null;
  setUsageAccountId: (accountId: string | null) => void;
}) {
  const t = useT();
  const format = useFormat();
  const usageAccount =
    usageOnly && !onSelectUsageAccount
      ? accounts.find((account) => account.id === usageAccountId)
      : undefined;
  const detailAccountId = usageAccount?.id ?? accountId;
  const viewingOtherAccount = detailAccountId !== accountId;
  const cachedDetails = useCachedRateLimits(limits.provider, detailAccountId);
  const detailLimits = viewingOtherAccount ? cachedDetails : limits;
  const detailWindows = usageWindows(detailLimits);
  const updated = updatedLabel(detailLimits, now, t);
  const detailLoading =
    detailLimits.status === "idle" ||
    (detailLimits.status === "fetching" && detailWindows.length === 0);
  const canBrowseUsage = usageOnly && accounts.length > 1;
  useEffect(() => {
    if (usageOnly && viewingOtherAccount) {
      void loadRateLimits(limits.provider, detailAccountId);
    }
  }, [usageOnly, viewingOtherAccount, limits.provider, detailAccountId]);
  const [accountView, setAccountView] = useState<"usage" | "accounts" | "add">("usage");
  const [resetAction, setResetAction] = useState<ResetActionState>("idle");
  const [activeResetKey, setActiveResetKey] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [reconnectState, setReconnectState] = useState<ProviderSignInState>("idle");
  const [reconnectError, setReconnectError] = useState<string | null>(null);
  const loginView = Boolean(
    onReconnect &&
    !viewingOtherAccount &&
    (providerAccountSignedOut(detailLimits) ||
      (detailWindows.length === 0 && reconnectState !== "idle")),
  );
  const providerLabel = presentation?.label ?? HARNESS_TITLE[limits.provider];
  const iconHarness = presentation?.harness ?? limits.provider;
  const activeAccount = accounts.find((account) => account.id === accountId);
  const activeAccountLabel = activeAccount?.label ?? t("Removed account");
  const identities = useProviderAccountIdentities(
    accounts,
    `${limits.updatedAt}:${reconnectState}`,
  );
  const activeIdentity = activeAccount ? identities[identityKey(activeAccount)] : null;
  const accountProvider = supportsProviderAccounts(limits.provider) ? limits.provider : undefined;
  const canManageAccounts = !usageOnly && Boolean(onSelectAccount && onAddAccount);
  const otherAccounts = accounts.filter((account) => account.id !== accountId);
  const accountUsage = useProviderAccountUsage(accounts.map((account) => account.id).join("|"), {
    provider: accountProvider,
    enabled: !usageOnly && Boolean(accountProvider) && otherAccounts.length > 0,
  });
  // The footer's own snapshot is fresher for the active account.
  const usageFor = (account: ProviderAccount) =>
    account.id === accountId ? limits : accountUsage.usage[accountUsageKey(account)];
  const activeStatus = accountStatusWith(limits, now, t, format);
  const suggestion =
    activeStatus.tone === "exhausted" || activeStatus.tone === "low"
      ? bestAlternativeAccount(otherAccounts, usageFor, now)
      : null;
  const useReset = async (credit: RateLimitResetCredit | undefined, rowKey: string) => {
    if (!onConsumeReset || viewingOtherAccount) return;
    setActiveResetKey(rowKey);
    setResetAction("using");
    setResetError(null);
    const creditId = credit?.id;
    try {
      setResetAction(await onConsumeReset(creditId));
    } catch (error) {
      setResetError(usageErrorMessage(error, "Could not use this reset"));
      setResetAction("error");
    }
  };
  const reconnect = async () => {
    if (!onReconnect) return;
    setReconnectState("running");
    setReconnectError(null);
    try {
      await onReconnect();
      setReconnectState("complete");
    } catch (error) {
      setReconnectError(usageErrorMessage(error, t("Could not complete sign-in")));
      setReconnectState("error");
    }
  };
  const showUsageHeader = accountView === "usage" && !loginView;
  const refreshButton = onRefresh ? (
    <UsageRefreshButton
      key={JSON.stringify([limits.provider, detailAccountId])}
      accountId={detailAccountId}
      onRefresh={onRefresh}
      refreshing={refreshing}
      disabled={resetAction === "using" || reconnectState === "running"}
    />
  ) : null;
  if (accountView === "add" && accountProvider && onAddAccount) {
    return (
      <AddProviderAccount
        provider={accountProvider}
        existingLabels={accounts.map((account) => account.label)}
        onBack={() => setAccountView("accounts")}
        onAdd={onAddAccount}
        onComplete={(accountId) => {
          onSelectAccount?.(accountId);
          close();
        }}
      />
    );
  }
  return (
    <Popover
      anchor={trigger}
      side={popoverSide}
      align={popoverSide === "right" ? "end" : "start"}
      gap={7}
      width={340}
      maxHeight={460}
      onDismiss={dismiss}
      kind="dialog"
      aria-label={t("{p0} usage details", { p0: providerLabel })}
      solid
      variant="panel"
    >
      <Text as="div" size="inherit" tone="primary">
        {providerSwitcher ? <div className="mbe-2">{providerSwitcher}</div> : null}
        {canBrowseUsage || (!showUsageHeader && refreshButton) ? (
          <div className="mbe-1.5 flex items-start gap-1">
            {canBrowseUsage ? (
              <div
                role="group"
                aria-label={t("Accounts")}
                className="flex min-w-0 flex-1 flex-wrap gap-1"
              >
                {accounts.map((account) => (
                  <Button
                    key={account.id}
                    variant="tab"
                    size="xs"
                    aria-pressed={account.id === detailAccountId}
                    tooltip={account.label}
                    tooltipWhen="overflow"
                    className="min-w-0 max-w-full gap-1.5"
                    onClick={() => {
                      setResetAction("idle");
                      setActiveResetKey(null);
                      setResetError(null);
                      setReconnectState("idle");
                      setReconnectError(null);
                      if (onSelectUsageAccount) onSelectUsageAccount(account.id);
                      else setUsageAccountId(account.id);
                    }}
                    disabled={resetAction === "using" || reconnectState === "running"}
                    disabledReason={t("Wait for the current operation to finish")}
                  >
                    <AccountColorDot account={account} className="size-1.5" />
                    <Text size="inherit" tone="inherit" truncate className="min-w-0">
                      {account.label}
                    </Text>
                  </Button>
                ))}
              </div>
            ) : null}
            {!showUsageHeader ? refreshButton : null}
          </div>
        ) : null}
        {accountView === "accounts" ? (
          <ProviderAccountPicker
            providerLabel={providerLabel}
            accounts={accounts}
            identities={identities}
            accountId={accountId ?? ""}
            usageFor={usageFor}
            now={now}
            onBack={() => setAccountView("usage")}
            onAdd={() => setAccountView("add")}
            onManage={
              onManageAccounts
                ? () => {
                    close();
                    onManageAccounts();
                  }
                : undefined
            }
            onSelect={(nextAccountId) => {
              onSelectAccount?.(nextAccountId);
              close();
            }}
          />
        ) : loginView ? (
          <>
            {canManageAccounts ? (
              <AccountSwitchRow
                account={activeAccount}
                accountLabel={activeAccountLabel}
                onClick={() => setAccountView("accounts")}
              />
            ) : null}
            <ProviderSignInPanel
              signInLabel={t("Reconnect")}
              harness={limits.provider}
              accountId={accountId}
              state={reconnectState}
              error={reconnectError}
              onSignIn={() => void reconnect()}
            />
          </>
        ) : (
          <>
            <div className="flex items-start gap-2 px-1 pb-1.5">
              <span
                {...surfaceAttributes(
                  { variant: "inset", radius: "card", ring: "pane" },
                  "mt-0.5 grid size-6 shrink-0 place-items-center",
                )}
              >
                <HarnessIcon harness={iconHarness} className="size-4" />
              </span>
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex items-center gap-1.5">
                  <Heading size="item" level={2}>
                    {providerLabel}
                    {t(" usage")}
                  </Heading>
                  {refreshButton}
                </div>
                {detailLimits.status === "fetching" ? (
                  <LoadingText size="caption">{t("Updating")}</LoadingText>
                ) : (
                  <Text as="p" size="caption" tone="secondary">
                    {updated}
                  </Text>
                )}
                {presentation?.sourceLabel ? (
                  <Text as="p" size="caption" tone="secondary" className="mt-0.5">
                    {presentation.sourceLabel}
                  </Text>
                ) : null}
                {canManageAccounts ? (
                  <Text
                    as="div"
                    size="caption"
                    tone="secondary"
                    {...surfaceAttributes(
                      { radius: "sm" },
                      "pointer-events-none relative mt-1 -ml-1 inline-flex max-w-full items-center gap-1 px-1 py-0.5",
                    )}
                  >
                    {/* Keep account switching separate from email revelation. */}
                    <Button
                      variant="ghost"
                      motion="none"
                      type="button"
                      className="pointer-events-auto absolute inset-0"
                      aria-label={t("Switch {p0} account", { p0: providerLabel })}
                      onClick={() => setAccountView("accounts")}
                    />
                    {activeAccount ? (
                      <AccountColorDot account={activeAccount} className="size-1.5" />
                    ) : null}
                    <Text size="inherit" tone="inherit" truncate className="min-w-0">
                      {activeAccountLabel}
                    </Text>
                    <ProviderAccountSubtitle
                      key={activeAccount && identityKey(activeAccount)}
                      identity={activeIdentity}
                      tone="secondary"
                    />
                    <ChevronRight className="size-2.5 shrink-0" strokeWidth={1.5} aria-hidden />
                  </Text>
                ) : null}
              </div>
            </div>
            {detailWindows.length > 0 ? (
              <div className="flex flex-col gap-2.5">
                {detailWindows.map((entry) => (
                  <UsageWindowCard
                    key={entry.key}
                    kind={entry.key}
                    window={entry.window}
                    now={now}
                  />
                ))}
              </div>
            ) : detailLimits.status === "ok" &&
              detailLimits.billingPeriod &&
              detailLimits.billingPeriod.endsAt > now ? (
              <div className="flex flex-col gap-1">
                <Text size="caption">
                  {detailLimits.billingPeriod.kind === "weekly"
                    ? t("Weekly limit")
                    : t("Monthly limit")}
                  {" · "}
                  {formatResetCountdownWith(detailLimits.billingPeriod.endsAt - now, t, format)}
                </Text>
                <Text size="caption" tone="secondary">
                  {t("Grok did not report a usage percentage.")}
                </Text>
              </div>
            ) : (
              <EmptyUsageState limits={detailLimits} loading={detailLoading} />
            )}
            {!usageOnly && suggestion && onSelectAccount ? (
              <SwitchSuggestion
                account={suggestion}
                limits={usageFor(suggestion)}
                exhausted={activeStatus.tone === "exhausted"}
                now={now}
                onSwitch={() => {
                  onSelectAccount(suggestion.id);
                  close();
                }}
              />
            ) : null}
            {limits.provider === "codex" || limits.provider === "claude" ? (
              <BankedResets
                limits={detailLimits}
                now={now}
                action={viewingOtherAccount ? "idle" : resetAction}
                activeResetKey={viewingOtherAccount ? null : activeResetKey}
                error={viewingOtherAccount ? null : resetError}
                onConfirm={(creditId) => {
                  setActiveResetKey(creditId);
                  setResetAction("confirming");
                }}
                onCancel={() => {
                  setActiveResetKey(null);
                  setResetAction("idle");
                }}
                onUse={useReset}
                canUse={!viewingOtherAccount && Boolean(onConsumeReset)}
              />
            ) : null}
          </>
        )}
      </Text>
    </Popover>
  );
}
function AccountSwitchRow({
  account,
  accountLabel,
  onClick,
}: {
  account?: ProviderAccount;
  accountLabel: string;
  onClick: () => void;
}) {
  const t = useT();
  return (
    <div className="px-2.5 pt-2.5">
      <Button
        variant="ghost"
        motion="none"
        type="button"
        className="flex w-full items-center gap-2"
        aria-label={t("Switch account from {p0}", { p0: accountLabel })}
        onClick={onClick}
      >
        {account ? <AccountColorDot account={account} /> : null}
        <Text size="inherit" tone="inherit" truncate className="min-w-0 flex-1">
          {accountLabel}
        </Text>
        <Text size="caption" tone="secondary">
          {t("Switch account")}
        </Text>
        <ChevronRight className="icon-xs shrink-0" tone="secondary" aria-hidden />
      </Button>
    </div>
  );
}
function ProviderAccountPicker({
  providerLabel,
  accounts,
  identities,
  accountId,
  usageFor,
  now,
  onBack,
  onAdd,
  onManage,
  onSelect,
}: {
  providerLabel: string;
  accounts: ProviderAccount[];
  identities: Record<string, ProviderAccountIdentity | null>;
  accountId: string;
  usageFor: (account: ProviderAccount) => ProviderRateLimits | undefined;
  now: number;
  onBack: () => void;
  onAdd: () => void;
  onManage?: () => void;
  onSelect: (accountId: string) => void;
}) {
  const t = useT();
  const format = useFormat();
  const statusId = useId();
  return (
    <div>
      <div className="flex min-h-(--ui-control-height-compact) items-center gap-1">
        <Button
          iconOnly
          label={t("Back to usage")}
          variant="ghost"
          motion="none"
          type="button"
          className="grid place-items-center"
          aria-label={t("Back to usage")}
          onClick={onBack}
        >
          <ArrowLeft className="icon-sm" aria-hidden />
        </Button>
        <Heading size="item" level={2}>
          {t("{p0} accounts", { p0: providerLabel })}
        </Heading>
      </div>
      <Text as="p" size="caption" tone="secondary" className="mt-1 px-1">
        {t("Applies to this session only; new sessions use the default account.")}
      </Text>
      <div
        className="mt-2 flex flex-col gap-1"
        role="group"
        aria-label={t("{p0} accounts", { p0: providerLabel })}
      >
        {accounts.map((account) => {
          const selected = account.id === accountId;
          const identity = identities[identityKey(account)];
          const kind = account.kind === "work" ? t("Work") : t("Personal");
          const usage = usageFor(account);
          const meters = meterWindowsWith(usage, t);
          const chipSurface = surfaceAttributes(
            {
              radius: "card",
              variant: selected ? "selected" : "inset",
              ring: selected ? "tone-accent" : "pane",
            },
            "pointer-events-none relative flex w-full items-center gap-3 px-2.5 py-2 text-left",
          );
          return (
            <Text
              as="div"
              key={account.id}
              size="caption"
              tone={selected ? "primary" : "secondary"}
              {...chipSurface}
              {...motionAttributes(
                { transition: "colors", duration: "standard" },
                chipSurface.className,
              )}
            >
              {/* A sibling target keeps the email button out of the selection button. */}
              <Button
                variant="ghost"
                motion="none"
                type="button"
                aria-pressed={selected}
                aria-label={account.label}
                aria-describedby={`${statusId}-${account.id}`}
                className="pointer-events-auto absolute inset-0"
                onClick={() => onSelect(account.id)}
              />
              <span className="min-w-0 flex-1 py-0.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  <AccountColorDot account={account} />
                  <Text size="inherit" tone="inherit" truncate className="shrink-0">
                    {account.label}
                  </Text>
                  <ProviderAccountSubtitle identity={identity} size="caption" tone="secondary" />
                  <Badge size="xs" truncate className="max-w-24 shrink-0">
                    {kind}
                  </Badge>
                </span>
                <Text
                  size="caption"
                  tone="inherit"
                  className="mt-1 flex min-w-0 items-center gap-3"
                >
                  <span
                    id={`${statusId}-${account.id}`}
                    // Without meters, a long "unknown" reason truncates.
                    className={meters.length > 0 ? "shrink-0" : "min-w-0"}
                  >
                    <AccountStatusLabel
                      status={accountStatusWith(usage, now, t, format)}
                      className="min-w-0"
                    />
                  </span>
                  {meters.length > 0 ? (
                    <span className="flex min-w-0 flex-1 gap-2.5">
                      {meters.map((entry) => (
                        // Short "5h" / "wk" titles, as on the footer chip.
                        <UsageMeter
                          key={entry.title}
                          title={formatWindowLabel(entry.window.windowMinutes)}
                          window={entry.window}
                          now={now}
                          className="min-w-0 flex-1"
                        />
                      ))}
                    </span>
                  ) : null}
                </Text>
              </span>
              {selected ? <Check className="icon-sm shrink-0" tone="accent" aria-hidden /> : null}
            </Text>
          );
        })}
      </div>
      <Button
        variant="ghost"
        motion="none"
        type="button"
        className="mt-2 flex w-full items-center gap-2"
        onClick={onAdd}
      >
        <Plus className="icon-sm" aria-hidden />
        {t("Add account")}
      </Button>
      {onManage ? (
        <Button
          variant="ghost"
          motion="none"
          type="button"
          className="mt-0.5 flex w-full items-center gap-2"
          onClick={() => {
            onManage();
          }}
        >
          {t("Manage accounts…")}
        </Button>
      ) : null}
    </div>
  );
}
function SwitchSuggestion({
  account,
  limits,
  exhausted,
  now,
  onSwitch,
}: {
  account: ProviderAccount;
  limits: ProviderRateLimits | undefined;
  exhausted: boolean;
  now: number;
  onSwitch: () => void;
}) {
  const t = useT();
  const format = useFormat();
  return (
    <Surface variant="card" padding="md" as="section" className="mt-2 flex items-center gap-2.5">
      <div className="min-w-0 flex-1">
        <Text as="p" size="caption" tone="secondary">
          {exhausted ? t("Out of usage") : t("Running low")}
          {t(" · switch to")}
        </Text>
        <Text
          as="p"
          size="caption"
          tone="inherit"
          className="mt-0.5 flex min-w-0 items-center gap-2"
        >
          <AccountColorDot account={account} />
          <Text size="inherit" tone="inherit" weight="medium" truncate className="min-w-0">
            {account.label}
          </Text>
          <AccountStatusLabel status={accountStatusWith(limits, now, t, format)} size="caption" />
        </Text>
      </div>
      <Button variant="ghost" motion="none" type="button" className="shrink-0" onClick={onSwitch}>
        {t("Switch account")}
      </Button>
    </Surface>
  );
}
function AddProviderAccount({
  provider,
  existingLabels,
  onBack,
  onAdd,
  onComplete,
}: {
  provider: ProviderAccountProvider;
  existingLabels: string[];
  onBack: () => void;
  onAdd: NonNullable<UsageProviderChipProps["onAddAccount"]>;
  onComplete: (accountId: string) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(() => ({ ...newProviderAccount(provider, ""), label: "" }));
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const abort = useRef<AbortController | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Cancel the browser sign-in when its usage surface unmounts.
  useEffect(() => () => abort.current?.abort(), []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (abort.current || !draft.kind) return;
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    setFailure(null);
    return Promise.resolve()
      .then(() => onAdd(draft, controller.signal))
      .then(() => onComplete(draft.id))
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === "AbortError") onBack();
        else setFailure({ error });
      })
      .finally(() => {
        abort.current = null;
        setRunning(false);
      });
  };
  return (
    <ProviderAccountDialog
      editor={{ ...draft, accountId: draft.id, adding: true }}
      existingLabels={existingLabels}
      working={running}
      submitError={failure ? providerAccountErrorTextWith(failure.error, "save", t) : undefined}
      onLabel={(label) => setDraft((current) => ({ ...current, label }))}
      onMetadata={(metadata) => setDraft((current) => ({ ...current, ...metadata }))}
      onCancel={() => {
        if (abort.current) abort.current.abort();
        else onBack();
      }}
      onSubmit={submit}
    />
  );
}
function UsageWindowCard({
  kind,
  window,
  now,
}: {
  kind: UsageWindowEntry["key"];
  window: RateLimitWindow;
  now: number;
}) {
  const t = useT();
  const format = useFormat();
  const showRemaining = useShowRemainingUsage();
  const pct = clampUsedPercent(window.usedPercent);
  const remaining = 100 - pct;
  const shown = showRemaining ? remaining : pct;
  const title =
    kind === "session"
      ? t("5-hour limit")
      : kind === "weekly"
        ? t("Weekly limit")
        : kind === "monthly"
          ? t("Monthly limit")
          : t("{p0} limit", { p0: formatWindowLabel(window.windowMinutes) });
  if (windowExpired(window, now)) {
    return (
      <section className="flex items-baseline justify-between gap-3 px-1">
        <SectionLabel as="h3" size="caption">
          {title}
        </SectionLabel>
        <Text size="caption" tone="secondary" aria-label={t("Usage unavailable")}>
          —
        </Text>
      </section>
    );
  }
  return (
    <section className="px-1">
      <div className="flex items-baseline justify-between gap-3">
        <SectionLabel as="h3" size="caption">
          {title}
        </SectionLabel>
        <Text size="caption" tone="secondary">
          {formatUsagePercentWith(shown, format)} {showRemaining ? t("remaining") : t("used")}
        </Text>
      </div>
      <QuotaMeter
        compact
        showLegend={false}
        showRemaining={showRemaining}
        label={`${title} ${showRemaining ? t("remaining") : t("used")}`}
        valueText={`${formatUsagePercentWith(shown, format)} ${showRemaining ? t("remaining") : t("used")}`}
        className="mbs-1.5"
        segments={[{ id: "used", label: t("used"), value: pct }]}
        limit={100}
        unit="%"
        decimals={0}
        tone={pct >= 90 ? "danger" : pct >= 80 ? "warning" : "neutral"}
      />
      <Text
        as="div"
        size="caption"
        tone="secondary"
        className="mbs-1.5 flex items-center justify-between gap-3"
      >
        <span className="tabular-nums">
          {formatUsagePercentWith(showRemaining ? pct : remaining, format)}{" "}
          {showRemaining ? t("used") : t("remaining")}
        </span>
        <Tooltip
          label={
            window.resetsAt == null ? undefined : format.formatDate(window.resetsAt, FULL_DATE_TIME)
          }
        >
          <Text size="inherit" tone="inherit" truncate className="text-right tabular-nums">
            {window.resetsAt == null
              ? t("{p0} window", { p0: formatWindowLabel(window.windowMinutes) })
              : formatResetCountdownWith(window.resetsAt - now, t, format)}
          </Text>
        </Tooltip>
      </Text>
    </section>
  );
}
function EmptyUsageState({ limits, loading }: { limits: ProviderRateLimits; loading: boolean }) {
  const t = useT();
  return (
    <Surface variant="card" className="flex flex-col gap-2">
      {loading ? (
        <LoadingText size="caption">{t("Loading usage…")}</LoadingText>
      ) : usageRenewalPending(limits) ? (
        <Text as="p" size="caption" tone="secondary">
          {t("Usage updates the next time this account is used.")}
        </Text>
      ) : limits.error ? (
        <InlineError live="off" details={limits.error}>
          {providerAccountSignedOut(limits) ? t("Not connected") : t("Usage unavailable")}
        </InlineError>
      ) : (
        <LiveText
          size="caption"
          text={providerAccountSignedOut(limits) ? t("Not connected") : t("Usage unavailable")}
        />
      )}
    </Surface>
  );
}
function BankedResets({
  limits,
  now,
  action,
  activeResetKey,
  error,
  onConfirm,
  onCancel,
  onUse,
  canUse,
}: {
  limits: ProviderRateLimits;
  now: number;
  action: ResetActionState;
  activeResetKey: string | null;
  error: string | null;
  onConfirm: (rowKey: string) => void;
  onCancel: () => void;
  onUse: (credit: RateLimitResetCredit | undefined, rowKey: string) => void;
  canUse: boolean;
}) {
  const t = useT();
  const count = limits.resetCredits?.availableCount ?? 0;
  if (count <= 0) {
    if (limits.resetCredits?.availableCount === 0) {
      return (
        <Text as="p" size="caption" tone="secondary">
          {t("Banked resets")} · {t("{p0} available", { p0: 0 })}
        </Text>
      );
    }
    if (limits.provider !== "claude" || !limits.resetInfo) return null;
    return (
      <div className="flex flex-wrap items-center justify-between gap-1">
        <Text as="p" size="caption" tone="secondary">
          {t("Banked resets")} · {t("Unknown")}
          {limits.resetInfo === "plan_changed" ? ` · ${t("Plan changed")}` : null}
        </Text>
        <AccountExternalLink
          url="https://claude.ai/settings/usage"
          label={`Claude · ${t("Usage")}`}
        />
      </div>
    );
  }
  const detailedCredits = (limits.resetCredits?.credits ?? []).filter(
    (credit) => credit.status === "available" || credit.status === "unknown",
  );
  const unlistedCount = Math.max(0, count - detailedCredits.length);
  const rows: Array<RateLimitResetCredit | null> = [
    ...detailedCredits,
    ...Array.from({ length: unlistedCount }, () => null),
  ];
  // Provider titles only stay when they tell different kinds of reset apart.
  const showTitles = new Set(rows.map((credit) => credit?.title?.trim() ?? "")).size > 1;
  return (
    <section {...surfaceAttributes({ frame: "pane", edge: "top" }, "mbs-2 pbs-1.5")}>
      <div className="flex min-w-0 items-center gap-1.5 px-1">
        <SectionLabel
          as="h3"
          size="caption"
          icon={
            <span
              {...surfaceAttributes(
                { tone: "accent", toneFill: "solid" },
                "block icon-sm mask-[url(/quota-reset.png)] mask-contain mask-center mask-no-repeat",
              )}
              aria-hidden
              data-quota-reset-icon
            />
          }
        >
          {t("Banked resets")}
        </SectionLabel>
        <Badge variant="count" size="xs" tone="neutral" label={t("{p0} available", { p0: count })}>
          {count}
        </Badge>
      </div>
      <div
        className="mt-0.5 max-h-56 overflow-y-auto overscroll-contain"
        role="list"
        aria-label={t("Available banked resets")}
      >
        <div {...surfaceAttributes({ dividers: "pane" }, "flex flex-col")}>
          {rows.map((credit, index) => {
            const rowKey = credit?.id ?? `unlisted-${index}`;
            const selected = activeResetKey === rowKey;
            return (
              <BankedResetRow
                key={rowKey}
                credit={credit}
                provider={limits.provider}
                showTitle={showTitles}
                now={now}
                action={selected ? action : "idle"}
                error={selected ? error : null}
                disabled={action === "using" && !selected}
                canUse={canUse}
                onConfirm={() => onConfirm(rowKey)}
                onCancel={onCancel}
                onUse={() => onUse(credit ?? undefined, rowKey)}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}
function BankedResetRow({
  credit,
  provider,
  showTitle,
  now,
  action,
  error,
  disabled,
  canUse,
  onConfirm,
  onCancel,
  onUse,
}: {
  credit: RateLimitResetCredit | null;
  provider: ProviderRateLimits["provider"];
  showTitle: boolean;
  now: number;
  action: ResetActionState;
  error: string | null;
  disabled: boolean;
  canUse: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onUse: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const outcome = isResetOutcome(action) || action === "error";
  const retryable = action === "error";
  // A Claude reset is named by what it refills, even when every row is the same kind.
  const title = credit?.kind ? resetKindLabel(credit.kind, t) : showTitle ? credit?.title : null;
  return (
    <article role="listitem" className="px-1 py-1">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <div className="min-w-0">
          {title ? (
            <Heading size="caption" level={4}>
              {title}
            </Heading>
          ) : null}
          <Tooltip
            label={
              credit?.expiresAt == null
                ? undefined
                : format.formatDate(credit.expiresAt, FULL_DATE_TIME)
            }
          >
            <Text as="p" size="caption" tone="secondary" truncate className="min-w-0 tabular-nums">
              {credit?.expiresAt == null
                ? t("Expiry not provided")
                : credit.expiresAt <= now
                  ? t("Expired")
                  : t("Expires in {p0}", {
                      p0: format.formatResetDuration(credit.expiresAt - now),
                    })}
            </Text>
          </Tooltip>
        </div>
        {action === "using" || (canUse && action !== "confirming" && (!outcome || retryable)) ? (
          <Button
            variant="secondary"
            size="xs"
            touchTarget="control"
            motion="none"
            type="button"
            className="shrink-0"
            loading={action === "using"}
            loadingLabel={t("Applying…")}
            disabled={disabled && action !== "using"}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={onConfirm}
          >
            {retryable ? t("Try again") : t("Use reset")}
          </Button>
        ) : null}
      </div>
      {outcome && action === "error" ? (
        <InlineError className="mt-0.5" details={error ?? undefined}>
          {t("Could not complete this action.")}
        </InlineError>
      ) : outcome ? (
        <LiveText
          className="mt-0.5 block break-words"
          size="caption"
          tone={action === "reset" ? "success" : "secondary"}
          text={resetOutcomeLabel(action, t, provider)}
        />
      ) : null}
      {action === "confirming" ? (
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <Text as="p" size="caption" tone="secondary">
            {t("Spend this reset now?")}
          </Text>
          <div className="flex shrink-0 gap-1">
            <Button variant="ghost" size="xs" motion="none" type="button" onClick={onCancel}>
              {t("Cancel")}
            </Button>
            <Button variant="primary" size="xs" motion="none" type="button" onClick={onUse}>
              {t("Confirm")}
            </Button>
          </div>
        </div>
      ) : null}
    </article>
  );
}
