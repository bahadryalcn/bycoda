import { useEffect, useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { FailureState } from "../../../../shared/ui/FailureState";
import { Heading } from "../../../../shared/ui/Heading";
import { Plus } from "../../../../shared/ui/icons";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { Surface } from "../../../../shared/ui/Surface";
import { buildNeedsYou, useDismissedReplyDrafts } from "../../model/socialAttention";
import { accountHealth, accountNeedsYou } from "../accounts/accountsModel";
import { ActivityHistory } from "../accounts/ActivityHistory";
import type { SocialScreenProps } from "../shell/screens";
import { useSocialSetup } from "../shell/SocialSetup";
import { NeedsYouList } from "./NeedsYouList";
import { groupNextPosts, parseOverviewTarget } from "./overviewModel";
import { OverviewNextPosts } from "./OverviewNextPosts";
import { useOverviewData } from "./useOverviewData";
import "./overview.css";

const OVERVIEW_ACTIVITY_PREVIEW = 5;

/**
 * Overview: what needs you right now, what goes out next, and what happened.
 * One AI entry lives in the shell's Ask AI chat; this screen carries one primary action
 * (Connect account at zero accounts, New post once setup has no open steps).
 */
export function OverviewScreen({
  client,
  machineId,
  projectId,
  shellState,
  setup,
  active,
  target,
  onNavigate,
  openChat,
  turnOnSending,
}: SocialScreenProps) {
  // While steps remain the card holds the screen's one filled button and its Connect action.
  const setupCard = useSocialSetup({ machineId, shellState, setup, turnOnSending, onNavigate });
  const hostDisabled = !active || !shellState.hostOnline || shellState.unreachable;
  const overview = useOverviewData(client, projectId, active, hostDisabled);
  const dismissedDraftIds = useDismissedReplyDrafts(client);
  const activityRef = useRef<HTMLElement>(null);
  const [seenTarget, setSeenTarget] = useState<unknown>();
  const [highlightJobId, setHighlightJobId] = useState<string>();
  const [fullActivity, setFullActivity] = useState(false);

  if (target !== seenTarget) {
    setSeenTarget(target);
    const parsed = parseOverviewTarget(target);
    setHighlightJobId(parsed.jobId);
    if (parsed.view === "activity" || parsed.jobId) setFullActivity(true);
  }

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Scroll to Activity once when a deep link asks for view: "activity" or a specific jobId.
  useEffect(() => {
    if (!active) return;
    const parsed = parseOverviewTarget(target);
    if (parsed.view === "activity" && !parsed.jobId) {
      activityRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [active, target, overview.accountsLoaded]);

  const now = overview.checkedAt;
  const knownAccounts = overview.accountsLoaded ? overview.accounts : undefined;
  const needsYou = buildNeedsYou({
    accounts: knownAccounts,
    capabilities: overview.capabilities,
    jobs: overview.historyJobs,
    drafts: overview.drafts,
    recoveryReady: overview.recoveryReady,
    currentReplyDraftIds: overview.currentReplyDraftIds,
    replyReplacements: overview.replyReplacements,
    contacts: overview.contacts,
    threads: overview.threads,
    projectId,
    dismissedDraftIds,
    needsHuman: overview.needsHuman,
    needsHumanKnown: overview.needsHumanKnown,
    accountRequests: overview.accountRequests,
    platformRequests: overview.platformRequests,
    checkAccount: (input) => {
      const health = accountHealth(input);
      return {
        needsYou: accountNeedsYou(input),
        status: health.status,
        text: health.text,
      };
    },
    now,
  });

  const nextPosts = groupNextPosts({
    jobs: overview.scheduledJobs,
    campaigns: overview.scheduledCampaigns,
    accounts: overview.accounts,
  });

  // Never show a false zero-account empty state while the first accounts read failed or is still loading.
  if (overview.hasSnapshotApi && overview.accountsError !== undefined && !overview.accountsLoaded) {
    return (
      <div className="overview-screen">
        <FailureState
          context="page"
          title={t("Could not read the accounts")}
          description={t("Try again to load your Social overview.")}
          error={overview.accountsError || undefined}
          onRetry={overview.refresh}
        />
        <NeedsYouList
          projectId={projectId}
          key={projectId ?? ""}
          client={client}
          items={needsYou.items}
          sourceErrors={overview.sourceErrors}
          disabled={hostDisabled}
          onRefresh={overview.refresh}
          onNavigate={onNavigate}
        />
      </div>
    );
  }

  if (
    overview.hasSnapshotApi &&
    !overview.accountsLoaded &&
    overview.accountsError === undefined &&
    !hostDisabled
  ) {
    return (
      <div className="overview-screen">
        <Skeleton
          delay={false}
          label={t("Loading overview…")}
          placeholder={<SkeletonList leading="icon" lines={2} rows={4} framed seed={5} />}
        />
      </div>
    );
  }

  const zeroAccounts =
    overview.hasSnapshotApi &&
    overview.accountsLoaded &&
    overview.accounts.length === 0 &&
    overview.accountsError === undefined;

  const activity = (
    <Surface
      ref={activityRef}
      as="section"
      variant="card"
      frame="card"
      radius="card"
      aria-label={t("Activity")}
    >
      <div className="overview-section">
        <header className="overview-section-header">
          <Heading size="section">{t("Activity")}</Heading>
          {fullActivity ? (
            <Button variant="link" size="sm" onClick={() => setFullActivity(false)}>
              {t("Show less")}
            </Button>
          ) : null}
        </header>
        <ActivityHistory
          client={client}
          accounts={knownAccounts}
          projectId={projectId}
          hostOnline={!hostDisabled}
          onNavigate={onNavigate}
          embedded
          highlightJobId={highlightJobId}
          highlightTarget={target}
          refreshSignal={overview.refreshTick}
          previewLimit={fullActivity ? undefined : OVERVIEW_ACTIVITY_PREVIEW}
          onShowAll={() => setFullActivity(true)}
          onChanged={overview.refresh}
        />
      </div>
    </Surface>
  );
  if (zeroAccounts) {
    return (
      <div className="overview-screen">
        {setupCard}
        <NeedsYouList
          projectId={projectId}
          key={projectId ?? ""}
          client={client}
          items={needsYou.items}
          sourceErrors={overview.sourceErrors}
          disabled={hostDisabled}
          onRefresh={overview.refresh}
          onNavigate={onNavigate}
        />
        {setupCard ? null : (
          <EmptyState
            context="page"
            title={t("No social accounts yet")}
            description={t("Connect an account to schedule posts, answer people, or let AI help.")}
            action={{
              label: t("Connect account"),
              disabled: hostDisabled,
              onClick: () => onNavigate("accounts", { connect: true }),
            }}
            secondaryAction={
              openChat
                ? {
                    label: t("Ask AI"),
                    onClick: () => openChat(),
                  }
                : undefined
            }
          />
        )}
        {activity}
      </div>
    );
  }

  const hasConnectedAccount = overview.accounts.some((account) => account.connected);
  const offlineReason = hostDisabled ? t("Host is offline.") : undefined;

  return (
    <div className="overview-screen">
      {setupCard}
      <div className="overview-toolbar">
        {hasConnectedAccount || !overview.accountsLoaded || setupCard ? (
          <Button
            variant={setupCard ? "secondary" : "primary"}
            size="sm"
            startIcon={<Plus className="icon-sm" aria-hidden />}
            disabled={hostDisabled}
            disabledReason={offlineReason}
            onClick={() => onNavigate("posts", { openNew: true })}
          >
            {t("New post")}
          </Button>
        ) : (
          <Button
            variant="primary"
            size="sm"
            disabled={hostDisabled}
            disabledReason={offlineReason}
            onClick={() => onNavigate("accounts", { connect: true })}
          >
            {t("Connect account")}
          </Button>
        )}
      </div>

      {overview.accountsError !== undefined ? (
        <InlineError
          details={overview.accountsError || undefined}
          retry={{
            onRetry: overview.refresh,
            pending: overview.accountsLoading,
            disabled: hostDisabled,
          }}
        >
          {t("Could not refresh the accounts. Showing the last known state.")}
        </InlineError>
      ) : null}

      <NeedsYouList
        projectId={projectId}
        key={projectId ?? ""}
        client={client}
        items={needsYou.items}
        more={overview.more}
        loadMore={overview.loadMore}
        sourceErrors={overview.sourceErrors}
        disabled={hostDisabled}
        onRefresh={overview.refresh}
        onNavigate={onNavigate}
      />

      {overview.hasSnapshotApi && overview.scheduledLoaded ? (
        <OverviewNextPosts
          more={overview.moreSchedule}
          loadMore={overview.loadMoreSchedule}
          posts={nextPosts}
          onNavigate={onNavigate}
        />
      ) : null}

      {activity}
    </div>
  );
}
