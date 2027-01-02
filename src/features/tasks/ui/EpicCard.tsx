import { Badge } from "../../../shared/ui/Badge";
import { TaskModelChoiceLabel } from "./TaskModelChoiceLabel";
import { ModelLabel } from "../../sessions/public/ModelLabel";
import { OverflowTooltip, Tooltip } from "../../../shared/ui/Tooltip";
import { Surface } from "../../../shared/ui/Surface";
import { InlineError } from "../../../shared/ui/InlineError";
import { Text } from "../../../shared/ui/Text";
import { Heading } from "../../../shared/ui/Heading";
import { useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { ActionHost, InlineMoreAction } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { CalendarDays, MessageSquare, Pencil, Square, Trash2 } from "../../../shared/ui/icons";
import { Progress } from "../../../shared/ui/Progress";
import { Spinner } from "../../../shared/ui/Spinner";
import { type BoardEpic } from "../model/epicClient";
import { epicProgress, projectEpic } from "../../../shared/model/workProjection";
import { summaryText } from "../../../shared/model/taskStopSummary";
import type { BoardTask } from "../model/taskClient";
import { TaskBudgetUsage } from "./TaskBudgetControls";
import { RelatedTaskList } from "./RelatedTaskList";
import { epicTasks } from "../model/taskRelatedWork";
import { EpicStatusBadge } from "./EpicStatusBadge";
import { EpicFinalReview } from "./EpicFinalReview";
import { EpicApprovalBar, EpicPlanSteps } from "./EpicPlanSteps";
import { MetaLine } from "../../../shared/ui/MetaLine";
import "./task-epics.css";

/** One epic as a compact card: its title, how many of its tasks are done, one muted line about
 * where it runs, the planner and an overflow. A plan waiting for approval, a blocked epic and a
 * failed final acceptance open their details at once so the owner's next step is in view; any
 * other epic opens them from the chevron. */
export function EpicCard({
  epic,
  tasks,
  busy,
  pending,
  onApprove,
  onEdit,
  sprintName,
  onSprint,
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
  epic: BoardEpic;
  /** The tasks on the epic's machine. */
  tasks: readonly BoardTask[];
  busy: boolean;
  pending: boolean;
  onApprove: () => void;
  onEdit: () => void;
  sprintName?: string;
  onSprint?: () => void;
  onReplan: (feedback: string) => Promise<boolean | void>;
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
  const progress = epicProgress(epic, tasks);
  const finalStatus =
    epic.finalReview && epic.status !== "cancelled" ? epic.finalAcceptance?.status : undefined;
  const stage = (
    <>
      {epic.status === "awaiting-approval" ? (
        <Badge tone="warning">{t("Awaiting plan approval")}</Badge>
      ) : epic.status === "planning" && epic.feedback ? (
        <Badge tone="info">{t("Replanning")}</Badge>
      ) : epic.status === "blocked" ? (
        <Badge tone="danger">{t("Blocked")}</Badge>
      ) : epic.status === "planning" || epic.status === "cancelled" ? (
        <EpicStatusBadge status={epic.status} />
      ) : null}
      {finalStatus ? (
        <Badge
          tone={finalStatus === "failed" ? "danger" : finalStatus === "passed" ? "success" : "info"}
        >
          {t("Final review")},{" "}
          {finalStatus === "failed"
            ? t("Failed")
            : finalStatus === "passed"
              ? t("Verified")
              : finalStatus === "running"
                ? t("Running")
                : t("Queued")}
        </Badge>
      ) : null}
    </>
  );
  const planned = epicTasks(epic, tasks);
  // A blocked epic says what stopped its blocked task, as the task card does.
  const stop = epic.planError ? undefined : projectEpic(epic, planned).stop;
  const reason =
    stop && stop.code !== "unrecorded" ? summaryText(stop) : (epic.planError ?? epic.error);
  const finished = epic.status === "done" || epic.status === "cancelled";
  // A cancel that could not stop every task stays actionable until it does.
  const unstopped = Boolean(epic.unstoppedTaskIds?.length);
  const hasDetails =
    !finished ||
    planned.length > 0 ||
    Boolean(
      epic.budgetUsage ||
      epic.budgetStop ||
      epic.budget ||
      (epic.finalAcceptance &&
        (epic.finalAcceptance.status === "passed" || epic.finalAcceptance.status === "failed")),
    );
  const needsOwner =
    epic.status === "awaiting-approval" ||
    epic.status === "blocked" ||
    unstopped ||
    (epic.status !== "cancelled" &&
      epic.finalAcceptance != null &&
      epic.finalAcceptance.status !== "passed");
  const open = hasDetails && (chosenOpen ?? needsOwner);
  const canEdit = !finished;
  const canCancel = !finished || unstopped;
  const canDelete = epic.status !== "planning" && epic.status !== "running";
  const hasSessions = epic.taskIds.length > 0;
  const projects = epic.projects.map((project) => project.name).join(", ");
  const meta = [
    progress.total > 0 ? (
      <span key="progress" className="epic-card-progress">
        <Progress
          compact
          aria-label={t("Epic progress")}
          value={progress.done}
          max={progress.total}
          tone={
            epic.status === "blocked" ? "danger" : epic.status === "done" ? "success" : "neutral"
          }
        />
        <span>{t("{p0}/{p1} done", { p0: progress.done, p1: progress.total })}</span>
      </span>
    ) : null,
    sprintName,
    projects ? (
      <OverflowTooltip key="projects" label={projects}>
        <Text
          size="inherit"
          tone="inherit"
          leading="inherit"
          truncate
          className="epic-card-projects"
        >
          {projects}
        </Text>
      </OverflowTooltip>
    ) : null,
    epic.modelChoice && epic.modelChoice.kind !== "fixed" ? (
      <TaskModelChoiceLabel key="choice" choice={epic.modelChoice} machineId={epic.machineId} />
    ) : null,
    <ModelLabel key="model" harness={epic.harness} model={epic.model} />,
    epic.machineName !== t("this computer") && epic.machineName,
    epic.stale && !epic.pendingRefresh ? (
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
            disabled: busy || Boolean(epic.stale) || !epic.settingsSupported,
            description: epic.settingsSupported
              ? undefined
              : t("Update the selected host to edit epic settings."),
          },
        ]
      : []),
    ...(onSprint
      ? [
          {
            kind: "item" as const,
            id: "sprint",
            label: sprintName ? t("Sprint") : t("Add to sprint"),
            icon: <CalendarDays className="icon-xs" />,
            disabled: busy || Boolean(epic.stale),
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
    ...((canEdit || onSprint || hasSessions) && (canCancel || canDelete)
      ? [{ kind: "sep" as const }]
      : []),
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
    <div className="epic-card-actions">
      <span className="inline-grid size-3 shrink-0 place-items-center">
        {pending ? <Spinner size="xs" tone="secondary" delay /> : null}
      </span>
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
            else if (id === "sprint") onSprint?.();
            else if (id === "cancel") onCancel();
            else if (id === "delete") onDelete();
          }}
        />
      ) : null}
    </div>
  );
  const displayedReason = epic.status === "blocked" || unstopped ? reason : undefined;
  const ownDetails = (
    <>
      <EpicFinalReview
        epic={epic}
        displayedReason={displayedReason}
        busy={busy}
        onRecheckFinal={onRecheckFinal}
        onOpenFinal={onOpenFinal}
      />
      <TaskBudgetUsage usage={epic.budgetUsage} stop={epic.budgetStop} budget={epic.budget} />
    </>
  );
  const planDetails = (
    <>
      <EpicPlanSteps epic={epic} />
      <EpicApprovalBar
        epic={epic}
        busy={busy}
        onApprove={onApprove}
        onReplan={onReplan}
        onError={onError}
      />
    </>
  );
  const blockedReason = displayedReason ? (
    <InlineError className="epic-card-reason" details={displayedReason} />
  ) : null;
  if (layout === "row")
    return (
      <div
        role="group"
        aria-label={epic.title}
        data-epic-status={epic.status}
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
          summaryLabel={t("Epic: {p0}", { p0: epic.title })}
          summary={
            <span className="task-row-text">
              <span className="epic-card-title-row @max-[420px]/epic-card:flex-wrap">
                <Text as="span" size="secondary" tone="primary" truncate>
                  {epic.title}
                </Text>
                {stage}
              </span>
              <Text as="span" size="caption" tone="muted" truncate>
                {/* One line like a task row; "Epic" names the kind (owner decision K1). */}
                <MetaLine
                  items={[
                    t("Epic"),
                    progress.total > 0
                      ? t("{p0}/{p1} done", { p0: progress.done, p1: progress.total })
                      : "",
                    sprintName,
                    projects,
                    epic.machineName !== t("this computer") && epic.machineName,
                    epic.stale && !epic.pendingRefresh ? t("Offline") : "",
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
      aria-label={epic.title}
      data-epic-status={epic.status}
      aria-busy={pending || undefined}
      className="epic-card"
    >
      <ActionHost
        variant="row"
        interactionTone="neutral"
        pressFeedback={false}
        className="epic-card-head"
      >
        <div className="epic-card-main">
          <div className="epic-card-title-row @max-[420px]/epic-card:flex-wrap">
            <Tooltip label={epic.prompt} asChild>
              <Heading size="item" className="epic-card-title" truncate>
                {epic.title}
              </Heading>
            </Tooltip>
            {stage}
          </div>
          <Text
            as="div"
            size="caption"
            tone="muted"
            leading="inherit"
            className="epic-card-meta flex-wrap"
          >
            <MetaLine items={meta} />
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
          className="epic-card-body grid-cols-[minmax(0,1fr)] *:min-w-0 [&_ul>li]:min-w-0"
        >
          {ownDetails}
          <RelatedTaskList label={t("Tasks")} tasks={planned} onOpen={onOpenTask} />
          {planDetails}
        </Disclosure>
      ) : null}
    </Surface>
  );
}
