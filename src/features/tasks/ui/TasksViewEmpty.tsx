import { FailureState } from "../../../shared/ui/FailureState";
import { useT } from "../../../shared/i18n";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { WorkConnectionNotice, type WorkMachineIssueInput } from "../public/WorkConnectionNotice";
import { TasksEmptyState } from "./TasksEmptyState";

/** One answer for "no task is visible": unreadable scope, filters hiding tasks, or empty board. */
export function TasksViewEmpty({
  unreadable,
  unavailableMachines,
  retrying,
  hasVisibleTasks,
  narrowed,
  onboarding,
  createDisabled,
  epicDisabled,
  onRetry,
  onReset,
  onCreate,
  onCreateEpic,
  onCreateRepeat,
  emptySprint = false,
  onBacklog,
}: {
  unreadable: string | null;
  unavailableMachines?: readonly WorkMachineIssueInput[];
  retrying: boolean;
  hasVisibleTasks: boolean;
  narrowed: boolean;
  onboarding: boolean;
  createDisabled: boolean;
  epicDisabled: boolean;
  onRetry: () => void;
  onReset: () => void;
  onCreate: () => void;
  onCreateEpic: () => void;
  onCreateRepeat?: () => void;
  emptySprint?: boolean;
  onBacklog?: () => void;
  onSprints?: () => void;
}) {
  const t = useT();
  if (unavailableMachines?.length) {
    return (
      <WorkConnectionNotice
        variant="panel"
        subject="tasks"
        machines={unavailableMachines}
        onRetry={onRetry}
        retrying={retrying}
      />
    );
  }
  if (unreadable)
    return (
      <FailureState
        context="panel"
        title={t("Tasks unavailable")}
        illustration="unreachable"
        description={unreadable}
        onRetry={onRetry}
        retrying={retrying}
      />
    );
  if (emptySprint)
    return (
      <EmptyState
        context="panel"
        title={t("No tasks in this sprint")}
        description={t("Add tasks from the backlog to plan this sprint.")}
        illustration="no-sessions"
        action={onBacklog ? { label: t("Browse tasks"), onClick: onBacklog } : undefined}
      />
    );
  if (narrowed)
    return (
      <EmptyState
        context="panel"
        kind="filtered"
        illustration="search-empty"
        description={t("No tasks match your search or filters.")}
        onReset={onReset}
      />
    );
  if (hasVisibleTasks)
    return (
      <EmptyState
        context="panel"
        kind="empty"
        illustration="no-tasks"
        title={t("No tasks to show")}
      />
    );
  // The empty board owns the New work action.
  if (onboarding)
    return (
      <TasksEmptyState
        onCreate={onCreate}
        disabled={createDisabled}
        epicDisabled={epicDisabled}
        onCreateEpic={onCreateEpic}
        onCreateRepeat={onCreateRepeat}
      />
    );
  return (
    <EmptyState context="panel" kind="empty" illustration="no-tasks" title={t("No tasks yet")} />
  );
}
