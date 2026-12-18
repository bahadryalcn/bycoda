import { useRef, useState } from "react";
import { t } from "../../../../shared/i18n";
import { CollectionFooter } from "../../../../shared/ui/ContinuousList";
import { Heading } from "../../../../shared/ui/Heading";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { socialQueryScope } from "../../model/socialQuery";
import { NeedsHumanList } from "../browser/NeedsHumanList";
import type { SocialScreenProps } from "../shell/screens";
import { AccountRequestList } from "./AccountRequestList";
import { ActivityFeed } from "./ActivityFeed";
import { AiSetupCard } from "./AiSetupCard";
import { CommandInput } from "./CommandInput";
import { isModelRequired } from "./commandModel";
import { OverviewAccountsCard } from "./OverviewAccountsCard";
import { groupNextPosts, sortOverviewAccounts, unhealthyAccountCount } from "./overviewModel";
import { OverviewNextPosts } from "./OverviewNextPosts";
import { PlanSteps } from "./PlanSteps";
import { ReportPanel } from "./ReportPanel";
import { SnapchatInsights } from "./SnapchatInsights";
import { SummaryCards } from "./SummaryCards";
import { useCommandScreen } from "./useCommandScreen";
import { useCommandTarget } from "./useCommandTarget";
import { useOverviewData } from "./useOverviewData";
import { WaitingForYou } from "./WaitingForYou";
import "./command.css";

/**
 * Control Room (Overview): ask AI for a plan, check four clickable KPIs, scan upcoming scheduled
 * posts and live activity in the main column, and track what waits for you, account health, and
 * reports on the side. The global AI stop lives in the shell bar, so it is not repeated here.
 */
export function CommandScreen({
  client,
  machineId,
  projectId,
  shellState,
  active,
  target,
  onNavigate,
}: SocialScreenProps) {
  const hostDisabled = !active || !shellState.hostOnline || shellState.unreachable;
  const state = useCommandScreen(client, projectId, active);
  const overview = useOverviewData(client, projectId, active, hostDisabled);
  const navigation = useCommandTarget(target, active, state.text, state.setText, state.scopeKey);
  const modelRequired = isModelRequired(state.error);
  const [humanCount, setHumanCount] = useState(0);
  const [requestCount, setRequestCount] = useState(0);
  const waitingRef = useRef<HTMLElement>(null);

  const approvalCount = (state.actions ?? []).filter((item) => item.status === "queued").length;
  const waitingTotal = approvalCount + humanCount + requestCount;
  const accountRows = sortOverviewAccounts({
    accounts: overview.accounts,
    capabilities: overview.capabilities,
    needsHumanAccountIds: overview.needsHumanAccountIds,
    needsHumanUnavailableAsHealthy: overview.needsHumanUnavailableAsHealthy,
  });
  const unhealthyCount = unhealthyAccountCount(accountRows);
  const nextPosts = groupNextPosts({
    jobs: overview.scheduledJobs,
    campaigns: overview.scheduledCampaigns,
    accounts: overview.accounts,
  });
  const attentionCount = waitingTotal + unhealthyCount;

  const hasSummaryActivity =
    !!state.summary &&
    state.summary.sentToday +
      state.summary.pending +
      state.summary.newPeople +
      state.summary.replyRate >
      0;
  const showSummary =
    hasSummaryActivity ||
    overview.accounts.length > 0 ||
    nextPosts.length > 0 ||
    (overview.unreadCount ?? 0) > 0 ||
    attentionCount > 0;

  const openAttention = () => {
    if (unhealthyCount > 0 && waitingTotal === 0) {
      onNavigate("accounts", { filter: "attention" });
      return;
    }
    waitingRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  };

  return (
    <div className="command-screen">
      <div className="command-top">
        {navigation.prompt ? (
          <InlineMessage
            tone="neutral"
            action={{
              label: t("Add to request"),
              disabled:
                state.text.length + navigation.prompt.length + (state.text.trim() ? 2 : 0) > 2000,
              onClick: navigation.apply,
            }}
            secondaryAction={{ label: t("Dismiss"), onClick: navigation.dismiss }}
          >
            {navigation.prompt}
          </InlineMessage>
        ) : null}
        <CommandInput
          text={state.text}
          busy={state.busy === "plan"}
          disabled={!!state.busy && state.busy !== "plan"}
          onChange={state.setText}
          onSubmit={state.submit}
        />
      </div>
      {modelRequired ? (
        <AiSetupCard
          key={state.scopeKey}
          busy={state.busy === "model"}
          disabled={!!state.busy && state.busy !== "model"}
          error={state.modelError}
          onSave={state.saveModel}
        />
      ) : null}
      {state.error && !modelRequired ? (
        <InlineError details={state.error}>
          {t("The request could not be completed. Try again.")}
        </InlineError>
      ) : null}
      {overview.accountsError !== undefined ? (
        <InlineError
          details={overview.accountsError}
          retry={{
            onRetry: overview.refresh,
            pending: overview.accountsLoading,
            disabled: hostDisabled,
          }}
        >
          {t("Could not read the accounts. Try again.")}
        </InlineError>
      ) : null}
      {showSummary ? (
        <SummaryCards
          summary={state.summary}
          scheduledCount={overview.scheduledLoaded ? nextPosts.length : undefined}
          unreadCount={overview.unreadCount}
          unreadHasMore={overview.unreadHasMore}
          attentionCount={attentionCount}
          onNavigate={onNavigate}
          onOpenAttention={openAttention}
        />
      ) : null}
      <div className="command-layout">
        <div className="command-main gap-4">
          {state.plan ? (
            <PlanSteps
              plan={state.plan}
              results={state.results}
              approved={state.approved}
              busy={state.busy === "run"}
              disabled={!!state.busy && state.busy !== "run"}
              onApprove={state.approve}
              onRun={state.runPlan}
            />
          ) : null}
          {overview.hasSnapshotApi && overview.scheduledLoaded ? (
            <OverviewNextPosts
              posts={nextPosts}
              loaded={overview.scheduledLoaded}
              onNavigate={onNavigate}
            />
          ) : null}
          <Surface variant="card" frame="card" radius="card" className="command-frame">
            <header className="command-frame-header">
              <Heading size="section">{t("Activity")}</Heading>
            </header>
            <div
              {...surfaceAttributes(
                { frame: "pane", edge: "block-start" },
                "command-frame-body command-activity-body",
              )}
            >
              <ActivityFeed items={state.actions} busy={!!state.busy} onUndo={state.undo} />
              <CollectionFooter
                hasMore={!!state.next}
                loading={state.loadingMore}
                error={state.moreError ?? state.activityError}
                onLoadMore={() => {
                  void state.loadMore().catch(() => undefined);
                }}
                onRetry={() => {
                  void (state.moreError ? state.loadMore() : state.refresh()).catch(
                    () => undefined,
                  );
                }}
              />
              <SnapchatInsights
                key={`${socialQueryScope(client)[1]}:${projectId ?? ""}`}
                client={client}
                projectId={projectId}
                active={active}
                disabled={hostDisabled}
                shared={{
                  snapshot: overview.accountsSnapshot,
                  failure: undefined,
                  loading: false,
                  onRetry: overview.refresh,
                }}
              />
            </div>
          </Surface>
        </div>
        <aside className="command-side gap-4">
          <WaitingForYou
            panelRef={waitingRef}
            approvalCount={approvalCount}
            humanCount={humanCount + requestCount}
          >
            <AccountRequestList
              client={client}
              active={active}
              onNavigate={onNavigate}
              onCountChange={setRequestCount}
            />
            <NeedsHumanList
              quietWhenEmpty={requestCount > 0}
              client={client}
              machineId={machineId}
              active={active}
              onCountChange={setHumanCount}
            />
          </WaitingForYou>
          {overview.hasSnapshotApi &&
          (overview.accountsLoaded || overview.accountsError === undefined) ? (
            <OverviewAccountsCard
              rows={accountRows}
              loaded={overview.accountsLoaded}
              loading={overview.accountsLoading}
              disabled={hostDisabled}
              onRetry={overview.refresh}
              onNavigate={onNavigate}
            />
          ) : null}
          <ReportPanel
            key={state.scopeKey}
            report={state.report}
            busy={state.busy === "report"}
            disabled={!!state.busy && state.busy !== "report"}
            onLoad={state.loadReport}
          />
        </aside>
      </div>
    </div>
  );
}
