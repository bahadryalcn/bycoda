import { useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import { t } from "../../../shared/i18n";
import type { ConfirmRequest } from "../../../shared/ui/ConfirmDialog";
import type { RemoteMachine } from "../../connections/model/protocol";
import { presentRemoteError } from "../../connections/public/remoteFailure";

import { automationKey } from "../model/automationKey";
import { type Automation, type AutomationDraft, type AutomationRun } from "../model/automations";
import {
  decideHostAutomationRun,
  deleteHostAutomation,
  runHostAutomationNow,
  saveHostAutomation,
  setHostAutomationEnabled,
  stopHostAutomationRun,
} from "../model/hostAutomationClient";

type Params = {
  machines: readonly RemoteMachine[];
  /** The Host's confirmed-write hooks and refresh from `useHostAutomations`. */
  confirmSaved: (saved: Automation) => void;
  confirmDeleted: (deleted: Automation) => void;
  refreshHost: () => Promise<void>;
  /** Refreshes cached run history queries after manual runs, stops or recipe decisions. */
  onRefreshRuns?: () => void;
  /** Refreshes steward board queries when a linked project-scan automation mutates. */
  onInvalidateStewards?: () => void;
  selected: Automation | null;
  selectedId: string | null;
  /** Run history of the selected automation. */
  runs: readonly AutomationRun[];
  /**
   * Identity of the local list read. An action error is shown only while this
   * is unchanged, so a fresh list read dismisses it as before.
   */
  errorStamp: unknown;
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  setDraft: Dispatch<SetStateAction<AutomationDraft | null>>;
  setSelectedId: Dispatch<SetStateAction<string | null>>;
};

/**
 * Save, run, delete and enable/disable handlers for the Automations view, with
 * the in-flight state and the last action error they own. `savingRef` guards
 * list/editor interaction while a save is in flight.
 */
/** One full sentence per count, so each language keeps its own grammar. */
export function unreachableNotice(names: string[], staleNames?: readonly string[]): string {
  const p0 = names.join(", ");
  const hasCached = staleNames === undefined || staleNames.length > 0;
  if (!hasCached) {
    return names.length === 1
      ? t("{p0} isn’t reachable right now, so its automations aren’t shown.", { p0 })
      : t("{p0} aren’t reachable right now, so their automations aren’t shown.", { p0 });
  }
  return names.length === 1
    ? t("{p0} isn’t reachable right now, so its automations may be out of date.", { p0 })
    : t("{p0} aren’t reachable right now, so their automations may be out of date.", { p0 });
}

const PENDING_ERROR_STAMP = Symbol("pending-error-stamp");

export function useAutomationActions({
  machines,
  confirmSaved,
  confirmDeleted,
  refreshHost,
  onRefreshRuns,
  onInvalidateStewards,
  selected,
  selectedId,
  runs,
  errorStamp,
  confirm,
  setDraft,
  setSelectedId,
}: Params) {
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [running, setRunning] = useState<string | null>(null);
  const runningRef = useRef(new Set<string>());
  const [stoppingRunId, setStoppingRunId] = useState<string | null>(null);
  const stoppingRef = useRef(new Set<string>());
  const [deleting, setDeleting] = useState<string | null>(null);
  const togglingRef = useRef(new Set<string>());
  const [toggling, setToggling] = useState<Set<string>>(() => new Set());
  const [failure, setFailure] = useState<{
    message: string;
    title: string | null;
    stamp: unknown;
  } | null>(null);
  const [seenStamp, setSeenStamp] = useState(errorStamp);
  if (!Object.is(seenStamp, errorStamp)) {
    setSeenStamp(errorStamp);
    if (failure && !Object.is(failure.stamp, PENDING_ERROR_STAMP)) {
      setFailure(null);
    }
  }
  if (failure && Object.is(failure.stamp, PENDING_ERROR_STAMP)) {
    setFailure({ ...failure, stamp: errorStamp });
  }
  const actionError =
    failure &&
    (Object.is(failure.stamp, PENDING_ERROR_STAMP) || Object.is(failure.stamp, errorStamp))
      ? failure.message
      : null;
  const actionErrorTitle = actionError ? (failure?.title ?? null) : null;
  /** `title` names the failed operation; without it the view shows its generic headline. */
  const setActionError = (message: string | null, title?: string) =>
    setFailure(
      message === null ? null : { message, title: title ?? null, stamp: PENDING_ERROR_STAMP },
    );
  const failWith = (reason: unknown, title: string) =>
    setActionError(presentRemoteError(reason, { explicit: true }), title);
  const refreshAccepted = () => refreshHost().catch(() => undefined);
  const syncStewardsIfScan = (template?: Automation["hostTemplate"]) => {
    if (template?.kind === "project-scan") onInvalidateStewards?.();
  };

  /** Resolves true once the save was accepted; a failure is shown and resolves false. */
  const onSave = async (event: FormEvent | undefined, nextDraft: AutomationDraft) => {
    event?.preventDefault();
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    try {
      if (nextDraft.id && selected?.host && nextDraft.cwd !== selected.cwd) {
        throw new Error(t("Create a new automation to use another project."));
      }
      const saved = await saveHostAutomation(machines, nextDraft).catch(async (reason: unknown) => {
        // A refused guard means the list is stale; show the Host's current copy and keep
        // the owner's draft open with the reason.
        await refreshHost().catch(() => undefined);
        throw reason;
      });
      confirmSaved(saved);
      setDraft(null);
      setSelectedId(automationKey(saved));
      setActionError(null);
      syncStewardsIfScan(nextDraft.hostTemplate ?? saved.hostTemplate);
      await refreshAccepted();
      return true;
    } catch (reason: unknown) {
      failWith(reason, t("Could not save the automation."));
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onRun = async (automation: Automation) => {
    const key = automationKey(automation);
    if (runningRef.current.has(key)) return;
    runningRef.current.add(key);
    setRunning(key);
    try {
      await runHostAutomationNow(automation);
      onRefreshRuns?.();
      syncStewardsIfScan(automation.hostTemplate);
      await refreshAccepted();
    } catch (reason: unknown) {
      failWith(reason, t("Could not run the automation."));
    } finally {
      runningRef.current.delete(key);
      const remaining = [...runningRef.current].pop() ?? null;
      setRunning((current) => (current === key ? remaining : current));
    }
  };

  const onStopRun = async (automation: Automation, runId: string) => {
    if (!automation.host || stoppingRef.current.has(runId)) return;
    if (
      !(await confirm({
        title: t("Stop run"),
        message: t("Stop the active run of “{p0}”?", { p0: automation.name }),
        confirmLabel: t("Stop run"),
      }))
    )
      return;
    stoppingRef.current.add(runId);
    setStoppingRunId(runId);
    try {
      await stopHostAutomationRun(automation.host.machineId, automation.id, runId);
      onRefreshRuns?.();
      syncStewardsIfScan(automation.hostTemplate);
      await refreshAccepted();
    } catch (reason: unknown) {
      failWith(reason, t("Could not stop the run."));
    } finally {
      stoppingRef.current.delete(runId);
      const remaining = [...stoppingRef.current].pop() ?? null;
      setStoppingRunId((current) => (current === runId ? remaining : current));
    }
  };

  const onDecide = async (
    automation: Automation,
    runId: string,
    approve: boolean,
    stepId?: string,
  ) => {
    if (!automation.host) return;
    await decideHostAutomationRun(automation.host.machineId, automation.id, runId, approve, stepId);
    onRefreshRuns?.();
    await refreshAccepted();
  };

  const confirmDiscard = () =>
    confirm({
      title: t("Discard changes"),
      message: t("Discard your unsaved changes to this automation?"),
      confirmLabel: t("Discard"),
    });

  const onDelete = async (automation: Automation) => {
    if (deleting || saving) return;
    if (
      runningRef.current.has(automationKey(automation)) ||
      automation.lastRunStatus === "running" ||
      (selectedId === automationKey(automation) && runs.some((run) => run.status === "running"))
    ) {
      setActionError(t("Wait for the current run to finish before deleting this automation."));
      return;
    }
    if (
      !(await confirm({
        title: t("Delete automation"),
        message: t("Delete “{p0}” and its run history?", { p0: automation.name }),
        confirmLabel: t("Delete"),
      }))
    )
      return;
    setDeleting(automationKey(automation));
    try {
      await deleteHostAutomation(automation);
      confirmDeleted(automation);
      syncStewardsIfScan(automation.hostTemplate);
      setDraft((current) => (current?.id === automation.id ? null : current));
      setSelectedId((current) => (current === automationKey(automation) ? null : current));
    } catch (reason: unknown) {
      failWith(reason, t("Could not delete the automation."));
    } finally {
      setDeleting(null);
    }
  };

  const onToggle = async (automation: Automation, enabled: boolean) => {
    const key = automationKey(automation);
    if (savingRef.current || togglingRef.current.has(key)) return;
    togglingRef.current.add(key);
    setToggling(new Set(togglingRef.current));
    try {
      try {
        await setHostAutomationEnabled(automation, enabled);
      } catch (reason: unknown) {
        // A refused guard means the list is stale; show the Host's current copy.
        await refreshHost().catch(() => undefined);
        throw reason;
      }
      syncStewardsIfScan(automation.hostTemplate);
      await refreshHost();
    } catch (reason: unknown) {
      failWith(reason, t("Could not update the automation."));
    } finally {
      togglingRef.current.delete(key);
      setToggling(new Set(togglingRef.current));
    }
  };

  return {
    saving,
    savingRef,
    running,
    stoppingRunId,
    deleting,
    toggling,
    actionError,
    actionErrorTitle,
    setActionError,
    onSave,
    onRun,
    onStopRun,
    onDecide,
    onDelete,
    onToggle,
    confirmDiscard,
  };
}
