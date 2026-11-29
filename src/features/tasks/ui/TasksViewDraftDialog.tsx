import { useState } from "react";
import { useT } from "../../../shared/i18n";
import type { RemoteMachine } from "../../connections";
import type { RecentProject } from "../../projects/public/recents";
import type { TaskDraft } from "../model/taskClient";
import type { ComposedWork } from "../model/workComposeClient";
import {
  composerDraftFromEpic,
  epicSettingsFromComposer,
  newComposerDraft,
  type WorkComposerDraft,
} from "../model/workComposerDraft";
import type { TaskEpicsController } from "./TaskEpicsController";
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

/** An epic's settings in the composer's edit mode; saved through `epics.update`. */
export function EpicEditDialog({
  epics,
  recents,
  machines,
  saving,
}: {
  epics: TaskEpicsController;
  recents: RecentProject[];
  machines: RemoteMachine[];
  saving: boolean;
}) {
  const t = useT();
  const [seed] = useState(() => composerDraftFromEpic(epics.editing!));
  return (
    <WorkComposerDialog
      draft={seed}
      title={t("Edit epic settings")}
      recents={recents}
      machines={machines}
      saving={saving}
      notice={epics.settingsError}
      onClose={epics.stopEditing}
      onSaveTask={(_, draft) => void epics.saveSettings(epicSettingsFromComposer(draft))}
      onComposed={epics.stopEditing}
    />
  );
}
