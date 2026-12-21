import { useState, type ReactNode } from "react";
import { errorText } from "../../../../shared/lib/errors";
import { Surface } from "../../../../shared/ui/Surface";
import type { AssistantSnapshot } from "../../../../shared/model/host-contracts/assistant";
import { AssistantBriefingCard } from "../AssistantBriefingCard";
import { assistantJobVisible } from "../../model/assistantJobs";
import { ownerQuestionVisible } from "../../model/assistantOwnerQuestions";
import { AssistantOwnerQuestions } from "../AssistantOwnerQuestions";
import { useAssistantRoom } from "./assistantRoomContext";
import {
  TodayGlanceCharts,
  TodayJobFilterContext,
  TodayKpiRow,
  type TodayJobFilter,
} from "./TodayGlance";
import { TodayNotes } from "./TodayNotes";
import { TodaySessionsCard } from "./TodaySessionsCard";
import styles from "./TodayTab.module.css";

/** Today's Control Room: owner questions, briefing, top KPI strip, jobs workspace and live overview. */
export function TodayTab({ snapshot, jobs }: { snapshot: AssistantSnapshot; jobs?: ReactNode }) {
  const room = useAssistantRoom();
  const [statusFilter, setStatusFilter] = useState<TodayJobFilter>("all");
  const {
    environmentId,
    assistantRequest,
    privacy,
    canSeeProject,
    canReadBriefing,
    setView,
    setSetup,
    setSettings,
    canonicalSnapshot,
    refresh,
    onOpenSession,
    projectName,
    props,
  } = room;

  const visibleJobs = snapshot.jobs.filter((job) => assistantJobVisible(job, canSeeProject));
  const hiddenJobIds = new Set(
    snapshot.jobs.filter((job) => !visibleJobs.includes(job)).map((job) => job.id),
  );
  const visibleActivity = snapshot.activity.filter(
    (entry) => !entry.jobId || !hiddenJobIds.has(entry.jobId),
  );
  const visibleProjectIds = [...privacy.projectIds];
  const pendingQuestions = environmentId
    ? (canonicalSnapshot?.ownerQuestions ?? []).filter(
        (question) =>
          ownerQuestionVisible(question, visibleProjectIds) &&
          (question.status === "open" || question.status === "snoozed"),
      ).length
    : 0;

  return (
    <TodayJobFilterContext.Provider value={{ statusFilter, onStatusFilter: setStatusFilter }}>
      {environmentId && (
        <AssistantOwnerQuestions
          questions={canonicalSnapshot?.ownerQuestions ?? []}
          environmentId={environmentId}
          visibleProjectIds={visibleProjectIds}
          request={assistantRequest}
          onChanged={() => {
            refresh().catch((error: unknown) =>
              room.setError({ key: "refresh", text: errorText(error) }),
            );
          }}
        />
      )}
      {snapshot.briefing && (
        <AssistantBriefingCard
          snapshot={snapshot}
          environmentId={props.environmentId ?? environmentId}
          privacyKey={privacy.key}
          canSeeProject={canSeeProject}
          canReadBriefing={canReadBriefing}
          onDismiss={() =>
            assistantRequest({ op: "briefing.dismiss", id: snapshot.briefing!.id }).then(
              () => undefined,
            )
          }
          onOpenNotes={() => setView("Notes")}
          onOpenSession={props.onOpenSession}
          onOpenEpic={props.onOpenEpic}
          onSetupVoice={() => setSetup("voice")}
          onChooseLanguage={() => setSettings("personal")}
        />
      )}
      <TodayKpiRow
        jobs={visibleJobs}
        activity={visibleActivity}
        pendingQuestions={pendingQuestions}
        tokensToday={snapshot.usage.total}
        activeFilter={statusFilter}
        onSelectFilter={setStatusFilter}
        onOpenHistory={() => setView("History")}
      />
      <div className={styles.workspace}>
        {jobs && (
          <Surface variant="card" frame="card" radius="card" className={`${styles.work} gap-5`}>
            {jobs}
          </Surface>
        )}
        <Surface variant="card" frame="card" radius="card" className={`${styles.overview} gap-5`}>
          <TodaySessionsCard
            jobs={visibleJobs}
            environmentId={props.environmentId ?? environmentId}
            projectName={projectName}
            onOpenSession={onOpenSession}
            onOpenAll={() => setView("Sessions")}
          />
          <TodayGlanceCharts jobs={visibleJobs} activity={visibleActivity} />
          <TodayNotes snapshot={snapshot} onOpenNotes={() => setView("Notes")} />
        </Surface>
      </div>
    </TodayJobFilterContext.Provider>
  );
}
