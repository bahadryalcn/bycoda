import { useId, useState, type FormEvent, type ReactNode } from "react";
import type { WorkFileControl } from "../../tasks/public/WorkPromptFiles";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Select } from "../../../shared/ui/Select";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { TargetChips } from "../../../shared/ui/TargetChips";
import { TextField } from "../../../shared/ui/TextField";
import { Play, Trash2 } from "../../../shared/ui/icons";
import type { RemoteMachine } from "../../connections/public/protocol";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { prettyParent } from "../../../shared/lib/paths";
import { isProjectLockedIn } from "../../group-lock/public/lockState";
import { useLockSnapshot } from "../../group-lock/public/useGroupLock";
import { useProjectOptionAppearance } from "../../projects/public/ProjectOptionIcon";
import { projectDisplayNameFrom, useProjectLabels } from "../../projects/public/projectNames";
import { looksLikeProject, type RecentProject } from "../../projects/public/recents";
import { AccessPicker } from "../../sessions/public/AccessPicker";
import { WorkflowPrompt, workflowDialogClass } from "../../tasks/public/WorkflowPrompt";
import { WorkspacePicker } from "../../workspace/public/WorkspacePicker";
import { useAutomationRoutingHost } from "../hooks/useAutomationRoutingHost";
import {
  automationName,
  backgroundRequired,
  backgroundTriggerReady,
  localWorkUnsupported,
  projectRequired,
  resolveRunMode,
  stepsOffered,
  withTemplate,
} from "../model/automationDraftRules";
import type { AutomationDraft, AutomationRun } from "../model/automations";
import { SESSION_WORK_CAPABILITY } from "../../../shared/model/host-contracts/work-draft";
import { HOST_AUTOMATION_DECISION_GUARD } from "../model/hostAutomations";
import { backgroundMachineFor, decideHostAutomationRun } from "../model/hostAutomationClient";
import {
  unavailableMachineOptions,
  type WorkMachineIssueInput,
} from "../../tasks/public/WorkConnectionNotice";
import { AutomationModelChoice } from "./AutomationModelChoice";
import { RecipeStepsEditor, recipeStepsCrewIssue, recipeStepsValid } from "./RecipeStepsEditor";
import { newRecipeStepId } from "../model/automationRecipe";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { WorkExecutorFields } from "../../tasks/public/workExecutor";
import { crewIncompatibility } from "../../../shared/model/host-contracts/work-executor";
import { AutomationMoreOptions } from "./AutomationMoreOptions";
import { automationDraftKey } from "../model/automationKey";
import { AutomationRuns } from "./AutomationRuns";
import { AutomationTemplateMenu } from "./AutomationTemplateMenu";
import { AutomationTriggerField } from "./AutomationTriggerField";
import { useHostCapabilities } from "./useHostCapabilities";

/** Project chip value for an automation that belongs to no project (Host room). */
const GENERAL = "general:";
const ROOM_CAPABILITY = "automations.room.v1";

const WORKTREE_OPTIONS = [
  {
    value: "automatic",
    get label() {
      return t("Automatic");
    },
  },
  {
    value: "current",
    get label() {
      return t("Current");
    },
  },
  {
    value: "worktree",
    get label() {
      return t("Fresh worktree");
    },
  },
] as const;

/**
 * One page for creating and editing an automation: name (optional), instructions, where and how it
 * runs, its trigger, the rare settings, and for a saved automation its recent runs. The list owns
 * pausing; Run now owns running; templates live in the footer.
 */
const NAME_LIMIT = 200;

export function AutomationEditor({
  assistantAction,
  connectionNotice,
  error,
  errorTitle,
  machines,
  unavailableMachines = [],
  machine,
  draft,
  recents,
  runs,
  historyLoading,
  historyError,
  onRefreshHistory,
  saving,
  running,
  deleting = false,
  stale = false,
  deleteDisabled,
  dirty,
  decisionGuarded: decisionGuardedProp,
  stoppingRunId = null,
  onChange,
  onClose,
  onSubmit,
  onRun,
  onStopRun,
  onDecide,
  onDelete,
  onOpenTask,
  onOpenEpic,
  onOpenSession,
}: {
  assistantAction?: ReactNode;
  connectionNotice?: ReactNode;
  error?: string | null;
  errorTitle?: string | null;
  machines: readonly RemoteMachine[];
  /** Machines that did not answer; listed as disabled choices with their reason. */
  unavailableMachines?: readonly WorkMachineIssueInput[];
  /** The machine whose Host runs this draft in the background. */
  machine?: RemoteMachine;
  draft: AutomationDraft;
  recents: readonly RecentProject[];
  runs: AutomationRun[];
  historyLoading: boolean;
  historyError: string | null;
  onRefreshHistory: () => void;
  saving: boolean;
  running: boolean;
  deleting?: boolean;
  stale?: boolean;
  deleteDisabled: boolean;
  dirty: boolean;
  decisionGuarded?: boolean;
  stoppingRunId?: string | null;
  onChange: (draft: AutomationDraft) => void;
  /** Cancels a new draft or resets an edited one. */
  onClose: () => void;
  onSubmit: (event: FormEvent) => void;
  onRun?: () => void;
  onStopRun?: (runId: string) => void | Promise<void>;
  onDecide?: (runId: string, approve: boolean, stepId?: string) => Promise<void>;
  onDelete?: () => void;
  onOpenTask?: (taskId: string) => void | Promise<void>;
  onOpenEpic?: (epicId: string) => void | Promise<void>;
  onOpenSession: (sessionId: string) => void | Promise<void>;
}) {
  useLocale();
  const formId = useId();
  const reasonId = useId();
  const [readingFiles, setReadingFiles] = useState(false);
  const [pausedRecipe, setPausedRecipe] = useState<AutomationDraft["workRecipe"]>();
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const lock = useLockSnapshot();
  const projectLabels = useProjectLabels();
  const projectAppearance = useProjectOptionAppearance();
  const routingHost = useAutomationRoutingHost(draft.runInBackground ? machine?.id : undefined);
  const capabilities = useHostCapabilities(machine);
  const saved = Boolean(draft.id);
  const background = draft.runInBackground;
  const showSteps = background && stepsOffered(draft);
  const targetId = machine?.id ?? "";
  const machineName = (entry: RemoteMachine) =>
    isLocalSyncMachine(entry) ? t("this computer") : entry.name;
  const usableOn = (path: string, id: string) =>
    looksLikeProject(path) &&
    !isProjectLockedIn(lock, path) &&
    (backgroundMachineFor(machines, path)?.id ?? "") === id;
  const generalOffered =
    !saved && !!machine && capabilities.data?.includes(ROOM_CAPABILITY) === true;
  const projectOptions = [
    ...(generalOffered ? [{ value: GENERAL, label: t("General") }] : []),
    ...[{ path: draft.cwd }, ...recents]
      .filter(
        (entry, index, entries) =>
          usableOn(entry.path, targetId) &&
          entries.findIndex((other) => other.path === entry.path) === index,
      )
      .map((entry) => {
        const title = projectDisplayNameFrom(entry.path, projectLabels);
        return {
          value: entry.path,
          label: title,
          icon: projectAppearance.iconOf(entry.path, title),
          meta: prettyParent(entry.path),
          keywords: entry.path,
        };
      }),
  ];
  const projectLocked = saved && background;
  const update = <K extends keyof AutomationDraft>(key: K, value: AutomationDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const worktree =
    draft.workspaceMode === "existing" ? "current" : (draft.workspaceMode ?? "automatic");
  const worktreeLabel = WORKTREE_OPTIONS.find((option) => option.value === worktree)?.label;

  const hasInstructions = draft.workRecipe
    ? recipeStepsValid(draft.workRecipe.steps)
    : draft.prompt.trim().length > 0;
  const isProject = looksLikeProject(draft.cwd);
  const hasProject =
    isProject || (background && !draft.cwd && !!draft.hostMachineId && !projectRequired(draft));
  const hasMachine = !background || Boolean(machine);
  const displayName = automationName(draft);
  const hasName = displayName.length > 0;
  const nameTooLong = displayName.length > NAME_LIMIT;
  const hasTrigger = !background || backgroundTriggerReady(draft);
  const recipeTriggerConflict = Boolean(
    draft.workRecipe && (draft.hostTrigger || draft.hostTemplate),
  );
  const executorIssue =
    background && isProject && draft.workExecutor?.kind === "crew"
      ? crewIncompatibility({
          isolate: draft.workspaceMode === "worktree",
          modelChoice: draft.modelChoice,
        })?.reason
      : undefined;
  const recipeCrewIssue =
    background && isProject && draft.workRecipe
      ? recipeStepsCrewIssue(draft.workRecipe.steps, {
          executor: draft.workExecutor,
          isolate: draft.workspaceMode === "worktree",
          modelChoice: draft.modelChoice,
        })
      : undefined;
  const localUnsupported = localWorkUnsupported(draft);
  const canStopRun = Boolean(!stale && capabilities.data?.includes(SESSION_WORK_CAPABILITY));
  const decisionGuarded =
    decisionGuardedProp ?? Boolean(capabilities.data?.includes(HOST_AUTOMATION_DECISION_GUARD));
  const valid =
    !readingFiles &&
    hasInstructions &&
    hasName &&
    !nameTooLong &&
    hasProject &&
    hasMachine &&
    hasTrigger &&
    !recipeTriggerConflict &&
    !executorIssue &&
    !recipeCrewIssue &&
    !localUnsupported &&
    draft.model.length > 0;
  const reason = saving
    ? undefined
    : readingFiles
      ? t("Reading…")
      : !hasMachine
        ? t("This project’s machine isn’t connected, or its bycoda Host needs an update.")
        : !hasInstructions
          ? draft.workRecipe
            ? t("Fill in every step first.")
            : t("Add instructions to continue.")
          : !hasProject
            ? t("Choose a project to continue.")
            : !hasName
              ? t("Add a name to continue.")
              : nameTooLong
                ? t("Automation name must be 200 characters or fewer.")
                : recipeTriggerConflict
                  ? t("A recipe runs in one project, on a schedule or by hand.")
                  : !hasTrigger
                    ? t("Choose one schedule or event to continue.")
                    : (executorIssue ??
                      recipeCrewIssue ??
                      (localUnsupported
                        ? t(
                            "An automation that runs on this computer does not support teams or steps.",
                          )
                        : undefined));
  const canSubmit = valid && !saving && !stale && (!saved || dirty);

  const nameField = (
    <TextField
      label={t("Automation name")}
      hideLabel
      appearance="quiet"
      textSize="title"
      weight="medium"
      maxLength={NAME_LIMIT}
      error={nameTooLong ? t("Automation name must be 200 characters or fewer.") : undefined}
      autoFocus={saved || !!draft.workRecipe}
      disabled={saving}
      value={draft.name}
      onChange={(event) => update("name", event.target.value)}
      placeholder={displayName || t("Name (optional)")}
    />
  );
  const targets = (
    <TargetChips
      disabled={saving}
      machine={{
        value: targetId,
        options: [
          ...machines.map((entry) => ({
            value: entry.id,
            label: isLocalSyncMachine(entry) ? t("This computer") : entry.name,
          })),
          ...unavailableMachineOptions(unavailableMachines, machines),
        ],
        currentLabel: machine ? machineName(machine) : undefined,
        onChange: saved
          ? undefined
          : (id) =>
              onChange(
                resolveRunMode(draft, {
                  ...draft,
                  hostMachineId: id,
                  cwd: recents.find((entry) => usableOn(entry.path, id))?.path ?? "",
                  sessionFolderId: "",
                }),
              ),
      }}
      project={{
        value: draft.cwd || (background ? GENERAL : ""),
        options: projectOptions,
        currentLabel: draft.cwd
          ? looksLikeProject(draft.cwd)
            ? projectDisplayNameFrom(draft.cwd, projectLabels)
            : undefined
          : background
            ? t("General")
            : undefined,
        onChange: projectLocked
          ? undefined
          : (value) =>
              onChange(
                resolveRunMode(
                  draft,
                  value === GENERAL
                    ? {
                        ...draft,
                        cwd: "",
                        sessionFolderId: "",
                        hostMachineId: machine?.id,
                        workExecutor: undefined,
                        workHelpers: undefined,
                      }
                    : {
                        ...draft,
                        cwd: value,
                        sessionFolderId: "",
                        hostMachineId: undefined,
                      },
                ),
              ),
      }}
      model={<AutomationModelChoice draft={draft} onChange={onChange} routingHost={routingHost} />}
      access={
        draft.harness !== "fx" ? (
          <AccessPicker
            toolbar="labeled"
            value={draft.runtimeMode}
            onChange={(runtimeMode) => update("runtimeMode", runtimeMode)}
          />
        ) : null
      }
      workingCopy={
        looksLikeProject(draft.cwd) ? (
          <WorkspacePicker
            presentation="chip"
            // The Access chip can read "Auto" beside this one, so name what is automatic.
            label={worktree === "automatic" ? t("Automatic workspace") : (worktreeLabel ?? "")}
            worktree={worktree === "worktree"}
            enabled={!saving}
            content={
              <Select
                label={t("Worktree")}
                value={worktree}
                options={[...WORKTREE_OPTIONS]}
                onValueChange={(value) =>
                  onChange({
                    ...draft,
                    workspaceMode:
                      value === "automatic" ? undefined : (value as "current" | "worktree"),
                    worktreeCwd: "",
                    reuseSession: value === "current" && draft.reuseSession,
                  })
                }
              />
            }
          />
        ) : null
      }
    />
  );
  const files: WorkFileControl = {
    value: draft.attachments,
    onChange: (attachments) => update("attachments", attachments),
    reading: readingFiles,
    onReading: setReadingFiles,
    disabledReason: !draft.cwd ? t("Choose a project to continue.") : undefined,
  };
  const form = (
    <form
      id={formId}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      aria-busy={saving}
      onSubmit={(event) => {
        if (!valid) {
          event.preventDefault();
          return;
        }
        onSubmit(event);
      }}
    >
      <div
        ref={lockOverscroll}
        inert={saving}
        className="automation-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none"
      >
        <div className="automation-content automation-editor">
          {showSteps || assistantAction ? (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              {showSteps ? (
                <SegmentedControl
                  label={t("Instructions")}
                  value={draft.workRecipe ? "steps" : "prompt"}
                  options={[
                    { value: "prompt", label: t("One prompt"), disabled: saving || readingFiles },
                    { value: "steps", label: t("Steps"), disabled: saving || readingFiles },
                  ]}
                  onValueChange={(next) => {
                    if (next === "prompt") setPausedRecipe(draft.workRecipe);
                    update(
                      "workRecipe",
                      next === "steps"
                        ? (draft.workRecipe ??
                            pausedRecipe ?? {
                              version: 1,
                              steps: [
                                {
                                  id: newRecipeStepId(),
                                  kind: "task",
                                  title: "",
                                  request: draft.prompt,
                                },
                              ],
                            })
                        : undefined,
                    );
                  }}
                />
              ) : null}
              {assistantAction}
            </div>
          ) : null}
          {nameField}
          {draft.hostTemplate?.kind === "project-scan" ? (
            <InlineMessage
              tone="info"
              action={
                !saved
                  ? {
                      label: t("Use regular automation"),
                      onClick: () => update("hostTemplate", undefined),
                    }
                  : undefined
              }
            >
              {t("Project scan template: creates a project steward.")}
            </InlineMessage>
          ) : null}
          {draft.workRecipe ? (
            <>
              <RecipeStepsEditor
                steps={draft.workRecipe.steps}
                disabled={saving}
                defaults={{
                  sharedFiles: files,
                  machine: routingHost.machineId ? { id: routingHost.machineId } : undefined,
                  routingSupported: routingHost.supported,
                  cwd: draft.cwd,
                  harness: draft.harness,
                  modelSettings: draft.modelSettings,
                  modelChoice: draft.modelChoice,
                  executor: draft.workExecutor,
                  isolate: draft.workspaceMode === "worktree",
                }}
                onChange={(steps) =>
                  update("workRecipe", { version: draft.workRecipe!.version, steps })
                }
              />
              {targets}
            </>
          ) : (
            <WorkflowPrompt
              files={files}
              value={draft.prompt}
              harness={draft.harness}
              cwd={draft.cwd}
              onChange={(prompt) => update("prompt", prompt)}
              toolbar={targets}
              autoFocus={!saved}
              disabled={saving}
              label={t("Instructions")}
              placeholder={t("Tell the agent what to do when this automation runs…")}
            />
          )}
          {background && isProject ? (
            <WorkExecutorFields
              machine={routingHost.machineId ? { id: routingHost.machineId } : undefined}
              cwd={draft.cwd}
              harness={draft.harness}
              modelSettings={draft.modelSettings}
              executor={draft.workExecutor}
              onExecutorChange={(workExecutor) => update("workExecutor", workExecutor)}
              executorIssue={executorIssue}
              helpers={draft.workHelpers}
              onHelpersChange={(workHelpers) => update("workHelpers", workHelpers)}
              disabled={saving}
            />
          ) : null}
          <AutomationTriggerField draft={draft} machine={machine} onChange={onChange} />
          <AutomationMoreOptions
            draft={draft}
            background={
              !saved && machine && !backgroundRequired(draft)
                ? { machineName: machineName(machine) }
                : undefined
            }
            onChange={onChange}
          />
          {saved ? (
            <AutomationRuns
              key={automationDraftKey(draft)}
              runs={runs}
              loading={historyLoading}
              error={historyError}
              draft={draft}
              canStopRun={canStopRun}
              decisionGuarded={decisionGuarded}
              stoppingRunId={stoppingRunId}
              onRefresh={onRefreshHistory}
              onStopRun={onStopRun}
              onDecide={
                onDecide ??
                (draft.id && draft.hostMachineId
                  ? async (runId, approve, stepId) => {
                      await decideHostAutomationRun(
                        draft.hostMachineId!,
                        draft.id!,
                        runId,
                        approve,
                        stepId,
                      );
                      onRefreshHistory();
                    }
                  : undefined)
              }
              onOpenTask={onOpenTask}
              onOpenEpic={onOpenEpic}
              onOpenSession={onOpenSession}
            />
          ) : null}
        </div>
      </div>
      <div
        {...surfaceAttributes({ frame: "pane", edge: "block-start" }, "shrink-0 px-3 py-2 sm:px-6")}
      >
        <ModalActions
          start={
            <>
              {saved ? null : (
                <AutomationTemplateMenu
                  disabled={saving}
                  capabilities={capabilities.data ?? []}
                  hasProject={looksLikeProject(draft.cwd)}
                  onPick={(template) => onChange(withTemplate(draft, template))}
                />
              )}
              {onDelete ? (
                <Button
                  type="button"
                  variant="ghost"
                  tone="danger"
                  startIcon={<Trash2 className="icon-sm" />}
                  disabled={saving || deleteDisabled}
                  disabledReason={
                    deleteDisabled
                      ? t(
                          "Wait for the current operation to finish before deleting this automation.",
                        )
                      : undefined
                  }
                  onClick={onDelete}
                >
                  {t("Delete")}
                </Button>
              ) : null}
            </>
          }
          reason={reason}
          reasonId={reasonId}
        >
          {!saved || dirty ? (
            <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
              {saved ? t("Reset") : t("Cancel")}
            </Button>
          ) : null}
          {onRun ? (
            <Button
              type="button"
              onClick={onRun}
              loading={running}
              disabled={saving || dirty || stale || deleting}
              disabledReason={
                stale
                  ? t("Unavailable while this machine is offline.")
                  : dirty
                    ? t("Save or reset your changes before running.")
                    : undefined
              }
              startIcon={<Play className="icon-sm" />}
              variant="secondary"
            >
              {t("Run now")}
            </Button>
          ) : null}
          {!saved || dirty || saving ? (
            <Button
              type="submit"
              form={formId}
              variant="primary"
              disabled={!canSubmit}
              aria-describedby={!valid && reason ? reasonId : undefined}
              loading={saving}
            >
              {saved ? t("Save") : t("Create")}
            </Button>
          ) : null}
        </ModalActions>
      </div>
    </form>
  );
  if (saved) return form;
  return (
    <Modal
      title={t("New automation")}
      size="lg"
      fitViewport={false}
      className={workflowDialogClass}
      scroll="none"
      closeDisabled={saving}
      onClose={onClose}
    >
      {connectionNotice}
      {error ? (
        <ErrorNotice
          className="mx-3 mt-2 shrink-0"
          title={errorTitle ?? t("Could not save the automation.")}
          detail={error}
        />
      ) : null}
      {form}
    </Modal>
  );
}
