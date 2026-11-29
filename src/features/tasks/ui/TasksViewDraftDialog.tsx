import { useState } from "react";
import { useT } from "../../../shared/i18n";
import type { RemoteMachine } from "../../connections";
import type { RecentProject } from "../../projects/public/recents";
import type { TaskDraft } from "../model/taskClient";
import type { ComposedWork } from "../model/workComposeClient";
import {
  composerDraftFromGoal,
  goalSettingsFromComposer,
  newComposerDraft,
  type WorkComposerDraft,
} from "../model/workComposerDraft";
import type { TaskGoalsController } from "./TaskGoalsController";
import { WorkComposerDialog } from "./WorkComposerDialog";

/** The board's new/edit dialog, now the work composer. The board hands over the task draft to
 * start from and receives task saves as before; plans and repeats are created here. */
export function TasksViewDraftDialog({
  draft: seed,
  recents,
  machines,
  todoCapable,
  saving,
  notice,
  sprintName,
  sprintIntent,
  onClose,
  onSave,
  onComposed,
  choice,
}: {
  /** The draft to start from; a different one restarts the form. */
  draft: TaskDraft;
  /** How and when the form opens, e.g. `{ shape: "plan" }` for New epic. */
  choice?: Partial<Pick<WorkComposerDraft, "shape" | "when">>;
  recents: RecentProject[];
  machines: RemoteMachine[];
  todoCapable: RemoteMachine[];
  saving: boolean;
  /** The sentence for the last failed save; already written for the owner. */
  notice: string | null;
  sprintName: string | undefined;
  /** The sprint being shown; a plan made here carries it (K12: a repeat never does). */
  sprintIntent?: WorkComposerDraft["sprintIntent"];
  onClose: () => void;
  onSave: (mode: "todo" | "queued" | "save", draft: TaskDraft) => void;
  /** A plan or repeat was created; absent closes the dialog and lets the board's reads catch up. */
  onComposed?: (result: ComposedWork, draft: WorkComposerDraft) => void;
}) {
  const t = useT();
  const composerFor = (task: TaskDraft) => ({
    ...newComposerDraft(task, choice),
    ...(!task.id && sprintIntent ? { sprintIntent } : {}),
  });
  const [composerSeed, setComposerSeed] = useState<WorkComposerDraft>(() => composerFor(seed));
  const [seenSeed, setSeenSeed] = useState(seed);
  if (seenSeed !== seed) {
    setSeenSeed(seed);
    setComposerSeed(composerFor(seed));
  }
  return (
    <WorkComposerDialog
      draft={composerSeed}
      context={!seed.id && sprintName ? `${t("Sprint")}: ${sprintName}` : undefined}
      recents={recents}
      machines={machines}
      todoCapable={todoCapable}
      saving={saving}
      notice={notice}
      onClose={onClose}
      onSaveTask={onSave}
      onComposed={(result, draft) => {
        if (onComposed) onComposed(result, draft);
        else onClose();
      }}
    />
  );
}

/** An epic's settings in the composer's edit mode; saved through `goals.update`. */
export function EpicEditDialog({
  goals,
  recents,
  machines,
  saving,
}: {
  goals: TaskGoalsController;
  recents: RecentProject[];
  machines: RemoteMachine[];
  saving: boolean;
}) {
  const t = useT();
  const [seed] = useState(() => composerDraftFromGoal(goals.editing!));
  return (
    <WorkComposerDialog
      draft={seed}
      title={t("Edit epic settings")}
      recents={recents}
      machines={machines}
      saving={saving}
      notice={goals.settingsError}
      onClose={goals.stopEditing}
      onSaveTask={(_, draft) => void goals.saveSettings(goalSettingsFromComposer(draft))}
      onComposed={goals.stopEditing}
    />
  );
}
