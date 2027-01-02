import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import type { Attachment } from "../../sessions/public/attachments";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { toast } from "../../../shared/ui/ToastRegion";
import { TextField } from "../../../shared/ui/TextField";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { workflowDialogClass } from "../../tasks/public/WorkflowPrompt";
import type { HostTask } from "../../tasks/public/hostTasks";
import { useAutomationRoutingHost } from "../hooks/useAutomationRoutingHost";
import { recipeFromTask } from "../model/automationRecipe";
import { automationName } from "../model/automationDraftRules";
import { createAutomationTrigger, newAutomationDraft, type Automation } from "../model/automations";
import {
  backgroundMachines,
  listHostAutomationRuns,
  runHostAutomationNow,
  saveHostAutomation,
} from "../model/hostAutomationClient";
import { RecipeStepsEditor, recipeStepsCrewIssue, recipeStepsValid } from "./RecipeStepsEditor";

/** The task a recipe is made from, on the machine and project the board showed it in. */
export type RepeatSource = HostTask & { machineId: string; cwd: string };

type SaveErrorState = {
  kind: "save" | "start" | "uncertain-start";
  detail: string;
};

/**
 * "Make it repeat": a finished task becomes a recipe prefilled with its request, project, who ran it,
 * model and helpers. The recipe is saved paused under Automations; "Save and run" also starts one
 * occurrence. Its schedule is set where every automation's schedule is set.
 */
export function RepeatRecipeDialog({ task, onClose }: { task: RepeatSource; onClose: () => void }) {
  const t = useT();
  const machinesErrorId = useId();
  const saveErrorId = useId();
  const [createId] = useState(() => crypto.randomUUID());
  const [prefill] = useState(() => recipeFromTask(task));
  const [name, setName] = useState(prefill.name);
  const [steps, setSteps] = useState(prefill.recipe.steps);
  const [readingFiles, setReadingFiles] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [savedRecipe, setSavedRecipe] = useState<{
    automation: Automation;
    snapshot: string;
  } | null>(null);
  const [launchUncertain, setLaunchUncertain] = useState(false);
  const [launchBaseline, setLaunchBaseline] = useState<ReadonlySet<string> | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [saving, setSaving] = useState<"save" | "run" | null>(null);
  const saveGuard = useRef(false);
  const [errorState, setErrorState] = useState<SaveErrorState | null>(null);
  const routing = useAutomationRoutingHost(task.machineId);
  const machines = useQuery({
    queryKey: ["recipe-machines"],
    queryFn: () => backgroundMachines(),
    staleTime: 30_000,
    retry: false,
  });
  const hasMachines = machines.data !== undefined;
  const machinesLoadError =
    !hasMachines && machines.isError
      ? (presentRemoteError(machines.error, { explicit: true }) ?? t("Could not load machines."))
      : null;
  const displayName = automationName({ name, prompt: "", workRecipe: { version: 1, steps } });
  const crewIssue = recipeStepsCrewIssue(steps, {
    executor: prefill.config.executor,
    isolate: task.isolate === true,
    modelChoice: task.modelChoice,
  });
  const valid = !readingFiles && !!displayName && recipeStepsValid(steps) && !crewIssue;
  const draftSnapshot = JSON.stringify({
    name: name.trim(),
    steps,
    attachments: attachments.map((file) => file.id),
  });
  const unchangedSinceSave = savedRecipe !== null && savedRecipe.snapshot === draftSnapshot;
  const busy = !!saving || reconciling;
  const blocked = busy
    ? undefined
    : readingFiles
      ? t("Reading…")
      : machinesLoadError
        ? undefined
        : !hasMachines
          ? t("Loading…")
          : crewIssue
            ? crewIssue
            : !valid
              ? t("Fill in every step first.")
              : undefined;

  const confirmStartedRun = async (
    target: Automation,
    priorRunIds: ReadonlySet<string> | null,
  ): Promise<"started" | "not-started" | "unknown"> => {
    if (priorRunIds === null) return "unknown";
    try {
      const runs = await listHostAutomationRuns(target);
      const newManualRuns = runs.filter(
        (entry) => entry.trigger === "manual" && !priorRunIds.has(entry.id),
      );
      if (
        newManualRuns.some(
          (entry) =>
            entry.status === "running" ||
            entry.status === "succeeded" ||
            entry.status === "cancelled",
        )
      )
        return "started";
      if (newManualRuns.some((entry) => entry.status === "pending")) return "unknown";
      return "not-started";
    } catch {
      return "unknown";
    }
  };

  const reconcileLaunch = async () => {
    if (!savedRecipe || busy) return;
    setReconciling(true);
    try {
      const outcome = await confirmStartedRun(savedRecipe.automation, launchBaseline);
      if (outcome === "started") {
        setLaunchUncertain(false);
        setLaunchBaseline(null);
        setErrorState(null);
        toast.show({ tone: "success", message: t("Recipe saved and started") });
        onClose();
        return;
      }
      if (outcome === "not-started") {
        setLaunchUncertain(false);
        setLaunchBaseline(null);
        setErrorState((current) => (current ? { kind: "start", detail: current.detail } : null));
        return;
      }
      setLaunchUncertain(true);
      setErrorState((current) => ({
        kind: "uncertain-start",
        detail: current?.detail ?? t("Check whether the recipe started before running it again."),
      }));
    } finally {
      setReconciling(false);
    }
  };

  const save = async (run: boolean) => {
    if (saveGuard.current || !valid || busy || (run && launchUncertain)) return;
    saveGuard.current = true;
    setSaving(run ? "run" : "save");
    setErrorState(null);
    let target = savedRecipe?.automation ?? null;
    try {
      try {
        if (!target || !unchangedSinceSave) {
          const draft = {
            ...newAutomationDraft(task.cwd, task.harness, task.model),
            ...(target
              ? { id: target.id, hostConfiguration: target.host?.configuration }
              : { hostCreateId: createId }),
            hostMachineId: target?.host?.machineId ?? task.machineId,
            name: name.trim(),
            runInBackground: true,
            // Paused: the schedule is chosen in Automations, and a manual run needs no schedule.
            enabled: false,
            triggers: [createAutomationTrigger("time", "weekdays")],
            providerAccountId: task.providerAccountId,
            modelChoice: task.modelChoice,
            modelSettings: task.modelSettings,
            runtimeMode: task.runtimeMode,
            maxRunMinutes: prefill.config.maxRunMinutes,
            workExecutor: prefill.config.executor,
            workHelpers: task.helpers,
            ...(task.isolate === undefined
              ? {}
              : { workspaceMode: task.isolate ? ("worktree" as const) : ("current" as const) }),
            workRecipe: { version: 1, steps },
            ...(attachments.length ? { attachments } : {}),
          };
          const saved = await saveHostAutomation(machines.data ?? [], draft, task.attachments);
          target = saved;
          setSavedRecipe({ automation: saved, snapshot: draftSnapshot });
        }
      } catch (cause) {
        setErrorState({
          kind: "save",
          detail: presentRemoteError(cause, { explicit: true }) ?? t("Could not save the recipe."),
        });
        return;
      }

      if (!run) {
        toast.show({ tone: "success", message: t("Recipe saved under Automations") });
        onClose();
        return;
      }

      let priorRunIds: ReadonlySet<string> | null = null;
      try {
        const priorRuns = await listHostAutomationRuns(target);
        priorRunIds = new Set(priorRuns.map((entry) => entry.id));
      } catch {
        priorRunIds = null;
      }
      setLaunchBaseline(priorRunIds);

      try {
        await runHostAutomationNow(target);
        setLaunchUncertain(false);
        setLaunchBaseline(null);
        toast.show({ tone: "success", message: t("Recipe saved and started") });
        onClose();
      } catch (cause) {
        const detail =
          presentRemoteError(cause, { explicit: true }) ?? t("Could not save the recipe.");
        const outcome = await confirmStartedRun(target, priorRunIds);
        if (outcome === "started") {
          setLaunchUncertain(false);
          setLaunchBaseline(null);
          toast.show({ tone: "success", message: t("Recipe saved and started") });
          onClose();
          return;
        }
        if (outcome === "unknown") {
          setLaunchUncertain(true);
          setErrorState({ kind: "uncertain-start", detail });
        } else {
          setLaunchUncertain(false);
          setLaunchBaseline(null);
          setErrorState({ kind: "start", detail });
        }
      }
    } finally {
      saveGuard.current = false;
      setSaving(null);
    }
  };

  return (
    <Modal
      title={t("Make it repeat")}
      size="lg"
      className={workflowDialogClass}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <ModalActions>
          <Button variant="ghost" type="button" disabled={busy} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            variant="secondary"
            type="button"
            disabled={!valid || busy || !hasMachines}
            disabledReason={blocked}
            aria-describedby={machinesLoadError ? machinesErrorId : undefined}
            loading={saving === "save"}
            onClick={() => void save(false)}
          >
            {t("Save recipe")}
          </Button>
          <Button
            variant="primary"
            type="button"
            disabled={!valid || busy || !hasMachines || launchUncertain}
            disabledReason={launchUncertain ? undefined : blocked}
            aria-describedby={
              launchUncertain ? saveErrorId : machinesLoadError ? machinesErrorId : undefined
            }
            loading={saving === "run"}
            onClick={() => void save(true)}
          >
            {t("Save and run")}
          </Button>
        </ModalActions>
      }
    >
      <div className="grid min-w-0 gap-3">
        <TextField
          label={t("Recipe name")}
          placeholder={displayName || t("Name (optional)")}
          value={name}
          disabled={busy}
          maxLength={200}
          onChange={(event) => setName(event.target.value)}
        />
        <RecipeStepsEditor
          steps={steps}
          disabled={busy}
          defaults={{
            sharedFiles: {
              value: attachments,
              onChange: setAttachments,
              reading: readingFiles,
              onReading: setReadingFiles,
            },
            machine: routing.machineId ? { id: routing.machineId } : undefined,
            routingSupported: routing.supported,
            cwd: task.cwd,
            harness: task.harness,
            modelSettings: task.modelSettings,
            modelChoice: task.modelChoice,
            executor: prefill.config.executor,
            isolate: task.isolate === true,
          }}
          onChange={setSteps}
        />
        {machinesLoadError ? (
          <div id={machinesErrorId}>
            <InlineError
              details={machinesLoadError}
              retry={{
                label: t("Retry"),
                onRetry: () => void machines.refetch(),
                disabled: machines.isFetching,
              }}
            >
              {t("Could not load machines.")}
            </InlineError>
          </div>
        ) : null}
        {errorState ? (
          <div id={saveErrorId}>
            {errorState.kind === "uncertain-start" ? (
              <InlineError
                details={errorState.detail}
                retry={{
                  label: t("Check status"),
                  onRetry: () => void reconcileLaunch(),
                  pending: reconciling,
                  disabled: busy,
                }}
              >
                {t("Recipe saved, but start status could not be confirmed.")}
              </InlineError>
            ) : errorState.kind === "start" ? (
              <InlineError details={errorState.detail}>
                {t("Recipe saved, but starting it failed.")}
              </InlineError>
            ) : (
              <InlineError details={errorState.detail} />
            )}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
