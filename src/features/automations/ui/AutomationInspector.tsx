import { useEffect, type ComponentProps } from "react";
import { formatDate, t, useLocale } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Pencil, Play } from "../../../shared/ui/icons";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { InlineError } from "../../../shared/ui/InlineError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { ModalActions } from "../../../shared/ui/Modal";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Sheet } from "../../../shared/ui/Sheet";
import { StatusText } from "../../../shared/ui/StatusText";
import { Text } from "../../../shared/ui/Text";
import { Timeline } from "../../../shared/ui/Timeline";
import { isProjectLockedIn } from "../../group-lock/public/lockState";
import { useLockSnapshot } from "../../group-lock/public/useGroupLock";
import { useAutomationHistory } from "../hooks/useAutomationHistory";
import { automationKey } from "../model/automationKey";
import { findTriggerEvent, triggerName } from "../model/automationTriggerCatalog";
import {
  automationRunReasonText,
  automationScheduleLabel,
  automationTriggers,
  formatAutomationRunAt,
  formatAutomationRunDuration,
  type Automation,
  type AutomationRun,
} from "../model/automations";
import { hostEvent } from "../model/hostEvents";
import { RunStatusPill } from "./AutomationRuns";

type TimelineItem = ComponentProps<typeof Timeline>["events"][number];

const INSPECTOR_TIMELINE_LIMIT = 20;

export type AutomationInspectorProps = {
  automation: Automation;
  projectLabel: string;
  /** Runs already loaded by the workspace when inspecting the selected automation. */
  selectedRuns?: readonly AutomationRun[];
  selectedRunsLoading?: boolean;
  selectedRunsError?: string | null;
  onRefreshSelectedRuns?: () => void;
  /** True when `automation` is currently selected in the main workspace. */
  isSelected: boolean;
  /** Foreground query gate from `useQueryVisible()`. */
  queryVisible: boolean;
  running: boolean;
  disabled: boolean;
  hasDraft: boolean;
  canStopRun?: boolean;
  stoppingRunId?: string | null;
  onClose: () => void;
  onRun: (automation: Automation) => void;
  onStopRun?: (automation: Automation, runId: string) => void | Promise<void>;
  onEdit: (automation: Automation) => void;
  onOpenTask?: (automation: Automation, taskId: string) => void | Promise<void>;
  onOpenEpic?: (automation: Automation, epicId: string) => void | Promise<void>;
  onOpenSession?: (automation: Automation, sessionId: string) => void | Promise<void>;
};

function scheduleSummaryFor(automation: Automation): string {
  const triggers = automationTriggers(automation);
  const first = triggers[0];
  const base =
    automation.hostTrigger || automation.hostRunAt !== undefined
      ? automationScheduleLabel(automation)
      : first
        ? first.kind === "time"
          ? automationScheduleLabel(first)
          : (findTriggerEvent(first.kind, first.event)?.label ?? triggerName(first.kind))
        : t("No trigger, never runs");
  const prefixed =
    automation.hostTemplate?.kind === "project-scan" ? `${t("Project scan")}, ${base}` : base;
  return `${prefixed}${triggers.length > 1 ? ` +${triggers.length - 1}` : ""}`;
}

function inspectorRunStatusLabel(run: AutomationRun): string {
  if ((run.status === "running" || run.status === "pending") && run.cancellationRequested)
    return t("Stopping");
  if (run.status === "running" && run.needsInput) return t("Needs input");
  if (run.status === "succeeded") return t("Succeeded");
  if (run.status === "failed") return t("Failed");
  if (run.status === "skipped") return t("Skipped");
  if (run.status === "cancelled") return t("Cancelled");
  if (run.status === "running") return t("Running");
  return t("Pending");
}

function inspectorTriggerLabel(run: AutomationRun, automation: Automation): string {
  if (run.trigger === "manual") return t("Test run");
  if (run.trigger === "scheduled") {
    return automation.hostTrigger?.kind === "continuous" ? t("Continuous") : t("Scheduled");
  }
  if (!run.eventKind && automation.hostTrigger?.kind === "event") {
    return hostEvent(automation.hostTrigger.event).label();
  }
  const kind = run.eventKind ?? automation.triggerKind;
  if (kind === "time") return t("Event");
  const event = run.event ?? (kind === automation.triggerKind ? automation.triggerEvent : "");
  return findTriggerEvent(kind, event)?.label ?? triggerName(kind);
}

function inspectorStatusBadge(automation: Automation) {
  if (automation.host?.stale) {
    return <StatusText tone="idle">{t("offline, last known")}</StatusText>;
  }
  if (automation.host?.needsInput) {
    return (
      <Badge size="xs" tone="warning">
        {t("Needs input")}
      </Badge>
    );
  }
  if (
    automation.lastRunStatus === "failed" ||
    automation.lastRunStatus === "skipped" ||
    automation.lastRunStatus === "running" ||
    automation.lastRunStatus === "pending"
  ) {
    return <RunStatusPill status={automation.lastRunStatus} />;
  }
  return (
    <Badge size="xs" tone={automation.enabled ? "success" : "neutral"}>
      {automation.enabled ? t("Active") : t("Paused")}
    </Badge>
  );
}

/**
 * Non-modal resizable read-only inspector sheet for any automation.
 * Keeps draft editing undisturbed while inspecting another automation and auto-closes
 * immediately if the inspected automation's project enters a locked group.
 */
export function AutomationInspector({
  automation,
  projectLabel,
  selectedRuns,
  selectedRunsLoading = false,
  selectedRunsError = null,
  onRefreshSelectedRuns,
  isSelected,
  queryVisible,
  running,
  disabled,
  hasDraft,
  canStopRun = false,
  stoppingRunId = null,
  onClose,
  onRun,
  onStopRun,
  onEdit,
  onOpenTask,
  onOpenEpic,
  onOpenSession,
}: AutomationInspectorProps) {
  useLocale();
  const lock = useLockSnapshot();
  const locked = isProjectLockedIn(lock, automation.cwd);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Close the non-modal inspector immediately when the inspected automation's project locks.
  useEffect(() => {
    if (locked) onClose();
  }, [locked, onClose]);

  const key = automationKey(automation);
  const ownHistory = useAutomationHistory({
    selectedId: key,
    target: automation,
    enabled: queryVisible && !locked && !isSelected,
  });

  if (locked) return null;

  const runs = isSelected ? (selectedRuns ?? ownHistory.runs) : ownHistory.runs;
  const runsLoading = isSelected ? selectedRunsLoading : ownHistory.loading;
  const runsError = isSelected ? selectedRunsError : ownHistory.error;
  const refreshRuns = isSelected
    ? (onRefreshSelectedRuns ?? ownHistory.refresh)
    : ownHistory.refresh;
  const stale = Boolean(automation.host?.stale);
  const scheduleSummary = scheduleSummaryFor(automation);
  const lastRunText = automation.lastRunAt
    ? formatAutomationRunAt(automation.lastRunAt)
    : t("Never");
  const nextRunText =
    automation.enabled &&
    !stale &&
    automation.hostTrigger?.kind !== "event" &&
    automation.nextRunAt > 0
      ? formatDate(automation.nextRunAt, {
          weekday: "short",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        })
      : null;

  const events: TimelineItem[] = runs.slice(0, INSPECTOR_TIMELINE_LIMIT).map((run) => {
    const duration = formatAutomationRunDuration(run);
    const reasonText =
      !run.recipe && (run.status === "failed" || run.status === "skipped")
        ? automationRunReasonText(run)
        : undefined;
    const metaParts = [inspectorTriggerLabel(run, automation)];
    if (duration !== "—") metaParts.push(duration);
    if (reasonText) metaParts.push(reasonText);
    const tone: TimelineItem["tone"] =
      run.status === "succeeded" ? "success" : run.status === "failed" ? "danger" : "neutral";
    const action =
      run.taskId && onOpenTask ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => void onOpenTask(automation, run.taskId!)}
        >
          {t("Open task")}
        </Button>
      ) : run.epicId && onOpenEpic ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => void onOpenEpic(automation, run.epicId!)}
        >
          {t("Open epic")}
        </Button>
      ) : run.sessionId && onOpenSession ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => void onOpenSession(automation, run.sessionId!)}
        >
          {t("Open session")}
        </Button>
      ) : undefined;

    const title = inspectorRunStatusLabel(run);
    const stopAction =
      canStopRun &&
      onStopRun &&
      !stale &&
      (run.status === "running" || run.status === "pending") ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          tone="danger"
          loading={stoppingRunId === run.id}
          disabled={Boolean(run.cancellationRequested) || stoppingRunId === run.id}
          disabledReason={t("Stopping…")}
          onClick={() => void onStopRun(automation, run.id)}
        >
          {t("Stop run")}
        </Button>
      ) : undefined;
    return {
      id: run.id,
      at: run.scheduledFor || run.createdAt,
      title,
      meta: metaParts.join(", "),
      tone,
      actions:
        run.error || stopAction || action ? (
          <>
            {run.error ? (
              <ErrorDetails title={title} detail={run.error}>
                {reasonText ? (
                  <Text as="p" size="secondary" tone="secondary">
                    {reasonText}
                  </Text>
                ) : null}
              </ErrorDetails>
            ) : null}
            {stopAction}
            {action}
          </>
        ) : undefined,
    };
  });

  return (
    <Sheet
      modal={false}
      side="end"
      size="md"
      resizable={{ min: 420, max: 820, defaultSize: 560 }}
      title={automation.name}
      description={scheduleSummary}
      headerActions={
        <CopyButton
          iconOnly
          size="sm"
          label={t("Copy ID")}
          text={automation.id}
          resetKeys={[key]}
        />
      }
      footer={
        <ModalActions>
          <Button
            type="button"
            variant="secondary"
            loading={running}
            disabled={disabled || hasDraft || stale}
            disabledReason={
              stale
                ? t("Unavailable while this machine is offline.")
                : hasDraft
                  ? t("Save or reset your changes before running.")
                  : disabled
                    ? t("Wait for the current operation to finish")
                    : undefined
            }
            startIcon={<Play className="icon-sm" />}
            onClick={() => onRun(automation)}
          >
            {t("Run now")}
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={disabled || stale}
            disabledReason={
              stale
                ? t("Unavailable while this machine is offline.")
                : t("Wait for the current operation to finish")
            }
            startIcon={<Pencil className="icon-sm" />}
            onClick={() => onEdit(automation)}
          >
            {t("Edit")}
          </Button>
        </ModalActions>
      }
      onClose={onClose}
    >
      <div className="flex min-w-0 flex-col gap-4" data-automation-inspector="">
        <DescriptionList columns={2} size="sm">
          <DescriptionItem term={t("Status")}>{inspectorStatusBadge(automation)}</DescriptionItem>
          <DescriptionItem term={t("Schedule")}>{scheduleSummary}</DescriptionItem>
          <DescriptionItem term={t("Project")} truncate>
            {projectLabel}
          </DescriptionItem>
          <DescriptionItem term={t("Host")} truncate>
            {automation.host?.machineName ?? t("This computer")}
          </DescriptionItem>
          <DescriptionItem term={t("Last run")}>{lastRunText}</DescriptionItem>
          {nextRunText ? (
            <DescriptionItem term={t("Next run")}>{nextRunText}</DescriptionItem>
          ) : null}
          <DescriptionItem term={t("ID")} monospace truncate>
            {automation.id}
          </DescriptionItem>
        </DescriptionList>

        <div className="flex min-w-0 flex-col gap-2">
          <SectionLabel as="h3">{t("Run history")}</SectionLabel>
          {runsLoading && !runs.length ? (
            <LoadingText>{t("Loading…")}</LoadingText>
          ) : runsError ? (
            <InlineError
              inset="row"
              details={runsError}
              retry={{ onRetry: refreshRuns, disabled: runsLoading }}
            >
              {t("Could not load recent runs.")}
            </InlineError>
          ) : events.length > 0 ? (
            <Timeline events={events} label={t("Timeline")} headingLevel={4} />
          ) : (
            <EmptyState
              context="panel"
              size="inline"
              illustration={false}
              description={t("This automation has not run yet.")}
            />
          )}
        </div>
      </div>
    </Sheet>
  );
}
