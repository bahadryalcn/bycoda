import { TaskModelChoiceLabel } from "./TaskModelChoiceLabel";
import { ModelLabel } from "../../sessions/public/ModelLabel";
import { OverflowTooltip, Tooltip } from "../../../shared/ui/Tooltip";
import { Surface } from "../../../shared/ui/Surface";
import { InlineError } from "../../../shared/ui/InlineError";
import { Text } from "../../../shared/ui/Text";
import { Heading } from "../../../shared/ui/Heading";
import { Fragment, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { ActionHost, InlineMoreAction } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { MessageSquare, Pencil, Square, Trash2 } from "../../../shared/ui/icons";
import { Progress } from "../../../shared/ui/Progress";
import { Spinner } from "../../../shared/ui/Spinner";
import { type BoardGoal } from "../model/goalClient";
import { goalProgress, projectGoal } from "../../../shared/model/workProjection";
import { summaryText } from "../../../shared/model/taskStopSummary";
import type { BoardTask } from "../model/taskClient";
import { TaskBudgetUsage } from "./TaskBudgetControls";
import { RelatedTaskList } from "./RelatedTaskList";
import { epicTasks } from "../model/taskRelatedWork";
import { GoalStatusBadge } from "./GoalStatusBadge";
import { GoalFinalReview } from "./GoalFinalReview";
import { GoalApprovalBar, GoalPlanSteps } from "./GoalPlanSteps";
import { MetaLine } from "./TaskStatusLine";
import "./task-goals.css";

/** One epic as a compact card: its title, how many of its tasks are done, one muted line about
 * where it runs, the planner and an overflow. A plan waiting for approval, a blocked epic and a
 * failed final acceptance open their details at once so the owner's next step is in view; any
 * other epic opens them from the chevron. */
export function GoalCard({
  goal,
  tasks,
  busy,
  pending,
  onApprove,
  onEdit,
  onReplan,
  onError,
  onCancel,
  onDelete,
  onOpenPlanner,
  onRecheckFinal,
  onOpenFinal,
  onSessions,
  onOpenTask,
  layout = "card",
  open: rowOpen = false,
  onToggle,
}: {
  /** `row`: a parent row of the task list; its tasks are the list's own rows under it. */
  layout?: "card" | "row";
  /** Row layout: whether the epic's details and tasks show, owned by the list. */
  open?: boolean;
  onToggle?: () => void;
  goal: BoardGoal;
  /** The tasks on the goal's machine. */
  tasks: readonly BoardTask[];
  busy: boolean;
  pending: boolean;
  onApprove: () => void;
  onEdit: () => void;
  onReplan: (feedback: string) => Promise<unknown>;
  onError: (reason: unknown) => void;
  onCancel: () => void;
  onDelete: () => void;
  onOpenPlanner?: () => void;
  onRecheckFinal?: () => void;
  onOpenFinal?: () => void;
  onSessions: () => void;
  onOpenTask: (task: BoardTask) => void;
}) {
  useLocale();
  const [menuAnchor, setMenuAnchor] = useState<HTMLButtonElement | null>(null);
  // The owner's own choice; until then the epic opens when it needs the owner.
  const [chosenOpen, setChosenOpen] = useState<boolean | null>(null);
  const progress = goalProgress(goal, tasks);
  const planned = epicTasks(goal, tasks);
  // A blocked epic says what stopped its blocked task, as the task card does.
  const stop = goal.planError ? undefined : projectGoal(goal, planned).stop;
  const reason =
    stop && stop.code !== "unrecorded" ? summaryText(stop) : (goal.planError ?? goal.error);
  const finished = goal.status === "done" || goal.status === "cancelled";
  // A cancel that could not stop every task stays actionable until it does.
  const unstopped = Boolean(goal.unstoppedTaskIds?.length);
  const hasDetails =
    !finished ||
    planned.length > 0 ||
    Boolean(
      goal.budgetUsage ||
      goal.budgetStop ||
      goal.budget ||
      (goal.finalAcceptance &&
        (goal.finalAcceptance.status === "passed" || goal.finalAcceptance.status === "failed")),
    );
  const needsOwner =
    goal.status === "awaiting-approval" ||
    goal.status === "blocked" ||
    unstopped ||
    (goal.status !== "cancelled" &&
      goal.finalAcceptance != null &&
      goal.finalAcceptance.status !== "passed");
  const open = hasDetails && (chosenOpen ?? needsOwner);
  const canEdit = !finished;
  const canCancel = !finished || unstopped;
  const canDelete = goal.status !== "planning" && goal.status !== "running";
  const hasSessions = goal.taskIds.length > 0;
  const projects = goal.projects.map((project) => project.name).join(", ");
  const meta = [
    progress.total > 0 ? (
      <span key="progress" className="goal-card-progress">
        <Progress
          compact
          aria-label={t("Epic progress")}
          value={progress.done}
          max={progress.total}
          tone={
            goal.status === "blocked" ? "danger" : goal.status === "done" ? "success" : "neutral"
          }
        />
        <span>{t("{p0}/{p1} done", { p0: progress.done, p1: progress.total })}</span>
      </span>
    ) : null,
    projects ? (
      <OverflowTooltip key="projects" label={projects}>
        <Text
          size="inherit"
          tone="inherit"
          leading="inherit"
          truncate
          className="goal-card-projects"
        >
          {projects}
        </Text>
      </OverflowTooltip>
    ) : null,
    <Fragment key="model">
      {goal.modelChoice && goal.modelChoice.kind !== "fixed" ? (
        <>
          <TaskModelChoiceLabel choice={goal.modelChoice} machineId={goal.machineId} /> ·{" "}
        </>
      ) : null}
      <ModelLabel harness={goal.harness} model={goal.model} />
    </Fragment>,
    goal.machineName,
    goal.stale && !goal.pendingRefresh ? (
      <Text key="offline" size="inherit" tone="warning" leading="inherit">
        {t("Offline")}
      </Text>
    ) : null,
  ].filter(Boolean);
  const menuItems = [
    ...(canEdit
      ? [
          {
            kind: "item" as const,
            id: "edit",
            label: t("Edit"),
            icon: <Pencil className="icon-xs" />,
            disabled: busy || Boolean(goal.stale) || !goal.settingsSupported,
            description: goal.settingsSupported
              ? undefined
              : t("Update the selected host to edit epic settings."),
          },
        ]
      : []),
    ...(hasSessions
      ? [
          {
            kind: "item" as const,
            id: "sessions",
            label: t("Task sessions"),
            icon: <MessageSquare className="icon-xs" />,
          },
        ]
      : []),
    ...((canEdit || hasSessions) && (canCancel || canDelete) ? [{ kind: "sep" as const }] : []),
    ...(canCancel
      ? [
          {
            kind: "item" as const,
            id: "cancel",
            label: t("Cancel"),
            disabled: busy,
            icon: <Square className="icon-xs" />,
          },
        ]
      : []),
    ...(canDelete
      ? [
          {
            kind: "item" as const,
            id: "delete",
            label: t("Delete"),
            disabled: busy,
            danger: true,
            icon: <Trash2 className="icon-xs" />,
          },
        ]
      : []),
  ];
  const actions = (
    <div className="goal-card-actions">
      {pending ? <Spinner size="xs" tone="secondary" delay className="mx-1.5" /> : null}
      {onOpenPlanner ? (
        <Button variant="secondary" size="sm" onClick={onOpenPlanner}>
          {t("Open planner")}
        </Button>
      ) : null}
      {menuItems.length > 0 ? (
        <InlineMoreAction
          reveal="always"
          label={t("More actions")}
          expanded={menuAnchor !== null}
          onOpen={setMenuAnchor}
        />
      ) : null}
      {menuAnchor ? (
        <DropdownMenu
          anchor={menuAnchor}
          label={t("More actions")}
          onClose={() => setMenuAnchor(null)}
          items={menuItems}
          onPick={(id) => {
            if (id === "sessions") onSessions();
            else if (busy) return;
            else if (id === "edit") onEdit();
            else if (id === "cancel") onCancel();
            else if (id === "delete") onDelete();
          }}
        />
      ) : null}
    </div>
  );
  const ownDetails = (
    <>
      <GoalFinalReview
        goal={goal}
        busy={busy}
        onRecheckFinal={onRecheckFinal}
        onOpenFinal={onOpenFinal}
      />
      <TaskBudgetUsage usage={goal.budgetUsage} stop={goal.budgetStop} budget={goal.budget} />
    </>
  );
  const planDetails = (
    <>
      <GoalPlanSteps goal={goal} />
      <GoalApprovalBar
        goal={goal}
        busy={busy}
        onApprove={onApprove}
        onReplan={onReplan}
        onError={onError}
      />
    </>
  );
  const blockedReason =
    (goal.status === "blocked" || unstopped) && reason ? (
      <InlineError className="goal-card-reason" details={reason} />
    ) : null;
  if (layout === "row")
    return (
      <div
        role="group"
        aria-label={goal.title}
        data-goal-status={goal.status}
        aria-busy={pending || undefined}
        className="epic-row"
      >
        {/* Disclosure keeps its body mounted while closed, so a replan draft survives closing. */}
        <Disclosure
          variant="row"
          open={rowOpen}
          onOpenChange={(next) => {
            if (next !== rowOpen) onToggle?.();
          }}
          summaryLabel={t("Epic: {p0}", { p0: goal.title })}
          summary={
            <span className="task-row-text">
              <span className="goal-card-title-row">
                <Text as="span" size="secondary" weight="medium" truncate>
                  {goal.title}
                </Text>
                {goal.status === "running" || goal.status === "done" ? null : (
                  <GoalStatusBadge status={goal.status} />
                )}
              </span>
              <Text as="span" size="caption" tone="muted" truncate>
                {/* One line like a task row; "Epic" names the kind (owner decision K1). */}
                <MetaLine
                  parts={[
                    t("Epic"),
                    progress.total > 0
                      ? t("{p0}/{p1} done", { p0: progress.done, p1: progress.total })
                      : "",
                    projects,
                    goal.machineName,
                    goal.stale && !goal.pendingRefresh ? t("Offline") : "",
                  ].filter(Boolean)}
                />
              </Text>
            </span>
          }
          summaryActions={actions}
        >
          <div className="epic-row-body">
            {ownDetails}
            {planDetails}
          </div>
        </Disclosure>
        {/* Why it stopped stays in view while the row is closed. */}
        {blockedReason ? <div className="epic-row-reason">{blockedReason}</div> : null}
      </div>
    );
  return (
    <Surface
      as="article"
      variant="canvas"
      padding="sm"
      aria-label={goal.title}
      data-goal-status={goal.status}
      aria-busy={pending || undefined}
      className="goal-card"
    >
      <ActionHost
        variant="row"
        interactionTone="neutral"
        pressFeedback={false}
        className="goal-card-head"
      >
        <div className="goal-card-main">
          <div className="goal-card-title-row">
            <Tooltip label={goal.prompt} asChild>
              <Heading size="item" className="goal-card-title" truncate>
                {goal.title}
              </Heading>
            </Tooltip>
            {goal.status === "running" || goal.status === "done" ? null : (
              <GoalStatusBadge status={goal.status} />
            )}
          </div>
          <Text as="div" size="caption" tone="muted" leading="inherit" className="goal-card-meta">
            <MetaLine parts={meta} />
          </Text>
        </div>
        {actions}
      </ActionHost>
      {blockedReason}
      {/* Disclosure keeps its body mounted while closed, so a replan draft survives collapsing. */}
      {hasDetails ? (
        <Disclosure
          variant="compact"
          summary={t("Details")}
          open={open}
          onOpenChange={setChosenOpen}
          className="goal-card-body"
        >
          {ownDetails}
          <RelatedTaskList label={t("Tasks")} tasks={planned} onOpen={onOpenTask} />
          {planDetails}
        </Disclosure>
      ) : null}
    </Surface>
  );
}
