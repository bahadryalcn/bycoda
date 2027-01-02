import { TaskModelChoiceLabel } from "./TaskModelChoiceLabel";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Code } from "../../../shared/ui/Code";
import { Heading } from "../../../shared/ui/Heading";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { Badge } from "../../../shared/ui/Badge";
import { StatusText } from "../../../shared/ui/StatusText";
import { BadgeList } from "../../../shared/ui/BadgeList";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { Sheet } from "../../../shared/ui/Sheet";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { Button } from "../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { taskWorkspaceState } from "../../workspaces/public/taskWorkspaceState";
import { TextField } from "../../../shared/ui/TextField";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { type BoardTask, taskTimeLabel } from "../model/taskClient";
import {
  canEditTask,
  canMoveTask,
  canTakeOverBlockedTask,
  taskRequiresInstructions,
  workCrewId,
  type TaskStatus,
} from "../model/hostTasks";
import {
  TaskOutcomeSummary,
  TaskOwnerNotices,
  statusTextTone,
  taskDisplayStatus,
} from "./TaskStatusLine";
import { TaskStatusReason } from "./TaskStatusReason";
import { taskResolvedLine } from "../model/taskResolvedLine";
import { RelatedTaskList } from "./RelatedTaskList";
import { TaskHelperList } from "./TaskHelperList";
import { useTaskHelpers } from "../model/taskHelpers";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { canReturnToTodo } from "../model/taskRules";
import { TASK_TITLE_LIMIT } from "../model/taskTitle";
import { taskStateText } from "../model/taskTextLabels";
import { runtimeModeLabel } from "../model/runtimeModeLabel";
import { formatDate, t, useLocale } from "../../../shared/i18n";
import { MetaLine } from "../../../shared/ui/MetaLine";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { observeResize } from "../../../shared/lib/observeResize";
import { HarnessIcon } from "../../sessions/public/HarnessIcon";
import { Bot, Clock, Pencil, GitBranch } from "../../../shared/ui/icons";
import { Spinner } from "../../../shared/ui/Spinner";
import { TaskReviewNotes } from "./TaskReviewNotes";
import { TaskAcceptanceEvidence } from "./TaskAcceptanceEvidence";
import { TaskBudgetUsage } from "./TaskBudgetControls";
import { TaskRunInsights } from "./TaskRunInsights";
import { TaskAttemptHistory } from "./TaskAttemptHistory";
import { resolveModel } from "../../sessions/public/models";
import { readTaskAcceptanceReport } from "../model/taskAcceptance";
import { readTaskInstructions } from "../model/taskInstructions";
import { canFinishTaskWithFindings } from "../../../shared/model/host-contracts/task-findings";
import {
  buildCompletionAssistDraft,
  DecisionAssistTrigger,
} from "../../decision-assist/public/decisionAssist";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { TaskDetailInstructions } from "./TaskDetailInstructions";
import "./task-detail.css";
import { TaskActions, type TaskActionHandlers } from "./TaskCardActions";
import { VerificationSummary } from "./TaskCardVerification";
import { RUN_TIME_LIMIT_OPTIONS } from "./TaskFormFields";

export const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "To do",
  queued: "Queued",
  running: "Running",
  verifying: "Verifying",
  review: "Review",
  done: "Done",
  blocked: "Blocked",
};

function formatTime(at: number | undefined): string | undefined {
  return at ? formatDate(at, { dateStyle: "short", timeStyle: "medium" }) : undefined;
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  useLocale();
  return <DescriptionItem term={label}>{children}</DescriptionItem>;
}

export type TaskDetailSaveResult = boolean | { ok: true } | { ok: false; error: string };

/** A task in full, beside the board: its state and next action, the instructions, what came out
 * of the runs, the attempts, and the technical facts behind one "Details" disclosure. The title
 * and description can be edited in place while the task may be edited at all. */
export function TaskDetail({
  task,
  now,
  project,
  epic,
  waitingFor,
  onClose,
  onSaveDetails,
  planning,
  assignments = [],
  onOpenTask,
  onOpenAutomation,
  onOpenCrewRun,
  ...actions
}: {
  task: BoardTask;
  now: number;
  project: string;
  epic?: string;
  waitingFor: readonly string[];
  onClose: () => void;
  /** Resolves true / `{ ok: true }` once saved, or false / `{ ok: false, error }` on failure. */
  onSaveDetails: (title: string, prompt: string) => Promise<TaskDetailSaveResult>;
  planning?: ReactNode;
  /** The assignments of this task's crew run; each opens its own detail. */
  assignments?: readonly BoardTask[];
  onOpenTask?: (task: BoardTask) => void;
  /** Opens the automation that started this task; absent when it has none or cannot be opened. */
  onOpenAutomation?: () => void;
  /** Opens the crew run this task belongs to; absent when it has none. */
  onOpenCrewRun?: () => void;
} & TaskActionHandlers) {
  useLocale();
  const helpers = useTaskHelpers(task);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [prompt, setPrompt] = useState(task.prompt);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const [narrowPane, setNarrowPane] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Expands the container Sheet to fill narrow task panes (<= 640px) via the shared ResizeObserver.
  useEffect(() => {
    const node = overlayRef.current;
    if (!node) return;
    const sync = () => setNarrowPane(node.clientWidth > 0 && node.clientWidth <= 640);
    sync();
    return observeResize(node, sync);
  }, []);
  const model = resolveModel(task.harness, task.model);
  const status = taskDisplayStatus(task);
  const resolvedLine = taskResolvedLine(task.resolved);
  const editable = canEditTask(task.status);
  const trimmedTitle = title.trim();
  const titleTooLong = trimmedTitle.length > TASK_TITLE_LIMIT;
  const canSave =
    trimmedTitle.length > 0 &&
    !titleTooLong &&
    (task.status === "todo" || prompt.trim().length > 0) &&
    !saving;

  // The task may stop being editable while its panel is open. The form closes
  // at once, and the flag is cleared so it cannot reopen if the task becomes
  // editable again.
  const isEditing = editing && editable;
  if (editing && !editable) {
    setEditing(false);
    setSaveError(null);
  }

  const closeDetail = () => {
    if (saving || savingRef.current) return;
    if (isEditing) {
      setEditing(false);
      setSaveError(null);
    } else onClose();
  };

  const beginEdit = () => {
    setTitle(task.title);
    setPrompt(task.prompt);
    setSaveError(null);
    setEditing(true);
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (savingRef.current || !canSave) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await onSaveDetails(trimmedTitle, prompt);
      if (result === true || (typeof result === "object" && result.ok)) {
        setEditing(false);
      } else {
        setSaveError(typeof result === "object" ? result.error : t("Could not save changes."));
      }
    } catch (cause) {
      setSaveError(presentRemoteError(cause, { explicit: true }));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const workspace = taskWorkspaceState(task);
  const elapsed = taskTimeLabel(task, now);
  const crewId = task.crewRunId ?? workCrewId(task);
  const canMoveDone = canMoveTask(task.status, "done", crewId);
  const canMoveTodo = canMoveTask(task.status, "todo", crewId) && canReturnToTodo(task);
  const canMoveQueued =
    canMoveTask(task.status, "queued", crewId) &&
    !taskRequiresInstructions(task) &&
    !canTakeOverBlockedTask(task);
  const canRecheckReview =
    task.status === "blocked" &&
    !taskRequiresInstructions(task) &&
    !canTakeOverBlockedTask(task) &&
    Boolean(task.reviewRecheckSupported) &&
    task.verification?.review?.verdict === "fail" &&
    Boolean(task.sessionId);
  const canFinishWithFindings =
    Boolean(task.finishWithFindingsSupported) &&
    canFinishTaskWithFindings(task) &&
    Boolean(actions.onFinishWithFindings);
  // Who runs it and where, on one line; the dated and technical facts are under Details.
  const meta = [
    project,
    task.machineName !== t("this computer") && task.machineName,
    task.modelChoice && task.modelChoice.kind !== "fixed" ? (
      <TaskModelChoiceLabel key="model" choice={task.modelChoice} machineId={task.machineId} />
    ) : null,
    model.name,
  ].filter(Boolean);

  return (
    <Sheet
      modal={false}
      role="complementary"
      anchor="container"
      side="end"
      title={t("Task details")}
      resizable={{ min: 380, max: 820, defaultSize: 520 }}
      expanded={narrowPane}
      overlayRef={overlayRef}
      headerActions={<CopyButton iconOnly label={t("Copy task ID")} text={task.id} />}
      closeLabel={t("Close details")}
      scroll="none"
      dismissOnOutside={false}
      overlayClassName="pointer-events-none"
      className="pointer-events-auto"
      onClose={closeDetail}
    >
      <div
        {...surfaceAttributes(
          { frame: "pane", edge: "bottom" },
          "flex min-h-9 shrink-0 items-center gap-2 px-3 py-1",
        )}
      >
        <StatusText tone={statusTextTone(status)} data-task-status={status.kind}>
          {status.label}
        </StatusText>
        {task.source === "steward" ? (
          <Badge data-task-suggested tone="info">
            {t("Suggested")}
          </Badge>
        ) : null}
        <span className="inline-grid size-3 shrink-0 place-items-center">
          {actions.pending ? <Spinner size="xs" delay label={t("Loading…")} /> : null}
        </span>
        <TaskActions
          task={task}
          standalone
          className="task-detail-actions ms-auto justify-end"
          {...actions}
        />
      </div>
      <div className="task-detail-body" aria-busy={actions.pending || saving || undefined}>
        {isEditing ? (
          <form aria-label={t("Edit details")} onSubmit={save} className="space-y-2">
            <TextField
              label={t("Title")}
              autoFocus
              aria-label={t("Title")}
              value={title}
              disabled={saving}
              error={
                titleTooLong
                  ? t("The title must be at most 200 characters. Shorten it before saving.")
                  : undefined
              }
              onChange={(event) => {
                if (!saving) {
                  setTitle(event.target.value);
                  setSaveError(null);
                }
              }}
              fieldClassName="w-full"
            />
            <TextareaField
              label={t("Description")}
              aria-label={t("Description")}
              value={prompt}
              disabled={saving}
              onChange={(event) => {
                if (!saving) {
                  setPrompt(event.target.value);
                  setSaveError(null);
                }
              }}
              placeholder={t("Details, acceptance criteria, links…")}
              rows={8}
              fieldClassName="block w-full"
              className="resize-y"
            />
            {saveError ? <InlineError details={saveError} /> : null}
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                type="submit"
                loading={saving}
                disabled={!canSave}
                disabledReason={
                  saving || canSave || titleTooLong
                    ? undefined
                    : trimmedTitle
                      ? t("Add a description first.")
                      : t("Enter a title first.")
                }
              >
                {t("Save")}
              </Button>
              <Button
                variant="secondary"
                type="button"
                disabled={saving}
                onClick={() => {
                  setEditing(false);
                  setSaveError(null);
                }}
              >
                {t("Cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <div className="task-detail-head">
            <div className="flex items-start gap-2">
              <Heading size="section" className="min-w-0 flex-1 break-words">
                {task.title}
              </Heading>
              {editable ? (
                <Button
                  iconOnly
                  variant="ghost"
                  type="button"
                  disabled={Boolean(task.stale)}
                  disabledReason={
                    task.stale ? t("Unavailable while this machine is offline.") : undefined
                  }
                  onClick={beginEdit}
                  label={t("Edit title and description")}
                >
                  <Pencil className="icon-xs" />
                </Button>
              ) : null}
            </div>
            <Text
              as="p"
              size="caption"
              tone="muted"
              className="flex min-w-0 flex-wrap items-center gap-x-1"
            >
              <HarnessIcon harness={task.harness} />
              <MetaLine items={meta} />
              {elapsed ? <span className="ms-auto">{elapsed}</span> : null}
            </Text>
            {epic ? (
              <Text
                as="p"
                size="caption"
                tone="secondary"
                className="flex min-w-0 items-center gap-1"
              >
                <GitBranch className="icon-xs shrink-0" />
                <Text truncate size="inherit" tone="inherit" className="min-w-0">
                  {t("Part of the epic “{p0}”", { p0: epic })}
                </Text>
              </Text>
            ) : null}
          </div>
        )}
        <TaskStatusReason task={task} status={status} />
        <TaskOwnerNotices task={task} />
        {task.deliveryNote ? (
          <InlineMessage tone="warning">{task.deliveryNote}</InlineMessage>
        ) : null}
        {isEditing ? null : <TaskDetailInstructions prompt={task.prompt} />}
        {planning ? (
          <section className="task-detail-section">
            <SectionLabel as="h3">{t("Planning")}</SectionLabel>
            {planning}
          </section>
        ) : null}
        {/* Results: what the runs produced and how it was checked. */}
        <TaskOutcomeSummary task={task} />
        {task.verification ? <VerificationSummary verification={task.verification} /> : null}
        <TaskAcceptanceEvidence
          task={task}
          onOpenReview={actions.onOpenReview}
          isOpeningSession={actions.isOpeningSession}
        />
        {task.status === "review" ||
        task.status === "verifying" ||
        task.status === "blocked" ||
        Boolean(task.verification) ||
        Boolean(readTaskInstructions(task.prompt)?.acceptance?.length) ? (
          <div className="flex justify-start">
            <DecisionAssistTrigger
              kind="completion"
              size="xs"
              variant="ghost"
              label={t("Evaluate completion evidence")}
              cwd={task.cwd}
              machineId={task.machineId}
              scopeKey={`${task.id}:${task.status}:${task.updatedAt}`}
              disabled={actions.busy}
              disabledReason={t("Wait for the current action to finish.")}
              buildDraft={() => {
                const expected = readTaskInstructions(task.prompt)?.acceptance ?? [];
                const report = readTaskAcceptanceReport(task.verification?.acceptance);
                const criteria =
                  expected.length > 0
                    ? expected.map((criterion, index) => {
                        const row =
                          report?.criteria.find((entry) => entry.criterionIndex === index) ??
                          report?.criteria[index];
                        return {
                          criterion,
                          verdict: row?.verdict ?? "unresolved",
                          evidence: row?.evidence,
                        };
                      })
                    : (report?.criteria ?? []).map((row) => ({
                        criterion: row.criterion,
                        verdict: row.verdict,
                        evidence: row.evidence,
                      }));
                return buildCompletionAssistDraft({
                  task,
                  criteria,
                  canFinishWithFindings,
                  labels: {
                    evidenceSufficient: t("Mark done"),
                    needsRecheck: t("Recheck review"),
                    needsWorkerFollowup: canMoveTodo
                      ? t("Move back to to-do")
                      : canMoveQueued
                        ? t("Run again")
                        : t("Move back to to-do"),
                    finishWithFindings: t("Finish with findings"),
                  },
                });
              }}
              canApply={(choiceId) => {
                if (actions.busy) return t("Wait for the current action to finish.");
                if (choiceId === "evidence_sufficient") return canMoveDone;
                if (choiceId === "needs_recheck") return canRecheckReview;
                if (choiceId === "needs_worker_followup") return canMoveTodo || canMoveQueued;
                if (choiceId === "finish_with_findings") return canFinishWithFindings;
                return false;
              }}
              onApply={(choiceId) => {
                if (actions.busy) return;
                if (choiceId === "evidence_sufficient" && canMoveDone) {
                  actions.onMove("done");
                } else if (choiceId === "needs_recheck" && canRecheckReview) {
                  actions.onRecheckReview();
                } else if (choiceId === "needs_worker_followup") {
                  if (canMoveTodo) actions.onMove("todo");
                  else if (canMoveQueued) actions.onMove("queued");
                } else if (choiceId === "finish_with_findings" && canFinishWithFindings) {
                  actions.onFinishWithFindings?.();
                }
              }}
            />
          </div>
        ) : null}
        {task.reviewNotes ? (
          <TaskReviewNotes
            notes={task.reviewNotes}
            busy={actions.busy}
            stale={task.stale}
            onRead={actions.onReadNotes}
            onResolve={actions.onResolveNote}
            onOpenReview={actions.onOpenReview}
            isOpeningSession={actions.isOpeningSession}
          />
        ) : null}
        {assignments.length > 0 && onOpenTask ? (
          <section className="task-detail-section">
            <SectionLabel as="h3">{t("Assignments")}</SectionLabel>
            <RelatedTaskList label={t("Assignments")} tasks={assignments} onOpen={onOpenTask} />
          </section>
        ) : null}
        {helpers.length > 0 ? (
          <section className="task-detail-section">
            <SectionLabel as="h3">{t("Helpers")}</SectionLabel>
            <TaskHelperList helpers={helpers} />
          </section>
        ) : null}
        {onOpenAutomation || onOpenCrewRun ? (
          <div className="flex flex-wrap items-center gap-1">
            {onOpenAutomation ? (
              <Button variant="ghost" size="xs" type="button" onClick={onOpenAutomation}>
                <Clock className="icon-xs" />
                {t("Open automation")}
              </Button>
            ) : null}
            {onOpenCrewRun ? (
              <Button variant="ghost" size="xs" type="button" onClick={onOpenCrewRun}>
                <Bot className="icon-xs" />
                {t("Open crew run")}
              </Button>
            ) : null}
          </div>
        ) : null}
        <TaskBudgetUsage
          usage={task.budgetUsage}
          stop={task.stop?.code === "budget_exhausted" ? task.stop.message : undefined}
          budget={task.budget}
        />
        {actions.onSaveEvaluation ? (
          <TaskRunInsights task={task} onSaveEvaluation={actions.onSaveEvaluation} />
        ) : null}
        {/* History: every attempt and its review. */}
        <TaskAttemptHistory
          task={task}
          onOpenSession={actions.onOpenReview}
          isOpeningSession={actions.isOpeningSession}
        />
        <Disclosure summary={t("Details")}>
          <DescriptionList size="sm">
            <DetailRow label={t("Created")}>{formatTime(task.createdAt)}</DetailRow>
            {task.startedAt ? (
              <DetailRow label={t("Started")}>{formatTime(task.startedAt)}</DetailRow>
            ) : null}
            {task.completedAt ? (
              <DetailRow label={t("Completed")}>{formatTime(task.completedAt)}</DetailRow>
            ) : null}
            <DetailRow label={t("Completion")}>{taskStateText(workspace.completion)}</DetailRow>
            <DetailRow label={t("Delivery")}>{taskStateText(workspace.delivery)}</DetailRow>
            {task.continueUntilDone ? (
              <DetailRow label={t("Execution")}>{t("Keep fixing until done")}</DetailRow>
            ) : null}
            {resolvedLine ? (
              <DetailRow label={t("Run with")}>
                <Tooltip label={resolvedLine.why}>
                  <span>{resolvedLine.text}</span>
                </Tooltip>
              </DetailRow>
            ) : null}
            <DetailRow label={t("Access")}>{runtimeModeLabel(task.runtimeMode)}</DetailRow>
            <DetailRow label={t("Time limit")}>
              {task.inheritMaxRunMinutes && task.runtimeLimitResolvedAt === undefined
                ? t("Default")
                : (RUN_TIME_LIMIT_OPTIONS.find(
                    (option) => option.value === String(task.maxRunMinutes),
                  )?.label ?? t("{p0} minutes", { p0: task.maxRunMinutes }))}
            </DetailRow>
            {task.branch ? (
              <DetailRow label={t("Branch")}>
                {task.merged
                  ? t("{p0} merged into {p1}", { p0: task.branch, p1: task.baseBranch })
                  : task.branch}
              </DetailRow>
            ) : null}
            {task.worktreeCwd ? (
              <DetailRow label={t("Worktree")}>{task.worktreeCwd}</DetailRow>
            ) : null}
            {task.deliveryCwd ? (
              <DetailRow label={t("Delivery worktree")}>{task.deliveryCwd}</DetailRow>
            ) : null}
            {task.baseBranch ? (
              <DetailRow label={t("Base branch")}>{task.baseBranch}</DetailRow>
            ) : null}
            {task.autoMerged ? (
              <DetailRow label={t("Merge")}>
                {t("Merged automatically")}
                {task.mergedAt ? `, ${formatTime(task.mergedAt)}` : ""}
              </DetailRow>
            ) : null}
            {waitingFor.length > 0 ? (
              <DetailRow label={t("Waiting for")}>
                <BadgeList
                  label={t("Waiting for")}
                  max={5}
                  items={waitingFor.map((title, index) => ({
                    id: `${index}:${title}`,
                    label: title,
                  }))}
                />
              </DetailRow>
            ) : null}
            {task.verifyCommand ? (
              <DetailRow label={t("Check command")}>
                <Code size="caption">{task.verifyCommand}</Code>
              </DetailRow>
            ) : null}
          </DescriptionList>
          {task.diffStat ? (
            <OutputBlock
              aria-label={t("Diff stat")}
              size="caption"
              tone="secondary"
              frame="none"
              scroll
              wrap={false}
              {...surfaceAttributes({ radius: "sm", variant: "card" }, "max-h-48 px-2 py-1.5")}
            >
              {task.diffStat}
            </OutputBlock>
          ) : null}
        </Disclosure>
      </div>
    </Sheet>
  );
}
