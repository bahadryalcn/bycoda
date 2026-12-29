import { useEffect, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Sheet } from "../../../../shared/ui/Sheet";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { Text } from "../../../../shared/ui/Text";
import { usePollingRefresh } from "../../hooks/usePollingRefresh";
import { SOCIAL_PLATFORM_NAMES } from "../../model/social";
import type { NeedsHumanItem } from "../../model/socialActions";
import { PlatformMark } from "../common/PlatformIcon";
import type { SocialScreenProps } from "../shell/screens";
import { LiveBrowserPanel } from "./LiveBrowserPanel";
import { NeedsHumanScreenshot } from "./NeedsHumanScreenshot";
import "./needs-human.css";

/** Waiting items are refreshed on this interval while the screen is active. */
const POLL_MS = 15_000;

export type NeedsHumanListProps = Pick<SocialScreenProps, "client" | "machineId"> & {
  /** False while the screen is retained but hidden: polling pauses. */
  active?: boolean;
  /** True while the Host is offline or unreachable: polling pauses and actions disable. */
  disabled?: boolean;
  /** Optional map of accountId -> account name so rows identify which account waits. */
  accountNames?: ReadonlyMap<string, string>;
  /** Show only what this account waits for (its detail). Unset shows every account. */
  accountId?: string;
  /** Reports how many items wait, so the host screen can show a count in its header. */
  onCountChange?: (count: number) => void;
  /** Render nothing instead of the empty hint, because another list in the same panel has items. */
  quietWhenEmpty?: boolean;
};

export function needsHumanReasonLabel(reason: NeedsHumanItem["reason"]): string {
  switch (reason) {
    case "challenge":
      return t("Security check");
    case "verification":
      return t("Verification code");
    case "login":
      return t("Sign-in needed");
    case "unexpected_screen":
      return t("Unexpected page");
  }
}

/** Accounts waiting for the owner. The owner opens the live view in a Sheet, completes the step, then says "I'm done". */
export function NeedsHumanList({
  client,
  active = true,
  disabled = false,
  accountNames,
  accountId,
  onCountChange,
  quietWhenEmpty = false,
}: NeedsHumanListProps) {
  const [items, setItems] = useState<NeedsHumanItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [openItemId, setOpenItemId] = useState<string | null>(null);
  const [shownScreenshot, setShownScreenshot] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [doneFailed, setDoneFailed] = useState<string | null>(null);

  const count = items?.length;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reports the count of the polled Host queue to the parent panel each time a poll changes it.
  useEffect(() => {
    if (count !== undefined) onCountChange?.(count);
  }, [count, onCountChange]);

  const refresh = usePollingRefresh({
    active: active && !disabled,
    scope: client,
    intervalMs: POLL_MS,
    load: async (isCurrent) => {
      try {
        const result = await client.browser.needsHuman.list();
        if (!isCurrent()) return;
        setItems(
          accountId ? result.items.filter((item) => item.accountId === accountId) : result.items,
        );
        setFailed(false);
      } catch (error) {
        if (isCurrent()) setFailed(true);
        throw error;
      }
    },
  });

  const done = async (id: string) => {
    if (busyId !== null || disabled) return;
    setBusyId(id);
    setDoneFailed(null);
    try {
      await client.browser.needsHuman.resolve(id);
      setItems((current) => current?.filter((item) => item.id !== id) ?? null);
      setOpenItemId((current) => (current === id ? null : current));
      await refresh().catch(() => undefined);
    } catch {
      setDoneFailed(id);
    } finally {
      setBusyId(null);
    }
  };

  if (failed && !items?.length)
    return (
      <InlineError retry={{ onRetry: () => void refresh(), label: t("Try again"), disabled }}>
        {items === null
          ? t("Waiting items could not be loaded.")
          : t("Waiting items could not be refreshed.")}
      </InlineError>
    );

  if (items === null)
    return quietWhenEmpty ? null : (
      <Skeleton
        delay={false}
        label={t("Loading…")}
        placeholder={<SkeletonList leading="icon" lines={2} rows={2} density="compact" seed={8} />}
      />
    );

  if (items.length === 0)
    return quietWhenEmpty ? null : (
      <EmptyState size="inline" kind="empty" description={t("Nothing is waiting for you.")} />
    );

  const openItem = openItemId ? items.find((item) => item.id === openItemId) : undefined;
  const openAccountName = openItem ? accountNames?.get(openItem.accountId) : undefined;
  const openSheetTitle = openItem
    ? openAccountName
      ? `${openAccountName} · ${SOCIAL_PLATFORM_NAMES[openItem.platform]}`
      : SOCIAL_PLATFORM_NAMES[openItem.platform]
    : t("Live browser view");
  const offlineReason = disabled ? t("Host is offline.") : undefined;

  return (
    <div className="needs-human">
      {failed ? (
        <InlineError retry={{ onRetry: () => void refresh(), disabled }}>
          {t("Waiting items could not be refreshed.")}
        </InlineError>
      ) : null}
      <ul className="needs-human-list">
        {items.map((item) => {
          const accountName = accountNames?.get(item.accountId);
          const platformName = SOCIAL_PLATFORM_NAMES[item.platform];
          const subtitle = accountName ? `${accountName} · ${platformName}` : platformName;
          return (
            <li key={item.id} className="needs-human-row">
              <PlatformMark platform={item.platform} size="md" />
              <div className="needs-human-text">
                <Text size="body" tone="primary" leading="inherit" weight="medium">
                  {needsHumanReasonLabel(item.reason)}
                </Text>
                <Text
                  size="caption"
                  tone="muted"
                  leading="inherit"
                  className="needs-human-platform"
                >
                  {subtitle}
                </Text>
              </div>
              <div className="needs-human-actions">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={disabled}
                  disabledReason={offlineReason}
                  pressed={openItemId === item.id}
                  onClick={() => setOpenItemId(openItemId === item.id ? null : item.id)}
                >
                  {openItemId === item.id ? t("Close live view") : t("Open live view")}
                </Button>
                {item.screenshotRef ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    pressed={shownScreenshot === item.id}
                    onClick={() => setShownScreenshot(shownScreenshot === item.id ? null : item.id)}
                  >
                    {shownScreenshot === item.id ? t("Hide screenshot") : t("Show screenshot")}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled || busyId !== null}
                  disabledReason={offlineReason ?? t("Wait for the current action to finish.")}
                  loading={busyId === item.id}
                  onClick={() => void done(item.id)}
                >
                  {t("I'm done")}
                </Button>
              </div>
              {doneFailed === item.id ? (
                <InlineError className="needs-human-error">
                  {t("Could not mark this as done.")}
                </InlineError>
              ) : null}
              {shownScreenshot === item.id ? (
                <div className="needs-human-live">
                  <NeedsHumanScreenshot
                    client={client}
                    itemId={item.id}
                    alt={needsHumanReasonLabel(item.reason)}
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {openItem ? (
        <Sheet
          side="end"
          title={openSheetTitle}
          resizable={{ min: 380, max: 960, defaultSize: 640 }}
          onClose={() => setOpenItemId(null)}
        >
          <LiveBrowserPanel
            client={client}
            accountId={openItem.accountId}
            accountName={openAccountName}
            hideHeader
            onClose={() => setOpenItemId(null)}
          />
        </Sheet>
      ) : null}
    </div>
  );
}
