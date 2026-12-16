import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { CollectionFooter } from "../../../../shared/ui/ContinuousList";
import type { SocialScreenProps } from "../shell/screens";
import { NeedsHumanList } from "../browser/NeedsHumanList";
import { AccountRequestList } from "./AccountRequestList";
import { ActivityFeed } from "./ActivityFeed";
import { AiSetupCard } from "./AiSetupCard";
import { CommandInput } from "./CommandInput";
import { isModelRequired } from "./commandModel";
import { PlanSteps } from "./PlanSteps";
import { Surface } from "../../../../shared/ui/Surface";
import { ReportPanel } from "./ReportPanel";
import { SummaryCards } from "./SummaryCards";
import { useCommandScreen } from "./useCommandScreen";
import { useCommandTarget } from "./useCommandTarget";
import { WaitingForYou } from "./WaitingForYou";
import { SnapchatInsights } from "./SnapchatInsights";
import { socialQueryScope } from "../../model/socialQuery";
import "./command.css";

/**
 * Command: one sentence in, a visible plan out, the live activity below, and the owner's queue
 * on the side. The global AI stop lives in the shell bar, so it is not repeated here.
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
  const state = useCommandScreen(client, projectId, active);
  const navigation = useCommandTarget(target, active, state.text, state.setText, state.scopeKey);
  const modelRequired = isModelRequired(state.error);
  const [humanCount, setHumanCount] = useState(0);
  const [requestCount, setRequestCount] = useState(0);
  const approvalCount = (state.actions ?? []).filter((item) => item.status === "queued").length;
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
      {/* Four empty tiles say nothing, so the row appears once there is something to count. */}
      {state.summary &&
      state.summary.sentToday +
        state.summary.pending +
        state.summary.newPeople +
        state.summary.replyRate >
        0 ? (
        <SummaryCards summary={state.summary} />
      ) : null}
      <div className="command-layout">
        <Surface variant="card" frame="card" radius="card" className="command-main gap-4">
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
          <ActivityFeed items={state.actions} busy={!!state.busy} onUndo={state.undo} />
          <CollectionFooter
            hasMore={!!state.next}
            loading={state.loadingMore}
            error={state.moreError ?? state.activityError}
            onLoadMore={() => {
              void state.loadMore().catch(() => undefined);
            }}
            onRetry={() => {
              void (state.moreError ? state.loadMore() : state.refresh()).catch(() => undefined);
            }}
          />
          <SnapchatInsights
            key={`${socialQueryScope(client)[1]}:${projectId ?? ""}`}
            client={client}
            projectId={projectId}
            active={active}
            disabled={!active || !shellState.hostOnline || shellState.unreachable}
          />
        </Surface>
        <aside className="command-side gap-4">
          <WaitingForYou approvalCount={approvalCount} humanCount={humanCount + requestCount}>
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
