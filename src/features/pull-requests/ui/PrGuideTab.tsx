import { useMemo, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import type {
  PullRequestRef,
  ReviewGuide,
} from "../../../shared/model/host-contracts/pull-requests";
import { Alert } from "../../../shared/ui/Alert";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { FailureState } from "../../../shared/ui/FailureState";
import { InlineError } from "../../../shared/ui/InlineError";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { Text } from "../../../shared/ui/Text";
import { Timestamp } from "../../../shared/ui/Timestamp";
import { requestAddToChat } from "../../sessions/public/quoteDraft";
import { modelDisplayName } from "../../sessions/public/modelDisplayName";
import { openSettingsSection } from "../../settings/public/settingsLink";
import { parsePrPatch } from "../../source-control/public/prDiff";
import { usePullRequestDiff } from "../hooks/usePullRequestDiff";
import {
  effectiveGuideSettings,
  useReviewGuide,
  useReviewGuideSettings,
  useWriteReviewGuide,
} from "../hooks/useReviewGuide";
import { guideTabView, markSeen, type GuideBanner } from "../model/guideView";
import { pullRequestErrorMessage } from "../model/prErrors";
import { pullRequestRefKey } from "../model/pullRequestClient";
import { PrGuideRail } from "./PrGuideRail";
import { PrGuideStop } from "./PrGuideStop";

type Props = {
  cwd: string;
  pullRequest: PullRequestRef;
  /** The head the panel shows; a write for it fails when the pull request moved meanwhile. */
  headSha?: string;
};

/**
 * The Guide tab: a tour of the change written by an agent on the Host. Without a guide it offers
 * to write one, shows the run while it reads the change, or why it failed; a written guide is a
 * rail of stops beside the current stop. Guides follow the Host's review guide settings.
 */
export function PrGuideTab({ cwd, pullRequest, headSha }: Props) {
  const t = useT();
  const settings = useReviewGuideSettings(cwd).data;
  const guide = useReviewGuide(cwd, pullRequest);
  const write = useWriteReviewGuide();
  const enabled =
    settings?.supported === true ? effectiveGuideSettings(settings).enabled : undefined;
  const start = () => write.mutate({ cwd, ref: pullRequest, ...(headSha ? { headSha } : {}) });
  const writeError = write.error ? pullRequestErrorMessage(write.error, t) : null;
  const settingsAction = {
    label: t("Open settings"),
    onClick: () => openSettingsSection("integrations"),
  };
  const turnedOff = enabled === false;
  const offReason = t("Turn on review guides in Settings first.");

  let body;
  if (guide.isPending && !guide.isError) {
    body = (
      <SkeletonList
        rows={4}
        lines={2}
        leading="icon"
        seed={1}
        className="p-4"
        label={t("Loading…")}
      />
    );
  } else if (!guide.data) {
    body = (
      <FailureState
        context="panel"
        illustration={false}
        title={t("Could not load the review guide.")}
        error={pullRequestErrorMessage(guide.error, t)}
        onRetry={() => guide.refetch()}
      />
    );
  } else {
    const view = guideTabView(guide.data);
    if (view.kind === "tour") {
      body = (
        <GuideTour
          key={`${view.guide.headSha}:${view.guide.generatedAt}`}
          cwd={cwd}
          pullRequest={pullRequest}
          guide={view.guide}
          banner={
            <GuideBannerAlert
              banner={view.banner}
              pending={write.isPending}
              disabledReason={turnedOff ? offReason : undefined}
              onRewrite={start}
            />
          }
        />
      );
    } else if (view.kind === "running") {
      body = (
        <EmptyState
          kind="empty"
          context="panel"
          illustration={false}
          title={t("Writing the review guide")}
          description={t(
            "An agent is reading the changes. A large pull request takes a few minutes. You can keep working; you will get a notice when the guide is ready.",
          )}
          action={{ label: t("Reading the changes…"), onClick: () => {}, pending: true }}
        />
      );
    } else if (view.kind === "failed") {
      body = (
        <FailureState
          context="panel"
          illustration={false}
          title={t("Could not write the review guide")}
          description={t("The agent stopped before the guide was finished.")}
          error={view.detail}
          onRetry={turnedOff ? undefined : start}
          retrying={write.isPending}
          action={turnedOff ? settingsAction : undefined}
        />
      );
    } else if (turnedOff) {
      body = (
        <EmptyState
          kind="empty"
          context="panel"
          illustration={false}
          title={t("Review guides are off")}
          description={t(
            "Turn them on in Settings > Services > GitHub to let an agent write a tour of this pull request.",
          )}
          action={settingsAction}
        />
      );
    } else {
      body = (
        <EmptyState
          kind="empty"
          context="panel"
          illustration={false}
          title={t("No review guide yet")}
          description={t(
            "A guide walks through the change one stop at a time, in reading order, and points out the decisions only a maintainer can make.",
          )}
          action={{
            label: write.isPending ? t("Reading the changes…") : t("Write guide"),
            onClick: start,
            variant: "primary",
            pending: write.isPending,
          }}
        />
      );
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-pr-guide>
      {writeError ? (
        <InlineError details={writeError}>{t("Could not start the review guide.")}</InlineError>
      ) : null}
      {body}
    </div>
  );
}

function GuideBannerAlert({
  banner,
  pending,
  disabledReason,
  onRewrite,
}: {
  banner: GuideBanner | null;
  pending: boolean;
  disabledReason?: string;
  onRewrite: () => void;
}) {
  const t = useT();
  if (!banner) return null;
  const rewrite = {
    label: t("Rewrite"),
    onClick: onRewrite,
    pending,
    disabled: !!disabledReason,
    disabledReason,
  };
  if (banner.kind === "running")
    return (
      <Alert tone="info" title={t("Rewriting the guide for the latest push…")}>
        <p>{t("This guide stays readable until the new one is ready.")}</p>
      </Alert>
    );
  if (banner.kind === "failed")
    return (
      <ErrorNotice
        variant="banner"
        title={t("Could not rewrite the review guide")}
        action={{ ...rewrite, label: t("Try again") }}
        detail={banner.detail}
      />
    );
  return (
    <Alert tone="warning" title={t("Written before the latest push")} action={rewrite}>
      <p>
        {t("The pull request changed after this guide was written; some stops may be out of date.")}
      </p>
    </Alert>
  );
}

type TourState = { current: number; seen: number[] };

function GuideTour({
  cwd,
  pullRequest,
  guide,
  banner,
}: {
  cwd: string;
  pullRequest: PullRequestRef;
  guide: ReviewGuide;
  banner: ReactNode;
}) {
  const t = useT();
  const total = guide.stops.length;
  const [tour, setTour] = useRetainedState<TourState>(
    `pullRequests:guide:${cwd}:${pullRequestRefKey(pullRequest)}:${guide.headSha}:${guide.generatedAt}`,
    { current: 0, seen: total ? [0] : [] },
    "view",
  );
  const diff = usePullRequestDiff(cwd, pullRequest).data;
  const files = useMemo(() => (diff ? parsePrPatch(diff.patch) : undefined), [diff]);
  const current = Math.min(tour.current, Math.max(0, total - 1));
  const select = (index: number) =>
    setTour((state) => ({ current: index, seen: markSeen(state.seen, index, total) }));
  const stop = guide.stops[current];
  const ask = (question: string) =>
    requestAddToChat(
      t("About {p0}, review guide stop “{p1}”: {p2}", {
        p0: `${pullRequest.repo}#${pullRequest.number}`,
        p1: stop?.title ?? "",
        p2: question,
      }),
      "plain",
    );

  return (
    <div className="@container/guide flex min-w-0 flex-col gap-3" data-pr-guide-tour>
      {banner}
      <Text size="caption" tone="secondary">
        {t("Written with {p0}", { p0: modelDisplayName(guide.model.model, guide.model.harness) })}
        {/* A no-break space keeps the separator off the start of a wrapped line. */}
        &nbsp;· <Timestamp value={guide.generatedAt} />
      </Text>
      {stop ? (
        <div className="grid min-w-0 gap-4 @min-[40rem]/guide:grid-cols-[12rem_minmax(0,1fr)]">
          <div className="min-w-0 @min-[40rem]/guide:sticky @min-[40rem]/guide:top-0 @min-[40rem]/guide:self-start">
            <PrGuideRail stops={guide.stops} current={current} seen={tour.seen} onSelect={select} />
          </div>
          <PrGuideStop
            stop={stop}
            index={current}
            total={total}
            files={files}
            onAsk={ask}
            onSelect={select}
          />
        </div>
      ) : (
        <EmptyState size="inline" kind="empty" description={t("This guide has no stops.")} />
      )}
    </div>
  );
}
