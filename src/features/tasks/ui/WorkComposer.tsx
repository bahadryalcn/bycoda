import { MetaLine } from "../../../shared/ui/MetaLine";
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useState } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { t, useFormat, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ClampText } from "../../../shared/ui/ClampText";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { Heading } from "../../../shared/ui/Heading";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { ModalActions, ModalFooter } from "../../../shared/ui/Modal";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { crewIncompatibility } from "../../../shared/model/host-contracts/work-executor";
import { backgroundMachineFor } from "../../automations/public/hostMachines";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import type { RemoteMachine } from "../../connections/public/protocol";
import { prettyParent } from "../../../shared/lib/paths";
import { useModelRouting } from "../../model-routing/public/choice";
import { useProjectOptionAppearance } from "../../projects/public/ProjectOptionIcon";
import { projectDisplayNameFrom, useProjectLabels } from "../../projects/public/projectNames";
import { looksLikeProject, type RecentProject } from "../../projects/public/recents";
import { AccessPicker } from "../../sessions/public/AccessPicker";
import { ModelLabel } from "../../sessions/public/ModelLabel";
import { WorkflowPrompt } from "../public/WorkflowPrompt";
import { AutomationTriggerField } from "../../automations/public/RepeatTriggerField";
import { WorkspacePicker } from "../../workspace/public/WorkspacePicker";
import { parseTaskRunBudget } from "../model/taskBudget";
import { preflightTaskDraft, type TaskDraft } from "../model/taskClient";
import { taskClientErrors } from "../model/taskClientErrors";
import { parseTaskPreflightRequirements } from "../model/taskPreflight";
import { resolveTaskTitle, TASK_TITLE_LIMIT } from "../model/taskTitle";
import { runtimeModeLabel } from "../model/runtimeModeLabel";
import { EpicConcurrencyOption } from "./EpicFormParts";
import { TaskModelChoiceLabel } from "./TaskModelChoiceLabel";
import { WorkComposerProjects } from "./WorkComposerProjects";
import { TaskBudgetControls } from "./TaskBudgetControls";
import { TaskFormAgent, TaskReviewerFields } from "./TaskFormAgent";
import {
  AutoMergeField,
  ProjectDiscoveryStatus,
  RUN_TIME_LIMIT_OPTIONS,
  TaskExecutionMode,
  TaskFormRow,
  TaskFormSwitch,
} from "./TaskFormFields";
import { WorkHelpersControl } from "./WorkExecutorFields";
import { useTaskModelRouting } from "./TaskModelChoiceField";
import { TargetChips } from "../../../shared/ui/TargetChips";
import {
  TaskResourceFields,
  TaskTemplateMenu,
  type PreparationState,
} from "./TaskWorkflowControls";
import {
  isWorkspaceValid,
  TaskWorkspacePicker,
  taskWorkspaceScope,
  useWorkspaceChecks,
} from "./TaskWorkspacePicker";
import { useTaskTargetMachine } from "./useTaskTargetMachine";
import { TaskRunWithRow, useRunWith } from "./TaskRunWith";
import { Alert } from "../../../shared/ui/Alert";
import {
  composerAction,
  composerDroppedFields,
  repeatTriggerIssue,
  withComposerChoice,
  type WorkComposerDraft,
} from "../model/workComposerDraft";
import type { WorkMachineIssueInput } from "../public/WorkConnectionNotice";
import { WorkComposerShape, WorkPlanOptions } from "./WorkComposerShape";
import { workDestination } from "../../../shared/model/host-contracts/work-draft";
import { WorkPath } from "../public/WorkPath";
import { WorkComposerRepeatLimits, WorkComposerWhen } from "./WorkComposerWhen";
import "./task-form.css";

/**
 * The one "New work" form: what to do, where, how (directly or planned first) and when (now,
 * later or on a repeat). One primary action names what the choice creates. Edit keeps the record
 * kind: a task edit, or a Host automation's repeat edit.
 */
export function WorkComposer({
  draft: inputDraft,
  recents,
  machines,
  unavailableMachines,
  machine,
  todoUnsupported,
  offered = { plan: false, repeat: false },
  crewPreselected = false,
  saving,
  onChange,
  onCancel,
  onSubmit,
}: {
  draft: WorkComposerDraft;
  recents: RecentProject[];
  machines: RemoteMachine[];
  /** Machines that did not answer; listed as disabled choices with their reason. */
  unavailableMachines?: readonly WorkMachineIssueInput[];
  /** The machine whose host would run this draft, when connected. */
  machine?: string;
  todoUnsupported?: string;
  /** What the target Host can create besides a task (`work.compose.v1`). */
  offered?: { plan: boolean; repeat: boolean };
  /** The caller chose the crew: its row and the crew's Access stay hidden while the crew resolves. */
  crewPreselected?: boolean;
  saving: boolean;
  onChange: (draft: WorkComposerDraft) => void;
  onCancel: () => void;
  onSubmit: (draft: WorkComposerDraft) => void;
}) {
  useLocale();
  const projectLabels = useProjectLabels();
  const projectAppearance = useProjectOptionAppearance();
  const format = useFormat();
  const formId = useId();
  const [readingFiles, setReadingFiles] = useState(false);
  const reasonId = useId();
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [workspaceChecks, patchWorkspaceChecks] = useWorkspaceChecks();
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [planValid, setPlanValid] = useState(true);
  const [budgetValid, setBudgetValid] = useState(true);
  const {
    targetId,
    target,
    projectState,
    machineOptions,
    defaultAccountFor,
    projectChoices,
    firstProjectOn,
  } = useTaskTargetMachine({
    machines,
    unavailableMachines,
    machineId: inputDraft.machineId,
    cwd: inputDraft.cwd,
    discover: !inputDraft.id,
  });
  const { supported: routingSupported, choice } = useTaskModelRouting(
    target,
    !inputDraft.id,
    inputDraft.modelChoice,
  );
  const routing = useModelRouting(targetId || undefined, routingSupported);
  const draft =
    choice === inputDraft.modelChoice ? inputDraft : { ...inputDraft, modelChoice: choice };
  // A text edit must not invalidate the callbacks of unrelated form controls.
  const changeTask = useStableCallback((patch: Partial<TaskDraft>) =>
    onChange({ ...draft, ...patch }),
  );
  const update = useCallback(
    <K extends keyof TaskDraft>(key: K, value: TaskDraft[K]) => changeTask({ [key]: value }),
    [changeTask],
  );
  const changeDescription = useCallback((prompt: string) => update("prompt", prompt), [update]);
  const { cwd, harness, model, modelChoice, modelSettings, providerAccountId } = draft;
  const agentDraft = useMemo(
    () => ({ cwd, harness, model, modelChoice, modelSettings, providerAccountId }),
    [cwd, harness, model, modelChoice, modelSettings, providerAccountId],
  );
  const defaultAgentAccount = useStableCallback(defaultAccountFor);
  // A repeat's trigger control reads the project from its own draft.
  const retarget = (patch: Partial<WorkComposerDraft>) =>
    onChange({
      ...draft,
      ...patch,
      ...(draft.repeat ? { repeat: { ...draft.repeat, cwd: patch.cwd ?? draft.cwd } } : {}),
    });
  const isEdit = Boolean(draft.id);
  const repeat = draft.when === "repeat";
  const plan = draft.shape === "plan";
  // A task edit keeps every option; an automation edit only what a repeat holds; an epic edit
  // only what `epics.update` changes.
  const taskOnly = !plan && !repeat;
  const epicEdit = Boolean(draft.epic);
  const needsPlanOptions = epicEdit || (plan && !repeat);
  if (!needsPlanOptions && !planValid) setPlanValid(true);
  if (repeat && !budgetValid) setBudgetValid(true);
  // K10: a repeat without a project is offered only for a task.
  const projectlessOffered = !isEdit && repeat && !plan;
  const projectless = projectlessOffered && !draft.cwd;
  const planCwds = draft.planCwds ?? [];
  const composeUnsupported = !isEdit && ((plan && !offered.plan) || (repeat && !offered.repeat));
  // A plan across projects has no one project to run a check command in (Host refuses it).
  const multiProjectCheck =
    plan && !repeat && !isEdit && planCwds.length > 0 && Boolean(draft.verifyCommand.trim());
  const dropped = composerDroppedFields(draft);
  const hasCrew = draft.executor?.kind === "crew";
  const multiProjectCrew = hasCrew && plan && !repeat && !isEdit && planCwds.length > 0;
  const runWith = useRunWith(draft.cwd, targetId, draft.executor);
  const { crew, valid: crewValid, loading: crewLoading, status: crewStatus } = runWith;
  // A preselected crew that is confirmed missing brings the picker back so the draft can recover.
  const showCrewRows = !crewPreselected || crewStatus === "missing";
  const hasBranch = Object.values(draft.workspace ?? {}).some(Boolean);
  // The Host refuses these combinations and says which option to change; show it before sending.
  const crewConflict = hasCrew
    ? crewIncompatibility({
        isolate: draft.isolate,
        workspace: !repeat && hasBranch ? draft.workspace : undefined,
        review: draft.review,
        autoMerge: !repeat ? draft.autoMerge : undefined,
        continueUntilDone: !repeat ? draft.continueUntilDone : undefined,
        modelChoice: draft.modelChoice,
      })
    : undefined;
  const executorIssue = crewConflict?.reason;
  const repeatIssue = repeat ? repeatTriggerIssue(draft.repeat) : undefined;
  const projectlessEvent = projectless && draft.repeat?.hostTrigger?.kind === "event";
  const projectlessAttachments = projectless && Boolean(draft.attachments?.length);
  const budgetReady =
    repeat ||
    (budgetValid &&
      (() => {
        try {
          parseTaskRunBudget(draft.budget);
          return true;
        } catch {
          return false;
        }
      })());
  const { preparation, requirementsError } = useTaskPreparation(machines, draft, target, saving);
  const workspaceValid = isWorkspaceValid(
    draft.workspace,
    workspaceChecks,
    taskWorkspaceScope(target, draft.cwd),
  );
  const hasDescription = Boolean(draft.prompt.trim());
  const titleTooLong = draft.title.trim().length > TASK_TITLE_LIMIT;
  const titleValid = isEdit
    ? Boolean(draft.title.trim()) && !titleTooLong
    : Boolean(resolveTaskTitle(draft.title, draft.prompt));
  const projectValid = projectless
    ? Boolean(target)
    : looksLikeProject(draft.cwd) &&
      (isEdit || backgroundMachineFor(machines, draft.cwd)?.id === targetId);
  // An epic edit changes no execution identity, so only its own fields are checked.
  const executionValid = epicEdit
    ? planValid && budgetReady
    : !composeUnsupported &&
      !workspaceBusy &&
      !multiProjectCheck &&
      !multiProjectCrew &&
      !repeatIssue &&
      !projectlessEvent &&
      !projectlessAttachments &&
      budgetReady &&
      (hasCrew ? crewValid && !executorIssue : repeat || workspaceValid) &&
      (!taskOnly || !requirementsError) &&
      (!needsPlanOptions || planValid);
  const ready =
    !readingFiles &&
    titleValid &&
    projectValid &&
    draft.model.length > 0 &&
    machine != null &&
    executionValid;
  // A task saved for later may start empty; a plan or repeat needs the request.
  const laterTask = draft.when === "later" && !plan;
  const canSubmit = isEdit
    ? ready && (draft.status === "todo" || hasDescription)
    : ready && (laterTask ? !todoUnsupported : hasDescription);
  const underivedTitle = !titleValid && !titleTooLong && !isEdit && hasDescription;
  let reason: string | undefined;
  if (!saving) {
    if (!machine && (looksLikeProject(draft.cwd) || projectless || !target)) {
      reason = taskClientErrors.machine();
    } else if (epicEdit) {
      if (!planValid) reason = t("Check the concurrent tasks limit.");
      else if (!budgetReady) reason = t("Check the run budget limits.");
    } else if (composeUnsupported) {
      reason = t("Update this project's Host to create work from here.");
    } else if (projectlessEvent) {
      reason = t("An event trigger needs a project.");
    } else if (projectlessAttachments) {
      reason = t("Choose a project to run an automation with attachments.");
    } else if (!projectValid) {
      reason = t("Choose a project first.");
    } else if (!draft.model.length) {
      reason = t("Choose a model first.");
    } else if (multiProjectCrew) {
      reason = t("A crew epic must use one project and a valid crew.");
    } else if (multiProjectCheck) {
      reason = t("A check command applies to one project. Remove it or plan in one project.");
    } else if (repeatIssue) {
      reason = repeatIssue;
    } else if (workspaceBusy) {
      reason = t("Creating the integration worktree…");
    } else if (executorIssue) {
      reason = executorIssue;
    } else if (!hasCrew && !repeat && !workspaceValid) {
      reason = t("Check the selected working copy.");
    } else if (needsPlanOptions && !planValid) {
      reason = t("Check the concurrent tasks limit.");
    } else if (!budgetReady) {
      reason = t("Check the run budget limits.");
    } else if (!optionsOpen && taskOnly && requirementsError) {
      reason = requirementsError;
    } else if (!optionsOpen && !crewValid) {
      if (crewLoading) reason = t("Loading crews…");
      else if (crewStatus === "missing") reason = t("Choose an available crew in More options.");
    } else if (!isEdit && laterTask && projectValid && machine) {
      reason = todoUnsupported;
    }
  }
  const submit = () => {
    if (saving || !canSubmit) return;
    onSubmit(draft);
  };
  // 0 (and an older draft's omitted limit) is the Host default.
  const limit = draft.maxRunMinutes ?? 0;
  const limitLabel =
    RUN_TIME_LIMIT_OPTIONS.find((option) => option.value === String(limit))?.label ??
    format.formatDuration(limit * 60_000);
  const defaultLimit = routing.state?.defaultMaxRunMinutes;
  const defaultLimitLabel = routing.state
    ? `${t("Host default")}, ${defaultLimit ? format.formatDuration(defaultLimit * 60_000) : t("No limit")}`
    : t("Host default");
  // An epic's own 0 turns its run limit off; for new work 0 is the Host default (B14).
  const zeroLabel = epicEdit ? t("No limit") : defaultLimitLabel;
  const timeLimitOptions = RUN_TIME_LIMIT_OPTIONS.map((option) =>
    option.value === "0" ? { value: "0", label: zeroLabel } : option,
  );
  const projectLabel = (cwd: string) => projectDisplayNameFrom(cwd, projectLabels);
  const requirementCount = draft.preflightRequirements?.length ?? 0;
  const optionSummary = [
    limit ? limitLabel : undefined,
    repeat ? undefined : draft.verifyCommand.trim(),
    !hasCrew && !projectless && draft.helpers?.mode === "off"
      ? t("Subagents off")
      : !hasCrew && !projectless && draft.helpers?.mode === "use"
        ? t("Helpers")
        : undefined,
    !repeat && draft.budget ? t("Run budget") : undefined,
    taskOnly && requirementCount
      ? t("Resources ({p0})", { p0: format.formatNumber(requirementCount) })
      : undefined,
    plan && !repeat && !draft.plan.finalReview ? t("Final review off") : undefined,
    showCrewRows && !projectless
      ? draft.executor?.kind === "auto"
        ? t("Auto")
        : (crew?.name ?? (hasCrew ? t("Crew") : undefined))
      : undefined,
    taskOnly && !hasCrew && draft.review && draft.reviewerConfig
      ? t("Reviewer profile")
      : undefined,
  ].filter(Boolean);
  const workspaceMode =
    draft.isolate === undefined
      ? t("Automatic workspace")
      : draft.isolate
        ? t("Separate worktree")
        : t("Shared checkout");
  const workspaceLabel =
    !repeat && draft.workspace?.baseBranch
      ? `${workspaceMode}, ${draft.workspace.baseBranch}`
      : workspaceMode;
  // Keep any control visible when its current value conflicts with a chosen crew so the owner
  // can clear it without switching back to Agent first.
  const showModelChip =
    !hasCrew || (draft.modelChoice !== undefined && draft.modelChoice.kind !== "default");
  const showWorkingCopyChip =
    !epicEdit && !projectless && (!hasCrew || draft.isolate === true || (!repeat && hasBranch));
  const showReviewSwitch = !epicEdit && (!hasCrew || draft.review);
  const showContinueSwitch = !repeat && (!hasCrew || epicEdit || draft.continueUntilDone);
  const showAutoMergeClear = hasCrew && !repeat && !epicEdit && draft.autoMerge;
  const targets = (
    <TargetChips
      disabled={saving}
      machine={{
        value: targetId,
        options: machineOptions,
        currentLabel: machine,
        onChange: isEdit
          ? undefined
          : (machineId) =>
              retarget({
                machineId,
                modelChoice: undefined,
                providerAccountId: defaultAccountFor(draft.harness, machineId),
                executor: undefined,
                workspace: undefined,
                cwd: projectless ? "" : firstProjectOn(recents, machineId),
                planCwds: undefined,
              }),
      }}
      project={{
        value: draft.cwd,
        currentLabel: looksLikeProject(draft.cwd)
          ? (epicEdit ? [draft.cwd, ...planCwds] : [draft.cwd]).map(projectLabel).join(", ")
          : projectless
            ? t("No project")
            : undefined,
        options: [
          ...(projectlessOffered ? [{ value: "", label: t("No project") }] : []),
          ...projectChoices(recents, { include: draft.cwd }).map((entry) => {
            const title = projectLabel(entry.path);
            return {
              value: entry.path,
              label: title,
              icon: projectAppearance.iconOf(entry.path, title),
              meta: prettyParent(entry.path),
              keywords: entry.path,
            };
          }),
        ],
        onChange: isEdit
          ? undefined
          : (cwd) =>
              retarget({
                cwd,
                modelChoice: undefined,
                workspace: undefined,
                executor: undefined,
                planCwds: planCwds.filter((entry) => entry !== cwd),
              }),
      }}
      model={
        epicEdit ? (
          <Text size="caption" tone="secondary">
            {draft.modelChoice && draft.modelChoice.kind !== "fixed" ? (
              <TaskModelChoiceLabel choice={draft.modelChoice} machineId={targetId} />
            ) : (
              <ModelLabel harness={draft.harness} model={draft.model} />
            )}
          </Text>
        ) : showModelChip ? (
          <TaskFormAgent
            draft={agentDraft}
            target={target}
            routingSupported={routingSupported}
            routingRole={repeat ? "automation" : "task.worker"}
            localAccounts={Boolean(target && isLocalSyncMachine(target))}
            defaultAccountFor={defaultAgentAccount}
            update={update}
            onChange={changeTask}
          />
        ) : null
      }
      access={
        draft.harness === "fx" ? null : epicEdit ? (
          <Text size="caption" tone="secondary">
            {runtimeModeLabel(draft.runtimeMode)}
          </Text>
        ) : !hasCrew ? (
          <AccessPicker
            toolbar="labeled"
            value={draft.runtimeMode}
            onChange={(mode) => update("runtimeMode", mode)}
          />
        ) : null
      }
      workingCopy={
        epicEdit || projectless ? null : (
          <TaskWorkspacePicker
            headingHidden
            machine={repeat ? undefined : target}
            cwd={draft.cwd}
            value={draft.workspace}
            onChange={(workspace) => update("workspace", workspace)}
            disabled={saving || draft.workspaceLocked}
            branchName={taskOnly && draft.isolate === true}
            isolate={draft.isolate}
            onBusyChange={setWorkspaceBusy}
            onChecksChange={patchWorkspaceChecks}
            render={(fields) =>
              showWorkingCopyChip ? (
                <WorkspacePicker
                  presentation="chip"
                  label={workspaceLabel}
                  worktree={
                    draft.isolate === true || (!repeat && Boolean(draft.workspace?.checkoutCwd))
                  }
                  enabled={!saving && Boolean(machine)}
                  content={
                    <>
                      <TaskExecutionMode
                        isolate={draft.isolate}
                        disabled={workspaceBusy || draft.workspaceLocked}
                        onChange={(isolate) => update("isolate", isolate)}
                      />
                      {repeat ? null : fields}
                    </>
                  }
                />
              ) : null
            }
          />
        )
      }
    />
  );
  return (
    <form
      id={formId}
      // The form names the record it creates or edits; the dialog title is "New work".
      aria-label={
        isEdit
          ? repeat
            ? t("Edit repeat")
            : epicEdit
              ? t("Edit epic settings")
              : t("Edit task")
          : repeat
            ? t("New repeat")
            : plan
              ? t("New plan")
              : t("New task")
      }
      aria-busy={saving}
      className="task-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="task-form-body">
        <FieldGroup variant="bare" disabled={saving} inert={saving}>
          <div className="task-form-fields">
            {epicEdit ? (
              <>
                <EpicEditHeader title={draft.title} prompt={draft.prompt} />
                {targets}
              </>
            ) : (
              <WorkflowPrompt
                files={{
                  value: draft.attachments,
                  onChange: (attachments) => update("attachments", attachments),
                  reading: readingFiles,
                  onReading: setReadingFiles,
                }}
                value={draft.prompt}
                harness={draft.harness}
                cwd={draft.cwd}
                onChange={changeDescription}
                label={t("Description")}
                placeholder={t("Details, acceptance criteria, links…")}
                autoFocus={!isEdit}
                disabled={saving}
                header={
                  <TextField
                    label={taskOnly ? t("Task title") : t("Title")}
                    hideLabel
                    appearance="quiet"
                    textSize="title"
                    weight="medium"
                    autoFocus={isEdit}
                    aria-required={isEdit || undefined}
                    value={draft.title}
                    onChange={(event) => update("title", event.target.value)}
                    placeholder={isEdit ? t("What should get done?") : t("Title (optional)")}
                    error={
                      titleTooLong
                        ? t("The title must be at most 200 characters. Shorten it before saving.")
                        : underivedTitle
                          ? t("Add a title to continue.")
                          : undefined
                    }
                  />
                }
                toolbar={targets}
              />
            )}
            <ProjectDiscoveryStatus state={projectState} />
            {!isEdit || repeat ? (
              <div
                className="grid min-w-0 gap-2"
                data-work-destination={
                  isEdit ? undefined : workDestination(draft.shape, draft.when)
                }
              >
                {!isEdit ? (
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    {offered.plan || plan ? (
                      <WorkComposerShape
                        shape={draft.shape}
                        planOffered={offered.plan}
                        disabled={saving}
                        onShapeChange={(shape) => onChange(withComposerChoice(draft, { shape }))}
                      />
                    ) : null}
                    <WorkComposerWhen
                      when={draft.when}
                      repeatOffered={offered.repeat}
                      disabled={saving}
                      onWhenChange={(when) => onChange(withComposerChoice(draft, { when }))}
                    />
                  </div>
                ) : null}
                {repeat && draft.repeat ? (
                  <AutomationTriggerField
                    draft={draft.repeat}
                    machine={target}
                    onChange={(next) => onChange({ ...draft, repeat: next })}
                  />
                ) : null}
                {plan && !repeat && !isEdit ? (
                  <div className="task-form-rows">
                    <WorkPlanOptions
                      plan={draft.plan}
                      disabled={saving}
                      onPlanChange={(next) => onChange({ ...draft, plan: next })}
                      onPlanValidityChange={setPlanValid}
                    />
                    <WorkComposerProjects
                      projects={planCwds}
                      options={projectChoices(recents, { exclude: [draft.cwd, ...planCwds] }).map(
                        (entry) => {
                          const title = projectLabel(entry.path);
                          return {
                            value: entry.path,
                            label: title,
                            icon: projectAppearance.iconOf(entry.path, title),
                            meta: prettyParent(entry.path),
                            keywords: entry.path,
                          };
                        },
                      )}
                      labelFor={projectLabel}
                      disabled={saving || !looksLikeProject(draft.cwd) || hasCrew}
                      onChange={(next) => onChange({ ...draft, planCwds: next })}
                    />
                  </div>
                ) : null}
                {!isEdit && (plan || (draft.review && !hasCrew)) ? (
                  <WorkPath
                    steps={[
                      ...(repeat
                        ? ["automation" as const]
                        : draft.when === "later"
                          ? ["later" as const]
                          : []),
                      ...(plan ? ["plan" as const] : []),
                      ...(plan && !repeat && draft.plan.approvePlan ? ["approval" as const] : []),
                      plan ? "tasks" : "task",
                      draft.executor?.kind ?? "agent",
                      ...(!hasCrew && draft.review ? ["review" as const] : []),
                      ...(plan && !repeat && draft.plan.finalReview ? ["final" as const] : []),
                    ]}
                  />
                ) : null}
              </div>
            ) : null}
            {showReviewSwitch || showContinueSwitch || showAutoMergeClear ? (
              <div className="task-form-rows">
                {showReviewSwitch ? (
                  <TaskFormSwitch
                    label={
                      plan
                        ? t("Review each task with a second agent")
                        : t("Review with a second agent")
                    }
                    checked={draft.review}
                    onChange={(review) => update("review", review)}
                  />
                ) : null}
                {showContinueSwitch ? (
                  <TaskFormSwitch
                    label={t("Keep fixing until done")}
                    help={t("Keeps correcting while progress is made; asks for input when needed.")}
                    checked={draft.continueUntilDone}
                    onChange={(value) => update("continueUntilDone", value)}
                  />
                ) : null}
                {showAutoMergeClear ? (
                  <AutoMergeField
                    checked={draft.autoMerge}
                    onChange={(value) => update("autoMerge", value)}
                  />
                ) : null}
              </div>
            ) : null}
            <Disclosure
              variant="compact"
              open={optionsOpen}
              onOpenChange={setOptionsOpen}
              summary={
                <>
                  {t("More options")}
                  {!optionsOpen && optionSummary.length ? <MetaLine items={optionSummary} /> : null}
                </>
              }
            >
              <div className="task-more-options">
                <Surface
                  frame="pane"
                  radius="row"
                  dividers="pane"
                  padding="sm"
                  className="task-form-rows"
                >
                  <TaskFormRow label={t("Time limit")}>
                    <SearchableSelect
                      label={t("Time limit")}
                      hideLabel
                      variant="pill"
                      align="end"
                      searchable={false}
                      disabled={draft.epic?.planning}
                      value={String(limit)}
                      options={
                        RUN_TIME_LIMIT_OPTIONS.some((option) => option.value === String(limit))
                          ? timeLimitOptions
                          : [...timeLimitOptions, { value: String(limit), label: limitLabel }]
                      }
                      onChange={(value) => update("maxRunMinutes", Number(value))}
                    />
                  </TaskFormRow>
                  {draft.epic?.planning ? (
                    <InlineMessage tone="info">
                      {t("Wait for planning to finish before changing the run limit.")}
                    </InlineMessage>
                  ) : null}
                  {epicEdit ? (
                    <EpicConcurrencyOption
                      value={draft.plan.maxRunningTasks ?? 0}
                      onChange={(value) =>
                        onChange({
                          ...draft,
                          plan: { ...draft.plan, maxRunningTasks: value || undefined },
                        })
                      }
                      onValidityChange={setPlanValid}
                    />
                  ) : null}
                  {!repeat && !epicEdit ? (
                    <TaskFormRow
                      label={
                        <span className="inline-flex items-center gap-1">
                          {t("Check command")}
                          <InfoPopover>
                            {t("Runs after the agent finishes to check the result.")}
                          </InfoPopover>
                        </span>
                      }
                    >
                      <TextField
                        label={t("Check command")}
                        hideLabel
                        fieldVariant="compact"
                        monospace
                        spellCheck={false}
                        placeholder="npm test"
                        value={draft.verifyCommand}
                        onChange={(event) => update("verifyCommand", event.target.value)}
                      />
                    </TaskFormRow>
                  ) : null}
                  {!hasCrew && !epicEdit && !projectless ? (
                    <WorkHelpersControl
                      rowLayout
                      harness={draft.harness}
                      helpers={draft.helpers}
                      disabled={saving}
                      onChange={(helpers) => update("helpers", helpers)}
                    />
                  ) : null}
                  {plan && !repeat && !epicEdit ? (
                    <TaskFormSwitch
                      label={t("Verify the integrated result before completing this epic")}
                      checked={draft.plan.finalReview}
                      onChange={(finalReview) =>
                        onChange({ ...draft, plan: { ...draft.plan, finalReview } })
                      }
                    />
                  ) : null}
                  {repeat && draft.repeat ? (
                    <WorkComposerRepeatLimits
                      newPlan={!isEdit && draft.shape === "plan"}
                      repeat={draft.repeat}
                      onChange={(next) => onChange({ ...draft, repeat: next })}
                    />
                  ) : null}
                  {!repeat ? (
                    <TaskBudgetControls
                      compact
                      budget={draft.budget}
                      onChange={(budget) => update("budget", budget)}
                      onValidityChange={setBudgetValid}
                    />
                  ) : null}
                  {taskOnly ? (
                    <TaskResourceFields
                      requirements={draft.preflightRequirements ?? []}
                      onChange={(value) => update("preflightRequirements", value)}
                      preparation={preparation}
                    />
                  ) : null}
                  {runWith.offered && !epicEdit && !projectless ? (
                    <TaskRunWithRow
                      runWith={runWith}
                      executor={draft.executor}
                      disabled={draft.workspaceLocked || workspaceBusy}
                      issue={executorIssue}
                      choiceHidden={!showCrewRows}
                      onChange={(executor) => update("executor", executor)}
                    >
                      {hasCrew ? (
                        <TaskFormRow label={t("Access")}>
                          <AccessPicker
                            value={draft.runtimeMode}
                            onChange={(mode) => update("runtimeMode", mode)}
                          />
                        </TaskFormRow>
                      ) : null}
                    </TaskRunWithRow>
                  ) : null}
                </Surface>
                {taskOnly && !hasCrew && draft.review ? (
                  <Surface
                    frame="pane"
                    radius="row"
                    dividers="pane"
                    padding="sm"
                    className="task-form-rows"
                  >
                    <TaskReviewerFields draft={draft} update={update} />
                  </Surface>
                ) : null}
              </div>
            </Disclosure>
            {!optionsOpen && crewStatus === "failed" && !runWith.centralError ? (
              <InlineError
                details={runWith.errorDetails}
                retry={{
                  onRetry: () => {
                    void runWith.query.refetch().catch(() => {});
                  },
                  label: t("Retry"),
                  pending: runWith.query.isFetching,
                }}
              >
                {t("Could not load the crews for this project.")}
              </InlineError>
            ) : null}
            {dropped.length ? (
              <Alert tone="warning">
                {t(
                  "These settings will not be saved with this choice: {p0}. Switch back to keep them.",
                  {
                    p0: dropped.join(", "),
                  },
                )}
              </Alert>
            ) : null}
          </div>
        </FieldGroup>
      </div>
      <ModalFooter>
        <ModalActions
          start={
            !taskOnly ? undefined : (
              <TaskTemplateMenu
                scope={{ machineId: targetId, projectId: draft.cwd }}
                templateId={draft.workflowId}
                draft={{
                  prompt: draft.prompt,
                  verifyCommand: draft.verifyCommand,
                  review: draft.review,
                  reviewerConfig: draft.reviewerConfig,
                  modelSettings: draft.modelSettings,
                  requirements: draft.preflightRequirements,
                }}
                busy={saving}
                onApply={(value, profile) =>
                  onChange({
                    ...draft,
                    prompt: value.prompt,
                    verifyCommand: value.verifyCommand ?? draft.verifyCommand,
                    review: value.review ?? draft.review,
                    ...(value.reviewerConfig ? { reviewerConfig: value.reviewerConfig } : {}),
                    modelSettings: value.modelSettings ?? draft.modelSettings,
                    preflightRequirements: value.requirements ?? draft.preflightRequirements,
                    workflowId: profile.id,
                    workflowVersion: Math.max(1, profile.updatedAt),
                  })
                }
                onClearTemplate={() =>
                  onChange({ ...draft, workflowId: undefined, workflowVersion: undefined })
                }
              />
            )
          }
          reason={reason}
          reasonId={reasonId}
        >
          <Button variant="ghost" type="button" disabled={saving} onClick={onCancel}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={!canSubmit || saving}
            aria-describedby={!canSubmit && reason ? reasonId : undefined}
            loading={saving}
          >
            {composerAction(draft)}
          </Button>
        </ModalActions>
      </ModalFooter>
    </form>
  );
}

/** An epic edit shows what was planned; `epics.update` cannot change it. */
function EpicEditHeader({ title, prompt }: { title: string; prompt: string }) {
  return (
    <>
      <div className="flex min-w-0 items-center gap-1">
        <Heading size="section" level={3} className="min-w-0 break-words">
          {title}
        </Heading>
        <InfoPopover label={t("About epic settings")}>
          {t(
            "Applies to existing unfinished tasks. Delivery requires approval of the reviewed source and target.",
          )}
        </InfoPopover>
      </div>
      <ClampText
        as="p"
        lines={2}
        expandable={false}
        size="caption"
        tone="secondary"
        wrap="anywhere"
      >
        {prompt}
      </ClampText>
    </>
  );
}

function useTaskPreparation(
  machines: RemoteMachine[],
  draft: TaskDraft,
  target: RemoteMachine | undefined,
  saving: boolean,
) {
  const [revision, retry] = useState(0);
  const [answer, setAnswer] = useState<{ key: string; result: PreparationState }>();
  let requirementsError: string | undefined;
  try {
    parseTaskPreflightRequirements(draft.preflightRequirements);
  } catch {
    requirementsError = t("Check the resource references. Each needs a unique, valid reference.");
  }
  const enabled =
    !requirementsError &&
    Boolean(target && looksLikeProject(draft.cwd) && draft.preflightRequirements?.length);
  const key = JSON.stringify([
    taskWorkspaceScope(target, draft.cwd),
    draft.harness,
    draft.providerAccountId,
    draft.model,
    draft.modelChoice,
    draft.modelSettings,
    draft.isolate,
    draft.workspace,
    draft.executor,
    draft.preflightRequirements,
    revision,
  ]);
  const [currentKey, setCurrentKey] = useState(key);
  if (currentKey !== key) {
    setCurrentKey(key);
    setAnswer(undefined);
  }
  const check = useEffectEvent(() => preflightTaskDraft(machines, { ...draft, title: "" }));
  // Debounce edits and ignore answers from older resource lists or Host targets.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- runs the debounced preparation check timer for the current resource list and drops late Host answers
  useEffect(() => {
    if (!enabled || saving) return;
    let current = true;
    const timer = setTimeout(() => {
      void check().then(
        (report) => {
          if (current) setAnswer({ key, result: { report } });
        },
        (error) => {
          if (current)
            setAnswer({ key, result: { error: presentRemoteError(error, { explicit: true }) } });
        },
      );
    }, 350);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [enabled, key, saving]);
  const preparation: PreparationState = requirementsError
    ? { error: requirementsError }
    : !enabled
      ? {}
      : answer?.key === key
        ? { ...answer.result, retry: () => retry((value) => value + 1) }
        : { pending: true };
  return { preparation, requirementsError };
}
