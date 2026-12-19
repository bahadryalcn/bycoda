import { useFormat, useT } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { OverflowTooltip } from "../../../../shared/ui/Tooltip";
import type { SocialAccount } from "../../model/social";
import { HealthDot } from "../common/HealthDot";
import { PlatformMark } from "../common/PlatformIcon";
import { AccountStatusMark } from "./AccountStatusMark";
import { accountModeText, accountProjectCount, type AccountHealth } from "./accountsModel";
import "./accounts.css";

export type AccountRowProps = {
  account: SocialAccount;
  health: AccountHealth;
  selected?: boolean;
  onOpen: () => void;
};

/**
 * One account as a card: platform mark, name, connection mode, project access count and status.
 * Unhealthy accounts surface an explicit attention label and a sibling Reconnect action; the card
 * opens the account.
 */
export function AccountRow({ account, health, selected = false, onOpen }: AccountRowProps) {
  const t = useT();
  const { formatNumber } = useFormat();
  const projectCount = accountProjectCount(account);
  const needsAttention = health.status !== "ok";

  return (
    <Surface
      as="li"
      variant="canvas"
      frame="pane"
      padding="none"
      className="social-account-item"
      data-selected={selected || undefined}
    >
      <Button
        variant="item"
        padding={{ inline: "lg", block: "md" }}
        className="social-account-row"
        aria-current={selected || undefined}
        selected={selected}
        onClick={onOpen}
      >
        <span className="social-account-row-head">
          <PlatformMark platform={account.platform} size="lg" />
          <span className="social-account-row-text">
            <span className="social-account-row-title">
              <OverflowTooltip label={account.name}>
                <Text
                  size="body"
                  tone="inherit"
                  leading="inherit"
                  weight="medium"
                  truncate
                  className="social-account-row-name"
                >
                  {account.name}
                </Text>
              </OverflowTooltip>
              {!needsAttention && !account.paused ? (
                <HealthDot status="ok" label={t("Connected")} />
              ) : null}
            </span>
            <span className="social-account-row-meta">
              <Badge size="sm" tone="neutral">
                {accountModeText(account)}
              </Badge>
              {projectCount > 0 ? (
                <Text size="caption" tone="muted">
                  {projectCount === 1
                    ? t("1 project")
                    : t("{p0} projects", { p0: formatNumber(projectCount) })}
                </Text>
              ) : null}
            </span>
            {health.status !== "ok" || account.paused ? (
              <span className="social-account-row-status">
                {health.status !== "ok" ? (
                  <>
                    <AccountStatusMark status={health.status} label={health.text} />
                    <Text
                      size="caption"
                      tone={health.status === "error" ? "danger" : "warning"}
                      weight="medium"
                    >
                      {health.text}
                    </Text>
                  </>
                ) : null}
                {account.paused ? (
                  <>
                    <AccountStatusMark status="paused" label={t("Paused")} />
                    <Text size="caption" tone="warning">
                      {t("Paused")}
                    </Text>
                  </>
                ) : null}
              </span>
            ) : null}
          </span>
        </span>
      </Button>
      {needsAttention ? (
        <div className="flex flex-none items-center pe-(--space-3)">
          <Button variant="secondary" size="xs" onClick={onOpen}>
            {t("Reconnect")}
          </Button>
        </div>
      ) : null}
    </Surface>
  );
}
