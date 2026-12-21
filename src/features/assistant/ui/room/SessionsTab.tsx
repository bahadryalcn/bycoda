import sessionStyles from "../AssistantSessions.module.css";
import type { AssistantSnapshot } from "../../../../shared/model/host-contracts/assistant";
import { formatNumber, t } from "../../../../shared/i18n";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { StatRow, StatTile } from "../../../../shared/ui/StatTile";
import { AssistantSessions, matchesSessionJobFilter } from "../AssistantSessions";
import { ManualSessionSupervision } from "../ManualSessionSupervision";
import { openWorkBoardAt } from "../../../tasks/public/workBoard";
import { useAssistantRoom } from "./assistantRoomContext";

export function SessionsTab({ snapshot }: { snapshot: AssistantSnapshot }) {
  const room = useAssistantRoom();
  const {
    environmentId,
    projects,
    view,
    setSettings,
    query,
    setQuery,
    filter,
    setFilter,
    manual,
    onOpenSession,
    props,
    projectName,
  } = room;

  const visibleProjectIds = new Set(
    projects.map((project) => project.id).filter((id): id is string => Boolean(id)),
  );
  const workingSessions = snapshot.jobs
    .filter((job) => matchesSessionJobFilter(job.status, "working"))
    .reduce((sum, job) => sum + job.sessionIds.length, 0);
  const waitingSessions = snapshot.jobs
    .filter((job) => job.status === "waiting")
    .reduce((sum, job) => sum + job.sessionIds.length, 0);
  const supervisedSessions = (manual.data?.grants ?? []).filter(
    (grant) => grant.active && visibleProjectIds.has(grant.source.projectId),
  ).length;
  const totalJobSessions = snapshot.jobs.reduce((sum, job) => sum + job.sessionIds.length, 0);

  return (
    <>
      {view === "Sessions" && (
        <div className={sessionStyles.layout}>
          <div className={sessionStyles.summary}>
            <StatRow label={t("Session overview")}>
              <StatTile
                label={t("Working")}
                value={formatNumber(workingSessions)}
                selected={filter === "working"}
                onOpen={() => setFilter(filter === "working" ? "" : "working")}
              />
              <StatTile
                label={t("Waiting")}
                value={formatNumber(waitingSessions)}
                selected={filter === "waiting"}
                onOpen={() => setFilter(filter === "waiting" ? "" : "waiting")}
              />
              <StatTile label={t("Supervised")} value={formatNumber(supervisedSessions)} />
              <StatTile
                label={t("Total sessions")}
                value={formatNumber(totalJobSessions)}
                selected={filter === ""}
                onOpen={() => setFilter("")}
              />
            </StatRow>
          </div>
          <ManualSessionSupervision
            key={environmentId ?? "unknown"}
            controller={manual}
            projects={projects}
            environmentId={environmentId}
            query={query}
            onSettings={() => setSettings("access")}
            onOpenSession={onOpenSession}
          />
          <AssistantSessions
            jobs={snapshot.jobs}
            query={query}
            filter={filter}
            environmentId={props.environmentId ?? environmentId}
            contextSettings={snapshot.profile}
            projectName={projectName}
            headerActions={
              totalJobSessions > 0 ? (
                <SegmentedControl
                  size="sm"
                  label={t("Filter sessions")}
                  value={filter}
                  onValueChange={setFilter}
                  options={[
                    { value: "", label: t("All") },
                    { value: "working", label: t("Working") },
                    { value: "waiting", label: t("Waiting") },
                    { value: "done", label: t("Done") },
                  ]}
                />
              ) : undefined
            }
            onOpenSession={onOpenSession}
            onJobs={() => openWorkBoardAt({ source: "assistant" })}
            onReset={() => {
              setQuery("");
              setFilter("");
            }}
          />
        </div>
      )}
    </>
  );
}
