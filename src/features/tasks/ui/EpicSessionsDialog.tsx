import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { t } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Modal } from "../../../shared/ui/Modal";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { taskSessionIds } from "../model/backgroundSession";
import type { BoardTask } from "../model/taskClient";
import { taskStatusLabel } from "../model/statusLabels";
import type { TaskEpicsController } from "./TaskEpicsController";
import "./task-epics.css";

/** An epic's worker and review sessions, each opened on its own host. */
export function EpicSessionsDialog({
  epics,
  tasks,
  onOpenSession,
}: {
  epics: TaskEpicsController;
  tasks: BoardTask[];
  onOpenSession: (task: BoardTask, sessionId: string) => void;
}) {
  const epic = epics.sessionsFor;
  if (!epic) return null;
  const epicTasks = tasks.filter(
    (task) => task.machineId === epic.machineId && task.epicId === epic.id,
  );
  return (
    <Modal
      title={t("Task sessions")}
      context={epic.title}
      size="lg"
      onClose={() => epics.setSessionsFor(null)}
    >
      <Text as="div" size="secondary" tone="inherit" className="grid">
        <SectionLabel count={epicTasks.length}>{t("Tasks")}</SectionLabel>
        {epicTasks.length === 0 ? (
          <EmptyState size="inline" description={t("No tasks yet")} />
        ) : null}
        {epicTasks.map((task, index) => {
          const sessions = taskSessionIds(task);
          return (
            <div
              key={task.id}
              {...surfaceAttributes(
                { frame: index < epicTasks.length - 1 ? "pane" : undefined, edge: "bottom" },
                "epic-session-task",
              )}
            >
              <div className="epic-session-head">
                <Text as="span" size="inherit" tone="inherit" weight="medium">
                  {task.title}
                </Text>
                <Badge size="sm" appearance="subtle">
                  {taskStatusLabel(task.status)}
                </Badge>
              </div>
              {task.branch ? (
                <OverflowTooltip
                  label={`${task.branch} ${task.worktreeCwd ?? task.workspace?.checkoutCwd ?? task.cwd}`}
                >
                  <Text size="caption" tone="secondary" truncate>
                    {task.branch}
                  </Text>
                </OverflowTooltip>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {sessions.worker ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    type="button"
                    aria-label={t("Open worker session: {p0}", { p0: task.title })}
                    onClick={() => {
                      epics.setSessionsFor(null);
                      onOpenSession(task, sessions.worker!);
                    }}
                  >
                    {t("Open worker session")}
                  </Button>
                ) : (
                  <Text size="caption" tone="secondary">
                    {t("Session will appear when this task starts.")}
                  </Text>
                )}
                {sessions.review ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    type="button"
                    aria-label={t("Open review session: {p0}", { p0: task.title })}
                    onClick={() => {
                      epics.setSessionsFor(null);
                      onOpenSession(task, sessions.review!);
                    }}
                  >
                    {t("Open review session")}
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </Text>
    </Modal>
  );
}
