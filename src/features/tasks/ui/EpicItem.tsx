import type { ComponentProps } from "react";
import { approveEpic, epicKey, recheckEpicFinalReview, replanEpic } from "../model/epicClient";
import type { BoardEpic } from "../model/epicClient";
import type { BoardTask } from "../model/taskClient";
import { EpicCard } from "./EpicCard";
import type { TaskEpicsController } from "./TaskEpicsController";

/** One epic of the board, bound to the epic controller: a list parent row or a board card. */
export function EpicItem({
  epic,
  epics,
  tasks,
  acting,
  onOpenTask,
  ...layout
}: {
  epic: BoardEpic;
  epics: TaskEpicsController;
  /** The board's tasks; the card picks the epic's own. */
  tasks: readonly BoardTask[];
  acting: string | null;
  onOpenTask: (task: BoardTask) => void;
} & Pick<
  ComponentProps<typeof EpicCard>,
  "layout" | "open" | "onToggle" | "sprintName" | "onSprint"
>) {
  const key = epicKey(epic.machineId, epic.id);
  return (
    <EpicCard
      {...layout}
      epic={epic}
      tasks={tasks.filter((task) => task.machineId === epic.machineId)}
      onOpenTask={onOpenTask}
      busy={acting != null}
      pending={acting === `goal:${key}`}
      onApprove={() => epics.actOn(epic, () => approveEpic(epic)).catch(epics.report)}
      onEdit={() => epics.startEditing(epic)}
      onReplan={(feedback) => epics.actOn(epic, () => replanEpic(epic, feedback))}
      onError={epics.report}
      onCancel={() => epics.cancel(epic)}
      onDelete={() => epics.remove(epic)}
      onSessions={() => epics.setSessionsFor(epic)}
      onOpenPlanner={epic.plannerSessionId ? () => epics.openPlanner(epic) : undefined}
      onRecheckFinal={() =>
        epics.actOn(epic, () => recheckEpicFinalReview(epic)).catch(epics.report)
      }
      onOpenFinal={() => epics.openFinal(epic)}
    />
  );
}
