import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { formatDate, t, useLocale } from "../../../shared/i18n";
import { foregroundPollsVisible } from "../../../shared/lib/foregroundPolling";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { Heading } from "../../../shared/ui/Heading";
import { InlineError } from "../../../shared/ui/InlineError";
import { MoreHorizontal } from "../../../shared/ui/icons";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Timestamp } from "../../../shared/ui/Timestamp";
import {
  PROVIDER_ACCOUNT_COLORS,
  setProviderAccountColor,
  type ProviderAccount,
} from "../../providers/public/providerAccounts";
import {
  loadRateLimits,
  useCachedRateLimits,
  type ProviderRateLimits,
} from "../../providers/public/rateLimitsCache";
import { usageRenewalPending } from "../../providers/public/accountUsage";
import { UsageProviderIdentity, usageProviderLabel } from "./UsageProviderIdentity";
import { UsageQuotaWindows } from "./UsageQuotaWindows";

export function useUsageAccountQuota(
  provider: Parameters<typeof loadRateLimits>[0],
  accountId: string,
  refresh: number,
) {
  const limits = useCachedRateLimits(provider, accountId);
  const observedRefresh = useRef(refresh);
  const startReading = useEffectEvent(() => {
    // React reconnects effects when the Limits tab becomes visible again; reuse any cached reading.
    observedRefresh.current = refresh;
    void loadRateLimits(provider, accountId, false, foregroundPollsVisible);
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads the shared quota on account activation
  useEffect(() => startReading(), [provider, accountId]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- refreshes quota only for a live toolbar action
  useEffect(() => {
    if (observedRefresh.current === refresh) return;
    observedRefresh.current = refresh;
    void loadRateLimits(provider, accountId, true, foregroundPollsVisible);
  }, [provider, accountId, refresh]);
  return {
    limits,
    retry: () => void loadRateLimits(provider, accountId, true, foregroundPollsVisible),
  };
}

function colorLabel(id: (typeof PROVIDER_ACCOUNT_COLORS)[number]["id"]): string {
  switch (id) {
    case "blue":
      return t("Blue");
    case "coral":
      return t("Coral");
    case "amber":
      return t("Amber");
    case "green":
      return t("Green");
    case "pink":
      return t("Pink");
    case "purple":
      return t("Purple");
    case "teal":
      return t("Teal");
    case "slate":
      return t("Slate");
    case "orange":
      return t("Orange");
  }
}

/** The account's colour picker; its only action, so the button is named for it. */
function AccountColorMenu({ account }: { account: ProviderAccount }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        ref={button}
        size="sm"
        variant="ghost"
        iconOnly
        label={t("Account color")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <MoreHorizontal aria-hidden className="icon-sm" />
      </Button>
      {open ? (
        <DropdownMenu
          anchor={button}
          label={t("Account color")}
          items={[
            {
              kind: "group",
              id: "color",
              label: t("Color"),
              items: PROVIDER_ACCOUNT_COLORS.map((option) => ({
                kind: "item" as const,
                id: option.id,
                label: colorLabel(option.id),
                checked: account.color === option.id,
                icon: (
                  <span
                    {...surfaceAttributes({ radius: "pill", variant: "user-color" }, "size-2.5")}
                    style={{ "--surface-user-color": option.value } as CSSProperties}
                  />
                ),
              })),
            },
            {
              kind: "item",
              id: "default",
              label: t("Use automatic color"),
              checked: !account.color,
            },
          ]}
          onPick={(id) => {
            setProviderAccountColor(
              account.provider,
              account.id,
              PROVIDER_ACCOUNT_COLORS.find((option) => option.id === id)?.id,
            );
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/**
 * One provider account's quota row, with the observation time, windows and recovery actions.
 */
export function UsageAccountRow({
  provider,
  account,
  name,
  subtitle,
  limits,
  showRemaining,
  color,
  retryLabel,
  onRetry,
  onSignIn,
}: {
  provider: string;
  /** Isolated accounts can change their colour here. */
  account?: ProviderAccount;
  /** Display name from `accountDisplayLabel`. */
  name: string;
  subtitle?: ReactNode;
  limits: ProviderRateLimits;
  showRemaining: boolean;
  color: string;
  retryLabel?: string;
  onRetry: () => void;
  /** The selected local account can recover through its provider sign-in. */
  onSignIn?: () => void;
}) {
  useLocale();
  const providerName = usageProviderLabel(provider);
  const loading = limits.status === "fetching" || limits.status === "idle";
  const windows = (["session", "weekly", "monthly"] as const).flatMap((kind) =>
    limits[kind] ? [{ kind, window: limits[kind]! }] : [],
  );
  return (
    <section className="usage-account" aria-label={`${providerName}, ${name}`} aria-busy={loading}>
      <div className="usage-account-heading">
        <div className="usage-account-identity">
          <Heading size="item" level={3}>
            <Text size="inherit" tone="secondary" className="usage-account-provider">
              <UsageProviderIdentity provider={provider} />
            </Text>
            {name !== providerName && <span className="usage-account-name">{name}</span>}
          </Heading>
          {subtitle}
        </div>
        {/* Without a window nothing was observed; the time would be that of a failed check. */}
        {limits.updatedAt > 0 && windows.length ? (
          <Text size="caption" tone="muted" leading="inherit" className="usage-account-observed">
            <span className="sr-only">{t("Last observed")}: </span>
            <Timestamp
              value={limits.updatedAt}
              format="relative"
              relativeStyle="short"
              title={t("Last observed: {p0}", {
                p0: formatDate(limits.updatedAt, { dateStyle: "medium", timeStyle: "short" }),
              })}
            />
          </Text>
        ) : null}
        {/* The slot stays without a menu, so every row's observation time ends at the same edge. */}
        <span className="usage-account-menu">
          {account ? <AccountColorMenu account={account} /> : null}
        </span>
      </div>
      {windows.length ? (
        <UsageQuotaWindows
          name={`${providerName}, ${name}`}
          windows={windows}
          showRemaining={showRemaining}
          color={color}
        />
      ) : null}
      {onSignIn ? (
        <div className="flex">
          <Button size="sm" onClick={onSignIn}>
            {t("Sign in to {p0}", { p0: providerName })}
          </Button>
        </div>
      ) : usageRenewalPending(limits) ? (
        <Text as="p" size="caption" tone="muted">
          {t("Usage updates the next time this account is used.")}
        </Text>
      ) : limits.error ? (
        <InlineError
          className="usage-account-error"
          details={limits.error}
          retry={{
            label: t("Retry"),
            // The account's own heading is above; only assistive tech needs it repeated.
            ariaLabel: retryLabel,
            pending: limits.status === "fetching",
            onRetry,
          }}
        >
          {windows.length
            ? t("Could not refresh. Showing the last reading.")
            : t("Account limits unavailable.")}
        </InlineError>
      ) : null}
      {/* Stale windows stay visible while refreshing (aria-busy on the section says so). */}
      {!windows.length && !limits.error && !onSignIn ? (
        loading ? (
          <Skeleton
            label={t("Loading account limits…")}
            className="usage-account-loading"
            placeholder={
              <div className="usage-quota-list">
                {["session", "weekly"].map((kind) => (
                  <div key={kind} className="usage-quota" data-kind={kind}>
                    <SkeletonBar width="55%" height="0.625rem" />
                    <SkeletonBar shape="pill" height="0.375rem" />
                  </div>
                ))}
              </div>
            }
          />
        ) : (
          <Text as="p" size="caption" tone="muted">
            {t("Account limits unavailable.")}
          </Text>
        )
      ) : null}
    </section>
  );
}
