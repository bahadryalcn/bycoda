import { LiveText } from "../../../shared/ui/LiveText";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { type BoardTask } from "../model/taskClient";
import { TASK_COLUMNS, type TaskColumn } from "../model/hostTasks";
import { formatNumber, t, useLocale } from "../../../shared/i18n";
import { type ComponentProps, type ReactNode, useMemo, useState } from "react";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import type { TaskCard } from "./TaskBoardCard";
import { TaskBoardColumn } from "./TaskBoardColumn";
import type { BoardEpic } from "../model/epicClient";
import { epicColumn } from "../model/taskGroups";
import { columnLabel } from "../model/taskColumnLabel";
import { createTaskBoardDrag, taskCardKey, useTaskBoardDrag } from "./taskBoardDrag";
import "./task-board.css";

/** The board's columns: cards grouped by status, with drag and drop between and
 * within them. Which card is being dragged, and over which column, lives in a small
 * drag store the lanes and cards subscribe to; every move goes to the board owner
 * through `onTaskDrop`. */
export function TaskBoardColumns({
  tasks,
  visibleTasks,
  columns,
  orders,
  compactColumn,
  onCompactColumnChange,
  now,
  acting,
  bulkBusy,
  selectedKey,
  openingSessions,
  taskContext,
  planningLabel,
  actionsFor,
  onOpen,
  onTaskDrop,
  empty,
  epics = [],
  renderEpic,
}: {
  /** Epics listed on the board, each as a card in the column of its own state. */
  epics?: readonly BoardEpic[];
  renderEpic?: (epic: BoardEpic) => ReactNode;
  tasks: BoardTask[];
  visibleTasks: BoardTask[];
  columns: ReadonlyMap<TaskColumn, BoardTask[]>;
  orders: ReadonlyMap<string, string>;
  compactColumn: TaskColumn | "all";
  onCompactColumnChange: (value: TaskColumn | "all") => void;
  now: number;
  acting: string | null;
  bulkBusy: boolean;
  selectedKey: string | null;
  openingSessions: ReadonlySet<string>;
  taskContext: (task: BoardTask) => {
    project: string;
    epic?: string;
    waitingFor: string[];
    helperFailure?: string;
  };
  planningLabel: (task: BoardTask) => string;
  actionsFor: ComponentProps<typeof TaskCard>["actionsFor"];
  onOpen: (key: string) => void;
  onTaskDrop: (task: BoardTask, column: TaskColumn, before?: BoardTask) => Promise<void>;
  /** Shown instead of the columns when no task is visible; the board owner knows why. */
  empty: ReactNode;
}) {
  useLocale();
  const [drag] = useState(createTaskBoardDrag);
  // Only drag start and end re-render the board; `dragover` cues stay in the lanes and cards.
  const draggedKey = useTaskBoardDrag(drag, (state) => state.draggedKey);
  // One index per task list change, so every drag event resolves its task without a scan.
  const tasksByKey = useMemo(
    () => new Map(visibleTasks.map((task) => [taskCardKey(task), task])),
    [visibleTasks],
  );
  const findTask = useStableCallback((key: string | null) =>
    key ? tasksByKey.get(key) : undefined,
  );
  const dropTask = useStableCallback((task: BoardTask, column: TaskColumn, before?: BoardTask) => {
    drag.end();
    void onTaskDrop(task, column, before);
  });
  const draggedTask = findTask(draggedKey);
  // Grouped once per epic list change, so a memoized column re-renders only for its own epics.
  const epicColumns = useMemo(
    () =>
      new Map(
        TASK_COLUMNS.map((status) => [status, epics.filter((epic) => epicColumn(epic) === status)]),
      ),
    [epics],
  );
  const hasItems = tasks.length > 0 || (renderEpic !== undefined && epics.length > 0);
  return (
    <>
      <LiveText
        className="sr-only"
        text={
          draggedTask
            ? t("Moving “{p0}”. Drop it on a column, or use the card's move actions.", {
                p0: draggedTask.title,
              })
            : ""
        }
      />
      {hasItems ? (
        <div className="task-board-column-picker">
          <SearchableSelect
            hideLabel
            label={t("Column")}
            searchable={false}
            value={compactColumn}
            options={[
              { value: "all", label: t("All") },
              ...TASK_COLUMNS.map((status) => {
                const count =
                  columns.get(status)!.length + (renderEpic ? epicColumns.get(status)!.length : 0);
                const label = columnLabel(status);
                return {
                  value: status,
                  label: count ? `${label} (${formatNumber(count)})` : label,
                };
              }),
            ]}
            onChange={(value) => onCompactColumnChange(value as TaskColumn | "all")}
          />
        </div>
      ) : null}
      {hasItems ? null : empty}
      {hasItems ? (
        <div className="task-board-columns" data-dragging={draggedKey !== null || undefined}>
          {TASK_COLUMNS.map((status) => (
            <TaskBoardColumn
              key={status}
              status={status}
              column={columns.get(status)!}
              compactSelected={compactColumn === "all" || compactColumn === status}
              drag={drag}
              findTask={findTask}
              onDropTask={dropTask}
              now={now}
              acting={acting}
              bulkBusy={bulkBusy}
              selectedKey={selectedKey}
              openingSessions={openingSessions}
              orders={orders}
              taskContext={taskContext}
              planningLabel={planningLabel}
              actionsFor={actionsFor}
              onOpen={onOpen}
              epics={renderEpic ? epicColumns.get(status) : undefined}
              renderEpic={renderEpic}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}
