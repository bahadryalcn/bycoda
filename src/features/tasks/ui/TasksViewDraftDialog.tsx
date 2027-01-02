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
import type { WorkMachineIssueInput } from "../public/WorkConnectionNotice";

function isComposerDraft(draft: TaskDraft | WorkComposerDraft): draft is WorkComposerDraft {
  return "shape" in draft && "when" in draft && "plan" in draft && "repeat" in draft;
}

/** The board's new/edit dialog, now the work composer. The board hands over the task draft to
 * start from and receives task saves as before; plans and repeats are created here. */
export function TasksViewDraftDialog({
  draft: seed,
  recents,
  machines,
  unavailableMachines,
  todoCapable,
  saving,
  notice,
  sprintName,
  sprintIntent,
  onClose,
  onCancel = onClose,
  onDraftChange,
  onSave,
  onComposed,
  choice,
}: {
  /** The draft to start from; a different one restarts the form. */
  draft: TaskDraft | WorkComposerDraft;
  /** How and when the form opens, e.g. `{ shape: "plan" }` for New epic. */
  choice?: Partial<Pick<WorkComposerDraft, "shape" | "when">>;
  recents: RecentProject[];
  machines: RemoteMachine[];
  /** Machines that did not answer; listed as disabled choices with their reason. */
  unavailableMachines?: readonly WorkMachineIssueInput[];
  todoCapable: RemoteMachine[];
  saving: boolean;
  /** The sentence for the last failed save; already written for the owner. */
  notice: string | null;
  sprintName: string | undefined;
  /** The sprint being shown; a plan made here carries it (K12: a repeat never does). */
  sprintIntent?: WorkComposerDraft["sprintIntent"];
  /** Dismissing keeps an unfinished create draft and its creation receipt. */
  onClose: () => void;
  /** Explicit Cancel discards the draft. */
  onCancel?: () => void;
  /** Persists edits to the caller so dismissal preserves typed text and receipts. */
  onDraftChange?: (draft: WorkComposerDraft) => void;
  onSave: (mode: "todo" | "queued" | "save", draft: TaskDraft) => void | Promise<unknown>;
  /** A plan or repeat was created; absent closes the dialog and lets the board's reads catch up. */
  onComposed?: (result: ComposedWork, draft: WorkComposerDraft) => void;
}) {
  const t = useT();
  const composerFor = (task: TaskDraft | WorkComposerDraft): WorkComposerDraft =>
    isComposerDraft(task)
      ? {
          ...task,
          ...(!task.id && sprintIntent && !task.sprintIntent ? { sprintIntent } : {}),
        }
      : {
          ...newComposerDraft(task, choice),
          ...(!task.id && sprintIntent ? { sprintIntent } : {}),
        };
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
      unavailableMachines={unavailableMachines}
      todoCapable={todoCapable}
      saving={saving}
      notice={notice}
      onClose={onClose}
      onCancel={onCancel}
      onDraftChange={onDraftChange}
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
      onSaveTask={(_, draft) => epics.saveSettings(epicSettingsFromComposer(draft))}
      onComposed={epics.stopEditing}
    />
  );
}
