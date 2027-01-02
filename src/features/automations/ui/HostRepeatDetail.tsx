import { useState } from "react";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { formatDate, t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Heading } from "../../../shared/ui/Heading";
import { ModalActions } from "../../../shared/ui/Modal";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Pencil, Play, Trash2 } from "../../../shared/ui/icons";
import type { RemoteMachine } from "../../connections/public/protocol";
import type { RecentProject } from "../../projects/public/recents";
import {
  automationDraftFromComposer,
  composerDraftFromAutomation,
  WorkComposerDialog,
} from "../../tasks/public/taskCreation";
import {
  automationScheduleLabel,
  type Automation,
  type AutomationDraft,
  type AutomationRun,
} from "../model/automations";
import { decideHostAutomationRun } from "../model/hostAutomationClient";
import { automationDraftKey, automationKey } from "../model/automationKey";
import { AutomationRuns } from "./AutomationRuns";

/**
 * A saved Host automation: its schedule, recent runs and actions. Edit opens the work composer in
 * repeat edit mode, so a Host repeat is edited where work is created and keeps its `action` and
 * `review` (K6). Local automations keep the automation editor (K3).
 */
export function HostRepeatDetail({
  editing,
  onEditingChange: setEditing,
  draft,
  automation,
  projectLabel,
  machines,
  recents,
  runs,
  historyLoading,
  historyError,
  onRefreshHistory,
  saving,
  running,
  deleting = false,
  deleteDisabled,
  saveError = null,
  canStopRun = false,
  decisionGuarded = false,
  stoppingRunId = null,
  onSave,
  onRun,
  onStopRun,
  onDecide,
  onDelete,
  onOpenTask,
  onOpenEpic,
  onOpenSession,
}: {
  /** The composer is open; the view treats it as an unsaved draft. */
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  draft: AutomationDraft;
  automation: Automation | null;
  projectLabel?: string;
  machines: RemoteMachine[];
  recents: RecentProject[];
  runs: AutomationRun[];
  historyLoading: boolean;
  historyError: string | null;
  onRefreshHistory: () => void;
  saving: boolean;
  running: boolean;
  deleting?: boolean;
  deleteDisabled: boolean;
  /** The Host error from the last refused save attempt, shown inside the modal. */
  saveError?: string | null;
  canStopRun?: boolean;
  decisionGuarded?: boolean;
  stoppingRunId?: string | null;
  /** Resolves true once the Host accepted the save; a refusal keeps the composer and its edits. */
  onSave: (draft: AutomationDraft) => Promise<boolean>;
  onRun?: () => void;
  onStopRun?: (runId: string) => void | Promise<void>;
  onDecide?: (runId: string, approve: boolean, stepId?: string) => Promise<void>;
  onDelete?: () => void;
  onOpenTask?: (taskId: string) => void | Promise<void>;
  onOpenEpic?: (epicId: string) => void | Promise<void>;
  onOpenSession: (sessionId: string) => void | Promise<void>;
}) {
  useLocale();
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  // A dismissed edit is kept until the Host record it opened changes.
  const revisionKey = `${automation ? automationKey(automation) : (draft.id ?? "")}:${automation?.updatedAt ?? ""}`;
  const [seed, setSeed] = useState(() => composerDraftFromAutomation(draft));
  const [seenRevision, setSeenRevision] = useState(revisionKey);
  if (seenRevision !== revisionKey && !editing) {
    setSeenRevision(revisionKey);
    setSeed(composerDraftFromAutomation(draft));
  }
  const [notice, setNotice] = useState<string>();
  const [saveFailed, setSaveFailed] = useState(false);
  const openEditor = () => {
    setNotice(undefined);
    setSaveFailed(false);
    setEditing(true);
  };
  const host = automation?.host;
  const stale = Boolean(host?.stale);
  const nextRunAt = automation?.nextRunAt ?? 0;
  const dialogNotice =
    notice ?? (saveFailed ? (saveError ?? t("Could not save the automation.")) : undefined);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        ref={lockOverscroll}
        className="automation-scroll min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none"
      >
        <div className="automation-content automation-editor">
          <div
            {...surfaceAttributes(
              { frame: "pane", edge: "block-end" },
              "automation-detail-summary",
            )}
          >
            <div>
              <Heading size="heading" lines={2}>
                {draft.name}
              </Heading>
              <Text as="p" size="secondary" tone="secondary">
                {draft.hostTemplate?.kind === "project-scan"
                  ? t("Project scan")
                  : draft.hostAction === "plan"
                    ? t("Plans an epic each run")
                    : t("Opens a task each run")}
              </Text>
            </div>
            <DescriptionList columns={2} size="sm">
              {projectLabel ? (
                <DescriptionItem term={t("Project")}>{projectLabel}</DescriptionItem>
              ) : null}
              {host ? <DescriptionItem term={t("Host")}>{host.machineName}</DescriptionItem> : null}
              <DescriptionItem term={t("Trigger")}>
                {automationScheduleLabel(draft)}
              </DescriptionItem>
              {draft.enabled && !stale && draft.hostTrigger?.kind !== "event" && nextRunAt > 0 ? (
                <DescriptionItem term={t("Next run")}>
                  {formatDate(nextRunAt, {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                    timeZoneName: "short",
                  })}
                </DescriptionItem>
              ) : null}
            </DescriptionList>
          </div>
          <AutomationRuns
            key={automationDraftKey(draft)}
            runs={runs}
            loading={historyLoading}
            error={historyError}
            draft={draft}
            canStopRun={canStopRun && !stale}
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
        </div>
      </div>
      <div
        {...surfaceAttributes({ frame: "pane", edge: "block-start" }, "shrink-0 px-3 py-2 sm:px-6")}
      >
        <ModalActions
          start={
            onDelete ? (
              <Button
                type="button"
                variant="ghost"
                tone="danger"
                startIcon={<Trash2 className="icon-sm" />}
                disabled={saving || deleteDisabled}
                disabledReason={
                  deleteDisabled
                    ? t("Wait for the current operation to finish before deleting this automation.")
                    : undefined
                }
                onClick={onDelete}
              >
                {t("Delete")}
              </Button>
            ) : null
          }
        >
          {onRun ? (
            <Button
              type="button"
              variant="secondary"
              loading={running}
              disabled={saving || deleting || stale}
              disabledReason={stale ? t("Unavailable while this machine is offline.") : undefined}
              startIcon={<Play className="icon-sm" />}
              onClick={onRun}
            >
              {t("Run now")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="primary"
            disabled={saving || deleting || stale}
            disabledReason={stale ? t("Unavailable while this machine is offline.") : undefined}
            startIcon={<Pencil className="icon-sm" />}
            onClick={openEditor}
          >
            {t("Edit")}
          </Button>
        </ModalActions>
      </div>
      {editing ? (
        <WorkComposerDialog
          draft={seed}
          title={t("Edit repeat")}
          recents={recents}
          machines={machines}
          saving={saving}
          notice={dialogNotice}
          onClose={() => setEditing(false)}
          onDraftChange={(next) => {
            setNotice(undefined);
            setSaveFailed(false);
            setSeed(next);
          }}
          onSaveTask={(_mode, next) => {
            setNotice(undefined);
            setSaveFailed(false);
            void onSave(automationDraftFromComposer(next)).then(
              (saved) => {
                if (!saved) {
                  setSaveFailed(true);
                  return;
                }
                setSaveFailed(false);
                setEditing(false);
                setSeed(composerDraftFromAutomation(automationDraftFromComposer(next)));
              },
              (reason: unknown) => {
                setSaveFailed(true);
                setNotice(
                  reason instanceof Error && reason.message
                    ? reason.message
                    : t("Could not save the automation."),
                );
              },
            );
          }}
          onComposed={() => setEditing(false)}
        />
      ) : null}
    </div>
  );
}
