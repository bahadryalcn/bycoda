import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Heading } from "../../../../shared/ui/Heading";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { StatusDot } from "../../../../shared/ui/StatusDot";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { AccountStatusMark } from "../accounts/AccountStatusMark";
import { EmptyHint } from "../common/EmptyHint";
import { PlatformMark } from "../common/PlatformIcon";
import type { SocialScreenProps } from "../shell/screens";
import type { OverviewAccountRow } from "./overviewModel";

const MAX_OVERVIEW_ACCOUNTS = 8;

export type OverviewAccountsCardProps = {
  rows: readonly OverviewAccountRow[];
  loaded: boolean;
  loading: boolean;
  error?: string;
  disabled?: boolean;
  onRetry: () => void;
  onNavigate: SocialScreenProps["onNavigate"];
};

/**
 * Connected accounts summary for the Control Room: problems sorted to the top with a direct
 * Reconnect action, followed by healthy connected accounts, capped cleanly with a Manage link.
 */
export function OverviewAccountsCard({
  rows,
  loaded,
  loading,
  error,
  disabled,
  onRetry,
  onNavigate,
}: OverviewAccountsCardProps) {
  const visible = rows.slice(0, MAX_OVERVIEW_ACCOUNTS);
  const hasMore = rows.length > MAX_OVERVIEW_ACCOUNTS;

  return (
    <Surface
      as="section"
      variant="card"
      frame="card"
      radius="card"
      className="command-frame"
      aria-label={t("Accounts")}
    >
      <header className="command-frame-header">
        <Heading size="section">{t("Accounts")}</Heading>
        <Button variant="link" size="sm" onClick={() => onNavigate("accounts")}>
          {t("Manage")}
        </Button>
      </header>
      <div
        {...surfaceAttributes(
          { frame: "pane", edge: "block-start" },
          "command-frame-body command-overview-body",
        )}
      >
        {error !== undefined ? (
          <InlineError
            details={error}
            retry={{
              onRetry,
              pending: loading,
              disabled,
            }}
          >
            {t("Could not read the accounts. Try again.")}
          </InlineError>
        ) : null}
        {!loaded && loading && error === undefined ? (
          <Skeleton
            delay={false}
            label={t("Loading accounts…")}
            placeholder={
              <SkeletonList leading="icon" lines={2} rows={3} density="compact" seed={3} />
            }
          />
        ) : null}
        {loaded && rows.length === 0 && error === undefined ? (
          <EmptyHint
            message={t("No social accounts connected yet.")}
            action={{
              label: t("Connect account"),
              onClick: () => onNavigate("accounts"),
            }}
          />
        ) : null}
        {visible.length > 0 ? (
          <ul className="command-overview-list">
            {visible.map((row, index) => (
              <li
                key={row.account.id}
                {...surfaceAttributes(
                  index ? { frame: "pane", edge: "block-start" } : {},
                  "command-overview-item",
                )}
              >
                {row.needsReconnect ? (
                  <div className="command-overview-account-row">
                    <Button
                      variant="item"
                      fullWidth
                      align="start"
                      size="sm"
                      className="command-overview-row-main"
                      onClick={() => onNavigate("accounts", { accountId: row.account.id })}
                    >
                      <span className="command-overview-account-lead">
                        <PlatformMark platform={row.account.platform} size="sm" />
                        <span className="command-overview-text">
                          <Text size="secondary" tone="primary" weight="medium" truncate>
                            {row.account.name}
                          </Text>
                          <Text size="caption" tone="muted" truncate>
                            {row.mode}
                          </Text>
                        </span>
                      </span>
                    </Button>
                    <div className="command-overview-account-end">
                      {row.health.status !== "ok" ? (
                        <AccountStatusMark status={row.health.status} label={row.health.text} />
                      ) : null}
                      {row.account.paused ? (
                        <AccountStatusMark status="paused" label={t("Paused")} />
                      ) : null}
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => onNavigate("accounts", { accountId: row.account.id })}
                      >
                        {t("Reconnect")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="item"
                    fullWidth
                    align="start"
                    size="sm"
                    className="command-overview-row-btn"
                    onClick={() => onNavigate("accounts", { accountId: row.account.id })}
                  >
                    <span className="command-overview-account-line">
                      <PlatformMark platform={row.account.platform} size="sm" />
                      <span className="command-overview-text">
                        <Text size="secondary" tone="primary" weight="medium" truncate>
                          {row.account.name}
                        </Text>
                        <Text size="caption" tone="muted" truncate>
                          {row.mode}
                        </Text>
                      </span>
                      <span className="command-overview-status">
                        {row.health.status !== "ok" ? (
                          <AccountStatusMark status={row.health.status} label={row.health.text} />
                        ) : row.account.paused ? (
                          <AccountStatusMark status="paused" label={t("Paused")} />
                        ) : (
                          <>
                            <StatusDot tone="success" />
                            <Text size="caption" tone="muted">
                              {t("Connected")}
                            </Text>
                          </>
                        )}
                      </span>
                    </span>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {hasMore ? (
          <div className="command-overview-footer">
            <Button variant="link" size="sm" onClick={() => onNavigate("accounts")}>
              {t("View all ({p0})", { p0: formatNumber(rows.length) })}
            </Button>
          </div>
        ) : null}
      </div>
    </Surface>
  );
}
