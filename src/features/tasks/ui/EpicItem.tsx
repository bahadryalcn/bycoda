import type { ComponentProps } from "react";
import { approveGoal, goalKey, recheckGoalFinalReview, replanGoal } from "../model/goalClient";
import type { BoardGoal } from "../model/goalClient";
import type { BoardTask } from "../model/taskClient";
import { GoalCard } from "./GoalCard";
import type { TaskGoalsController } from "./TaskGoalsController";

/** One epic of the board, bound to the goal controller: a list parent row or a board card. */
export function EpicItem({
  goal,
  goals,
  tasks,
  acting,
  onOpenTask,
  ...layout
}: {
  goal: BoardGoal;
  goals: TaskGoalsController;
  /** The board's tasks; the card picks the epic's own. */
  tasks: readonly BoardTask[];
  acting: string | null;
  onOpenTask: (task: BoardTask) => void;
} & Pick<ComponentProps<typeof GoalCard>, "layout" | "open" | "onToggle">) {
  const key = goalKey(goal.machineId, goal.id);
  return (
    <GoalCard
      {...layout}
      goal={goal}
      tasks={tasks.filter((task) => task.machineId === goal.machineId)}
      onOpenTask={onOpenTask}
      busy={acting != null}
      pending={acting === `goal:${key}`}
      onApprove={() => goals.actOn(goal, () => approveGoal(goal)).catch(goals.report)}
      onEdit={() => goals.startEditing(goal)}
      onReplan={(feedback) => goals.actOn(goal, () => replanGoal(goal, feedback))}
      onError={goals.report}
      onCancel={() => goals.cancel(goal)}
      onDelete={() => goals.remove(goal)}
      onSessions={() => goals.setSessionsFor(goal)}
      onOpenPlanner={goal.plannerSessionId ? () => goals.openPlanner(goal) : undefined}
      onRecheckFinal={() =>
        goals.actOn(goal, () => recheckGoalFinalReview(goal)).catch(goals.report)
      }
      onOpenFinal={() => goals.openFinal(goal)}
    />
  );
}
