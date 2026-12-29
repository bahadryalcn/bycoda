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
import { automationDraftKey } from "../model/automationKey";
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
  deleteDisabled,
  onSave,
  onRun,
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
  deleteDisabled: boolean;
  /** Resolves true once the Host accepted the save; a refusal keeps the composer and its edits. */
  onSave: (draft: AutomationDraft) => Promise<boolean>;
  onRun?: () => void;
  onDelete?: () => void;
  onOpenTask?: (taskId: string) => void | Promise<void>;
  onOpenEpic?: (epicId: string) => void | Promise<void>;
  onOpenSession: (sessionId: string) => void | Promise<void>;
}) {
  useLocale();
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  // A dismissed edit is kept until the Host record it opened changes.
  const [seed, setSeed] = useState(() => composerDraftFromAutomation(draft));
  const [seenDraft, setSeenDraft] = useState(draft);
  if (seenDraft !== draft && !editing) {
    setSeenDraft(draft);
    setSeed(composerDraftFromAutomation(draft));
  }
  const [notice, setNotice] = useState<string>();
  const openEditor = () => {
    setNotice(undefined);
    setEditing(true);
  };
  const host = automation?.host;
  const nextRunAt = automation?.nextRunAt ?? 0;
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
              {draft.enabled && !host?.stale && nextRunAt > 0 ? (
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
            onRefresh={onRefreshHistory}
            onDecide={
              draft.id && draft.hostMachineId
                ? async (runId, approve) => {
                    await decideHostAutomationRun(draft.hostMachineId!, draft.id!, runId, approve);
                    onRefreshHistory();
                  }
                : undefined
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
              disabled={saving}
              startIcon={<Play className="icon-sm" />}
              onClick={onRun}
            >
              {t("Run now")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="primary"
            disabled={saving}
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
          notice={notice}
          onClose={() => setEditing(false)}
          onDraftChange={setSeed}
          onSaveTask={(_mode, next) => {
            const failed = () => setNotice(t("Could not save the automation."));
            void onSave(automationDraftFromComposer(next)).then((saved) => {
              if (!saved) return failed();
              setEditing(false);
              setSeed(composerDraftFromAutomation(automationDraftFromComposer(next)));
            }, failed);
          }}
          onComposed={() => setEditing(false)}
        />
      ) : null}
    </div>
  );
}
