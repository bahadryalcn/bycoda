import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { FailureState } from "../../../../shared/ui/FailureState";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { Text } from "../../../../shared/ui/Text";
import { useEffect, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError } from "../../../../shared/ui/InlineError";
import { usePollingRefresh } from "../../hooks/usePollingRefresh";
import { SOCIAL_PLATFORM_NAMES } from "../../model/social";
import type { NeedsHumanItem } from "../../model/socialActions";
import { EmptyHint } from "../common/EmptyHint";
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
  /** Reports how many items wait, so the host screen can show a count in its header. */
  onCountChange?: (count: number) => void;
  /** Render nothing instead of the empty hint, because another list in the same panel has items. */
  quietWhenEmpty?: boolean;
};

function reasonLabel(reason: NeedsHumanItem["reason"]): string {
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

/** Accounts waiting for the owner. The owner opens the live view, completes the step, then says "I'm done". */
export function NeedsHumanList({
  client,
  active = true,
  onCountChange,
  quietWhenEmpty = false,
}: NeedsHumanListProps) {
  const [items, setItems] = useState<NeedsHumanItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [openAccount, setOpenAccount] = useState<string | null>(null); // the open row's item id, so two rows of one account never both look open
  const [shownScreenshot, setShownScreenshot] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [doneFailed, setDoneFailed] = useState<string | null>(null);

  const count = items?.length;
  // Reports the current Host queue count to its parent panel.
  useEffect(() => {
    if (count !== undefined) onCountChange?.(count);
  }, [count, onCountChange]);

  const refresh = usePollingRefresh({
    active,
    scope: client,
    intervalMs: POLL_MS,
    load: async (isCurrent) => {
      try {
        const result = await client.browser.needsHuman.list();
        if (!isCurrent()) return;
        setItems(result.items);
        setFailed(false);
      } catch (error) {
        if (isCurrent()) setFailed(true);
        throw error;
      }
    },
  });

  const done = async (id: string) => {
    if (busyId !== null) return;
    setBusyId(id);
    setDoneFailed(null);
    try {
      await client.browser.needsHuman.resolve(id);
      setItems((current) => current?.filter((item) => item.id !== id) ?? null);
      setOpenAccount((current) => (current === id ? null : current));
      await refresh().catch(() => undefined);
    } catch {
      setDoneFailed(id);
    } finally {
      setBusyId(null);
    }
  };

  if (failed && !items?.length)
    return (
      <FailureState
        context="list"
        description={
          items === null
            ? t("Waiting items could not be loaded.")
            : t("Waiting items could not be refreshed.")
        }
        onRetry={refresh}
      />
    );

  if (items === null)
    return (
      <Skeleton
        delay={false}
        label={t("Loading…")}
        placeholder={<SkeletonList leading="icon" lines={2} rows={2} density="compact" seed={8} />}
      />
    );

  if (items.length === 0)
    return quietWhenEmpty ? null : <EmptyHint message={t("Nothing is waiting for you.")} />;

  return (
    <div className="needs-human">
      {failed ? (
        <InlineError retry={{ onRetry: refresh }}>
          {t("Waiting items could not be refreshed.")}
        </InlineError>
      ) : null}
      <ul className="needs-human-list">
        {items.map((item, index) => (
          <li
            key={item.id}
            {...surfaceAttributes(
              index ? { frame: "pane", edge: "block-start" } : {},
              "needs-human-row",
            )}
          >
            <PlatformMark platform={item.platform} size="md" />
            <div className="needs-human-text">
              <Text size="body" tone="primary" leading="inherit" weight="medium">
                {reasonLabel(item.reason)}
              </Text>
              <Text size="caption" tone="muted" leading="inherit" className="needs-human-platform">
                {SOCIAL_PLATFORM_NAMES[item.platform]}
              </Text>
            </div>
            <div className="needs-human-actions">
              <Button
                size="sm"
                variant="primary"
                pressed={openAccount === item.id}
                onClick={() => setOpenAccount(openAccount === item.id ? null : item.id)}
              >
                {openAccount === item.id ? t("Close live view") : t("Open live view")}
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
                disabled={busyId !== null}
                disabledReason={t("Wait for the current action to finish.")}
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
                  alt={reasonLabel(item.reason)}
                />
              </div>
            ) : null}
            {openAccount === item.id ? (
              <div className="needs-human-live">
                <LiveBrowserPanel
                  client={client}
                  accountId={item.accountId}
                  onClose={() => setOpenAccount(null)}
                />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
