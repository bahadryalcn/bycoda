import { useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Alert } from "../../../shared/ui/Alert";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal } from "../../../shared/ui/Modal";
import { LoadingText } from "../../../shared/ui/LoadingText";
import {
  newComposerDraft,
  newTaskDraft,
  saveTask,
  startTask,
  type BoardTask,
  type WorkComposerDraft,
} from "../../tasks/public/taskCreation";
import { WorkComposerDialog } from "../../tasks/public/taskCreation";
import { workflowDialogClass } from "../../tasks/public/WorkflowPrompt";
import type { useProjectCrews } from "../model/crewClient";
import {
  defaultSessionChoice,
  firstEnabledHarness,
  modelsFor,
  preferredModelId,
} from "../../sessions/public/models";
import { presentRemoteError } from "../../connections/public/remoteFailure";

// Each exact host/project/team owns its draft and original creation receipt.
const drafts = new Map<string, WorkComposerDraft>();

/** Every Crew entry point creates ordinary board work through the canonical form. */
export function CrewTaskDialog({
  cwd,
  state,
  definitionId,
  onClose,
}: {
  cwd: string;
  state: ReturnType<typeof useProjectCrews>;
  definitionId?: string;
  onClose: () => void;
}) {
  useLocale();
  const data = state.data;
  if (data && !data.taskExecutionSupported)
    return (
      <Modal
        title={t("New task")}
        size="lg"
        fitViewport={false}
        className={workflowDialogClass}
        onClose={onClose}
      >
        <Alert tone="warning">
          {t("This host does not support crew work yet. Update the host to start work here.")}
        </Alert>
      </Modal>
    );
  return data ? (
    <CrewTaskDraft
      key={JSON.stringify([data.machine.id, data.project.id, definitionId])}
      cwd={cwd}
      state={state}
      definitionId={definitionId}
      onClose={onClose}
    />
  ) : (
    <Modal
      title={t("New task")}
      size="lg"
      fitViewport={false}
      className={workflowDialogClass}
      onClose={onClose}
    >
      {state.visibleError ? (
        <InlineError details={state.visibleError} />
      ) : (
        <LoadingText>{t("Loading crews…")}</LoadingText>
      )}
    </Modal>
  );
}

function CrewTaskDraft({
  cwd,
  state,
  definitionId,
  onClose,
}: {
  cwd: string;
  state: ReturnType<typeof useProjectCrews>;
  definitionId?: string;
  onClose: () => void;
}) {
  const data = state.data!;
  const crew = data.definitions.find((entry) => entry.id === definitionId) ?? data.definitions[0];
  const key = JSON.stringify([data.machine.id, data.project.id, definitionId]);
  const [draft] = useState<WorkComposerDraft>(() => {
    const saved = drafts.get(key);
    if (saved) return saved;
    const candidate =
      crew?.agents.find((agent) => agent.role === "coordinator")?.candidates[0] ??
      crew?.agents.find((agent) => agent.candidates.length > 0)?.candidates[0];
    const preferred = defaultSessionChoice(cwd);
    const harness = candidate?.harness ?? firstEnabledHarness(cwd, preferred.harness);
    const model =
      candidate?.model ||
      (preferred.harness === harness ? preferred.model : undefined) ||
      modelsFor(harness)[0]?.id ||
      preferredModelId(harness);
    const initial = {
      ...newTaskDraft(cwd, harness, model, data.modelPoolsSupported),
      machineId: data.machine.id,
      executor: { kind: "crew" as const, crewDefinitionId: (definitionId ?? crew?.id)! },
      // A crew reviews its own work and does not retry on its own; the form shows anything else.
      continueUntilDone: false,
      runtimeMode: crew?.policy.runtimeMode ?? "supervised",
    };
    const composed = newComposerDraft(initial);
    drafts.set(key, composed);
    return composed;
  });
  // Saving retires the draft; an explicit Cancel discards it. Dismissing the dialog keeps it.
  const cancel = () => {
    drafts.delete(key);
    onClose();
  };
  const [saving, setSaving] = useState(false);
  // Creation failures keep the form and draft; a start failure never reopens creation.
  const [error, setError] = useState<string>();
  // The confirmed task. Start retries target this identity and never create it again.
  const [receipt, setReceipt] = useState<BoardTask>();
  const [startError, setStartError] = useState<string>();
  const gate = useRef(false);
  const run = async (work: () => Promise<void>) => {
    if (gate.current) return;
    gate.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await work();
    } finally {
      gate.current = false;
      setSaving(false);
    }
  };
  const startReceipt = async (task: BoardTask) => {
    try {
      setReceipt(await startTask(task));
      return true;
    } catch (reason) {
      setStartError(presentRemoteError(reason, { explicit: true }));
      return false;
    }
  };
  const finish = async () => {
    // The created task is already on the board; a failed list refresh is not a creation
    // failure, and the crew list polls and shows its own error state.
    await state.refetch().catch(() => undefined);
    setStartError(undefined);
    onClose();
  };
  const guardedClose = () => {
    if (!gate.current) onClose();
  };
  const save = (mode: "todo" | "queued" | "save", next: WorkComposerDraft) =>
    run(async () => {
      drafts.set(key, next);
      let task: BoardTask;
      try {
        task = await saveTask([data.machine], next, mode === "todo" ? "todo" : "queued");
      } catch (reason) {
        setError(presentRemoteError(reason, { explicit: true }));
        return;
      }
      // Creation is confirmed: retire the draft before the separate start request.
      drafts.delete(key);
      setReceipt(task);
      if (mode === "queued" && task.workspaceControlsSupported) {
        if (await startReceipt(task)) await finish();
        return;
      }
      await finish();
    });
  const retryStart = () => {
    if (!receipt) return;
    void run(async () => {
      if (await startReceipt(receipt)) await finish();
    });
  };
  if (receipt && startError)
    return (
      <Modal
        title={t("New work")}
        className={workflowDialogClass}
        size="lg"
        fitViewport={false}
        context={crew?.name}
        onClose={guardedClose}
      >
        <Alert
          tone="warning"
          action={{ label: t("Retry"), onClick: retryStart, pending: saving }}
          secondaryAction={{ label: t("Close"), onClick: guardedClose, disabled: saving }}
        >
          {t("Task created, but it could not be started: {p0}", { p0: startError })}
        </Alert>
      </Modal>
    );
  return (
    <WorkComposerDialog
      draft={draft}
      // The form no longer repeats the crew row, so the title names the crew.
      context={crew?.name}
      size="lg"
      recents={[{ path: cwd, openedAt: 0 }]}
      machines={[data.machine]}
      // The caller named the crew, or there is only one: the form need not ask again.
      crewPreselected={!!definitionId || data.definitions.length <= 1}
      saving={saving}
      notice={error}
      onClose={onClose}
      onCancel={cancel}
      onDraftChange={(next) => drafts.set(key, next)}
      onSaveTask={(mode, next) => save(mode, next)}
      onComposed={() => {
        // The plan or repeat is on the board; retire the draft.
        drafts.delete(key);
        void finish();
      }}
    />
  );
}
