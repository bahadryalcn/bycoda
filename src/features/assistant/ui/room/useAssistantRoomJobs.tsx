import { describeRemoteError } from "../../../connections/public/remoteFailure";
import { Text, textAttributes } from "../../../../shared/ui/Text";
import type {
  AssistantJob,
  AssistantRequest,
} from "../../../../shared/model/host-contracts/assistant";
import { t } from "../../../../shared/i18n";
import { InlineError } from "../../../../shared/ui/InlineError";
import { assistantRequest as ownerRequest, operationId } from "../../model/assistantClient";
import {
  AssistantJobBatch,
  AssistantJobRefusedError,
  assistantJobBriefTitle,
  assistantJobProjectIds,
  assistantJobVisible,
} from "../../model/assistantJobs";
import { verifiedAssistantJobDeleteReview } from "../../model/assistantJobDeletion";
import styles from "../AssistantView.module.css";
import jobStyles from "./Jobs.module.css";
import {
  finished,
  matches,
  commitJobIntents,
  type JobDraft,
  type PreparedJobReview,
} from "./assistantRoomHelpers";
import type { AssistantRoomCore } from "./useAssistantRoomState";
import { matchesAssistantJobFilter } from "./todayGlanceData";

export function useAssistantRoomJobs(core: AssistantRoomCore) {
  const {
    environmentId,
    assistantRequest,
    projects,
    privacy,
    snapshot,
    visibility,
    canSeeProject,
    view,
    query,
    filter,
    error,
    setConfirm,
    setUndo,
    selected,
    setSelected,
    detail,
    setJobText,
    jobReview,
    setJobReview,
    jobReviewSource,
    setJobReviewSource,
    jobReviewClearComposer,
    jobBatch,
    jobReviewFrozen,
    setJobReviewFrozen,
    jobReviewWriter,
    jobReviewEnvironment,
    jobIntents,
    defaultProjectId,
    jobKey,
    reviewIntent,
    reviewedDraft,
    visibleDraft,
    run,
    mutate,
    refresh,
    props,
  } = core;

  function control(job: AssistantJob, action: "pause" | "resume" | "stop" | "delete" | "keep") {
    if (!assistantJobVisible(job, canSeeProject)) return;
    if (action === "keep") {
      run(job.id, t("Keeping job and tasks…"), async () => {
        const result = await assistantRequest({
          op: "jobs.deleteAbort",
          id: job.id,
          expectedVersion: job.version,
        });
        if (
          !result.job ||
          result.job.id !== job.id ||
          result.job.status !== "paused" ||
          result.job.pendingTaskDeletion ||
          result.job.awaitingOwnerRestart !== true ||
          result.job.projectId !== job.projectId ||
          JSON.stringify(assistantJobProjectIds(result.job)) !==
            JSON.stringify(assistantJobProjectIds(job))
        )
          throw new Error(t("Job status is unknown. Check the Room before retrying."));
      });
      return;
    }
    if (action === "delete") {
      run(`deleteReview:${job.id}`, t("Loading…"), async () => {
        const sourcePrivacy = privacy.key;
        let review: ReturnType<typeof verifiedAssistantJobDeleteReview>,
          reviewProblem: ReturnType<typeof describeRemoteError> | null = null;
        if (job.kind !== "quick" && job.epicId) {
          try {
            const response = await assistantRequest({
              op: "jobs.deleteReview",
              id: job.id,
              expectedVersion: job.version,
            });
            review = verifiedAssistantJobDeleteReview(job, response.deleteReview, canSeeProject);
            if (!review)
              throw new Error(
                t(
                  "The task deletion scope could not be verified. You can still delete only the job.",
                ),
              );
          } catch (cause) {
            reviewProblem = describeRemoteError(cause);
          }
        }
        if (
          sourcePrivacy !== visibility.current.privacy.key ||
          !assistantJobVisible(job, canSeeProject)
        )
          return;
        let frozenInput: Extract<AssistantRequest, { op: "jobs.control" }> | undefined;
        setConfirm({
          title: t("Delete job?"),
          message: job.title,
          confirmLabel: (state) =>
            state.acknowledged ? t("Delete job and tasks") : t("Delete job only"),
          acknowledge: review
            ? {
                label: t("Also delete the reviewed tasks"),
                defaultChecked: false,
                required: false,
              }
            : undefined,
          body: review ? (
            <>
              <p>
                {t("{p0} tasks in the canonical deletion scope", {
                  p0: review.tasks.length,
                })}
              </p>
              <ul
                {...textAttributes({ tone: "inherit", leading: "inherit" }, jobStyles.deleteTasks)}
              >
                {review.tasks.map((task) => (
                  <li key={task.id}>
                    <Text
                      as="strong"
                      size="inherit"
                      tone="inherit"
                      weight="medium"
                      leading="inherit"
                    >
                      {task.title}
                    </Text>
                    <span>· {projectName(task.projectId)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : reviewProblem ? (
            <InlineError details={reviewProblem.details}>{reviewProblem.message}</InlineError>
          ) : undefined,
          consequences: (state) => [
            state.acknowledged
              ? t(
                  "The job and reviewed task metadata stop first and move to Recently deleted. Sessions, branches, worktrees and working files remain.",
                )
              : job.kind === "quick"
                ? t("Deleting this job keeps its saved note or automation.")
                : t("The job stops first. Tasks, sessions, worktrees and changes remain."),
            ...(state.acknowledged
              ? [
                  t(
                    "Restoring keeps the epic and tasks stopped. Review them in the task board before restarting.",
                  ),
                ]
              : []),
          ],
          onConfirm: async ({ acknowledged }) => {
            if (!assistantJobVisible(job, canSeeProject))
              throw new Error(t("The selected project is no longer visible."));
            if (acknowledged && !verifiedAssistantJobDeleteReview(job, review, canSeeProject))
              throw new Error(
                t(
                  "The task deletion scope could not be verified. You can still delete only the job.",
                ),
              );
            const input: Extract<AssistantRequest, { op: "jobs.control" }> = {
              op: "jobs.control",
              id: job.id,
              expectedVersion: job.version,
              action,
              ...(acknowledged ? { deleteTasks: true, taskDeleteToken: review!.sourceToken } : {}),
            };
            if (frozenInput && JSON.stringify(input) !== JSON.stringify(frozenInput))
              throw new Error(
                t(
                  "The deletion is pending. Keep its original task selection while checking its status.",
                ),
              );
            frozenInput ??= input;
            try {
              const result = await assistantRequest(frozenInput);
              if (
                !result.job ||
                result.job.id !== job.id ||
                result.job.status !== "cancelled" ||
                result.job.projectId !== job.projectId ||
                JSON.stringify(assistantJobProjectIds(result.job)) !==
                  JSON.stringify(assistantJobProjectIds(job))
              )
                throw new Error(t("Job status is unknown. Check the Room before retrying."));
            } catch (cause) {
              await refresh();
              throw cause;
            }
            setUndo({
              id: `jobs:${job.id}`,
              label: job.title,
              projectId: job.projectId ?? undefined,
              projectIds: assistantJobProjectIds(job),
              environmentId,
            });
          },
        });
      });
    } else
      mutate(
        job.id,
        action === "stop" ? t("Stopping…") : action === "pause" ? t("Pausing…") : t("Resuming…"),
        {
          op: "jobs.control",
          id: job.id,
          expectedVersion: job.version,
          action,
        },
      );
  }
  function reviewJobTasks(job: AssistantJob) {
    run(`tasks:${job.id}`, t("Loading…"), async () => {
      if (
        job.kind === "quick" ||
        !job.epicId ||
        !environmentId ||
        !assistantJobVisible(job, canSeeProject) ||
        !props.onReviewJobTasks
      )
        throw new Error(t("The selected project is no longer visible."));
      await props.onReviewJobTasks({
        jobId: job.id,
        epicId: job.epicId,
        projectId: job.projectId,
        projectIds: assistantJobProjectIds(job),
        environmentId,
      });
    });
  }
  /**
   * Builds the reviewed rows for the composer text: a retained frozen review for the same text
   * wins, so a failed start retries with its original idempotency keys. Resets the batch ref;
   * no review dialog state is touched.
   */
  function prepareJobReview(source: string, single = false): PreparedJobReview {
    jobBatch.current = null;
    let conflictingBatch = false;
    try {
      const saved = JSON.parse(localStorage.getItem("bycoda.assistant.job-review") ?? "null");
      if (
        saved?.source === source &&
        Array.isArray(saved.rows) &&
        saved.rows.every(
          (row: JobDraft) =>
            typeof row.id === "string" &&
            typeof row.key === "string" &&
            typeof row.request === "string" &&
            typeof row.title === "string" &&
            typeof row.projectId === "string" &&
            Array.isArray(row.projectIds),
        )
      ) {
        if (single && saved.rows.length !== 1) {
          conflictingBatch = saved.frozen === true;
        } else
          return {
            source,
            clearComposer: !single,
            rows: saved.rows as JobDraft[],
            frozen: saved.frozen === true,
            environmentId:
              typeof saved.environmentId === "string" ? saved.environmentId : undefined,
          };
      }
    } catch {
      /* Review the retained source text. */
    }
    if (conflictingBatch)
      throw new Error(t("Job status is unknown. Check the Room before retrying."));
    return {
      source,
      clearComposer: !single,
      rows: (single ? [source] : source.split(/\r?\n/))
        .filter((request) => request.trim())
        .map((request) => ({
          id: operationId(),
          title: assistantJobBriefTitle(request),
          request,
          projectId: defaultProjectId,
          projectIds: defaultProjectId ? [defaultProjectId] : [],
          key: jobKey(request, defaultProjectId),
        })),
      frozen: false,
      environmentId: undefined,
    };
  }
  /** Opens the review dialog on prepared rows. */
  function openJobReview(prepared: PreparedJobReview) {
    jobReviewEnvironment.current = prepared.environmentId;
    jobReviewClearComposer.current = prepared.clearComposer !== false;
    setJobReviewSource(prepared.source);
    setJobReviewFrozen(prepared.frozen);
    setJobReview(prepared.rows);
  }
  /**
   * The single start path. The review dialog calls it with its state; a direct start (no
   * `confirmJobs`) passes the prepared rows itself.
   */
  async function submitJobs(prepared?: PreparedJobReview) {
    const rows = prepared ? prepared.rows : jobReview;
    const frozen = prepared ? prepared.frozen : jobReviewFrozen;
    const reviewSource = prepared ? prepared.source : jobReviewSource;
    const shouldClearComposer = prepared
      ? prepared.clearComposer !== false
      : jobReviewClearComposer.current;
    if (!rows?.length) return;
    const savedEnvironment = prepared ? prepared.environmentId : jobReviewEnvironment.current;
    const sourceEnvironment = frozen ? savedEnvironment : environmentId;
    setJobReviewFrozen(true);
    jobReviewEnvironment.current = sourceEnvironment;
    if (!jobBatch.current)
      jobBatch.current = new AssistantJobBatch(async (request) => {
        if (request.op === "jobs.create") {
          if (request.kind !== "quick" && !assistantJobVisible(request, canSeeProject))
            throw new AssistantJobRefusedError(t("The selected project is no longer visible."));
          if (
            request.kind === "quick" &&
            (request.quickAction.kind === "note"
              ? visibility.current.canonicalSnapshot?.capabilities.quickNotes !== true
              : visibility.current.canonicalSnapshot?.capabilities.quickAutomations !== true ||
                !canSeeProject(request.quickAction.projectId))
          )
            throw new AssistantJobRefusedError(
              request.quickAction.kind === "note"
                ? "Quick note jobs are unavailable on this Host."
                : "Quick automation jobs are unavailable for this project.",
            );
        }
        if (!sourceEnvironment)
          throw new Error(
            t(
              "The original computer could not be verified. Keep this draft and reconnect that computer.",
            ),
          );
        return ownerRequest(request, sourceEnvironment);
      });
    const result = await run("jobs.create", t("Starting jobs…"), async () => {
      // The frozen record below is the durable intent; a pending unfrozen write must not overwrite it.
      jobReviewWriter.cancel();
      localStorage.setItem(
        "bycoda.assistant.job-review",
        JSON.stringify({
          source: reviewSource,
          rows,
          frozen: true,
          environmentId: sourceEnvironment,
        }),
      );
      if (!sourceEnvironment)
        throw new Error(
          t(
            "The original computer could not be verified. Keep this draft and reconnect that computer.",
          ),
        );
      if (!rows.every(visibleDraft))
        throw new Error(t("The selected project is no longer visible."));
      const batch = jobBatch.current!;
      const previousAccepted = batch.accepted.length;
      try {
        await batch.start(rows.map(reviewedDraft));
      } catch (cause) {
        if (batch.accepted.length > previousAccepted) await refresh().catch(() => {});
        throw cause;
      }
      await refresh();
    });
    if (result) {
      jobReviewWriter.clear();
      commitJobIntents(jobIntents, (intents) => {
        for (const draft of rows) delete intents[reviewIntent(draft)];
      });
      jobBatch.current = null;
      jobReviewEnvironment.current = undefined;
      jobReviewClearComposer.current = false;
      setJobReviewFrozen(false);
      setJobReview(null);
      if (shouldClearComposer) {
        setJobText((current) => (current === reviewSource ? "" : current));
      }
    }
  }
  function bulk(action: "stop" | "delete") {
    if (!snapshot) return;
    const jobs = snapshot.jobs.filter((job) => selected.has(job.id));
    const execute = async () => {
      for (const job of jobs)
        if (assistantJobVisible(job, canSeeProject))
          await assistantRequest({
            op: "jobs.control",
            id: job.id,
            expectedVersion: job.version,
            action,
          });
      setSelected(new Set());
    };
    if (action === "delete")
      setConfirm({
        title: t("Delete selected jobs?"),
        message: t("The selected jobs stop first. Tasks, sessions and worktrees remain."),
        confirmLabel: t("Delete"),
        onConfirm: execute,
      });
    else run("bulk", t("Stopping…"), execute);
  }
  const openJob = snapshot?.jobs.find((job) => job.id === detail);
  const visibleSelectedCount = snapshot?.jobs.filter((job) => selected.has(job.id)).length ?? 0;
  const jobDraftVisible =
    !jobReview ||
    jobReview.every(
      (draft) => (draft.kind !== "quick" && !draft.projectIds.length) || visibleDraft(draft),
    );
  const reviewHasAutomation = !!jobReview?.some(
    (row) => row.kind === "quick" && row.quickAction?.kind === "automation",
  );
  const active = snapshot?.jobs.filter((job) => !finished(job)) ?? [];
  const workingJobs = active.filter((job) =>
    ["planning", "running", "stalled"].includes(job.status),
  );
  const allJobs = (view === "Today" ? active : (snapshot?.jobs ?? [])).filter(
    (job) =>
      matches(query, job.title, job.request, job.summary) &&
      matchesAssistantJobFilter(job, filter, new Date().setHours(0, 0, 0, 0)),
  );
  const projectName = (id: string) =>
    projects.find((project) => (project.id ?? project.path) === id)?.name ??
    t("Project unavailable");
  const errorFor = (key: string) =>
    error?.key === key ? <InlineError className={styles.error}>{error.text}</InlineError> : null;
  function clearHistory() {
    setConfirm({
      title: t("Clear history?"),
      message: t("Your activity records move to Recently deleted. Running work is unaffected."),
      confirmLabel: t("Clear"),
      onConfirm: async () => {
        await assistantRequest({ op: "activity.clear" });
      },
    });
  }

  return {
    control,
    reviewJobTasks,
    prepareJobReview,
    openJobReview,
    submitJobs,
    bulk,
    openJob,
    visibleSelectedCount,
    jobDraftVisible,
    reviewHasAutomation,
    active,
    workingJobs,
    allJobs,
    projectName,
    errorFor,
    clearHistory,
  };
}
