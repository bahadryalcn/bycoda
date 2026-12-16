import { useT } from "../../../shared/i18n";
import { ActionHost, InlineTextAction } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { ContinuousList } from "../../../shared/ui/ContinuousList";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Spinner } from "../../../shared/ui/Spinner";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { Surface } from "../../../shared/ui/Surface";
import { Text, type TextTone } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { projectDisplayNameFrom, useProjectLabels } from "../../projects/public/projectNames";
import { resolveModel } from "../../sessions/public/models";
import { taskStateText } from "../model/taskTextLabels";
import { taskWorkspaceState } from "../../workspaces/public/taskWorkspaceState";
import { bulkTaskKey } from "../model/taskBulkActions";
import { type BoardTask, taskTimeLabel } from "../model/taskClient";
import {
  TASK_GROUPS,
  epicGroup,
  taskGroup,
  taskGroupLabel,
  type TaskGroup,
} from "../model/taskGroups";
import { epicKey, type BoardEpic } from "../model/epicClient";
import { useState, type ReactNode } from "react";
import { canTakeOverBlockedTask, taskRequiresInstructions } from "../model/taskRules";
import {
  QUIET_TASK_STATUS,
  type TaskStatusKind,
  type TaskStatusTone,
} from "../model/taskStatusLine";
import { AssistantTaskBadge } from "./AssistantTaskBadge";
import { TaskActions, type TaskActionHandlers } from "./TaskCardActions";
import { MetaLine, renewedApprovalDetail, taskDisplayStatus } from "./TaskStatusLine";
import "./task-board.css";

const RUNNING_KINDS: ReadonlySet<TaskStatusKind> = new Set(["running", "verifying", "correcting"]);

/** The ink of the state word in a row's meta line. */
const STATE_TONE: Record<TaskStatusTone, TextTone> = {
  neutral: "secondary",
  accent: "info",
  info: "info",
  success: "success",
  warning: "warning",
  danger: "danger",
};

/** A sprint the task was created for but could not join, shown on its row with a retry. */
export type TaskSprintNotice = { message: string; onRetry: () => void; retrying?: boolean };

type ListItem =
  | { kind: "task"; key: string; group: TaskGroup; task: BoardTask; depth: 0 | 1 }
  | { kind: "epic"; key: string; group: TaskGroup; epic: BoardEpic };

/**
 * The task list: tasks and epics in sections by state (needs you, blocked, running, to do, done),
 * with a count only when the filter bar doesn't already show it. A row names its task, one muted meta line and its next
 * action; everything else is in the row's overflow. An epic is a parent row: closed by default,
 * open by itself while it needs the owner, and open it lists its tasks as indented rows. Rows
 * keep their `machineId:id` key, so selection, the open detail and the virtual window do not
 * depend on the section a task sits in.
 */
export function TaskList({
  tasks,
  filterCounts,
  selectedFilter,
  epics = [],
  epicTasks,
  renderEpic,
  selection,
  selected,
  activeKey,
  onToggle,
  onOpen,
  onRetry,
  disabled,
  planningLabel,
  sprintNotice,
  actionsFor,
  now,
  stateKey = "task-list",
}: {
  stateKey?: string;
  filterCounts?: ReadonlyMap<string, number>;
  selectedFilter?: string | null;
  /** Epics listed as parent rows, each in the section of its own state. */
  epics?: readonly BoardEpic[];
  /** An epic's tasks, in plan order, listed under it while it is open. */
  epicTasks?: (epic: BoardEpic) => readonly BoardTask[];
  /** The epic's own row: title, state, progress, actions and, while open, its details. */
  renderEpic?: (epic: BoardEpic, state: { open: boolean; onToggle: () => void }) => ReactNode;
  sprintNotice?: (task: BoardTask) => TaskSprintNotice | undefined;
  /** Re-queues a blocked task from its row when `actionsFor` is not given. */
  onRetry?: (task: BoardTask) => void;
  tasks: readonly BoardTask[];
  selection: boolean;
  selected: ReadonlySet<string>;
  /** The task whose detail panel is open. */
  activeKey?: string | null;
  onToggle: (task: BoardTask, checked: boolean) => void;
  onOpen: (task: BoardTask) => void;
  disabled?: boolean;
  planningLabel?: (task: BoardTask) => string;
  /** The action handlers of a row. Without them a row offers only Retry through `onRetry`. */
  actionsFor?: (task: BoardTask) => TaskActionHandlers;
  /** The clock for the elapsed time of a row; without it rows show no elapsed time. */
  now?: number;
}) {
  const t = useT();
  const projectLabels = useProjectLabels();
  // The owner's own open/closed choice per epic; until then an epic opens while it needs them.
  const [chosenOpen, setChosenOpen] = useState<ReadonlyMap<string, boolean>>(new Map());
  // The machine name only tells rows apart when the list spans several machines.
  const showMachine = new Set(tasks.map((task) => task.machineId)).size > 1;
  // Sections in display order: epics first, then tasks, each keeping its own order.
  const items: ListItem[] = [];
  const sectionCounts = new Map<string, { group: TaskGroup; count: number }>();
  for (const group of TASK_GROUPS) {
    const start = items.length;
    for (const epic of epics) {
      if (epicGroup(epic) !== group) continue;
      const key = `epic:${epicKey(epic.machineId, epic.id)}`;
      items.push({ kind: "epic", key, group, epic });
      if (!(chosenOpen.get(key) ?? group === "needsYou")) continue;
      for (const task of epicTasks?.(epic) ?? [])
        items.push({ kind: "task", key: `${key}:${bulkTaskKey(task)}`, group, task, depth: 1 });
    }
    for (const task of tasks)
      if (taskGroup(task) === group)
        items.push({ kind: "task", key: bulkTaskKey(task), group, task, depth: 0 });
    if (items.length > start)
      sectionCounts.set(items[start].key, {
        group,
        count: items.slice(start).filter((item) => item.kind === "epic" || !item.depth).length,
      });
  }
  const activeItem = items.find(
    (item) => item.kind === "task" && `${item.task.machineId}:${item.task.id}` === activeKey,
  );
  const renderTask = (task: BoardTask, depth: 0 | 1) => {
    const key = bulkTaskKey(task);
    const status = taskDisplayStatus(task);
    const isActive = activeKey === `${task.machineId}:${task.id}`;
    const handlers = actionsFor?.(task);
    const retry =
      !handlers &&
      onRetry &&
      task.status === "blocked" &&
      !taskRequiresInstructions(task) &&
      !canTakeOverBlockedTask(task);
    // The section already names plain states; the row names the ones that add information.
    const workspace = taskWorkspaceState(task);
    const showState =
      !QUIET_TASK_STATUS.has(status.kind) ||
      task.status === "queued" ||
      task.status === "review" ||
      workspace.needsRenewedApproval;
    // A failure's or warning's reason belongs on the row, not only in the hover hint.
    const reason =
      showState &&
      (workspace.needsRenewedApproval || status.tone === "danger" || status.tone === "warning")
        ? (status.detail ?? "")
        : "";
    // The hover hint carries the full error only when it adds text the row does not show.
    const fullError = task.error ?? task.mergeError ?? "";
    const stateText = showState ? (
      <Text as="span" size="inherit" tone={STATE_TONE[status.tone]} data-task-status={status.kind}>
        {status.label}
      </Text>
    ) : null;
    // Delivery state is in the status line; keep it out of the planning part.
    const planning = (planningLabel?.(task) ?? "")
      .split(" · ")
      .filter((part) => part && part !== status.label && part !== renewedApprovalDetail())
      .join(" · ");
    const elapsed = now === undefined ? "" : taskTimeLabel(task, now);
    const parts = [
      workspace.needsRenewedApproval
        ? `${taskStateText(workspace.completion)} · ${taskStateText(workspace.delivery)}`
        : "",
      stateText && fullError && fullError !== reason ? (
        <Tooltip key="state" details={[fullError]}>
          {stateText}
        </Tooltip>
      ) : (
        stateText
      ),
      reason,
      projectDisplayNameFrom(task.cwd, projectLabels),
      showMachine ? task.machineName : "",
      task.harness ? resolveModel(task.harness, task.model).name : "",
      elapsed,
      task.stale && !task.pendingRefresh ? t("Offline") : "",
      planning,
    ].filter(Boolean);
    const notice = sprintNotice?.(task);
    return (
      <div className="task-list-item" data-depth={depth}>
        <ActionHost
          variant="row"
          controlMinHeight="compact"
          padding={{ inline: "md", block: "sm" }}
          selected={selected.has(key) || isActive}
          data-selected={selected.has(key) || undefined}
          data-active={isActive || undefined}
          className="task-management-row flex min-w-0 items-center gap-1"
        >
          {selection ? (
            <Checkbox
              label={<span className="sr-only">{t("Select task: {p0}", { p0: task.title })}</span>}
              disabled={disabled}
              disabledReason={disabled ? t("Wait for the current operation to finish") : undefined}
              checked={selected.has(key)}
              onChange={(event) => onToggle(task, event.currentTarget.checked)}
            />
          ) : null}
          <Button
            data-action-primary=""
            variant="item"
            aria-current={isActive ? "true" : undefined}
            aria-label={task.title}
            className="min-w-0 flex-1 items-center gap-2 text-start"
            onClick={() => onOpen(task)}
          >
            <span aria-hidden="true" className="grid shrink-0 place-items-center">
              {RUNNING_KINDS.has(status.kind) ? (
                <Spinner size="xs" tone="info" />
              ) : (
                <StatusDot tone={status.tone} />
              )}
            </span>
            <span className="task-row-text">
              <Text as="span" size="secondary" tone="primary" truncate>
                {task.title}
              </Text>
              <Text as="span" size="caption" tone="muted" truncate>
                <MetaLine parts={parts} />
              </Text>
            </span>
            <AssistantTaskBadge task={task} />
          </Button>
          {handlers ? (
            <TaskActions task={task} className="task-row-actions" {...handlers} />
          ) : retry ? (
            <InlineTextAction onClick={() => onRetry(task)} disabled={disabled}>
              {t("Retry")}
            </InlineTextAction>
          ) : null}
        </ActionHost>
        {notice ? (
          <div className="task-row-notice">
            <Text as="span" size="caption" tone="warning" className="min-w-0">
              {notice.message}
            </Text>
            <InlineTextAction onClick={notice.onRetry} disabled={disabled || notice.retrying}>
              {t("Retry")}
            </InlineTextAction>
          </div>
        ) : null}
      </div>
    );
  };
  return (
    <Surface
      variant="card"
      frame="card"
      radius="card"
      padding="sm"
      className="grid min-w-0 content-start"
    >
      <ContinuousList
        items={items}
        itemKey={(item) => item.key}
        stateKey={stateKey}
        requiredKey={activeItem?.key ?? null}
        label={t("Tasks")}
        estimateSize={52}
        renderItem={(item) => {
          const section = sectionCounts.get(item.key);
          return (
            <>
              {section && section.group !== selectedFilter ? (
                <div className="task-list-heading">
                  <SectionLabel
                    as="h3"
                    count={
                      filterCounts?.get(section.group) === section.count ? undefined : section.count
                    }
                    data-task-group={section.group}
                  >
                    {taskGroupLabel(section.group)}
                  </SectionLabel>
                </div>
              ) : null}
              {item.kind === "task"
                ? renderTask(item.task, item.depth)
                : renderEpic?.(item.epic, {
                    open: chosenOpen.get(item.key) ?? item.group === "needsYou",
                    onToggle: () =>
                      setChosenOpen((current) =>
                        new Map(current).set(
                          item.key,
                          !(current.get(item.key) ?? item.group === "needsYou"),
                        ),
                      ),
                  })}
            </>
          );
        }}
      />
    </Surface>
  );
}
