import { useId, useState, type Ref } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { useFormat, useT } from "../../../shared/i18n";
import type {
  LiveStreamReport,
  LiveStreamStatus,
} from "../../../shared/model/host-contracts/live-stream";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError } from "../../../shared/ui/InlineError";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { SubTabs } from "../../../shared/ui/SubTabs";
import { Text } from "../../../shared/ui/Text";
import { Timeline } from "../../../shared/ui/Timeline";
import {
  countLiveCategories,
  formatLiveEventDetail,
  hasSnapshotActivity,
  selectRecentLiveEvents,
  type LiveActivityCategory,
  type LiveStatusEvent,
} from "../model/liveActivity";
import { LiveSection } from "./LiveSection";
import { LiveViewerTrend } from "./LiveViewerTrend";

function eventTone(kind: LiveStatusEvent["kind"]): "neutral" | "success" | "danger" {
  if (kind === "stream-end") return "danger";
  if (kind === "gift" || kind === "follow") return "success";
  return "neutral";
}

/**
 * Live events feed and session report.
 * Stays hidden while idle with no events and no saved report so the screen never shows empty boxes.
 */
export function LiveStreamActivity({
  status,
  report,
  reportRef,
}: {
  status: LiveStreamStatus;
  report: UseQueryResult<LiveStreamReport | null, Error>;
  reportRef?: Ref<HTMLElement>;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const [category, setCategory] = useState<LiveActivityCategory>("all");
  const feedId = useId();
  const eventLabel: Record<LiveStatusEvent["kind"], string> = {
    comment: t("Comment"),
    gift: t("Gift"),
    like: t("Like"),
    join: t("Viewer joined"),
    follow: t("Follow"),
    share: t("Share (noun)"),
    viewers: t("Viewers"),
    "stream-end": t("Live stream ended"),
  };

  const intakeActive = status.connection.status !== "idle";
  const showEvents = intakeActive || status.events.length > 0;
  const snapshotHasActivity = hasSnapshotActivity(status.snapshot);
  const showReport =
    Boolean(report.data) ||
    Boolean(report.error) ||
    snapshotHasActivity ||
    (intakeActive && report.isPending);

  if (!showEvents && !showReport) return null;

  const counts = countLiveCategories(status.events);
  const visibleEvents = selectRecentLiveEvents(status.events, category);
  const timelineEvents = visibleEvents.map((event) => ({
    id: event.id,
    at: event.at,
    actor: event.name,
    title: eventLabel[event.kind],
    meta: formatLiveEventDetail(event, formatNumber, t),
    tone: eventTone(event.kind),
  }));

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {showEvents ? (
        <LiveSection title={t("Live events")}>
          <LiveViewerTrend events={status.events} />
          <SubTabs
            label={t("Event categories")}
            value={category}
            onValueChange={setCategory}
            controls={feedId}
            wrap
            items={[
              { value: "all", label: t("All"), count: counts.all },
              { value: "comments", label: t("Comments"), count: counts.comments },
              { value: "gifts", label: t("Gifts"), count: counts.gifts },
              { value: "engagement", label: t("Engagement"), count: counts.engagement },
              { value: "audience", label: t("Audience"), count: counts.audience },
            ]}
          />
          <div id={feedId} className="min-w-0">
            {status.events.length === 0 ? (
              <EmptyState size="inline" context="list" title={t("No live events yet")} />
            ) : timelineEvents.length === 0 ? (
              <EmptyState
                size="inline"
                context="list"
                kind="filtered"
                title={t("No matching live events")}
                onReset={() => setCategory("all")}
                resetLabel={t("Reset")}
              />
            ) : (
              <Timeline label={t("Live events")} headingLevel={4} events={timelineEvents} />
            )}
          </div>
        </LiveSection>
      ) : null}
      {showReport ? (
        <LiveSection sectionRef={reportRef} title={t("Session report")}>
          {report.error ? (
            <InlineError
              details={report.error.message}
              retry={{
                onRetry: () => {
                  void report.refetch().catch(() => undefined);
                },
                pending: report.isFetching,
              }}
            >
              {t("Could not load the session report")}
            </InlineError>
          ) : null}
          {report.data ? (
            <LiveStreamReportDetails report={report.data} />
          ) : report.isPending ? (
            <SkeletonList
              rows={4}
              lines={1}
              trailing="text"
              density="compact"
              label={t("Loading…")}
            />
          ) : !report.isError && snapshotHasActivity ? (
            <LiveSessionTotalsDetails
              totals={status.snapshot.totals}
              topGifters={status.snapshot.topGifters}
            />
          ) : null}
        </LiveSection>
      ) : null}
    </div>
  );
}

function LiveStreamReportDetails({ report }: { report: LiveStreamReport }) {
  const t = useT();
  const { formatDate } = useFormat();
  return (
    <>
      <Text size="caption" tone="secondary">
        {report.platform === "demo" ? t("Demo session") : `@${report.channel}`}
      </Text>
      <DescriptionList size="sm">
        <DescriptionItem term={t("Started")}>
          {formatDate(report.startedAt, { dateStyle: "medium", timeStyle: "short" })}
        </DescriptionItem>
        {report.endedAt ? (
          <DescriptionItem term={t("Ended")}>
            {formatDate(report.endedAt, { dateStyle: "medium", timeStyle: "short" })}
          </DescriptionItem>
        ) : null}
      </DescriptionList>
      <LiveSessionTotalsDetails totals={report.totals} topGifters={report.topGifters} />
    </>
  );
}

function LiveSessionTotalsDetails({
  totals,
  topGifters,
}: {
  totals: LiveStreamReport["totals"];
  topGifters: LiveStreamReport["topGifters"];
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  return (
    <>
      <DescriptionList size="sm" columns={2}>
        <DescriptionItem term={t("Comments")}>{formatNumber(totals.comments)}</DescriptionItem>
        <DescriptionItem term={t("Gifts")}>{formatNumber(totals.gifts)}</DescriptionItem>
        <DescriptionItem term={t("Diamonds")}>{formatNumber(totals.diamonds)}</DescriptionItem>
        <DescriptionItem term={t("Likes")}>{formatNumber(totals.likes)}</DescriptionItem>
        <DescriptionItem term={t("Follows")}>{formatNumber(totals.follows)}</DescriptionItem>
        <DescriptionItem term={t("Peak viewers")}>
          {formatNumber(totals.peakViewers)}
        </DescriptionItem>
      </DescriptionList>
      {topGifters.length > 0 ? (
        <>
          <SectionLabel as="h4">{t("Top gifters")}</SectionLabel>
          <DescriptionList size="sm">
            {topGifters.map((gifter) => (
              <DescriptionItem key={gifter.id} term={gifter.name} truncate>
                {t("{p0} diamonds", { p0: formatNumber(gifter.diamonds) })}
              </DescriptionItem>
            ))}
          </DescriptionList>
        </>
      ) : null}
    </>
  );
}
