import { useEffect, useId, useState } from "react";
import { useFormat, useT } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { BarChart, LineChart, type LineChartSeries } from "../../../../shared/ui/Charts";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { Heading } from "../../../../shared/ui/Heading";
import { RefreshCw } from "../../../../shared/ui/icons";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Meter } from "../../../../shared/ui/Meter";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { Select } from "../../../../shared/ui/Select";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { SortableDataTable, type DataColumn } from "../../../../shared/ui/SortableDataTable";
import { StatRow, StatTile } from "../../../../shared/ui/StatTile";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { SocialSnapshot } from "../../model/social";
import type { AiSummary } from "../../model/socialActions";
import { PlatformMark, PlatformMarks } from "../common/PlatformIcon";
import { SnapchatInsights } from "../command/SnapchatInsights";
import { ContentStateDot } from "../content/ContentStatus";
import type { SocialScreenProps } from "../shell/screens";
import {
  buildPlatformBars,
  buildPostRows,
  buildTrendData,
  computeAnalyticsKpis,
  formatPostMetricsSummary,
  parseAnalyticsTarget,
  rangeLabel,
  type AnalyticsRange,
} from "./analyticsModel";
import { LivePlatformMetricsSection } from "./LivePlatformMetricsSection";
import { StoredMetricsSection } from "./StoredMetricsSection";
import { withStoredMetrics, type StoredPostRow } from "./storedMetricsModel";
import { usePlatformMetrics } from "./usePlatformMetrics";
import { useStoredMetrics } from "./useStoredMetrics";

/** Unified Social Analytics: delivery KPIs, daily trend, platform breakdown, insights and post table. */
export function AnalyticsScreen({
  client,
  projectId,
  shellState,
  active,
  target,
  onNavigate,
}: SocialScreenProps) {
  const t = useT();
  const { formatCompactCount, formatNumber, locale } = useFormat();
  const trendHeadingId = useId();
  const platformHeadingId = useId();
  const insightsHeadingId = useId();
  const postsHeadingId = useId();

  const initialTarget = parseAnalyticsTarget(target);
  const [range, setRange] = useState<AnalyticsRange>(initialTarget.range ?? "30d");
  const [accountId, setAccountId] = useState<string>(initialTarget.accountId ?? "");
  const [seenTarget, setSeenTarget] = useState<unknown>(target);
  if (target !== seenTarget) {
    setSeenTarget(target);
    const parsed = parseAnalyticsTarget(target);
    if (parsed.range) setRange(parsed.range);
    if (parsed.accountId !== undefined) setAccountId(parsed.accountId);
  }

  const [snapshot, setSnapshot] = useState<SocialSnapshot>();
  const [aiSummary, setAiSummary] = useState<AiSummary>();
  const [fetching, setFetching] = useState(false);
  const [failureTitle, setFailureTitle] = useState("");
  const [errorDetails, setErrorDetails] = useState<string>();
  const [refreshTick, setRefreshTick] = useState(0);
  const [now, setNow] = useState(Date.now);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads campaign analytics snapshot and optional AI summary while Analytics is active; stale replies are ignored on scope change or unmount.
  useEffect(() => {
    if (!active) return;
    if (typeof client.sectionSnapshot !== "function") return;
    let alive = true;
    setFetching(true);

    const snapshotRead = client.sectionSnapshot({
      section: "campaigns",
      ...(projectId ? { projectId } : {}),
      limit: 100,
    });
    const summaryRead =
      typeof client.ai?.summary === "function"
        ? client.ai.summary().catch(() => undefined)
        : Promise.resolve(undefined);

    void Promise.all([snapshotRead, summaryRead])
      .then(([response, summary]) => {
        if (!alive) return;
        setNow(Date.now());
        if (response?.snapshot) {
          setSnapshot(response.snapshot);
          setFailureTitle("");
          setErrorDetails(undefined);
        } else {
          setFailureTitle(t("Could not load analytics. Try again."));
          setErrorDetails(undefined);
        }
        if (summary) setAiSummary(summary);
      })
      .catch((reason: unknown) => {
        if (!alive) return;
        const raw = presentRemoteError(reason);
        setFailureTitle(
          raw ? t("Could not reach this computer.") : t("Could not load analytics. Try again."),
        );
        setErrorDetails(raw || undefined);
      })
      .finally(() => {
        if (alive) setFetching(false);
      });

    return () => {
      alive = false;
    };
  }, [active, client, projectId, refreshTick, t]);

  const accounts = snapshot?.accounts ?? [];
  const campaigns = snapshot?.campaigns ?? [];
  const jobs = snapshot?.jobs ?? [];
  const effectiveAccountId = accounts.some((account) => account.id === accountId) ? accountId : "";
  const hostOnline = snapshot?.hostOnline ?? shellState.hostOnline;

  const platformMetrics = usePlatformMetrics({
    client,
    accounts: snapshot?.accounts,
    capabilities: snapshot?.capabilities,
    accountId: effectiveAccountId,
    range,
    now,
    active,
    disabled: shellState.unreachable || !hostOnline,
  });

  const stored = useStoredMetrics({
    client,
    projectId,
    accountId: effectiveAccountId,
    range,
    now,
    active: active && !shellState.unreachable,
  });

  const kpis = computeAnalyticsKpis({
    accounts,
    jobs,
    accountId: effectiveAccountId,
    range,
    now,
  });
  const trend = buildTrendData({
    jobs,
    accountId: effectiveAccountId,
    range,
    now,
  });
  const platformBars = buildPlatformBars({
    accounts,
    jobs,
    accountId: effectiveAccountId,
    range,
    now,
  });
  const postRows = withStoredMetrics({
    rows: buildPostRows({
      campaigns,
      jobs,
      campaignStates: snapshot?.campaignStates,
      accounts,
      accountId: effectiveAccountId,
      range,
      now,
      byPostId: platformMetrics.data.byPostId,
    }),
    jobs,
    accountId: effectiveAccountId,
    samples: stored.history.data?.samples ?? [],
    liveByPostId: platformMetrics.data.byPostId,
  });

  const scopedAccounts = effectiveAccountId
    ? accounts.filter((account) => account.id === effectiveAccountId)
    : accounts;
  const hasSnapchatPublicProfile = scopedAccounts.some(
    (account) =>
      account.platform === "snapchat" &&
      account.accountType === "public_profile" &&
      account.connection !== "browser",
  );
  const linkedInAccounts = scopedAccounts.filter(
    (account) => account.platform === "linkedin" && account.connected,
  );
  const hasInsights = hasSnapchatPublicProfile || linkedInAccounts.length > 0;

  const hasAnyPublishActivity = campaigns.length > 0 || jobs.some((job) => job.kind === "publish");
  const loadingInitial = !snapshot && fetching;
  const refreshing = Boolean(snapshot) && fetching;

  const trendSeries: LineChartSeries[] = [
    { key: "published", label: t("Published"), area: true },
    ...(trend.hasFailures
      ? [{ key: "failed", label: t("Failed"), dashed: true, area: false }]
      : []),
  ];

  const publishedDeltaTone =
    kpis.publishedDelta > 0 ? "success" : kpis.publishedDelta < 0 ? "warning" : "muted";
  const publishedDeltaText =
    kpis.publishedDelta > 0
      ? t("+{p0} vs previous period", { p0: formatNumber(kpis.publishedDelta) })
      : kpis.publishedDelta < 0
        ? t("{p0} vs previous period", { p0: formatNumber(kpis.publishedDelta) })
        : kpis.published > 0 || kpis.previousPublished > 0
          ? t("No change vs previous period")
          : t("No prior activity");

  const deliveryPercentValue =
    kpis.deliveryRate === null
      ? "—"
      : formatNumber(kpis.deliveryRate, { style: "percent", maximumFractionDigits: 0 });
  const deliveryMeterValue =
    kpis.deliveryRate === null ? null : Math.round(kpis.deliveryRate * 100);
  const deliveryMeterTone =
    kpis.deliveryRate !== null && kpis.deliveryRate < 0.7 ? "warning" : "success";

  const columns: DataColumn<StoredPostRow>[] = [
    {
      key: "name",
      label: t("Post"),
      sizing: "flex",
      sortable: true,
      render: (_, row) => (
        <div className="flex min-w-0 flex-col gap-(--space-1)">
          <Text size="secondary" tone="primary" weight="medium" truncate>
            {row.name}
          </Text>
          {row.snippet ? (
            <Text size="caption" tone="muted" truncate>
              {row.snippet}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      key: "channels",
      label: t("Channels"),
      sizing: "content",
      sortable: false,
      render: (_, row) =>
        row.platforms.length ? <PlatformMarks platforms={row.platforms} size="xs" /> : "—",
    },
    {
      key: "stateLabel",
      label: t("Status"),
      sizing: "content",
      sortable: true,
      render: (_, row) => (
        <span className="inline-flex min-w-0 items-center gap-(--space-2)">
          <ContentStateDot state={row.state} />
          <Text size="caption" tone="secondary">
            {row.stateLabel}
          </Text>
        </span>
      ),
    },
    {
      key: "targets",
      label: t("Targets"),
      sizing: "content",
      numeric: true,
      sortable: true,
      render: (_, row) => formatNumber(row.targets),
    },
    {
      key: "metricsScore",
      label: t("Metrics"),
      sizing: "content",
      sortable: true,
      render: (_, row) => {
        const summary = row.metrics
          ? formatPostMetricsSummary(row.metrics, (value) => formatCompactCount(value, locale))
          : "";
        return summary ? (
          // In a narrow table the summary wraps, so the post keeps a readable width.
          <div className="flex min-w-0 flex-col gap-(--space-1) @max-4xl:w-30 @max-4xl:whitespace-normal">
            <Text size="caption" tone="secondary">
              {summary}
            </Text>
            {row.storedAt ? (
              <Timestamp
                size="caption"
                tone="muted"
                value={row.storedAt}
                format="relative"
                prefix={t("Stored")}
              />
            ) : null}
          </div>
        ) : (
          <Text size="caption" tone="muted">
            {"—"}
          </Text>
        );
      },
    },
    {
      key: "date",
      label: t("Date"),
      sizing: "content",
      sortable: true,
      render: (_, row) => (
        <Timestamp size="caption" tone="muted" leading="inherit" value={row.date} format="date" />
      ),
    },
    {
      key: "actions",
      label: t("Actions"),
      sizing: "content",
      sortable: false,
      render: (_, row) => (
        <Button
          variant="ghost"
          size="sm"
          onClick={(event) => {
            event.stopPropagation();
            onNavigate("content", { campaignId: row.id });
          }}
        >
          {t("Inspect")}
        </Button>
      ),
    },
  ];

  const triggerRefresh = () => {
    setRefreshTick((value) => value + 1);
    stored.refresh();
  };

  return (
    <div className="flex min-w-0 flex-col gap-(--space-5)">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-3)">
        <SegmentedControl
          label={t("Date range")}
          value={range}
          onValueChange={(value) => setRange(value as AnalyticsRange)}
          options={[
            { value: "7d", label: t("7 days") },
            { value: "30d", label: t("30 days") },
            { value: "90d", label: t("90 days") },
          ]}
        />
        <div className="flex min-w-0 flex-wrap items-center gap-(--space-2)">
          {accounts.length > 0 ? (
            <Select
              label={t("Account")}
              hideLabel
              fieldVariant="compact"
              value={effectiveAccountId}
              onValueChange={setAccountId}
              options={[
                { value: "", label: t("All accounts") },
                ...accounts.map((account) => ({
                  value: account.id,
                  label: account.name,
                  icon: <PlatformMark platform={account.platform} size="xs" />,
                })),
              ]}
            />
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            loading={refreshing}
            disabled={loadingInitial || shellState.unreachable}
            disabledReason={
              shellState.unreachable ? t("Could not reach this computer.") : undefined
            }
            startIcon={<RefreshCw className="icon-sm" aria-hidden />}
            onClick={triggerRefresh}
          >
            {t("Refresh")}
          </Button>
        </div>
      </div>

      {failureTitle ? (
        <InlineError
          details={errorDetails}
          retry={{ onRetry: triggerRefresh, label: t("Try again") }}
        >
          {failureTitle}
        </InlineError>
      ) : null}

      {loadingInitial ? (
        <Skeleton
          delay={false}
          label={t("Loading analytics…")}
          placeholder={
            <SkeletonList leading="icon" lines={2} rows={4} trailing="badge" framed seed={2} />
          }
        />
      ) : null}

      {snapshot && accounts.length === 0 && !hasAnyPublishActivity ? (
        <EmptyState
          context="page"
          title={t("No analytics yet")}
          description={t("Connect a social account to start publishing and tracking performance.")}
          action={{
            label: t("Connect account"),
            onClick: () => onNavigate("accounts"),
          }}
        />
      ) : null}

      {snapshot && (accounts.length > 0 || hasAnyPublishActivity) ? (
        <>
          <StatRow label={t("Overview")}>
            <StatTile label={t("Published")} value={formatNumber(kpis.published)}>
              <Text size="caption" tone={publishedDeltaTone}>
                {publishedDeltaText}
              </Text>
            </StatTile>
            <StatTile label={t("Scheduled")} value={formatNumber(kpis.scheduled)}>
              <Text size="caption" tone="muted">
                {aiSummary?.sentToday !== undefined
                  ? t("{p0} sent today", { p0: formatNumber(aiSummary.sentToday) })
                  : t("Upcoming queue")}
              </Text>
            </StatTile>
            <StatTile label={t("Delivery rate")} value={deliveryPercentValue}>
              <Meter
                label={t("Delivery rate")}
                value={deliveryMeterValue}
                tone={deliveryMeterTone}
              />
            </StatTile>
            <StatTile
              label={t("Active accounts")}
              value={`${formatNumber(kpis.activeAccounts)} / ${formatNumber(kpis.totalAccounts)}`}
              onOpen={() => onNavigate("accounts")}
            >
              <Text size="caption" tone="muted">
                {aiSummary?.replyRate !== undefined && aiSummary.replyRate > 0
                  ? t("Reply rate {p0}", {
                      p0: formatNumber(aiSummary.replyRate, {
                        style: "percent",
                        maximumFractionDigits: 0,
                      }),
                    })
                  : t("Manage accounts")}
              </Text>
            </StatTile>
          </StatRow>

          {platformMetrics.canSync ? (
            <LivePlatformMetricsSection
              data={platformMetrics.data}
              syncing={platformMetrics.syncing}
              disabled={shellState.unreachable || !hostOnline}
              disabledReason={
                shellState.unreachable
                  ? t("Could not reach this computer.")
                  : !hostOnline
                    ? t("The host is offline.")
                    : undefined
              }
              onSync={platformMetrics.sync}
            />
          ) : null}

          {!hasAnyPublishActivity ? (
            <EmptyState
              context="panel"
              title={t("No published posts yet")}
              description={t(
                "Create your first post to see delivery trends and channel performance.",
              )}
              action={{
                label: t("New post"),
                onClick: () => onNavigate("content", { openNew: true }),
              }}
            />
          ) : (
            <>
              <div className="grid min-w-0 grid-cols-1 gap-(--space-4) min-[901px]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <Surface as="section" variant="card" padding="lg" aria-labelledby={trendHeadingId}>
                  <div className="flex min-w-0 flex-col gap-(--space-3)">
                    <Heading id={trendHeadingId} size="section">
                      {t("Publishing trend")}
                    </Heading>
                    <LineChart
                      label={t("Publishing trend")}
                      data={trend.data}
                      series={trendSeries}
                      height={220}
                      loading={refreshing}
                      formatValue={(value) => formatNumber(value)}
                      formatTick={(value) => formatNumber(value, { maximumFractionDigits: 0 })}
                    />
                  </div>
                </Surface>

                <Surface
                  as="section"
                  variant="card"
                  padding="lg"
                  aria-labelledby={platformHeadingId}
                >
                  <div className="flex min-w-0 flex-col gap-(--space-3)">
                    <Heading id={platformHeadingId} size="section">
                      {t("Platform breakdown")}
                    </Heading>
                    {platformBars.length > 0 ? (
                      <BarChart
                        label={t("Platform breakdown")}
                        data={platformBars}
                        period={rangeLabel(range)}
                        seriesLabels={[t("Published"), t("Scheduled")]}
                        stacked
                        height={220}
                        formatValue={(value) => formatNumber(value)}
                        formatTick={(value) => formatNumber(value, { maximumFractionDigits: 0 })}
                      />
                    ) : (
                      <EmptyState
                        size="inline"
                        context="list"
                        description={t("No platform activity in this range.")}
                      />
                    )}
                  </div>
                </Surface>
              </div>

              <StoredMetricsSection stored={stored} jobs={jobs} accountId={effectiveAccountId} />

              {hasInsights ? (
                <section
                  className="flex min-w-0 flex-col gap-(--space-3)"
                  aria-labelledby={insightsHeadingId}
                >
                  <SectionLabel labelId={insightsHeadingId} as="h3">
                    {t("Platform insights")}
                  </SectionLabel>
                  <div className="flex min-w-0 flex-col gap-(--space-3)">
                    {hasSnapchatPublicProfile ? (
                      <SnapchatInsights
                        client={client}
                        projectId={projectId}
                        active={active}
                        disabled={shellState.unreachable || !hostOnline}
                      />
                    ) : null}
                    {linkedInAccounts.length > 0 ? (
                      <Surface variant="card" padding="md">
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-3)">
                          <div className="flex min-w-0 flex-[1_1_16rem] flex-nowrap items-center gap-(--space-3)">
                            <PlatformMark platform="linkedin" size="md" />
                            <div className="flex min-w-0 flex-col gap-(--space-1)">
                              <Heading size="item">{t("LinkedIn analytics")}</Heading>
                              <Text size="caption" tone="muted">
                                {t(
                                  "Inspect per-account follower and post metrics inside each LinkedIn account.",
                                )}
                              </Text>
                            </div>
                          </div>
                          <div className="flex min-w-0 flex-wrap items-center gap-(--space-2)">
                            {linkedInAccounts.map((account) => (
                              <Button
                                key={account.id}
                                variant="secondary"
                                size="sm"
                                onClick={() => onNavigate("accounts", { accountId: account.id })}
                              >
                                {linkedInAccounts.length === 1
                                  ? t("Open LinkedIn analytics")
                                  : account.name}
                              </Button>
                            ))}
                          </div>
                        </div>
                      </Surface>
                    ) : null}
                  </div>
                </section>
              ) : null}

              <section
                className="flex min-w-0 flex-col gap-(--space-3)"
                aria-labelledby={postsHeadingId}
              >
                <SectionLabel labelId={postsHeadingId} as="h3" count={postRows.length}>
                  {t("Posts")}
                </SectionLabel>
                {postRows.length > 0 ? (
                  <SortableDataTable
                    rows={postRows}
                    columns={columns}
                    rowKey="id"
                    caption={t("Posts")}
                    scrollKey="social:analytics:posts"
                    defaultSort={{ key: "date", direction: "desc" }}
                    onRowActivate={(key) => onNavigate("content", { campaignId: key })}
                  />
                ) : (
                  <EmptyState
                    size="inline"
                    context="list"
                    kind="filtered"
                    title={t("No posts in this range")}
                    onReset={() => {
                      setRange("90d");
                      setAccountId("");
                    }}
                  />
                )}
              </section>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
