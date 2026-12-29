import { useEffect, useId, useRef, useState } from "react";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { useFormat, useT } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { BarChart, LineChart, type LineChartSeries } from "../../../../shared/ui/Charts";
import { CollectionFooter } from "../../../../shared/ui/ContinuousList";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { Heading } from "../../../../shared/ui/Heading";
import { ExternalLink, File as FileText, RefreshCw } from "../../../../shared/ui/icons";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Meter } from "../../../../shared/ui/Meter";
import { Modal } from "../../../../shared/ui/Modal";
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
import { PlatformIcon, PlatformMark, PlatformMarks } from "../common/PlatformIcon";
import { ContentStateDot, deliveryLabel } from "../content/ContentStatus";
import { SnapchatContentList } from "../content/SnapchatContentList";
import { LinkedInAnalytics } from "../linkedin/LinkedInAnalytics";
import { PostsActions } from "../posts/PostsActions";
import type { SocialScreenProps } from "../shell/screens";
import {
  buildPlatformBars,
  buildPostRows,
  buildTrendData,
  computeAnalyticsKpis,
  formatPostMetricsSummary,
  parseAnalyticsTarget,
  rangeLabel,
  totalEngagements,
  type AnalyticsRange,
} from "./analyticsModel";
import { LivePlatformMetricsSection } from "./LivePlatformMetricsSection";
import { ReportPanel, type ReportState } from "./ReportPanel";
import { SnapchatInsights } from "./SnapchatInsights";
import { BestTimesCard, PerformanceTrendPanel } from "./StoredMetricsSection";
import { availableMetrics, withStoredMetrics, type StoredPostRow } from "./storedMetricsModel";
import { useAnalyticsData } from "./useAnalyticsData";
import { usePlatformMetrics } from "./usePlatformMetrics";
import { useStoredMetrics } from "./useStoredMetrics";

type ChartView = "performance" | "publishing" | "platform";
type PostsFilter = "published" | "failed" | "all";

/** Posts > Results: unified KPIs, tabbed trends, best times, published posts with receipts, insights, and Day/Week report. */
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
  const chartHeadingId = useId();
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

  const data = useAnalyticsData(client, projectId, active);
  const { snapshot, now, loadingInitial, fetching, hasMore, loadingMore, moreError, loadMore } =
    data;
  const failureTitle =
    data.failureKind === "unreachable"
      ? t("Could not reach this computer.")
      : data.failureKind === "load_failed"
        ? t("Could not load analytics. Try again.")
        : "";
  const errorDetails = data.errorDetails;

  const [pickedChartTab, setPickedChartTab] = useState<ChartView | null>(null);
  const [pickedBestTimesAccountId, setPickedBestTimesAccountId] = useState("");
  const [pickedLinkedInId, setPickedLinkedInId] = useState("");
  const [postsFilter, setPostsFilter] = useState<PostsFilter>("published");

  const [reportOpen, setReportOpen] = useState(false);
  const [report, setReport] = useState<ReportState>();
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState<string>();
  const reportToken = useRef(0);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Invalidates any in-flight report request when the screen unmounts or scope changes.
  useEffect(() => {
    reportToken.current += 1;
    setReport(undefined);
    setReportError(undefined);
    setReportBusy(false);
    return () => {
      reportToken.current += 1;
    };
  }, [client, projectId]);

  const accounts = snapshot?.accounts ?? [];
  const connectedAccounts = accounts.filter((account) => account.connected);
  const campaigns = snapshot?.campaigns ?? [];
  const jobs = snapshot?.jobs ?? [];
  const effectiveAccountId = accounts.some((account) => account.id === accountId) ? accountId : "";
  const hostOnline = snapshot?.hostOnline ?? shellState.hostOnline;
  const offlineOrUnreachable = shellState.unreachable || !hostOnline;

  const bestTimesAccountId =
    effectiveAccountId ||
    (connectedAccounts.some((account) => account.id === pickedBestTimesAccountId)
      ? pickedBestTimesAccountId
      : (connectedAccounts[0]?.id ?? ""));

  const platformMetrics = usePlatformMetrics({
    client,
    accounts: snapshot?.accounts,
    capabilities: snapshot?.capabilities,
    accountId: effectiveAccountId,
    range,
    now,
    active,
    disabled: offlineOrUnreachable,
  });

  const stored = useStoredMetrics({
    client,
    projectId,
    accountId: effectiveAccountId,
    bestTimesAccountId,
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
  const allPostRows = withStoredMetrics({
    rows: buildPostRows({
      campaigns,
      jobs,
      campaignStates: snapshot?.campaignStates,
      accounts,
      accountId: effectiveAccountId,
      range,
      now,
      byPostId: platformMetrics.data.byPostId,
      incomplete: hasMore,
    }),
    jobs,
    accountId: effectiveAccountId,
    samples: stored.history.data?.samples ?? [],
    liveByPostId: platformMetrics.data.byPostId,
  });

  const publishedPostRows = allPostRows.filter((row) => row.published);
  const failedPostRows = allPostRows.filter((row) => row.state === "failed");
  const publishedPostCount = publishedPostRows.length;
  const effectivePostsFilter: PostsFilter =
    postsFilter === "failed" && failedPostRows.length > 0
      ? "failed"
      : postsFilter === "all" && allPostRows.length > publishedPostRows.length
        ? "all"
        : publishedPostRows.length > 0
          ? "published"
          : failedPostRows.length > 0 && failedPostRows.length === allPostRows.length
            ? "failed"
            : "all";
  const postRows =
    effectivePostsFilter === "published"
      ? publishedPostRows
      : effectivePostsFilter === "failed"
        ? failedPostRows
        : allPostRows;

  const scopedAccounts = effectiveAccountId
    ? accounts.filter((account) => account.id === effectiveAccountId)
    : accounts;
  const snapchatAccounts = scopedAccounts.filter(
    (account) =>
      account.platform === "snapchat" &&
      account.accountType === "public_profile" &&
      account.connection !== "browser",
  );
  const snapchatPublicationAccounts = scopedAccounts.filter(
    (account) =>
      account.platform === "snapchat" &&
      account.accountType === "public_profile" &&
      (projectId
        ? account.grants[projectId]?.includes("read")
        : Object.values(account.grants).some((grants) => grants.includes("read"))),
  );
  const linkedInAccounts = scopedAccounts.filter(
    (account) => account.platform === "linkedin" && account.connected,
  );
  const activeLinkedInAccount =
    linkedInAccounts.find((account) => account.id === pickedLinkedInId) ?? linkedInAccounts[0];
  const youtubeAccount = scopedAccounts.find(
    (account) =>
      account.platform === "youtube" && account.connected && account.connection !== "browser",
  );
  const facebookAccount = scopedAccounts.find(
    (account) => account.platform === "facebook" && account.connected,
  );

  const hasInsights =
    snapchatAccounts.length > 0 ||
    snapchatPublicationAccounts.length > 0 ||
    linkedInAccounts.length > 0 ||
    Boolean(youtubeAccount) ||
    Boolean(facebookAccount);

  const hasAnyPublishActivity =
    hasMore || campaigns.length > 0 || jobs.some((job) => job.kind === "publish");
  const refreshing = Boolean(snapshot) && (fetching || platformMetrics.syncing);
  const isZeroConnectedEmpty =
    Boolean(snapshot) &&
    !hasMore &&
    connectedAccounts.length === 0 &&
    !hasAnyPublishActivity &&
    !hasInsights;

  const storedSamples = stored.history.data?.samples ?? [];
  const hasStoredSamples = availableMetrics(storedSamples).length > 0;
  const chartTab: ChartView =
    pickedChartTab ?? (!stored.unsupported && hasStoredSamples ? "performance" : "publishing");

  const performanceView = { value: "performance", label: t("Performance") };
  const publishingView = { value: "publishing", label: t("Publishing") };
  const platformView = { value: "platform", label: t("Platforms") };
  const publishedOption = {
    value: "published",
    label: t("Published"),
    count: publishedPostRows.length,
  };
  const failedOption = { value: "failed", label: t("Failed"), count: failedPostRows.length };
  const allOption = { value: "all", label: t("All"), count: allPostRows.length };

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

  const liveTotals = platformMetrics.data.totals;
  const engagementsTotal = totalEngagements(liveTotals);
  const showLiveKpis = !offlineOrUnreachable && platformMetrics.data.hasAnyMetric;
  const compact = (value: number) => formatCompactCount(value, locale);
  const formatMetric = (value: number | undefined) =>
    value !== undefined ? formatNumber(value) : "—";

  const engagementCaptionParts = [
    liveTotals.likes !== undefined ? t("{p0} likes", { p0: compact(liveTotals.likes) }) : undefined,
    liveTotals.comments !== undefined
      ? t("{p0} comments", { p0: compact(liveTotals.comments) })
      : undefined,
    liveTotals.shares !== undefined
      ? t("{p0} shares", { p0: compact(liveTotals.shares) })
      : undefined,
  ].filter((part): part is string => Boolean(part));

  const publishedPostsValue = hasMore
    ? t("{p0}+ posts", { p0: formatNumber(publishedPostCount) })
    : publishedPostCount === 1
      ? t("{p0} post", { p0: formatNumber(publishedPostCount) })
      : t("{p0} posts", { p0: formatNumber(publishedPostCount) });
  const deliveriesText =
    kpis.published === 1
      ? t("{p0} delivery", { p0: formatNumber(kpis.published) })
      : t("{p0} deliveries", { p0: formatNumber(kpis.published) });
  const publishedWithDeliveryText =
    kpis.deliveryRate !== null
      ? t("{p0}, {p1} delivered", { p0: deliveriesText, p1: deliveryPercentValue })
      : deliveriesText;
  const publishedDeliveriesWithDeltaText =
    kpis.published > 0 ? `${deliveriesText} · ${publishedDeltaText}` : publishedDeltaText;

  const canCreateReport = typeof client.ai?.report === "function";

  const loadReport = (period: "day" | "week") => {
    if (!canCreateReport || reportBusy || offlineOrUnreachable) return;
    const token = ++reportToken.current;
    setReportBusy(true);
    setReportError(undefined);
    void client.ai
      .report(period)
      .then((data) => {
        if (reportToken.current !== token) return;
        setReport({ period, data });
      })
      .catch((reason: unknown) => {
        if (reportToken.current !== token) return;
        setReportError(presentRemoteError(reason, { explicit: true }));
      })
      .finally(() => {
        if (reportToken.current === token) setReportBusy(false);
      });
  };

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
      key: "accounts",
      label: t("Accounts"),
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
        <div className="flex min-w-0 flex-col gap-(--space-1)">
          <span className="inline-flex min-w-0 items-center gap-(--space-2)">
            <ContentStateDot state={row.state} />
            <Text size="caption" tone="secondary">
              {row.stateLabel}
            </Text>
            {row.deliveryStatus ? (
              <Badge size="xs" tone={row.deliveryStatus === "failed" ? "danger" : "success"}>
                {deliveryLabel(row.deliveryStatus)}
              </Badge>
            ) : null}
          </span>
          {row.failedAccounts.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-(--space-2) gap-y-(--space-1)">
              {row.failedAccounts.map((failed) => (
                <Button
                  key={failed.id}
                  variant="link"
                  size="xs"
                  onClick={(event) => {
                    event.stopPropagation();
                    onNavigate("accounts", { accountId: failed.id });
                  }}
                >
                  {t("Fix {p0}", { p0: failed.name })}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: "metricsScore",
      label: t("Metrics"),
      sizing: "content",
      sortable: true,
      render: (_, row) => {
        const summary = row.metrics ? formatPostMetricsSummary(row.metrics, compact) : "";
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
    ...(postRows.some((row) => row.receiptUrl)
      ? [
          {
            key: "receiptUrl",
            label: t("Link"),
            sizing: "content" as const,
            sortable: false,
            render: (_: unknown, row: StoredPostRow) =>
              row.receiptUrl ? (
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  label={t("Open post")}
                  onClick={(event) => {
                    event.stopPropagation();
                    void openExternal(row.receiptUrl!).catch(() => undefined);
                  }}
                >
                  <ExternalLink className="icon-xs" aria-hidden />
                </Button>
              ) : null,
          },
        ]
      : []),
  ];

  const triggerRefresh = () => {
    data.refetch();
    stored.refresh();
    if (!offlineOrUnreachable) platformMetrics.sync();
  };

  const hasPerAccountLive =
    !offlineOrUnreachable &&
    (platformMetrics.data.accounts.length > 0 || platformMetrics.data.failures.length > 0);
  const hasRightColumn = hasPerAccountLive || (!stored.unsupported && connectedAccounts.length > 0);

  return (
    <div className="flex min-w-0 flex-col gap-(--space-5)">
      {!isZeroConnectedEmpty ? (
        <PostsActions>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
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
              {canCreateReport ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={offlineOrUnreachable}
                  disabledReason={
                    shellState.unreachable
                      ? t("Could not reach this computer.")
                      : !hostOnline
                        ? t("The host is offline.")
                        : undefined
                  }
                  startIcon={<FileText className="icon-sm" aria-hidden />}
                  onClick={() => setReportOpen(true)}
                >
                  {t("Create report")}
                </Button>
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
        </PostsActions>
      ) : null}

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

      {isZeroConnectedEmpty ? (
        <EmptyState
          context="page"
          title={t("No analytics yet")}
          description={t("Connect a social account to start publishing and tracking performance.")}
          action={{
            label: t("Connect account"),
            onClick: () => onNavigate("accounts", { connect: true }),
          }}
        />
      ) : null}

      {snapshot && !isZeroConnectedEmpty ? (
        <>
          {hasAnyPublishActivity || showLiveKpis ? (
            <StatRow label={t("Overview")}>
              {showLiveKpis ? (
                <>
                  <StatTile
                    label={t("Views / Reach")}
                    value={formatMetric(liveTotals.viewsOrReach)}
                  >
                    {liveTotals.views !== undefined && liveTotals.reach !== undefined ? (
                      <Text size="caption" tone="muted">
                        {t("{p0} reach", { p0: compact(liveTotals.reach) })}
                      </Text>
                    ) : liveTotals.views === undefined &&
                      liveTotals.reach === undefined &&
                      liveTotals.impressions !== undefined ? (
                      <Text size="caption" tone="muted">
                        {t("Impressions")}
                      </Text>
                    ) : null}
                  </StatTile>
                  <StatTile label={t("Engagements")} value={formatMetric(engagementsTotal)}>
                    {engagementCaptionParts.length > 0 ? (
                      <Text size="caption" tone="muted">
                        {engagementCaptionParts.join(" · ")}
                      </Text>
                    ) : null}
                  </StatTile>
                  <StatTile label={t("Followers")} value={formatMetric(liveTotals.followers)} />
                  <StatTile label={t("Published")} value={publishedPostsValue}>
                    <Text size="caption" tone={hasMore ? "muted" : publishedDeltaTone}>
                      {hasMore ? t("Loaded pages only") : publishedWithDeliveryText}
                    </Text>
                  </StatTile>
                </>
              ) : (
                <>
                  <StatTile label={t("Published")} value={publishedPostsValue}>
                    <Text size="caption" tone={hasMore ? "muted" : publishedDeltaTone}>
                      {hasMore ? t("Loaded pages only") : publishedDeliveriesWithDeltaText}
                    </Text>
                  </StatTile>
                  <StatTile
                    label={t("Scheduled")}
                    value={
                      hasMore ? `${formatNumber(kpis.scheduled)}+` : formatNumber(kpis.scheduled)
                    }
                  >
                    <Text size="caption" tone="muted">
                      {hasMore ? t("Loaded pages only") : t("Upcoming queue")}
                    </Text>
                  </StatTile>
                  <StatTile label={t("Delivery rate")} value={hasMore ? "—" : deliveryPercentValue}>
                    {hasMore ? (
                      <Text size="caption" tone="muted">
                        {t("Load all pages for full rate")}
                      </Text>
                    ) : (
                      <Meter
                        label={t("Delivery rate")}
                        value={deliveryMeterValue}
                        tone={deliveryMeterTone}
                      />
                    )}
                  </StatTile>
                  <StatTile
                    label={t("Failed")}
                    value={hasMore ? `${formatNumber(kpis.failed)}+` : formatNumber(kpis.failed)}
                  >
                    <Text size="caption" tone={!hasMore && kpis.failed > 0 ? "warning" : "muted"}>
                      {hasMore ? t("Loaded pages only") : rangeLabel(range)}
                    </Text>
                  </StatTile>
                </>
              )}
            </StatRow>
          ) : null}

          {!hasAnyPublishActivity ? (
            <EmptyState
              context="panel"
              title={t("No published posts yet")}
              description={t(
                "Create your first post to see delivery trends and account performance.",
              )}
              action={{
                label: t("New post"),
                onClick: () => onNavigate("posts", { view: "calendar", openNew: true }),
              }}
            />
          ) : (
            <>
              {stored.unsupported ? (
                <InlineMessage>
                  {t("Update the Host on this computer to see stored performance history.")}
                </InlineMessage>
              ) : null}

              <div
                className={
                  hasRightColumn
                    ? "grid min-w-0 grid-cols-1 gap-(--space-4) min-[901px]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
                    : "flex min-w-0 flex-col gap-(--space-4)"
                }
              >
                <Surface as="section" variant="card" padding="lg" aria-labelledby={chartHeadingId}>
                  <div className="flex min-w-0 flex-col gap-(--space-3)">
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
                      <Heading id={chartHeadingId} size="section">
                        {chartTab === "performance"
                          ? t("Performance trend")
                          : chartTab === "publishing"
                            ? t("Publishing trend")
                            : t("Platform breakdown")}
                      </Heading>
                      <SegmentedControl
                        label={t("Chart view")}
                        value={chartTab}
                        onValueChange={(value) => setPickedChartTab(value as ChartView)}
                        options={
                          stored.unsupported
                            ? [publishingView, platformView]
                            : [performanceView, publishingView, platformView]
                        }
                      />
                    </div>
                    {chartTab === "performance" ? (
                      <PerformanceTrendPanel stored={stored} jobs={jobs} />
                    ) : chartTab === "publishing" ? (
                      <LineChart
                        label={t("Publishing trend")}
                        data={trend.data}
                        series={trendSeries}
                        height={220}
                        loading={refreshing}
                        formatValue={(value) => formatNumber(value)}
                        formatTick={(value) => formatNumber(value, { maximumFractionDigits: 0 })}
                      />
                    ) : platformBars.length > 0 ? (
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

                {hasRightColumn ? (
                  <div className="flex min-w-0 flex-col gap-(--space-4)">
                    {hasPerAccountLive ? (
                      <LivePlatformMetricsSection data={platformMetrics.data} />
                    ) : null}
                    {!stored.unsupported && connectedAccounts.length > 0 ? (
                      <BestTimesCard
                        stored={stored}
                        accountId={bestTimesAccountId}
                        accounts={connectedAccounts}
                        showAccountPicker={!effectiveAccountId}
                        onSelectAccount={setPickedBestTimesAccountId}
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>

              <section
                className="flex min-w-0 flex-col gap-(--space-3)"
                aria-labelledby={postsHeadingId}
              >
                <SectionLabel
                  labelId={postsHeadingId}
                  as="h3"
                  count={postRows.length}
                  actions={
                    allPostRows.length > publishedPostRows.length &&
                    (publishedPostRows.length > 0 || failedPostRows.length > 0) ? (
                      <SegmentedControl
                        label={t("Post filter")}
                        value={effectivePostsFilter}
                        onValueChange={(value) => setPostsFilter(value as PostsFilter)}
                        options={
                          failedPostRows.length === 0
                            ? [publishedOption, allOption]
                            : publishedPostRows.length === 0
                              ? [failedOption, allOption]
                              : [publishedOption, failedOption, allOption]
                        }
                      />
                    ) : undefined
                  }
                >
                  {effectivePostsFilter === "published"
                    ? t("Published posts")
                    : effectivePostsFilter === "failed"
                      ? t("Failed posts")
                      : t("Posts")}
                </SectionLabel>
                {postRows.length > 0 ? (
                  <>
                    <SortableDataTable
                      rows={postRows}
                      columns={columns}
                      rowKey="id"
                      caption={t("Posts")}
                      scrollKey="social:analytics:posts"
                      defaultSort={{ key: "date", direction: "desc" }}
                      onRowActivate={(key) =>
                        onNavigate("posts", {
                          view: "calendar",
                          campaignId: key,
                          accountId: effectiveAccountId || undefined,
                        })
                      }
                    />
                    <CollectionFooter
                      hasMore={hasMore}
                      loading={loadingMore}
                      error={moreError}
                      partial={
                        hasMore
                          ? t(
                              "Showing loaded pages only. Load more to include older posts and receipts.",
                            )
                          : undefined
                      }
                      onLoadMore={loadMore}
                    />
                  </>
                ) : hasMore ? (
                  <CollectionFooter
                    hasMore={hasMore}
                    loading={loadingMore}
                    error={moreError}
                    partial={t(
                      "Showing loaded pages only. Load more to include older posts and receipts.",
                    )}
                    onLoadMore={loadMore}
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

          {hasInsights ? (
            <section
              className="flex min-w-0 flex-col gap-(--space-3)"
              aria-labelledby={insightsHeadingId}
            >
              <SectionLabel labelId={insightsHeadingId} as="h3">
                {t("Platform insights")}
              </SectionLabel>
              <div className="flex min-w-0 flex-col gap-(--space-3)">
                {activeLinkedInAccount ? (
                  <Surface variant="card" padding="md">
                    <div className="flex min-w-0 flex-col gap-(--space-2)">
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
                        <div className="flex min-w-0 items-center gap-(--space-2)">
                          <PlatformMark platform="linkedin" size="sm" />
                          <Heading size="item">{t("LinkedIn analytics")}</Heading>
                          {linkedInAccounts.length === 1 ? (
                            <Text size="caption" tone="muted" truncate>
                              {activeLinkedInAccount.name}
                            </Text>
                          ) : null}
                        </div>
                        {linkedInAccounts.length > 1 ? (
                          <Select
                            label={t("LinkedIn account")}
                            hideLabel
                            fieldVariant="compact"
                            value={activeLinkedInAccount.id}
                            onValueChange={setPickedLinkedInId}
                            options={linkedInAccounts.map((account) => ({
                              value: account.id,
                              label: account.name,
                            }))}
                          />
                        ) : null}
                      </div>
                      <LinkedInAnalytics
                        key={activeLinkedInAccount.id}
                        account={activeLinkedInAccount}
                        client={client}
                        disabled={offlineOrUnreachable}
                      />
                    </div>
                  </Surface>
                ) : null}
                {snapchatAccounts.length > 0 ? (
                  <SnapchatInsights
                    client={client}
                    projectId={projectId}
                    accountId={effectiveAccountId || undefined}
                    active={active}
                    disabled={offlineOrUnreachable}
                    shared={{
                      snapshot,
                      failure: failureTitle || undefined,
                      loading: fetching,
                      onRetry: triggerRefresh,
                    }}
                  />
                ) : null}
                {snapchatPublicationAccounts.length > 0 && snapshot ? (
                  <SnapchatContentList
                    key={`${projectId ?? "all"}:${snapchatPublicationAccounts.map((a) => a.id).join(",")}`}
                    client={client}
                    accounts={snapchatPublicationAccounts}
                    capabilities={snapshot.capabilities}
                    executorId={snapshot.executorId}
                    projectId={projectId}
                    disabled={!active || offlineOrUnreachable}
                  />
                ) : null}
                {youtubeAccount || facebookAccount ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-(--space-2)">
                    {youtubeAccount ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        startIcon={<PlatformIcon platform="youtube" className="icon-xs" />}
                        onClick={() =>
                          onNavigate("accounts", {
                            accountId: youtubeAccount.id,
                            youtubeSection: "videos",
                          })
                        }
                      >
                        {t("YouTube videos")}
                      </Button>
                    ) : null}
                    {facebookAccount ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        startIcon={<PlatformIcon platform="facebook" className="icon-xs" />}
                        onClick={() =>
                          onNavigate("accounts", {
                            accountId: facebookAccount.id,
                            accountSection: "tools",
                          })
                        }
                      >
                        {t("Facebook posts")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}
        </>
      ) : null}

      {reportOpen ? (
        <Modal title={t("Report")} onClose={() => setReportOpen(false)} size="md">
          <ReportPanel
            bare
            report={report}
            busy={reportBusy}
            disabled={offlineOrUnreachable}
            error={reportError}
            onLoad={loadReport}
          />
        </Modal>
      ) : null}
    </div>
  );
}
