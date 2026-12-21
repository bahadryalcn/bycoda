import { Code } from "../../../../shared/ui/Code";
import { Text } from "../../../../shared/ui/Text";
import { useState } from "react";
import type {
  AssistantJob,
  AssistantJobPriority,
  AssistantNote,
} from "../../../../shared/model/host-contracts/assistant";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { ClampText } from "../../../../shared/ui/ClampText";
import { CopyButton } from "../../../../shared/ui/CopyButton";
import { DescriptionItem, DescriptionList } from "../../../../shared/ui/DescriptionList";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { Badge } from "../../../../shared/ui/Badge";
import { ModalActions } from "../../../../shared/ui/Modal";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import { Sheet } from "../../../../shared/ui/Sheet";
import { Tab, TabList, TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import { InlineError } from "../../../../shared/ui/InlineError";
import { ExternalLink, Pause, Play, Square } from "../../../../shared/ui/icons";
import { assistantJobProjectIds, assistantJobVisible } from "../../model/assistantJobs";
import { AssistantQuickAutomationFields } from "../AssistantQuickAutomationFields";
import { captureAssistantHostRead } from "../../model/assistantHostRead";
import styles from "./Jobs.module.css";
import rootStyles from "../AssistantView.module.css";
import { finished, jobStatusLabel, jobStatusTone, type OwnerRequest } from "./assistantRoomHelpers";
import { useAssistantRoom } from "./assistantRoomContext";
import { JobDetailActivity } from "./JobDetailActivity";
import { JobDetailNotes } from "./JobDetailNotes";

const JOB_INSPECTOR_RESIZE = { min: 420, max: 820, defaultSize: 560 };

const priorityLabel = (priority: AssistantJobPriority) =>
  priority === "low" ? t("Low") : priority === "high" ? t("High") : t("Normal");

const priorityTone = (priority: AssistantJobPriority) =>
  priority === "high" ? ("warning" as const) : ("neutral" as const);

const sessionCountLabel = (count: number) =>
  count === 1 ? t("{p0} session", { p0: 1 }) : t("{p0} sessions", { p0: count });

/** Job details as a resizable end inspector sheet: header actions, status strip, summary, Activity and Notes. */
export function JobDetailDialog() {
  const room = useAssistantRoom();
  const { snapshot, setDetail, openJob, jobEdit, confirm } = room;
  if (!openJob) return null;
  return (
    <Sheet
      modal={false}
      side="end"
      size="md"
      resizable={JOB_INSPECTOR_RESIZE}
      dismissOnOutside={!jobEdit && !confirm}
      title={openJob.title}
      context={t("Job details")}
      onClose={() => setDetail(null)}
      headerActions={
        <CopyButton
          iconOnly
          size="sm"
          variant="ghost"
          text={openJob.id}
          label={t("Copy job ID")}
          tooltip={t("Copy job ID")}
          resetKeys={[openJob.id]}
        />
      }
      headerBelow={<JobInspectorHeaderStrip job={openJob} />}
      footer={
        openJob.kind !== "quick" ? (
          <ModalActions>
            <JobSheetActions key={openJob.id} job={openJob} />
          </ModalActions>
        ) : undefined
      }
    >
      <JobDetailBody key={openJob.id} job={openJob} notes={snapshot?.notes ?? []} />
    </Sheet>
  );
}

function canReviewJobTasks(job: AssistantJob, hasHandler: boolean) {
  return Boolean(
    hasHandler &&
    job.kind !== "quick" &&
    job.epicId &&
    (job.awaitingOwnerRestart || job.taskIds.length > 0),
  );
}

function JobInspectorHeaderStrip({ job }: { job: AssistantJob }) {
  const room = useAssistantRoom();
  const { environmentId, pending, props, control, reviewJobTasks } = room;
  const isFinished = finished(job);
  const canToggle = !isFinished && !job.awaitingOwnerRestart && !job.pendingTaskDeletion;
  const canStop = !isFinished && !job.pendingTaskDeletion;
  const canReview = canReviewJobTasks(job, Boolean(props.onReviewJobTasks));
  const priority = job.kind === "quick" ? null : (job.priority ?? "normal");
  const disconnectedReason = !environmentId
    ? t("The assistant's computer is not connected.")
    : undefined;
  return (
    <div className={`${styles.sheetStatus} justify-between`}>
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <Badge tone={jobStatusTone(job)} size="sm">
          {jobStatusLabel(job)}
        </Badge>
        {priority && (
          <Badge tone={priorityTone(priority)} size="sm">
            {t("Priority")}: {priorityLabel(priority)}
          </Badge>
        )}
      </div>
      {(canToggle || canStop || canReview) && (
        <div className="flex flex-wrap items-center gap-1 min-w-0">
          {canToggle && (
            <Button
              variant="ghost"
              size="xs"
              startIcon={
                job.status === "paused" ? (
                  <Play className="icon-sm" aria-hidden />
                ) : (
                  <Pause className="icon-sm" aria-hidden />
                )
              }
              loading={
                pending?.key === job.id &&
                pending.label === (job.status === "paused" ? t("Resuming…") : t("Pausing…"))
              }
              disabled={!!pending || !environmentId}
              disabledReason={disconnectedReason}
              onClick={() => control(job, job.status === "paused" ? "resume" : "pause")}
            >
              {job.status === "paused" ? t("Resume") : t("Pause")}
            </Button>
          )}
          {canStop && (
            <Button
              variant="ghost"
              tone="danger"
              size="xs"
              startIcon={<Square className="icon-sm" aria-hidden />}
              loading={pending?.key === job.id && pending.label === t("Stopping…")}
              disabled={!!pending || !environmentId}
              disabledReason={disconnectedReason}
              onClick={() => control(job, "stop")}
            >
              {t("Stop")}
            </Button>
          )}
          {canReview && (
            <Button
              variant="ghost"
              size="xs"
              loading={pending?.key === `tasks:${job.id}`}
              disabled={!!pending || !environmentId}
              disabledReason={disconnectedReason}
              onClick={() => reviewJobTasks(job)}
            >
              {t("Review tasks")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function JobSheetActions({ job }: { job: AssistantJob }) {
  const room = useAssistantRoom();
  const { environmentId, privacy, pending, setJobEdit } = room;
  const editable = !finished(job) && job.status !== "paused" && !job.pendingTaskDeletion;
  const priority = job.kind === "quick" ? "normal" : (job.priority ?? "normal");
  return (
    <>
      <Button
        disabled={!!pending || !environmentId}
        disabledReason={
          pending
            ? t("Wait for the current action to finish.")
            : t("The assistant's computer is not connected.")
        }
        onClick={() =>
          environmentId &&
          setJobEdit({
            job,
            mode: "priority",
            environmentId,
            scopeKey: privacy.key,
          })
        }
      >
        {t("Priority")}: {priorityLabel(priority)}
      </Button>
      {editable && job.epicId && !job.awaitingOwnerRestart && (
        <Button
          disabled={!!pending || !environmentId}
          disabledReason={
            pending
              ? t("Wait for the current action to finish.")
              : t("The assistant's computer is not connected.")
          }
          onClick={() =>
            environmentId &&
            setJobEdit({
              job,
              mode: "replan",
              environmentId,
              scopeKey: privacy.key,
            })
          }
        >
          {t("Replan")}
        </Button>
      )}
    </>
  );
}

function JobDetailBody({ job, notes }: { job: AssistantJob; notes: readonly AssistantNote[] }) {
  const room = useAssistantRoom();
  const {
    environmentId,
    assistantRequest,
    projects,
    canSeeProject,
    scopeEpoch,
    setDetail,
    setNoteEdit,
    setView,
    pending,
    error,
    run,
    onOpenSession,
    props,
    control,
    reviewJobTasks,
    projectName,
    errorFor,
  } = room;
  const [tab, setTab] = useState("activity");
  const sessionEnvironmentId = props.environmentId ?? environmentId;
  const canReviewInHeader = canReviewJobTasks(job, Boolean(props.onReviewJobTasks));
  const showRelated = Boolean(job.epicId || (!canReviewInHeader && job.taskIds.length > 0));
  return (
    <div className={styles.detailContent}>
      <div className={styles.request}>
        <ClampText key={job.id} lines={4}>
          <p>{job.request}</p>
        </ClampText>
        {job.summary && (
          <Text as="p" leading="inherit" className={styles.muted}>
            {job.summary}
          </Text>
        )}
      </div>
      <DescriptionList size="sm">
        {job.kind !== "quick" && (
          <DescriptionItem term={t("Lead project")}>{projectName(job.projectId)}</DescriptionItem>
        )}
        {assistantJobProjectIds(job).length > 1 && (
          <DescriptionItem term={t("Participating projects")}>
            {assistantJobProjectIds(job).map(projectName).join(" · ")}
          </DescriptionItem>
        )}
        <DescriptionItem term={t("Tokens")}>{formatNumber(job.tokens)}</DescriptionItem>
        <DescriptionItem term={t("Created")}>
          <Timestamp value={job.createdAt} />
        </DescriptionItem>
        <DescriptionItem term={t("Updated")}>
          <Timestamp value={job.updatedAt} />
        </DescriptionItem>
        {job.sessionIds.length > 0 && (
          <DescriptionItem term={t("Sessions")}>
            <div className="flex flex-col gap-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <Badge size="xs" tone="neutral">
                  {sessionCountLabel(job.sessionIds.length)}
                </Badge>
                {job.sessionIds.length === 1 && (
                  <Button
                    variant="secondary"
                    size="xs"
                    startIcon={<ExternalLink className="icon-sm" aria-hidden />}
                    disabled={!onOpenSession || !!pending}
                    disabledReason={
                      !onOpenSession ? t("Open this job on its own computer") : undefined
                    }
                    onClick={() => onOpenSession?.(job.sessionIds[0], sessionEnvironmentId)}
                  >
                    {t("Open session")}
                  </Button>
                )}
              </div>
              {job.sessionIds.length > 1 && (
                <div className="flex flex-col gap-1 min-w-0">
                  {job.sessionIds.map((sessionId, index) => (
                    <div key={sessionId} className="flex flex-wrap items-center gap-2 min-w-0">
                      <Text as="span" size="caption" tone="secondary">
                        {t("Worker session {p0}", { p0: index + 1 })}
                      </Text>
                      <Button
                        variant="secondary"
                        size="xs"
                        startIcon={<ExternalLink className="icon-sm" aria-hidden />}
                        disabled={!onOpenSession || !!pending}
                        disabledReason={
                          !onOpenSession ? t("Open this job on its own computer") : undefined
                        }
                        onClick={() => onOpenSession?.(sessionId, sessionEnvironmentId)}
                      >
                        {t("Open session")}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </DescriptionItem>
        )}
      </DescriptionList>
      {job.kind === "quick" && job.quickAction.kind === "note" && (
        <section className={styles.block}>
          <SectionLabel>{job.quickAction.title}</SectionLabel>
          <p>{job.quickAction.body}</p>
          {job.quickResult?.noteId && (
            <Button
              loading={pending?.key === `note:${job.id}`}
              disabled={!!pending}
              onClick={() =>
                run(`note:${job.id}`, t("Loading…"), async () => {
                  const id = job.quickResult?.noteId;
                  if (!id) throw new Error(t("The saved note is no longer available."));
                  const result = await assistantRequest({
                    op: "notes.get",
                    id,
                  });
                  if (!result.note || result.note.id !== id)
                    throw new Error(t("The saved note is no longer available."));
                  setDetail(null);
                  setNoteEdit(result.note);
                  setView("Notes");
                })
              }
            >
              {t("Open saved note")}
            </Button>
          )}
          {errorFor(`note:${job.id}`)}
        </section>
      )}
      {job.kind === "quick" && job.quickAction.kind === "automation" && (
        <section className={styles.block}>
          <AssistantQuickAutomationFields
            value={job.quickAction}
            projects={projects.map((project) => ({
              ...project,
              id: project.id ?? project.path,
            }))}
            disabled
            onChange={() => undefined}
          />
          {!job.quickResult?.automationId && job.quickIntent?.automationId && (
            <Text as="p" leading="inherit" className={styles.muted}>
              {t(
                "Automation creation could not be confirmed. Inspect its original target before retrying.",
              )}{" "}
              <Code>{job.quickIntent.automationId}</Code>
            </Text>
          )}
          {(job.quickResult?.automationId || job.quickIntent?.automationId) &&
            props.onOpenAutomation && (
              <Button
                loading={pending?.key === `automation:${job.id}`}
                disabled={!!pending}
                onClick={() =>
                  run(`automation:${job.id}`, t("Loading…"), async () => {
                    const navigationEpoch = scopeEpoch.current.value;
                    const id = job.quickResult?.automationId ?? job.quickIntent?.automationId;
                    if (!id || !environmentId || job.quickAction.kind !== "automation")
                      throw new Error(
                        t("The linked automation is unavailable on its original computer."),
                      );
                    const owner = await captureAssistantHostRead(environmentId);
                    const rows = await owner.automations();
                    const projectId = job.quickAction.projectId;
                    const actual = rows.find((row) => row.id === id && row.projectId === projectId);
                    if (!actual || !assistantJobVisible(job, canSeeProject))
                      throw new Error(
                        t("The linked automation is unavailable on its original computer."),
                      );
                    await props.onOpenAutomation!({
                      id: actual.id,
                      projectId: actual.projectId,
                      environmentId: owner.environmentId,
                    });
                    if (scopeEpoch.current.value === navigationEpoch)
                      setDetail((current) => (current === job.id ? null : current));
                  })
                }
              >
                {t("Open automation")}
              </Button>
            )}
          {errorFor(`automation:${job.id}`)}
        </section>
      )}
      {job.awaitingOwnerRestart && (
        <section className={styles.block}>
          <Text as="p" leading="inherit" className={styles.muted}>
            {t(
              "Restoring keeps the epic and tasks stopped. Review them in the task board before restarting.",
            )}
          </Text>
        </section>
      )}
      {job.pendingTaskDeletion && (
        <Button
          disabled={!!pending}
          loading={pending?.key === job.id}
          onClick={() => control(job, "keep")}
        >
          {t("Keep job and tasks")}
        </Button>
      )}
      {errorFor(`tasks:${job.id}`)}
      {error?.key.startsWith("navigation:") && (
        <InlineError className={rootStyles.error}>{error.text}</InlineError>
      )}
      {showRelated && (
        <Disclosure size="sm" summary={t("Related work")}>
          <div className={styles.related}>
            {!props.onReviewJobTasks && (job.epicId || job.taskIds.length > 0) && (
              <Text as="p" leading="inherit" className={styles.muted}>
                {t("Open this job on its own computer")}
              </Text>
            )}
            {job.epicId && (
              <div>
                <Button
                  variant="link"
                  disabled={!props.onReviewJobTasks || !!pending}
                  disabledReason={
                    !props.onReviewJobTasks
                      ? t("Open this job on its own computer")
                      : t("Wait for the current action to finish.")
                  }
                  onClick={() => reviewJobTasks(job)}
                >
                  {t("Epic: {p0}", { p0: job.title })}
                </Button>
              </div>
            )}
            {!canReviewInHeader && job.taskIds.length > 0 && (
              <Button
                variant="link"
                disabled={
                  !props.onReviewJobTasks || !!pending || job.kind === "quick" || !job.epicId
                }
                disabledReason={
                  !props.onReviewJobTasks
                    ? t("Open this job on its own computer")
                    : pending
                      ? t("Wait for the current action to finish.")
                      : t("Tasks are not available for this job.")
                }
                onClick={() => reviewJobTasks(job)}
              >
                {t("Review tasks")}
              </Button>
            )}
          </div>
        </Disclosure>
      )}
      <Tabs value={tab} onValueChange={setTab} id="job-detail">
        <TabList label={t("Job details")}>
          <Tab value="activity">{t("Activity")}</Tab>
          <Tab value="notes">{t("Notes")}</Tab>
        </TabList>
        <TabPanel value="activity">
          {tab === "activity" && (
            <JobDetailActivity
              jobId={job.id}
              request={assistantRequest as OwnerRequest}
              onOpenSession={
                onOpenSession
                  ? (sessionId) => onOpenSession(sessionId, sessionEnvironmentId)
                  : undefined
              }
            />
          )}
        </TabPanel>
        <TabPanel value="notes">
          {tab === "notes" && (
            <JobDetailNotes
              job={job}
              notes={notes}
              onOpenNote={(note) => {
                setDetail(null);
                setNoteEdit(note);
                setView("Notes");
              }}
            />
          )}
        </TabPanel>
      </Tabs>
    </div>
  );
}
