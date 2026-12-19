import { useId } from "react";
import { useFormat, useT } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../../shared/ui/DescriptionList";
import { Heading } from "../../../../shared/ui/Heading";
import { RefreshCw } from "../../../../shared/ui/icons";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { StatRow, StatTile } from "../../../../shared/ui/StatTile";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { PlatformMark } from "../common/PlatformIcon";
import type { AccountPlatformMetrics, NormalizedPlatformMetrics } from "./analyticsModel";

type Props = {
  data: NormalizedPlatformMetrics;
  syncing: boolean;
  disabled: boolean;
  disabledReason?: string;
  onSync: () => void;
};

function hasAccountMetrics(account: AccountPlatformMetrics): boolean {
  return (
    account.views !== undefined ||
    account.reach !== undefined ||
    account.impressions !== undefined ||
    account.likes !== undefined ||
    account.comments !== undefined ||
    account.shares !== undefined ||
    account.followers !== undefined
  );
}

/** Live engagement KPIs, per-account cards and partial-failure notice for analytics-capable channels. */
export function LivePlatformMetricsSection({
  data,
  syncing,
  disabled,
  disabledReason,
  onSync,
}: Props) {
  const t = useT();
  const { formatCompactCount, formatNumber, locale } = useFormat();
  const headingId = useId();
  const { totals, accounts, failures } = data;

  const formatMetric = (value: number | undefined) =>
    value !== undefined ? formatNumber(value) : "—";

  return (
    <section className="flex min-w-0 flex-col gap-(--space-3)" aria-labelledby={headingId}>
      <SectionLabel
        labelId={headingId}
        as="h3"
        count={accounts.length > 0 ? accounts.length : undefined}
        actions={
          <Button
            variant="ghost"
            size="sm"
            loading={syncing}
            disabled={disabled}
            disabledReason={disabledReason}
            startIcon={<RefreshCw className="icon-sm" aria-hidden />}
            onClick={onSync}
          >
            {t("Sync metrics")}
          </Button>
        }
      >
        {t("Live platform metrics")}
      </SectionLabel>

      {accounts.length > 0 ? (
        <>
          <StatRow label={t("Live engagement")}>
            <StatTile label={t("Views / Reach")} value={formatMetric(totals.viewsOrReach)}>
              {totals.views !== undefined && totals.reach !== undefined ? (
                <Text size="caption" tone="muted">
                  {t("{p0} reach", { p0: formatCompactCount(totals.reach, locale) })}
                </Text>
              ) : totals.views === undefined &&
                totals.reach === undefined &&
                totals.impressions !== undefined ? (
                <Text size="caption" tone="muted">
                  {t("Impressions")}
                </Text>
              ) : null}
            </StatTile>
            <StatTile label={t("Likes")} value={formatMetric(totals.likes)}>
              {totals.shares !== undefined ? (
                <Text size="caption" tone="muted">
                  {t("{p0} shares", { p0: formatCompactCount(totals.shares, locale) })}
                </Text>
              ) : null}
            </StatTile>
            <StatTile label={t("Comments")} value={formatMetric(totals.comments)} />
            <StatTile label={t("Followers")} value={formatMetric(totals.followers)} />
          </StatRow>

          <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-(--space-3)">
            {accounts.map((account) => (
              <Surface key={account.accountId} variant="card" padding="md">
                <div className="flex min-w-0 flex-col gap-(--space-2)">
                  <div className="flex min-w-0 items-center gap-(--space-2)">
                    <PlatformMark platform={account.platform} size="sm" />
                    <Heading size="item">{account.accountName}</Heading>
                  </div>
                  {hasAccountMetrics(account) ? (
                    <DescriptionList size="sm" columns="auto">
                      {account.views !== undefined ? (
                        <DescriptionItem term={t("Views")}>
                          {formatNumber(account.views)}
                        </DescriptionItem>
                      ) : null}
                      {account.reach !== undefined ? (
                        <DescriptionItem term={t("Reach")}>
                          {formatNumber(account.reach)}
                        </DescriptionItem>
                      ) : null}
                      {account.impressions !== undefined ? (
                        <DescriptionItem term={t("Impressions")}>
                          {formatNumber(account.impressions)}
                        </DescriptionItem>
                      ) : null}
                      {account.likes !== undefined ? (
                        <DescriptionItem term={t("Likes")}>
                          {formatNumber(account.likes)}
                        </DescriptionItem>
                      ) : null}
                      {account.comments !== undefined ? (
                        <DescriptionItem term={t("Comments")}>
                          {formatNumber(account.comments)}
                        </DescriptionItem>
                      ) : null}
                      {account.shares !== undefined ? (
                        <DescriptionItem term={t("Shares")}>
                          {formatNumber(account.shares)}
                        </DescriptionItem>
                      ) : null}
                      {account.followers !== undefined ? (
                        <DescriptionItem term={t("Followers")}>
                          {formatNumber(account.followers)}
                        </DescriptionItem>
                      ) : null}
                    </DescriptionList>
                  ) : (
                    <Text size="caption" tone="muted">
                      {t("No metrics returned for this period.")}
                    </Text>
                  )}
                </div>
              </Surface>
            ))}
          </div>
        </>
      ) : null}

      {failures.length > 0 ? (
        <InlineMessage tone="warning">
          {failures.length === 1
            ? t("Could not load live metrics for {p0}: {p1}", {
                p0: failures[0].accountName,
                p1: failures[0].error,
              })
            : t("Could not load live metrics for {p0} accounts ({p1}).", {
                p0: formatNumber(failures.length),
                p1: failures.map((item) => item.accountName).join(", "),
              })}
        </InlineMessage>
      ) : null}
    </section>
  );
}
