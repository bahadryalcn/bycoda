import { useId } from "react";
import { useFormat, useT } from "../../../../shared/i18n";
import { Heading } from "../../../../shared/ui/Heading";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { PlatformMark } from "../common/PlatformIcon";
import type { AccountPlatformMetrics, NormalizedPlatformMetrics } from "./analyticsModel";

type Props = {
  data: NormalizedPlatformMetrics;
};

function accountMetricLine(
  account: AccountPlatformMetrics,
  formatCompact: (value: number) => string,
  t: ReturnType<typeof useT>,
): string {
  const parts: string[] = [];
  const exposure = account.views ?? account.reach ?? account.impressions;
  if (exposure !== undefined) {
    parts.push(
      account.views !== undefined
        ? t("{p0} views", { p0: formatCompact(exposure) })
        : account.reach !== undefined
          ? t("{p0} reach", { p0: formatCompact(exposure) })
          : t("{p0} impressions", { p0: formatCompact(exposure) }),
    );
  }
  if (account.likes !== undefined) {
    parts.push(t("{p0} likes", { p0: formatCompact(account.likes) }));
  }
  if (account.comments !== undefined) {
    parts.push(t("{p0} comments", { p0: formatCompact(account.comments) }));
  }
  if (account.followers !== undefined) {
    parts.push(t("{p0} followers", { p0: formatCompact(account.followers) }));
  }
  return parts.join(" · ");
}

/**
 * Compact per-account live metrics list and partial-failure notice.
 * Renders nothing when offline or when no account metrics or failures exist.
 */
export function LivePlatformMetricsSection({ data }: Props) {
  const t = useT();
  const { formatCompactCount, formatNumber, locale } = useFormat();
  const headingId = useId();
  const { accounts, failures } = data;

  if (accounts.length === 0 && failures.length === 0) return null;

  const compact = (value: number) => formatCompactCount(value, locale);

  return (
    <Surface as="section" variant="card" padding="md" aria-labelledby={headingId}>
      <div className="flex min-w-0 flex-col gap-(--space-3)">
        <Heading id={headingId} size="section">
          {t("By account")}
        </Heading>

        {accounts.length > 0 ? (
          <ul className="m-0 flex min-w-0 list-none flex-col p-0">
            {accounts.map((account, index) => {
              const summary = accountMetricLine(account, compact, t);
              return (
                <li
                  key={account.accountId}
                  {...surfaceAttributes(
                    index ? { frame: "pane", edge: "block-start" } : {},
                    "flex min-w-0 flex-col gap-(--space-1) py-(--space-2)",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-(--space-2)">
                    <PlatformMark platform={account.platform} size="xs" />
                    <Text size="secondary" tone="primary" weight="medium" truncate>
                      {account.accountName}
                    </Text>
                  </div>
                  <Text size="caption" tone="muted" className="tabular-nums">
                    {summary || t("No metrics returned for this period.")}
                  </Text>
                </li>
              );
            })}
          </ul>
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
      </div>
    </Surface>
  );
}
