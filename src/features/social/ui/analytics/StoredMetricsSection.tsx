import { useId, useState } from "react";
import { useFormat, useT } from "../../../../shared/i18n";
import { LineChart, type LineChartDatum } from "../../../../shared/ui/Charts";
import { DescriptionItem, DescriptionList } from "../../../../shared/ui/DescriptionList";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { Heading } from "../../../../shared/ui/Heading";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Select } from "../../../../shared/ui/Select";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { PostMetric } from "../../model/publishingKit";
import type { SocialAccount, SocialJob } from "../../model/social";
import { PlatformMark } from "../common/PlatformIcon";
import { availableMetrics, dailyGains, publishTimes } from "./storedMetricsModel";
import type { useStoredMetrics } from "./useStoredMetrics";

type StoredHook = ReturnType<typeof useStoredMetrics>;

/** Stored daily-gain performance chart body, rendered inside the unified Results chart card. */
export function PerformanceTrendPanel({
  stored,
  jobs,
}: {
  stored: StoredHook;
  jobs: readonly SocialJob[];
}) {
  const t = useT();
  const { formatCompactCount, formatDate, formatNumber, locale } = useFormat();
  const [picked, setPicked] = useState<PostMetric>("views");
  const { history, days } = stored;
  const samples = history.data?.samples ?? [];
  const since = history.data?.since;
  const metrics = availableMetrics(samples);
  const metric = metrics.includes(picked) ? picked : metrics[0];
  const labels: Record<PostMetric, string> = {
    views: t("Views"),
    reach: t("Reach"),
    impressions: t("Impressions"),
    likes: t("Likes"),
    comments: t("Comments"),
    shares: t("Shares"),
  };
  const gains = metric
    ? dailyGains({ samples, metric, publishedAt: publishTimes(jobs), days })
    : [];
  const labelStep = days.length <= 7 ? 1 : days.length <= 30 ? 5 : 15;
  const data: LineChartDatum[] = metric
    ? days.map((day, index) => ({
        key: String(day),
        label: formatDate(day, { weekday: "short", month: "short", day: "numeric" }),
        axisLabel:
          index === days.length - 1 || index % labelStep === 0
            ? formatDate(day, { month: "short", day: "numeric" })
            : undefined,
        values: { [metric]: gains[index] },
      }))
    : [];
  const sinceText = since
    ? t("History starts from {p0}.", {
        p0: formatDate(since, { year: "numeric", month: "short", day: "numeric" }),
      })
    : "";

  if (stored.unsupported) {
    return (
      <InlineMessage>
        {t("Update the Host on this computer to see stored performance history.")}
      </InlineMessage>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-(--space-3)">
      {metric && metrics.length > 1 ? (
        <div className="flex min-w-0 justify-end">
          <Select
            label={t("Metric")}
            hideLabel
            fieldVariant="compact"
            value={metric}
            onValueChange={(value) => setPicked(value as PostMetric)}
            options={metrics.map((value) => ({ value, label: labels[value] }))}
          />
        </div>
      ) : null}
      {history.error ? (
        <InlineError
          details={presentRemoteError(history.error) || undefined}
          retry={{ onRetry: stored.refresh, label: t("Try again") }}
        >
          {t("Could not load stored history. Try again.")}
        </InlineError>
      ) : metric ? (
        <>
          <LineChart
            label={t("Performance trend")}
            data={data}
            series={[{ key: metric, label: labels[metric], area: true }]}
            height={220}
            loading={history.isFetching}
            formatValue={(value) => formatNumber(value)}
            formatTick={(value) => formatCompactCount(value, locale)}
          />
          <Text size="caption" tone="muted">
            {t("Daily gains from stored samples.")} {sinceText}
          </Text>
        </>
      ) : history.data ? (
        <EmptyState
          size="inline"
          context="list"
          description={
            sinceText
              ? `${t("No stored samples in this range.")} ${sinceText}`
              : t("History starts when the Host stores the first sample of a published post.")
          }
        />
      ) : (
        <Text size="caption" tone="muted">
          {t("Loading analytics…")}
        </Text>
      )}
      {history.data?.truncated ? (
        <InlineMessage tone="warning">
          {t("Only part of the history is shown. Choose a shorter range or one account.")}
        </InlineMessage>
      ) : null}
    </div>
  );
}

/** Best posting times card; offers an inline account picker when viewing All accounts. */
export function BestTimesCard({
  stored,
  accountId,
  accounts = [],
  showAccountPicker = false,
  onSelectAccount,
}: {
  stored: StoredHook;
  accountId: string;
  accounts?: readonly SocialAccount[];
  showAccountPicker?: boolean;
  onSelectAccount?: (accountId: string) => void;
}) {
  const t = useT();
  const { formatDate, formatNumber } = useFormat();
  const headingId = useId();
  const { bestTimes } = stored;
  const result = accountId ? bestTimes.data : undefined;
  // 1 January 2024 was a Monday, so day 1 of that month is ISO weekday 1.
  const slotLabel = (day: number, hour: number) =>
    `${formatDate(new Date(2024, 0, day).getTime(), { weekday: "long" })} ${formatDate(
      new Date(2024, 0, day, hour).getTime(),
      { hour: "numeric", minute: "2-digit" },
    )}`;

  if (stored.unsupported) return null;

  return (
    <Surface as="section" variant="card" padding="md" aria-labelledby={headingId}>
      <div className="flex min-w-0 flex-col gap-(--space-3)">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
          <Heading id={headingId} size="section">
            {t("Best times")}
          </Heading>
          {showAccountPicker && accounts.length > 1 && onSelectAccount ? (
            <Select
              label={t("Best times account")}
              hideLabel
              fieldVariant="compact"
              value={accountId}
              onValueChange={onSelectAccount}
              options={accounts.map((account) => ({
                value: account.id,
                label: account.name,
                icon: <PlatformMark platform={account.platform} size="xs" />,
              }))}
            />
          ) : null}
        </div>
        {!accountId ? (
          <EmptyState
            size="inline"
            context="list"
            description={t("Pick one account to see its best times to post.")}
          />
        ) : bestTimes.error ? (
          <InlineError
            details={presentRemoteError(bestTimes.error) || undefined}
            retry={{ onRetry: stored.refresh, label: t("Try again") }}
          >
            {t("Could not load best times. Try again.")}
          </InlineError>
        ) : !result ? (
          <Text size="caption" tone="muted">
            {t("Loading analytics…")}
          </Text>
        ) : !result.enough ? (
          <EmptyState
            size="inline"
            context="list"
            description={t("Measured posts still needed: {p0}", {
              p0: formatNumber(Math.max(0, result.minimumPosts - result.posts)),
            })}
          />
        ) : result.times.length === 0 ? (
          <EmptyState size="inline" context="list" description={t("No best times yet.")} />
        ) : (
          <>
            <DescriptionList size="sm">
              {result.times.map((time) => (
                <DescriptionItem
                  key={`${time.day}-${time.hour}`}
                  term={slotLabel(time.day, time.hour)}
                >
                  {t("{p0}× the average, {p1} posts", {
                    p0: formatNumber(time.score, { maximumFractionDigits: 1 }),
                    p1: formatNumber(time.posts),
                  })}
                </DescriptionItem>
              ))}
            </DescriptionList>
            <Text size="caption" tone="muted">
              {t("Based on measured posts: {p0}. Times in {p1}.", {
                p0: formatNumber(result.posts),
                p1: result.timeZone,
              })}
            </Text>
          </>
        )}
      </div>
    </Surface>
  );
}
