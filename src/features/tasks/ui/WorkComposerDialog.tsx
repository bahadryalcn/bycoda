import { useRef, useState, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal } from "../../../shared/ui/Modal";
import {
  WORK_COMPOSE_CAPABILITY,
  workDestination,
} from "../../../shared/model/host-contracts/work-draft";
import { useHostCapabilities } from "../../automations/public/RepeatTriggerField";
import type { RemoteMachine } from "../../connections";
import { HostModelSource } from "../../connections/public/HostModelSource";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import type { RecentProject } from "../../projects/public/recents";
import { todoUnsupportedMessage, type TaskDraft } from "../model/taskClient";
import { composeWork, settleComposeAttempt, type ComposedWork } from "../model/workComposeClient";
import type { WorkComposerDraft } from "../model/workComposerDraft";
import type { WorkMachineIssueInput } from "../public/WorkConnectionNotice";
import { machineName } from "./TaskFormFields";
import { WorkComposer } from "./WorkComposer";
import { workflowDialogClass } from "../public/WorkflowPrompt";
import { resolveTaskMachineId } from "./useTaskTargetMachine";

export type TaskSaveMode = "todo" | "queued" | "save";

/**
 * The "New work" dialog. The text being typed lives here, so a keystroke re-renders only this
 * dialog. A task (and a task edit) goes to the caller's `onSaveTask`, which keeps the board's
 * insert and start; a plan or a repeat goes through `work.compose` here.
 */
export function WorkComposerDialog({
  draft: seed,
  title,
  context,
  recents,
  machines,
  unavailableMachines,
  todoCapable,
  crewPreselected,
  saving: callerSaving,
  notice,
  size = "lg",
  onClose,
  onCancel = onClose,
  onSaveTask,
  onComposed,
  onDraftChange,
}: {
  /** The draft to start from; a different one restarts the form. */
  draft: WorkComposerDraft;
  title?: string;
  context?: ReactNode;
  recents: RecentProject[];
  machines: RemoteMachine[];
  /** Machines that did not answer; listed as disabled choices with their reason. */
  unavailableMachines?: readonly WorkMachineIssueInput[];
  /** Hosts that can hold a task in To do; absent offers it everywhere. */
  todoCapable?: RemoteMachine[];
  crewPreselected?: boolean;
  /** The caller is saving a task it was handed. */
  saving: boolean;
  /** The caller's sentence for its last failed task save; already written for the owner. */
  notice?: string | null | undefined;
  size?: "md" | "lg";
  /** Dismissing keeps the draft; dismissal and Cancel are the same unless the caller says. */
  onClose: () => void;
  /** An explicit Cancel; the caller may discard its kept draft. */
  onCancel?: () => void;
  onSaveTask: (mode: TaskSaveMode, draft: WorkComposerDraft) => void | Promise<unknown>;
  /** A plan or repeat was created, or an earlier uncertain save of it was found. */
  onComposed: (result: ComposedWork, draft: WorkComposerDraft) => void;
  /** Lets the caller keep the draft across a dismissal. */
  onDraftChange?: (draft: WorkComposerDraft) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(seed);
  const [seenSeed, setSeenSeed] = useState(seed);
  const [composing, setComposing] = useState(false);
  const [error, setError] = useState<string>();
  if (seenSeed !== seed) {
    setSeenSeed(seed);
    setDraft(seed);
    setError(undefined);
  }
  const gate = useRef(false);
  const saving = callerSaving || composing;
  const machine = machines.find(
    (entry) => entry.id === resolveTaskMachineId(machines, draft.cwd, draft.machineId),
  );
  const capabilities = useHostCapabilities(machine);
  const composeOffered = capabilities.data?.includes(WORK_COMPOSE_CAPABILITY) === true;
  const run = async (work: () => Promise<void>) => {
    if (gate.current) return;
    gate.current = true;
    setComposing(true);
    setError(undefined);
    try {
      await work();
    } catch (reason) {
      setError(presentRemoteError(reason, { explicit: true }));
    } finally {
      gate.current = false;
      setComposing(false);
    }
  };
  const submit = (next: WorkComposerDraft) => {
    if (gate.current || callerSaving) return;
    onDraftChange?.(next);
    // An edit keeps its record kind and goes to the caller's own save.
    if (next.id) {
      const pending = onSaveTask("save", next);
      if (pending && typeof (pending as Promise<unknown>).then === "function") {
        void run(async () => {
          await pending;
        });
      } else {
        // Guard synchronous double-submits within the same render frame before callerSaving flips.
        gate.current = true;
        void Promise.resolve().then(() => {
          gate.current = false;
        });
      }
      return;
    }
    if (workDestination(next.shape, next.when) === "task")
      return void run(async () => {
        // A plan or repeat attempt of this receipt may have landed; never add a second record.
        const earlier = await settleComposeAttempt(machines, next as TaskDraft);
        if (earlier) return onComposed(earlier, next);
        await onSaveTask(next.when === "later" ? "todo" : "queued", next);
      });
    void run(async () => onComposed(await composeWork(machines, next), next));
  };
  const shownError = error ?? notice ?? undefined;
  return (
    <Modal
      padding="none"
      title={title ?? (draft.id ? t("Edit task") : t("New work"))}
      context={context}
      size={size}
      fitViewport={false}
      className={workflowDialogClass}
      closeDisabled={saving}
      scroll="none"
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      {shownError ? <InlineError details={shownError} className="mx-4 mt-3 shrink-0" /> : null}
      <HostModelSource
        machine={machine}
        cwd={draft.cwd}
        model={draft.model}
        values={draft.modelSettings}
      >
        <WorkComposer
          key={draft.id ?? draft.creation?.id ?? "new"}
          draft={draft}
          recents={recents}
          machines={machines}
          unavailableMachines={unavailableMachines}
          machine={machineName(machines, draft.cwd, draft.machineId)}
          todoUnsupported={
            todoCapable ? todoUnsupportedMessage(machines, todoCapable, draft.cwd) : undefined
          }
          offered={{ plan: composeOffered, repeat: composeOffered }}
          crewPreselected={crewPreselected}
          saving={saving}
          onChange={(next) => {
            if (saving) return;
            if (error) setError(undefined);
            setDraft(next);
            onDraftChange?.(next);
          }}
          onCancel={() => {
            if (!saving) onCancel();
          }}
          onSubmit={submit}
        />
      </HostModelSource>
    </Modal>
  );
}
