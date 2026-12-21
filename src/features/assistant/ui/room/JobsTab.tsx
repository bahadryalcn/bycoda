import { useContext, useState } from "react";
import { Play, CheckList, Square, Trash2, ListBullet } from "../../../../shared/ui/icons";
import { Text } from "../../../../shared/ui/Text";
import { errorText } from "../../../../shared/lib/errors";
import type { AssistantSnapshot } from "../../../../shared/model/host-contracts/assistant";
import { formatNumber, t } from "../../../../shared/i18n";
import { useMinuteNow } from "../../../../shared/hooks/useMinuteNow";
import { isImeComposition } from "../../../../shared/lib/keyboard";
import { Button } from "../../../../shared/ui/Button";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { SegmentedControl } from "../../../../shared/ui/SegmentedControl";
import { PromptField } from "../../../../shared/ui/PromptField";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { openWorkBoardAt } from "../../../tasks/public/workBoard";
import { JobDiscussion } from "./JobDiscussion";
import { assistantJobProjectIds, assistantJobVisible } from "../../model/assistantJobs";
import styles from "./Jobs.module.css";
import { finished, matches } from "./assistantRoomHelpers";
import { useAssistantRoom } from "./assistantRoomContext";
import { matchesAssistantJobFilter } from "./todayGlanceData";
import { TodayJobFilterContext, type TodayJobFilter } from "./TodayGlance";
import { JobRow } from "./JobRow";

export type { TodayJobFilter };

/** Today shows this many jobs by default; expanding or opening the Work board shows the rest. */
const TODAY_JOB_LIMIT = 3;

/** Today's jobs: the active ones, inline status filter, the written brief and the job discussion. */
export function JobsTab({
  snapshot,
  statusFilter: controlledFilter,
  onStatusFilter: controlledOnStatusFilter,
}: {
  snapshot: AssistantSnapshot;
  statusFilter?: TodayJobFilter;
  onStatusFilter?: (next: TodayJobFilter) => void;
}) {
  const room = useAssistantRoom();
  const filterContext = useContext(TodayJobFilterContext);
  const [localFilter, setLocalFilter] = useState<TodayJobFilter>("all");
  const [expanded, setExpanded] = useState(false);
  const [discussing, setDiscussing] = useState(false);
  const now = useMinuteNow();
  const dayStart = new Date(now).setHours(0, 0, 0, 0);

  const {
    environmentId,
    privacy,
    canSeeProject,
    identity,
    query,
    setQuery,
    filter,
    setFilter,
    setJobEdit,
    pending,
    error,
    selected,
    setSelected,
    setDetail,
    jobText,
    setJobText,
    jobReview,
    prepareJobReview,
    openJobReview,
    submitJobs,
    jobDraftVisible,
    props,
    control,
    reviewJobTasks,
    bulk,
    visibleSelectedCount,
    allJobs,
    projectName,
    errorFor,
  } = room;

  const statusFilter = controlledFilter ?? filterContext?.statusFilter ?? localFilter;
  const setStatusFilter = (next: TodayJobFilter) => {
    setExpanded(false);
    if (controlledOnStatusFilter) controlledOnStatusFilter(next);
    else if (filterContext) filterContext.onStatusFilter(next);
    else setLocalFilter(next);
  };

  const confirmJobs = snapshot.profile.confirmJobs === true;
  const canStart =
    jobDraftVisible &&
    jobText.trim().length > 0 &&
    !pending &&
    (snapshot.capabilities.jobs ||
      snapshot.capabilities.quickNotes ||
      snapshot.capabilities.quickAutomations);
  const startReason = pending
    ? t("Wait for the current action to finish.")
    : !jobDraftVisible
      ? t("The project for this job is not visible.")
      : !jobText.trim()
        ? t("Describe the job first.")
        : t("Jobs are not available on this computer.");
  function start() {
    if (!canStart) return;
    const prepared = prepareJobReview(jobText);
    if (confirmJobs) openJobReview(prepared);
    else
      submitJobs(prepared).catch((error: unknown) =>
        room.setError({ key: "jobs.create", text: errorText(error) }),
      );
  }

  const doneTodayJobs = snapshot.jobs.filter(
    (job) =>
      assistantJobVisible(job, canSeeProject) &&
      matches(query, job.title, job.request, job.summary) &&
      matchesAssistantJobFilter(job, "doneToday", dayStart),
  );
  const filteredJobs =
    statusFilter === "all"
      ? allJobs
      : statusFilter === "done"
        ? doneTodayJobs
        : allJobs.filter((job) => matchesAssistantJobFilter(job, statusFilter, dayStart));
  const overflowCount = Math.max(0, filteredJobs.length - TODAY_JOB_LIMIT);
  const todayJobs = expanded ? filteredJobs : filteredJobs.slice(0, TODAY_JOB_LIMIT);
  const showFilterBar = allJobs.length > 0 || doneTodayJobs.length > 0 || statusFilter !== "all";
  const filtered = Boolean(query || filter || statusFilter !== "all");

  const discuss = (
    <Button
      size="sm"
      variant="primary"
      aria-expanded={discussing}
      onClick={() => setDiscussing((open) => !open)}
    >
      {t("Discuss a job")}
    </Button>
  );

  const brief = (
    <Disclosure summary={t("Use a written brief")}>
      <PromptField
        label={t("Give {p0} a job", { p0: identity.name })}
        frameClassName={styles.composer}
        value={jobDraftVisible ? jobText : ""}
        disabled={!jobDraftVisible}
        minRows={1}
        maxRows={4}
        maxLength={16000}
        placeholder={t("Give {p0} a job", { p0: identity.name })}
        onChange={(event) => setJobText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || isImeComposition(event.nativeEvent))
            return;
          event.preventDefault();
          start();
        }}
        toolbarTrailing={
          <Button
            startIcon={
              confirmJobs ? <CheckList className="icon-sm" /> : <Play className="icon-sm" />
            }
            variant="primary"
            disabled={!canStart}
            disabledReason={startReason}
            loading={pending?.key === "jobs.create"}
            onClick={start}
          >
            {confirmJobs ? t("Review jobs") : t("Start")}
          </Button>
        }
      />
    </Disclosure>
  );

  return (
    <section className={styles.section}>
      {!jobDraftVisible && (
        <Text as="p" size="caption" tone="secondary" leading="inherit" className={styles.notice}>
          {t("The selected project is no longer visible.")}
        </Text>
      )}
      {!snapshot.capabilities.jobs && (
        <Text as="p" size="caption" tone="secondary" leading="inherit" className={styles.notice}>
          {t("Job execution is unavailable on this Host.")}
        </Text>
      )}
      {!jobReview && errorFor("jobs.create")}
      <div className={styles.listHead}>
        <SectionLabel
          as="h2"
          actions={
            <>
              {allJobs.length > 0 && (
                <Button
                  variant="link"
                  startIcon={<ListBullet className="icon-sm" />}
                  onClick={() => openWorkBoardAt({ source: "assistant" })}
                >
                  {t("View all")}
                </Button>
              )}
              {(allJobs.length > 0 || filteredJobs.length > 0 || discussing) && discuss}
            </>
          }
        >
          {t("Active jobs")}
        </SectionLabel>
        {visibleSelectedCount > 0 && (
          <div className={styles.bulk}>
            <Text size="caption" tone="secondary" leading="inherit">
              {t("{p0} selected", { p0: visibleSelectedCount })}
            </Text>
            <Button
              size="sm"
              startIcon={<Square className="icon-sm" />}
              disabled={Boolean(pending)}
              disabledReason={t("Wait for the current action to finish.")}
              onClick={() => bulk("stop")}
            >
              {t("Stop")}
            </Button>
            <Button
              size="sm"
              disabled={Boolean(pending)}
              disabledReason={t("Wait for the current action to finish.")}
              startIcon={<Trash2 className="icon-sm" />}
              tone="danger"
              onClick={() => bulk("delete")}
            >
              {t("Delete")}
            </Button>
          </div>
        )}
      </div>
      {discussing && <JobDiscussion />}
      {brief}
      {showFilterBar && (
        <div className={styles.filterBar}>
          <SegmentedControl
            size="sm"
            label={t("Filter jobs")}
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as TodayJobFilter)}
            options={[
              { value: "all", label: t("All") },
              { value: "waiting", label: t("Waiting") },
              { value: "working", label: t("Working") },
              { value: "done", label: t("Done") },
            ]}
          />
        </div>
      )}
      {todayJobs.length ? (
        <>
          <div className={styles.list} data-selection={visibleSelectedCount > 0 || undefined}>
            {todayJobs.map((job) => (
              <JobRow
                key={job.id}
                job={job}
                projectName={assistantJobProjectIds(job).map(projectName).join(" · ")}
                selected={selected.has(job.id)}
                selectionMode={visibleSelectedCount > 0}
                busy={pending?.key === job.id}
                pending={Boolean(pending)}
                notice={error?.key === job.id ? error.text : ""}
                onEdit={
                  job.kind !== "quick" && !finished(job) && environmentId
                    ? (mode) => setJobEdit({ job, mode, environmentId, scopeKey: privacy.key })
                    : undefined
                }
                onSelect={(checked) =>
                  setSelected((current) => {
                    const next = new Set(current);
                    if (checked) next.add(job.id);
                    else next.delete(job.id);
                    return next;
                  })
                }
                onDetails={() => setDetail(job.id)}
                onControl={(action) => control(job, action)}
                onReviewTasks={props.onReviewJobTasks ? () => reviewJobTasks(job) : undefined}
              />
            ))}
          </div>
          {overflowCount > 0 && (
            <div className={styles.listFooter}>
              <Button variant="ghost" size="sm" onClick={() => setExpanded((open) => !open)}>
                {expanded
                  ? t("Show less")
                  : t("Show more ({p0})", { p0: formatNumber(overflowCount) })}
              </Button>
            </div>
          )}
        </>
      ) : (
        <EmptyState
          context="panel"
          kind={filtered ? "filtered" : "empty"}
          title={filtered ? t("No matching jobs") : t("No jobs yet")}
          illustration={filtered ? "search-empty" : "no-tasks"}
          description={
            filtered
              ? t("Try a different search or clear the filters.")
              : t("Jobs you start with the assistant appear here with their progress.")
          }
          resetLabel={t("Reset")}
          onReset={
            filtered
              ? () => {
                  setQuery("");
                  setFilter("");
                  setStatusFilter("all");
                }
              : undefined
          }
          action={
            !filtered && !discussing
              ? { label: t("Discuss a job"), onClick: () => setDiscussing(true) }
              : undefined
          }
        />
      )}
      {errorFor("bulk")}
    </section>
  );
}
